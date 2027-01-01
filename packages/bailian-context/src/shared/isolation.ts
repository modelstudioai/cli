import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { ContextError } from "./errors.ts";
import type { PctxConfig } from "./schemas.ts";

const TRUTHY_ENV_PATTERN = /^(?:1|true|yes|on)$/iu;
const FALSY_ENV_PATTERN = /^(?:0|false|no|off)$/iu;

const WORKER_TERMINAL_HANDLE_PATTERN = /^(?:struct)?worker[_-]/iu;

const OUTER_USER_REQUEST_WRAPPER_PATTERN =
  /^\s*<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>(?:\s*<ADDITIONAL_METADATA>[\s\S]*<\/ADDITIONAL_METADATA>)?[\s\S]*$/iu;

const LEADING_XML_WRAPPER_PATTERN =
  /^(?:\s*<(?:pctx_bootstrap|pctx_recall|orca_notification|worker_report|task_notification|task-notification|subagent_notification|environment_context|system-reminder|system_reminder|SYSTEM_MESSAGE|system_message|system|developer|instructions|tool_result|turn_aborted|permissions|user_instructions|collaboration_mode|SOUL|MEMORY|soul_context|memory_context|runtime_snapshot|evaluation_result)\b[^>]*>[\s\S]*?<\/(?:pctx_bootstrap|pctx_recall|orca_notification|worker_report|task_notification|task-notification|subagent_notification|environment_context|system-reminder|system_reminder|SYSTEM_MESSAGE|system_message|system|developer|instructions|tool_result|turn_aborted|permissions|user_instructions|collaboration_mode|SOUL|MEMORY|soul_context|memory_context|runtime_snapshot|evaluation_result)>\s*)+/iu;

const LEADING_HOOK_BANNER_PATTERN =
  /^(?:\s*The following system message was injected by a (?:SessionStart|PreInvocation|UserPromptSubmit|Stop) hook:\s*)+/iu;

const ORCA_WORKER_PREAMBLE_PATTERN =
  /^You are working inside Orca,\s*a multi-agent IDE\.(?:\s*You are a dispatched worker\.|[\s\S]{0,800}?\bYour (?:task|Orca session|coordinator's Orca session) ID is:\s*(?:task_[a-z0-9]+|orca_session_id:[a-f0-9-]{36}))/iu;

const ORCA_TASK_HEADER_PATTERN =
  /^(?:Your coordinator's Orca session ID is:\s*orca_session_id:[a-f0-9-]{36}\s*\r?\n)?Your task ID is:\s*task_[a-z0-9]+\s*\r?\nYour Orca session ID is:\s*orca_session_id:[a-f0-9-]{36}/iu;

const NONINTERACTIVE_HELPER_SESSION_PATTERN = /^(?:\[PCTX_EVAL\]|<pctx_eval\b)/iu;

const AGENT_MAIL_HEADER_PATTERN =
  /^──── From: [^\r\n]+ \((?:worker_done|handoff|status|escalation|question|reply|task_update|check_in)\) ────(?:\r?\n|$)/iu;

const GENERIC_AGENT_MAIL_BLOCK_PATTERN =
  /^──── From: [^\r\n]+ ────\r?\nSubject:[\s\S]*(?:\[Agent mail\.|\[Payload:\s*\{|\[Reply:\s*orca orchestration reply\b|\[To give this worker more work:\s*orca orchestration\b)/iu;

const AUTOMATED_TURN_TEMPLATE_PATTERN =
  /^(?:Do not call any tools and do not continue the task\. Write the message the user is most likely to send you next\b|This is an app-generated request for a suggested next user message\. The user did not write this message\.|Generate a short git branch name that summarizes the coding task described below\.|Look around: find what is waiting on your owner and suggest up to \d+ next steps\b|Continue where you left off\. Retry with the same models you were using, including for subagents\.?$|Message Type:\s*(?:MESSAGE|FINAL_ANSWER)\s+Task name:|BEGIN MEMORY\.md\b|MEMORY\.md unchanged\s*$|NO_REPLY$|\[Agent mail\.|\[Orca\] (?:Worker|Task) [\w-]+ (?:completed|failed)\b|orca orchestration (?:send|task-update|ask|reply|check|worker-start) --from orca_session_id:|\[To give this worker more work: orca orchestration\b)/iu;

export function isTruthyEnv(rawValue: string | undefined): boolean {
  if (!rawValue) return false;
  return TRUTHY_ENV_PATTERN.test(rawValue.trim());
}

export function isEvalMode(env: NodeJS.ProcessEnv = process.env): boolean {
  const mode = env["PCTX_ENV"]?.trim().toLowerCase();
  return mode === "eval" || isTruthyEnv(env["PCTX_EVAL"]);
}

export function isCaptureDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const explicitDisable = env["PCTX_DISABLE_CAPTURE"]?.trim();
  if (explicitDisable && FALSY_ENV_PATTERN.test(explicitDisable)) {
    return isTruthyEnv(env["PCTX_ISOLATED"]);
  }
  return isTruthyEnv(explicitDisable) || isTruthyEnv(env["PCTX_ISOLATED"]) || isEvalMode(env);
}

export function isAutomatedSessionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  if (isCaptureDisabledByEnv(env)) return true;
  if (
    env["ORCA_TASK_ID"]?.trim() ||
    env["ORCA_DISPATCH_ID"]?.trim() ||
    env["ORCA_WORKER_ID"]?.trim()
  ) {
    return true;
  }
  if (
    isTruthyEnv(env["ORCA_WORKER"]) ||
    isTruthyEnv(env["PCTX_BATCH"]) ||
    isTruthyEnv(env["PCTX_AUTOMATION_SESSION"])
  ) {
    return true;
  }
  const terminalHandle = env["ORCA_TERMINAL_HANDLE"]?.trim() ?? "";
  if (terminalHandle && WORKER_TERMINAL_HANDLE_PATTERN.test(terminalHandle)) {
    return true;
  }
  return false;
}

export function isAutomatedHookPayload(input: Record<string, unknown>): boolean {
  if (
    input["automation"] ||
    input["isBot"] ||
    input["is_bot"] ||
    input["isWorker"] ||
    input["is_worker"] ||
    input["orca_task_id"] ||
    input["orcaTaskId"] ||
    input["orca_dispatch_id"] ||
    input["orcaDispatchId"] ||
    input["task_id"] ||
    input["taskId"] ||
    input["dispatch_id"] ||
    input["dispatchId"]
  ) {
    return true;
  }
  if (
    input["session_kind"] === "worker" ||
    input["sessionKind"] === "worker" ||
    input["role"] === "worker"
  ) {
    return true;
  }
  const runMode = typeof input["mode"] === "string" ? input["mode"].trim().toLowerCase() : "";
  if (runMode === "eval" || runMode === "batch" || runMode === "noninteractive") {
    return true;
  }
  return false;
}

/**
 * Resolves a path through existing ancestor symlinks (for example `/tmp/new-dir` -> `/private/tmp/new-dir` on macOS)
 * even when leaf directories do not exist yet.
 */
export function canonicalizePath(targetPath: string): string {
  const resolved = resolve(targetPath);
  try {
    return realpathSync(resolved);
  } catch {
    const trailingSegments: string[] = [];
    let cursor = resolved;
    while (true) {
      const parent = dirname(cursor);
      if (parent === cursor) {
        return resolve(cursor, ...trailingSegments.reverse());
      }
      const leaf = cursor.slice(parent === sep ? 1 : parent.length + 1);
      trailingSegments.push(leaf);
      cursor = parent;
      try {
        const realParent = realpathSync(cursor);
        return resolve(realParent, ...trailingSegments.reverse());
      } catch {
        // continue walking upward until an existing ancestor is reached
      }
    }
  }
}

export function isPathEqualOrInside(candidatePath: string, rootPath: string): boolean {
  const normalizedCandidate = canonicalizePath(candidatePath);
  const normalizedRoot = canonicalizePath(rootPath);
  if (normalizedRoot === sep) return true;
  return (
    normalizedCandidate === normalizedRoot ||
    normalizedCandidate.startsWith(`${normalizedRoot}${sep}`)
  );
}

function getRealOsUserHome(): string | undefined {
  try {
    const home = userInfo().homedir?.trim();
    return home ? resolve(home) : undefined;
  } catch {
    return undefined;
  }
}

export interface ProductionHomeLookupOptions {
  env?: NodeJS.ProcessEnv;
  extraHomes?: string[];
  includeOsUserHome?: boolean;
}

/**
 * Returns canonical default production pctx home directories (`~/.bailian-context` and `~/.pctx`).
 */
export function getDefaultProductionHomes(options: ProductionHomeLookupOptions = {}): string[] {
  const env = options.env ?? process.env;
  const userHomes = new Set<string>();
  const envHome = env["HOME"]?.trim() || env["USERPROFILE"]?.trim() || homedir();
  if (envHome) userHomes.add(resolve(envHome));
  if (options.includeOsUserHome !== false) {
    const osHome = getRealOsUserHome();
    if (osHome) userHomes.add(osHome);
  }

  const results = new Set<string>();
  for (const baseHome of userHomes) {
    results.add(canonicalizePath(join(baseHome, ".bailian-context")));
    results.add(canonicalizePath(join(baseHome, ".pctx")));
  }
  const explicitProd = env["PCTX_PRODUCTION_HOME"]?.trim();
  if (explicitProd) {
    results.add(canonicalizePath(explicitProd));
  }
  for (const extra of options.extraHomes ?? []) {
    if (extra?.trim()) {
      results.add(canonicalizePath(extra.trim()));
    }
  }
  return [...results];
}

export function isDefaultProductionHome(
  candidateHome: string,
  options: ProductionHomeLookupOptions = {},
): boolean {
  if (!candidateHome?.trim()) return false;
  const canonicalCandidate = canonicalizePath(candidateHome.trim());
  for (const prodHome of getDefaultProductionHomes(options)) {
    if (canonicalCandidate === prodHome || canonicalCandidate.startsWith(`${prodHome}${sep}`)) {
      return true;
    }
  }
  return false;
}

export function hasExplicitNonDefaultPctxHome(env: NodeJS.ProcessEnv = process.env): boolean {
  const rawHome = env["PCTX_HOME"]?.trim();
  if (!rawHome) return false;
  return !isDefaultProductionHome(rawHome, { env });
}

/**
 * Enforces that when a non-default `PCTX_HOME` (or `PCTX_ISOLATED=1`) is active in the environment,
 * no code path may read or write the default production `~/.bailian-context` or `~/.pctx` directory.
 */
export function assertNonDefaultHomeIsolation(
  targetHome: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const enforceIsolation = hasExplicitNonDefaultPctxHome(env) || isTruthyEnv(env["PCTX_ISOLATED"]);
  if (!enforceIsolation) return;
  if (isDefaultProductionHome(targetHome, { env })) {
    throw new ContextError(
      "SCOPE_DENIED",
      `Isolated PCTX_HOME active: refusing to access default production home "${targetHome}" / 隔离环境已开启，严禁读写默认生产目录`,
      403,
    );
  }
}

export function shouldSkipHookForHome(
  targetHome: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (isCaptureDisabledByEnv(env) || isAutomatedSessionEnv(env)) return true;
  if (!targetHome?.trim()) return false;
  if (
    (hasExplicitNonDefaultPctxHome(env) || isTruthyEnv(env["PCTX_ISOLATED"])) &&
    isDefaultProductionHome(targetHome, { env })
  ) {
    return true;
  }
  return false;
}

export interface ExtractedCloudResourceIds {
  memory: Array<{ field: string; id: string }>;
  knowledge: Array<{ field: string; id: string }>;
}

export function extractCloudResourceIds(
  bailianConfig: Partial<PctxConfig["bailian"]> | undefined,
): ExtractedCloudResourceIds {
  const memory: Array<{ field: string; id: string }> = [];
  const knowledge: Array<{ field: string; id: string }> = [];
  if (!bailianConfig) return { memory, knowledge };

  const mem = bailianConfig.memory;
  if (mem) {
    if (mem.libraryId?.trim()) memory.push({ field: "memory.libraryId", id: mem.libraryId.trim() });
    if (mem.obsProjectId?.trim()) {
      memory.push({ field: "memory.obsProjectId", id: mem.obsProjectId.trim() });
    }
    if (mem.skillProjectId?.trim()) {
      memory.push({ field: "memory.skillProjectId", id: mem.skillProjectId.trim() });
    }
    const bindings = mem.rules?.bindings;
    if (bindings && typeof bindings === "object") {
      for (const [bindingKey, bindingVal] of Object.entries(bindings)) {
        if (bindingVal?.id?.trim()) {
          memory.push({
            field: `memory.rules.bindings.${bindingKey}.id`,
            id: bindingVal.id.trim(),
          });
        }
      }
    }
  }

  const kb = bailianConfig.knowledge;
  if (kb) {
    if (kb.indexId?.trim()) knowledge.push({ field: "knowledge.indexId", id: kb.indexId.trim() });
    if (kb.agentId?.trim()) knowledge.push({ field: "knowledge.agentId", id: kb.agentId.trim() });
    if (kb.categoryId?.trim()) {
      knowledge.push({ field: "knowledge.categoryId", id: kb.categoryId.trim() });
    }
  }

  return { memory, knowledge };
}

function readProductionCloudIdMap(
  targetHome: string,
  options: ProductionHomeLookupOptions = {},
): Map<string, string> {
  const canonicalTarget = canonicalizePath(targetHome);
  const prodIds = new Map<string, string>();
  for (const prodHome of getDefaultProductionHomes(options)) {
    if (prodHome === canonicalTarget) continue;
    const configPath = join(prodHome, "config.json");
    if (!existsSync(configPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(configPath, "utf-8")) as {
        bailian?: Partial<PctxConfig["bailian"]>;
      };
      const extracted = extractCloudResourceIds(parsed?.bailian);
      for (const entry of [...extracted.memory, ...extracted.knowledge]) {
        if (!prodIds.has(entry.id)) {
          prodIds.set(entry.id, entry.field);
        }
      }
    } catch {
      // Ignore unreadable or malformed production config during read-only ID comparison
    }
  }
  return prodIds;
}

export interface EvalIsolationCheckOptions {
  forceEval?: boolean;
  targetHome: string;
  config?: { bailian?: Partial<PctxConfig["bailian"]> };
  env?: NodeJS.ProcessEnv;
  productionHomes?: string[];
}

/**
 * Hard guardrail for evaluation / replay runs:
 * 1. Rejects execution if `targetHome` points to any default production home (`~/.bailian-context` or `~/.pctx`).
 * 2. Rejects execution if any configured cloud Knowledge Base ID or Memory Library/Rule ID matches the real
 *    user's production `~/.bailian-context/config.json` or `~/.pctx/config.json`.
 */
export function assertEvalIsolation(options: EvalIsolationCheckOptions): void {
  const env = options.env ?? process.env;
  if (!options.forceEval && !isEvalMode(env)) return;

  const targetHome = options.targetHome?.trim();
  if (
    !targetHome ||
    isDefaultProductionHome(targetHome, { env, extraHomes: options.productionHomes })
  ) {
    throw new ContextError(
      "SCOPE_DENIED",
      `Eval isolation guardrail triggered: target PCTX_HOME "${targetHome || "(default)"}" points to production home / 评测防连生产门禁触发：禁止在评测模式下连接真实生产目录`,
      403,
    );
  }

  if (options.config?.bailian) {
    const prodIdMap = readProductionCloudIdMap(targetHome, {
      env,
      extraHomes: options.productionHomes,
    });
    if (prodIdMap.size > 0) {
      const candidateIds = extractCloudResourceIds(options.config.bailian);
      for (const candidate of [...candidateIds.memory, ...candidateIds.knowledge]) {
        const matchedProdField = prodIdMap.get(candidate.id);
        if (matchedProdField) {
          throw new ContextError(
            "SCOPE_DENIED",
            `Eval isolation guardrail triggered: configured ${candidate.field} (${candidate.id}) matches production ${matchedProdField} / 评测防连生产门禁触发：评测云端知识库或记忆库 ID 与生产配置相同，拒绝连接`,
            403,
          );
        }
      }
    }
  }
}

/**
 * Builds an environment object for evaluation child processes, injecting `PCTX_DISABLE_CAPTURE=1` by default.
 */
export function buildEvalChildEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  overrides: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    PCTX_ENV: overrides["PCTX_ENV"] ?? baseEnv["PCTX_ENV"] ?? "eval",
    ...overrides,
    PCTX_DISABLE_CAPTURE: overrides["PCTX_DISABLE_CAPTURE"] ?? "1",
  };
}

function expandHomePrefix(rawPattern: string, currentHome: string): string {
  const trimmed = rawPattern.trim();
  if (trimmed === "~") return currentHome;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(currentHome, trimmed.slice(2));
  }
  return trimmed;
}

function matchesCustomExcludePattern(
  candidatePath: string,
  canonicalCandidate: string,
  rawPattern: string,
  currentHome: string,
): boolean {
  const expanded = expandHomePrefix(rawPattern, currentHome);
  if (!expanded) return false;

  const strippedGlob = expanded.replace(/[\\/]+\*\*?$/u, "");
  if (!strippedGlob.includes("*")) {
    const resolvedBase = resolve(strippedGlob);
    const canonicalBase = canonicalizePath(resolvedBase);
    return (
      candidatePath === resolvedBase ||
      candidatePath.startsWith(`${resolvedBase}${sep}`) ||
      canonicalCandidate === canonicalBase ||
      canonicalCandidate.startsWith(`${canonicalBase}${sep}`)
    );
  }

  const escapedRegex = expanded
    .replace(/\\/gu, "/")
    .replace(/[.+?^${}()|[\]\\]/gu, "\\$&")
    .replace(/\*\*/gu, ".*")
    .replace(/\*/gu, "[^/]*");
  const matcher = new RegExp(`^${escapedRegex}(?:/.*)?$`, "u");
  return (
    matcher.test(candidatePath.replace(/\\/gu, "/")) ||
    matcher.test(canonicalCandidate.replace(/\\/gu, "/"))
  );
}

function collectSystemTempRoots(): string[] {
  const candidates = [
    "/tmp",
    "/private/tmp",
    "/var/tmp",
    "/private/var/tmp",
    "/var/folders",
    "/private/var/folders",
    tmpdir(),
  ];
  const roots = new Set<string>();
  for (const item of candidates) {
    if (!item?.trim()) continue;
    roots.add(resolve(item));
    roots.add(canonicalizePath(item));
  }
  return [...roots];
}

export interface ExcludePathCheckOptions {
  storeHome?: string;
  userHome?: string;
}

/**
 * Determines whether a session `cwd` or workspace path should be excluded from automatic capture:
 * - Skips when `cfg.capture.enabled === false`
 * - Skips paths matching `cfg.capture.excludePaths`
 * - Skips Orca `chat-scratch` and `pctx-eval` scratch directories
 * - Skips system temporary directories (`/tmp/**`, `/private/tmp/**`, `os.tmpdir()/**`, etc.)
 *   while allowing self-contained isolated test sandboxes whose own `storeHome` lives inside that temp sandbox.
 */
export function isExcludedCapturePath(
  candidatePath: string,
  cfg?: Pick<PctxConfig, "capture">,
  options: ExcludePathCheckOptions = {},
): boolean {
  if (cfg?.capture?.enabled === false) return true;
  if (!candidatePath?.trim() || !isAbsolute(candidatePath)) return true;

  const resolvedCandidate = resolve(candidatePath);
  const canonicalCandidate = canonicalizePath(resolvedCandidate);
  const currentHome = options.userHome ?? homedir();

  for (const rawPattern of cfg?.capture?.excludePaths ?? []) {
    if (
      matchesCustomExcludePattern(resolvedCandidate, canonicalCandidate, rawPattern, currentHome)
    ) {
      return true;
    }
  }

  const slashNormalized = canonicalCandidate.replace(/\\/gu, "/");
  if (
    /\/Library\/Application Support\/orca\/chat-scratch(?:\/|$)/iu.test(slashNormalized) ||
    /\/(?:\.pctx-eval|pctx-eval)(?:\/|$)/iu.test(slashNormalized)
  ) {
    return true;
  }

  const tempRoots = collectSystemTempRoots();
  const matchedCandidateTempRoots = tempRoots.filter(
    (root) =>
      canonicalCandidate === root ||
      canonicalCandidate.startsWith(`${root}${sep}`) ||
      resolvedCandidate === root ||
      resolvedCandidate.startsWith(`${root}${sep}`),
  );
  if (matchedCandidateTempRoots.length === 0) {
    return false;
  }

  // Candidate path IS inside a temporary directory.
  // If storeHome is not provided or storeHome itself is NOT inside a temporary directory (standard production),
  // strictly exclude all temporary paths!
  if (!options.storeHome?.trim()) {
    return true;
  }
  const canonicalStoreHome = canonicalizePath(options.storeHome);
  const activeTempRoot = canonicalizePath(tmpdir());
  const storeMatchingRoots = tempRoots
    .filter((root) => canonicalStoreHome === root || canonicalStoreHome.startsWith(`${root}${sep}`))
    .sort((left, right) => right.length - left.length);

  if (storeMatchingRoots.length === 0) {
    return true;
  }

  // Prefer the deepest temp root containing storeHome (e.g. TMPDIR=/private/tmp/oacp-... over /private/tmp).
  const deepestStoreTempRoot =
    canonicalStoreHome === activeTempRoot ||
    canonicalStoreHome.startsWith(`${activeTempRoot}${sep}`)
      ? activeTempRoot
      : storeMatchingRoots[0]!;

  // If candidate is outside the deepest temp root containing storeHome (e.g. /tmp/eval-123 vs TMPDIR), exclude it!
  if (
    canonicalCandidate !== deepestStoreTempRoot &&
    !canonicalCandidate.startsWith(`${deepestStoreTempRoot}${sep}`)
  ) {
    return true;
  }

  const storeParent = dirname(canonicalStoreHome);
  if (storeParent !== deepestStoreTempRoot) {
    // Isolated sandbox layout `<tempRoot>/<sandboxRoot>/.bailian-context` (or `<sandboxRoot>/pctx-home`):
    // allow workspaces inside `<sandboxRoot>` (except `<sandboxRoot>/tmp/**`), and exclude sibling `/tmp/...` paths!
    if (
      canonicalCandidate !== storeParent &&
      !canonicalCandidate.startsWith(`${storeParent}${sep}`)
    ) {
      return true;
    }
    const nestedTmp = join(storeParent, "tmp");
    if (canonicalCandidate === nestedTmp || canonicalCandidate.startsWith(`${nestedTmp}${sep}`)) {
      return true;
    }
    return false;
  }

  // Flat legacy unit-test layout where storeHome is a direct child of deepestStoreTempRoot:
  // still exclude explicit `tmp` subdirectories inside storeHome.
  const nestedStoreTmp = join(canonicalStoreHome, "tmp");
  if (
    canonicalCandidate === nestedStoreTmp ||
    canonicalCandidate.startsWith(`${nestedStoreTmp}${sep}`)
  ) {
    return true;
  }
  return false;
}

/**
 * Strips leading host wrappers (`<USER_REQUEST>`, XML hook/system tags, hook banners,
 * leading `[Orca: ...]` / `[Your SOUL.md ...]` / `[The skills from your linked projects ...]` blocks)
 * so structural machine-session headers can be inspected reliably.
 */
export function unwrapPromptForAutomationCheck(rawInput: string): string {
  let current = rawInput.trim();
  const userReqMatch = OUTER_USER_REQUEST_WRAPPER_PATTERN.exec(current);
  if (userReqMatch?.[1]) {
    current = userReqMatch[1].trim();
  }

  let changed = true;
  while (changed && current.length > 0) {
    changed = false;
    const bannerMatch = LEADING_HOOK_BANNER_PATTERN.exec(current);
    if (bannerMatch) {
      current = current.slice(bannerMatch[0].length).trimStart();
      changed = true;
      continue;
    }
    const xmlMatch = LEADING_XML_WRAPPER_PATTERN.exec(current);
    if (xmlMatch) {
      current = current.slice(xmlMatch[0].length).trimStart();
      changed = true;
      continue;
    }
    if (
      /^\[(?:Orca(?::| rules update:)|Your (?:SOUL|MEMORY)\.md\b|The skills from your linked projects\b)/iu.test(
        current,
      )
    ) {
      const bracketEnd = findBalancedBracketEnd(current);
      if (bracketEnd > 0) {
        const consumedHeader = current.slice(0, bracketEnd);
        current = current.slice(bracketEnd).trimStart();
        if (/^\[The skills from your linked projects\b/iu.test(consumedHeader)) {
          current = stripLinkedProjectsSkillSection(current);
        }
        changed = true;
      }
    }
  }
  return current.trim();
}

function findBalancedBracketEnd(text: string): number {
  let depth = 0;
  let inTripleAngle = false;
  let index = 0;
  while (index < text.length) {
    const atLineStart = index === 0 || text[index - 1] === "\n";
    if (atLineStart) {
      let lineCursor = index;
      while (lineCursor < text.length && (text[lineCursor] === " " || text[lineCursor] === "\t")) {
        lineCursor++;
      }
      if (!inTripleAngle && text.startsWith("<<<", lineCursor)) {
        const afterFence = lineCursor + 3;
        if (afterFence >= text.length || text[afterFence] === "\n" || text[afterFence] === "\r") {
          inTripleAngle = true;
          index = afterFence;
          continue;
        }
      }
      if (inTripleAngle && text.startsWith(">>>", lineCursor)) {
        inTripleAngle = false;
        index = lineCursor + 3;
        continue;
      }
    }
    if (!inTripleAngle) {
      if (text[index] === "[") depth++;
      else if (text[index] === "]") {
        depth--;
        if (depth === 0) return index + 1;
      }
    }
    index++;
  }
  return -1;
}

export function stripLinkedProjectsSkillSection(remaining: string): string {
  const trimmed = remaining.trimStart();
  if (!trimmed.startsWith("## Skills from linked projects")) {
    return remaining;
  }
  const lines = trimmed.split(/\r?\n/u);
  let lineIdx = 1;
  while (lineIdx < lines.length) {
    const line = lines[lineIdx]!;
    const trimmedLine = line.trim();
    if (!trimmedLine) {
      lineIdx++;
      continue;
    }
    if (
      /^Skills from\b/u.test(trimmedLine) ||
      trimmedLine.startsWith("These are not loaded as your skills.") ||
      /^-\s+\S.*:\s*$/u.test(trimmedLine) ||
      /^\s{2,}-\s+[\w.-]+:/u.test(line)
    ) {
      lineIdx++;
      continue;
    }
    break;
  }
  return lines.slice(lineIdx).join("\n").trimStart();
}

/**
 * Identifies machine-dispatched whole sessions (Orca background Worker sessions and
 * single-purpose non-interactive helper / evaluation sessions) from their task input.
 */
export function isWorkerSessionDispatchText(rawText: unknown): boolean {
  if (typeof rawText !== "string" || !rawText.trim()) return false;
  const unwrapped = unwrapPromptForAutomationCheck(rawText);
  if (!unwrapped) return false;
  return (
    ORCA_WORKER_PREAMBLE_PATTERN.test(unwrapped) ||
    ORCA_TASK_HEADER_PATTERN.test(unwrapped) ||
    NONINTERACTIVE_HELPER_SESSION_PATTERN.test(unwrapped)
  );
}

/**
 * Identifies Agent-to-Agent orchestration mail envelopes (`worker_done`, `handoff`, `status`,
 * `escalation`, `question`, etc.) positioned at the start of a message after host wrappers.
 */
export function isAgentMailEnvelopeText(rawText: unknown): boolean {
  if (typeof rawText !== "string" || !rawText.trim()) return false;
  const unwrapped = unwrapPromptForAutomationCheck(rawText);
  if (!unwrapped) return false;
  return (
    AGENT_MAIL_HEADER_PATTERN.test(unwrapped) || GENERIC_AGENT_MAIL_BLOCK_PATTERN.test(unwrapped)
  );
}

/**
 * Identifies per-turn automated / machine-injected messages (worker dispatches, agent mail
 * envelopes, patrol pings, resume retries, or host-only wrapper blocks with no human text).
 */
export function isAutomatedTurnText(rawText: unknown): boolean {
  if (typeof rawText !== "string") return false;
  const trimmed = rawText.trim();
  if (!trimmed) return false;
  if (isWorkerSessionDispatchText(trimmed) || isAgentMailEnvelopeText(trimmed)) {
    return true;
  }
  const unwrapped = unwrapPromptForAutomationCheck(trimmed);
  if (!unwrapped) {
    // Only host wrappers/XML tags were present with zero human text remaining
    return true;
  }
  return AUTOMATED_TURN_TEMPLATE_PATTERN.test(unwrapped);
}
