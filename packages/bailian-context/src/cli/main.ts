import { randomBytes } from "node:crypto";
import { usageForHome } from "../v3/runtime.ts";
import { pctxEntry } from "../v3/meter.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applySetupPatch,
  inspectSetupStatus,
  runCloudInit,
  type CloudInitType,
  type SetupPatch,
} from "../adapters/bailian/index.ts";
import {
  computeHomeHash,
  probeDaemonHealth,
  readPidFile,
  removePidFile,
  runMcpStdio,
  startBackgroundDaemon,
  startDaemonServer,
  stopDaemonGracefully,
  writePidFile,
} from "../daemon/index.ts";
import type {
  CurateResponse,
  DreamCatchUpResult,
  DreamRunResult,
  ExpandResultItem,
  ForgetResult,
  ProfileResponse,
  QueryResponse,
} from "../engine/index.ts";
import { createRuntimeBundle, type RuntimeBundle } from "../runtime-bundle.ts";
import {
  ContextError,
  formatBytesHuman,
  formatDateYmd,
  formatLogLineHuman,
  getPctxPaths,
  isLogLevelAtLeast,
  LogLevelSchema,
  LogRecordSchema,
  type LogLevel,
  type LogRecord,
  type PctxInbox,
  type PctxLogger,
  type QueryMode,
  type Scope,
} from "../shared/index.ts";
import { initPctxHome, type TraverseNode } from "../store/index.ts";
import { renderLocalWebUi } from "../web-ui/index.ts";
import {
  articleLearningPolicy,
  installConnector,
  type SupportedConnectorAgent,
} from "./connectors.ts";
import pkg from "../../package.json" with { type: "json" };

export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};
  const multiFlags = new Set(["f", "file", "tag"]);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const key = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (eq >= 0) {
        const val = token.slice(eq + 1);
        appendFlag(flags, key, val, multiFlags.has(key));
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          appendFlag(flags, key, next, multiFlags.has(key));
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (token.startsWith("-") && token.length === 2) {
      const key = token.slice(1);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        appendFlag(flags, key, next, multiFlags.has(key));
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function appendFlag(
  flags: Record<string, string | boolean | string[]>,
  key: string,
  val: string,
  isMulti: boolean,
): void {
  if (!isMulti) {
    flags[key] = val;
    return;
  }
  const prev = flags[key];
  if (Array.isArray(prev)) prev.push(val);
  else if (typeof prev === "string") flags[key] = [prev, val];
  else flags[key] = [val];
}

function strFlag(flags: ParsedArgs["flags"], key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function boolFlag(flags: ParsedArgs["flags"], key: string): boolean {
  return flags[key] === true;
}

function optBoolFlag(
  flags: ParsedArgs["flags"],
  keys: string[],
  negKeys: string[] = [],
): boolean | undefined {
  for (const nk of negKeys) {
    if (flags[nk] === true) return false;
  }
  for (const k of keys) {
    const v = flags[k];
    if (v === undefined) continue;
    if (v === true) return true;
    if (typeof v === "string") {
      if (/^(true|1|yes|on)$/i.test(v)) return true;
      if (/^(false|0|no|off)$/i.test(v)) return false;
      throw new ContextError(
        "INVALID_INPUT",
        `Invalid boolean value "${v}" for --${k}. Expected true or false.`,
        400,
      );
    }
  }
  return undefined;
}

function listFlag(flags: ParsedArgs["flags"], ...keys: string[]): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const v = flags[k];
    if (Array.isArray(v)) out.push(...v);
    else if (typeof v === "string") out.push(v);
  }
  return out;
}

function writeOut(data: unknown, asJson: boolean, humanText: string): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  } else {
    process.stdout.write(`${humanText.trimEnd()}\n`);
  }
}

function isCompiledStandaloneBinary(): boolean {
  return (
    process.env["BAILIAN_COMPILED"] === "1" ||
    import.meta.url.includes("/$bunfs/") ||
    import.meta.url.includes("\\$bunfs\\")
  );
}

function buildSelfSpawnCommand(cliArgs: string[]): { cmd: string; args: string[] } {
  if (isCompiledStandaloneBinary()) {
    return {
      cmd: process.execPath,
      args: [...cliArgs],
    };
  }
  const selfScript = fileURLToPath(import.meta.url);
  if (selfScript.endsWith(".ts")) {
    const tsxLoader = import.meta.resolve("tsx");
    return {
      cmd: process.execPath,
      args: ["--import", tsxLoader, selfScript, ...cliArgs],
    };
  }
  return {
    cmd: process.execPath,
    args: [selfScript, ...cliArgs],
  };
}

interface DaemonClient {
  url: string;
  token?: string;
  request<T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>): Promise<T>;
}

async function resolveMatchingDaemon(
  home: string,
  defaultHost: string,
  defaultPort: number,
  timeoutMs = 300,
): Promise<{ client?: DaemonClient; health?: Awaited<ReturnType<typeof probeDaemonHealth>> }> {
  const pidInfo = readPidFile(home);
  const host = pidInfo?.host ?? defaultHost;
  const port = pidInfo?.port ?? defaultPort;
  const url = `http://${host}:${port}`;
  const health = await probeDaemonHealth(url, timeoutMs);
  const expectedHash = computeHomeHash(home);

  if (!health || (health.homeHash && health.homeHash !== expectedHash)) {
    return {};
  }

  const token = pidInfo?.token;
  const client: DaemonClient = {
    url,
    token,
    async request<T>(
      method: "GET" | "POST",
      path: string,
      body?: Record<string, unknown>,
    ): Promise<T> {
      const headers: Record<string, string> = {};
      if (token) headers["x-pctx-token"] = token;
      if (body !== undefined) headers["Content-Type"] = "application/json";

      const resp =
        method === "GET"
          ? await fetch(`${url}${path}`, { method: "GET", headers })
          : await fetch(`${url}${path}`, {
              method: "POST",
              headers,
              body: body !== undefined ? JSON.stringify(body) : undefined,
            });

      const payload = (await resp.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string; details?: unknown };
      };
      if (!resp.ok) {
        throw new ContextError(
          "INVALID_INPUT",
          payload.error?.message ?? `Daemon HTTP ${resp.status} on ${method} ${path}`,
          resp.status,
          payload.error?.details,
        );
      }
      return payload as T;
    },
  };

  return { client, health };
}

export interface CliRuntimeHooks {
  createBundle?: (home?: string) => RuntimeBundle;
  handleExtendedCommand?: (
    command: string,
    args: ParsedArgs,
    ctx: { home?: string; asJson: boolean; bundle: RuntimeBundle },
  ) => Promise<number | undefined>;
}

const HELP_TEXT = `pctx v${pkg.version} — Bailian Personal Agent Context CLI (packages/bailian-context)

Usage:
  pctx init [--home <dir>] [--force] [--json]
  pctx setup [--show] [--import-bl] [--api-key <k>] [--workspace-id <ws>] [--base-url <url>]
             [--user-id <id>] [--library-id <id>] [--obs-project-id <id>] [--skill-project-id <id>]
             [--category-id <id>] [--index-id <id>] [--agent-id <id>]
             [--summary-model <m>] [--dream-model <m>] [--enable-cloud|--disable-cloud]
             [--sync-private <true|false>] [--include-private <true|false>] [--json]
  pctx cloud init [--type <all|memory|knowledge>] [--prefix <name>] [--dry-run] [--json]
  pctx serve [--foreground|-F] [--home <dir>] [--port <n>] [--host <ip>] [--json]
  pctx stop [--force] [--home <dir>] [--json]
  pctx restart [--home <dir>] [--port <n>] [--host <ip>] [--json]
  pctx status [--home <dir>] [--quiet] [--json]
  pctx logs [-f|--follow] [-n|--limit <n>] [--level <debug|info|warn|error>] [--module <name>] [--date <YYYY-MM-DD>] [--daemon-log] [--stats] [--json]
  pctx logs clean [--keep-days <n>] [--all] [--dry-run] [--json]
  pctx clean [--keep-days <n>] [--all] [--dry-run] [--json]
  pctx profile [--scope <default|private>] [--host <profile>] [--local] [--json]
  pctx query <text> [--mode <memories|chunks|hybrid>] [--scope <default|private>] [--top-k <n>] [--as-of <iso>] [--local] [--json]
  pctx expand <id...> [--scope <default|private>] [--local] [--json]
  pctx traverse <path_or_id> [--depth <n>] [--local] [--json]
  pctx skill use <id> [--local] [--json]
  pctx curate <text> [--title <t>] [--kind <daily|personal|procedure|wiki|skill>] [--scope <default|private>] [-f <file>] [--detach] [--local] [--json]
  pctx dream [--dry-run] [--if-due] [--local] [--json]
  pctx usage summary|list|show [id] [--kind all|model|knowledge|memory] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--tz Asia/Shanghai] [--model name] [--purpose split|route|synthesis] [--limit n] [--snapshot id] [--cursor id] [--json]
    [--view operation|command|attempt|decision] [--operation name] [--source name] [--command pctx.kb.sync]
    Only calls initiated by pctx / 仅统计 pctx 发起的调用。独立 bl、kscli、外部 SDK 和宿主推理不计入。
  pctx inbox <list|approve|reject> [id] [--local] [--json]
  pctx kb sync <filePath> [--scope <default|private>] [--category <id>] [--index-id <id>] [--dry-run] [--local] [--json]
  pctx forget <query> [--scope <default|private>] [--apply] [--local] [--json]
  pctx plugin <list|enable|disable|add|remove|doctor> [args...] [--json]
  pctx plugin mode dingtalk-dws <live|poll> [--json]
  pctx reindex [--local] [--json]
  pctx mcp-stdio [--home <dir>]
  pctx hook <agy-session-start|agy-stop|codex-session-start|claude-session-start|stop> [--host <profile>] [--home <dir>]
  pctx connectors install <claude|cursor|codex|agy|desktop> [--global|-g] [--dir <path>] [--type <skill|mcp|all>] [--json]

Global options:
  --debug      Stream live structured diagnostic logs to stderr for the current command
`;

async function followStructuredLogs(options: {
  logger: PctxLogger;
  minLevel?: LogLevel;
  moduleFilter?: string;
  asJson: boolean;
  useColor: boolean;
  signal?: AbortSignal;
}): Promise<void> {
  let currentDay = formatDateYmd();
  let currentFile = options.logger.getLogFilePath(currentDay);
  let byteOffset = existsSync(currentFile) ? statSync(currentFile).size : 0;
  let remainder = "";

  const emitLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    try {
      const rec = LogRecordSchema.parse(JSON.parse(trimmed));
      if (options.minLevel && !isLogLevelAtLeast(rec.level, options.minLevel)) return;
      if (options.moduleFilter && rec.module.toLowerCase() !== options.moduleFilter) return;
      if (options.asJson) {
        process.stdout.write(`${JSON.stringify(rec)}\n`);
      } else {
        process.stdout.write(`${formatLogLineHuman(rec, options.useColor)}\n`);
      }
    } catch {
      // skip partial / malformed JSON line
    }
  };

  await new Promise<void>((resolveFollow) => {
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolveFollow();
    };

    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    options.signal?.addEventListener("abort", stop, { once: true });

    const poll = () => {
      const today = formatDateYmd();
      if (today !== currentDay) {
        // Flush any remaining bytes from yesterday's file before rolling over
        if (existsSync(currentFile)) {
          const buf = readFileSync(currentFile);
          if (buf.length > byteOffset) {
            const chunk = remainder + buf.subarray(byteOffset).toString("utf-8");
            const lines = chunk.split(/\r?\n/);
            remainder = "";
            for (const l of lines) emitLine(l);
          }
        }
        currentDay = today;
        currentFile = options.logger.getLogFilePath(currentDay);
        byteOffset = 0;
        remainder = "";
      }

      if (!existsSync(currentFile)) return;
      let buf: Buffer;
      try {
        buf = readFileSync(currentFile);
      } catch {
        return;
      }
      if (buf.length < byteOffset) {
        byteOffset = 0;
        remainder = "";
      }
      if (buf.length === byteOffset) return;

      const chunk = remainder + buf.subarray(byteOffset).toString("utf-8");
      byteOffset = buf.length;
      const lines = chunk.split(/\r?\n/);
      remainder = lines.pop() ?? "";
      for (const l of lines) emitLine(l);
    };

    const timer = setInterval(poll, 350);
  });
}

async function followRawTextFile(filePath: string, signal?: AbortSignal): Promise<void> {
  let byteOffset = existsSync(filePath) ? statSync(filePath).size : 0;
  await new Promise<void>((resolveFollow) => {
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolveFollow();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    signal?.addEventListener("abort", stop, { once: true });

    const timer = setInterval(() => {
      if (!existsSync(filePath)) return;
      try {
        const buf = readFileSync(filePath);
        if (buf.length < byteOffset) byteOffset = 0;
        if (buf.length > byteOffset) {
          process.stdout.write(buf.subarray(byteOffset).toString("utf-8"));
          byteOffset = buf.length;
        }
      } catch {
        // ignore transient read error
      }
    }, 350);
  });
}

function formatBootstrapContextBlock(data: ProfileResponse, connector?: "codex"): string {
  const skillsLine =
    data.catalog.skills.length > 0
      ? data.catalog.skills.map((s) => `${s.id} (${s.name}: ${s.description})`).join("; ")
      : "(none)";
  const interestsLine = data.interests.length > 0 ? data.interests.join(", ") : "(none)";
  return [
    "<pctx_bootstrap>",
    `# Personal Agent Context (scopes: ${data.scopes.join(", ")}, digest=${data.catalog.digestCount}, daily=${data.catalog.dailyCount})`,
    data.profile.trim(),
    data.active.trim(),
    `Recent Interests: ${interestsLine}`,
    `Available Skills: ${skillsLine}`,
    'Tip: Use `pctx query "<topic>" --json` for historical recall and `pctx curate "<summary>" --detach` to persist key learnings.',
    connector ? articleLearningPolicy(connector) : "",
    "</pctx_bootstrap>",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function runCli(argv: string[], hooks: CliRuntimeHooks = {}): Promise<number> {
  return pctxEntry("cli", () => executeCli(argv, hooks));
}
async function executeCli(argv: string[], hooks: CliRuntimeHooks): Promise<number> {
  const parsed = parseArgv(argv);
  const [command, ...restPos] = parsed.positionals;
  const asJson = boolFlag(parsed.flags, "json");
  const debugMode = boolFlag(parsed.flags, "debug");
  const home = strFlag(parsed.flags, "home");
  // When `--debug` is set for a single CLI invocation, execute in-process so live diagnostics stream directly to stderr
  const forceLocal = boolFlag(parsed.flags, "local") || debugMode;
  const blConfigPath = strFlag(parsed.flags, "bl-config");

  if (boolFlag(parsed.flags, "version") || boolFlag(parsed.flags, "v")) {
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }

  if (!command || boolFlag(parsed.flags, "help") || boolFlag(parsed.flags, "h")) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (command === "init") {
    const result = initPctxHome({ home, force: boolFlag(parsed.flags, "force") });
    writeOut(
      result,
      asJson,
      `Initialized bailian-context at ${result.home}\n  created: ${result.created.length}, skipped: ${result.skipped.length}`,
    );
    return 0;
  }

  if (command === "connectors") {
    const [sub, agent] = restPos;
    if (sub !== "install" || !agent) {
      throw new ContextError(
        "INVALID_INPUT",
        "Usage: pctx connectors install <claude|cursor|codex|agy|desktop> [--global|-g] [--dir <path>] [--type <skill|mcp|all>]",
        400,
      );
    }
    const isGlobal = boolFlag(parsed.flags, "global") || boolFlag(parsed.flags, "g");
    const rawDir = strFlag(parsed.flags, "dir");
    const projectDir = rawDir ? resolve(rawDir) : undefined;
    const type = strFlag(parsed.flags, "type") as "skill" | "mcp" | "all" | undefined;
    const daemonUrl = strFlag(parsed.flags, "url");
    const res = installConnector({
      agent: agent as SupportedConnectorAgent,
      projectDir,
      global: isGlobal,
      type,
      daemonUrl,
    });
    writeOut(
      res,
      asJson,
      `Installed ${res.agent} (${res.scope}) connector:\n${res.writtenFiles.map((f) => `  - ${f}`).join("\n")}`,
    );
    return 0;
  }

  if (command === "hook") {
    const [hookEvent] = restPos;
    // Drain piped stdin non-blockingly so host runners (e.g. Antigravity hooks.json) never see EPIPE
    if (typeof process.stdin?.resume === "function" && !process.stdin.isTTY) {
      process.stdin.resume();
    }

    const paths = getPctxPaths(home);
    const initialized = existsSync(paths.config);

    if (hookEvent === "agy-session-start") {
      if (!initialized) {
        process.stdout.write("{}\n");
        return 0;
      }
      try {
        const hookBundle = hooks.createBundle
          ? hooks.createBundle(home)
          : createRuntimeBundle({ home, blConfigPath });
        const hookCfg = hookBundle.engine.getConfig();
        const hostProfile = strFlag(parsed.flags, "host") ?? "desktop";
        const { client } = forceLocal
          ? { client: undefined }
          : await resolveMatchingDaemon(paths.home, hookCfg.daemon.host, hookCfg.daemon.port, 250);
        const profileData = client
          ? await client.request<ProfileResponse>(
              "GET",
              `/v1/profile?host=${encodeURIComponent(hostProfile)}`,
            )
          : await hookBundle.engine.profile({ host: hostProfile });
        const payload = {
          injectSteps: [
            {
              systemMessage: {
                systemMessage: formatBootstrapContextBlock(profileData),
              },
            },
          ],
        };
        process.stdout.write(`${JSON.stringify(payload)}\n`);
      } catch {
        process.stdout.write("{}\n");
      }
      return 0;
    }

    if (hookEvent === "codex-session-start") {
      if (!initialized) return 0;
      try {
        const hookBundle = hooks.createBundle
          ? hooks.createBundle(home)
          : createRuntimeBundle({ home, blConfigPath });
        const hookCfg = hookBundle.engine.getConfig();
        const hostProfile = strFlag(parsed.flags, "host") ?? "codex";
        const { client } = forceLocal
          ? { client: undefined }
          : await resolveMatchingDaemon(paths.home, hookCfg.daemon.host, hookCfg.daemon.port, 250);
        const profileData = client
          ? await client.request<ProfileResponse>(
              "GET",
              `/v1/profile?host=${encodeURIComponent(hostProfile)}`,
            )
          : await hookBundle.engine.profile({ host: hostProfile });
        const payload = {
          hookSpecificOutput: {
            hookEventName: "SessionStart",
            additionalContext: formatBootstrapContextBlock(profileData, "codex"),
          },
        };
        process.stdout.write(`${JSON.stringify(payload)}\n`);
      } catch {
        // fail-open
      }
      return 0;
    }

    if (hookEvent === "claude-session-start") {
      if (!initialized) return 0;
      try {
        const hookBundle = hooks.createBundle
          ? hooks.createBundle(home)
          : createRuntimeBundle({ home, blConfigPath });
        const hookCfg = hookBundle.engine.getConfig();
        const hostProfile = strFlag(parsed.flags, "host") ?? "claude-code";
        const { client } = forceLocal
          ? { client: undefined }
          : await resolveMatchingDaemon(paths.home, hookCfg.daemon.host, hookCfg.daemon.port, 250);
        const profileData = client
          ? await client.request<ProfileResponse>(
              "GET",
              `/v1/profile?host=${encodeURIComponent(hostProfile)}`,
            )
          : await hookBundle.engine.profile({ host: hostProfile });
        process.stdout.write(`${formatBootstrapContextBlock(profileData)}\n`);
      } catch {
        // fail-open so agent startup is never blocked
      }
      return 0;
    }

    if (hookEvent === "agy-stop" || hookEvent === "stop") {
      if (initialized) {
        try {
          const hookBundle = hooks.createBundle
            ? hooks.createBundle(home)
            : createRuntimeBundle({ home, blConfigPath });
          const hookCfg = hookBundle.engine.getConfig();
          const { client } = forceLocal
            ? { client: undefined }
            : await resolveMatchingDaemon(
                paths.home,
                hookCfg.daemon.host,
                hookCfg.daemon.port,
                250,
              );
          if (client) {
            await client.request("POST", "/v1/dream", { ifDue: true });
          } else {
            await hookBundle.dream.maybeCatchUp();
          }
        } catch {
          // fail-open
        }
      }
      if (hookEvent === "agy-stop") {
        process.stdout.write(`${JSON.stringify({ decision: "" })}\n`);
      }
      return 0;
    }

    throw new ContextError(
      "INVALID_INPUT",
      "Usage: pctx hook <agy-session-start|agy-stop|codex-session-start|claude-session-start|stop> [--host <profile>]",
      400,
    );
  }

  const bundle = hooks.createBundle
    ? hooks.createBundle(home)
    : createRuntimeBundle({ home, blConfigPath });
  const { engine, dream, governance, scheduler, pluginHost } = bundle;
  if (debugMode) {
    engine.logger.setDebugStderr(true);
  }
  const cfg = engine.getConfig();
  const homeDir = engine.stateStore.paths.home;

  if (command === "usage") {
    const keys = argv.filter((token) => token.startsWith("--")).map((token) => token.split("=")[0]);
    if (new Set(keys).size !== keys.length || restPos.length > (restPos[0] === "show" ? 2 : 1))
      throw new ContextError(
        "INVALID_INPUT",
        "Duplicate or extra usage argument / 用量查询参数重复或多余",
        400,
      );
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(parsed.flags)) {
      if (["json", "home", "local", "debug", "bl-config"].includes(key)) continue;
      if (typeof value !== "string")
        throw new ContextError("INVALID_INPUT", "Missing usage option / 缺少查询参数值", 400);
      params.append(key, value);
    }
    const result = usageForHome(homeDir, cfg, restPos[0] ?? "summary", params, restPos[1]);
    writeOut(result, asJson, JSON.stringify(result, null, 2));
    return 0;
  }

  if (command === "clean" || (command === "logs" && restPos[0] === "clean")) {
    const keepDaysRaw = strFlag(parsed.flags, "keep-days");
    const keepDays = keepDaysRaw !== undefined ? Number(keepDaysRaw) : 0;
    if (Number.isNaN(keepDays) || keepDays < 0) {
      throw new ContextError("INVALID_INPUT", "--keep-days must be a non-negative integer.", 400);
    }
    const includeTraces = boolFlag(parsed.flags, "all") || boolFlag(parsed.flags, "include-traces");
    const dryRun = boolFlag(parsed.flags, "dry-run");

    const res = engine.cleanLogs({ keepDays, includeTraces, dryRun });
    const touched = [...res.removedFiles, ...res.truncatedFiles.map((f) => `${f} (truncated)`)];
    writeOut(
      res,
      asJson,
      `${dryRun ? "[dry-run] Would clean" : "Cleaned"} ${touched.length} cache log file(s), freeing ${formatBytesHuman(res.freedBytes)} (remaining: ${formatBytesHuman(res.remainingBytes)})` +
        (touched.length > 0 ? `\n${touched.map((t) => `  - ${t}`).join("\n")}` : ""),
    );
    return 0;
  }

  if (command === "logs") {
    if (boolFlag(parsed.flags, "stats")) {
      const stats = engine.getLogStorageStats();
      const lines = [
        `Cache log storage (${stats.cacheDir}):`,
        `  total: ${formatBytesHuman(stats.totalBytes)} (hard cap: ${formatBytesHuman(cfg.daemon.logMaxTotalBytes)}, per-file cap: ${formatBytesHuman(cfg.daemon.logMaxFileBytes)})`,
        `  app logs: ${formatBytesHuman(stats.appLogBytes)}, daemon.log: ${formatBytesHuman(stats.daemonLogBytes)}, traces: ${formatBytesHuman(stats.traceBytes)}`,
        ...stats.files.map((f) => `  - ${f.name} [${f.kind}]: ${formatBytesHuman(f.bytes)}`),
      ];
      writeOut(stats, asJson, lines.join("\n"));
      return 0;
    }

    const follow = boolFlag(parsed.flags, "follow") || boolFlag(parsed.flags, "f");
    const showDaemonLog = boolFlag(parsed.flags, "daemon-log");
    const limitRaw = strFlag(parsed.flags, "limit") ?? strFlag(parsed.flags, "n");
    const limit = limitRaw ? Math.max(1, Number(limitRaw) || 50) : 50;

    if (showDaemonLog) {
      const daemonLogPath = engine.stateStore.paths.daemonLog;
      const rawText = existsSync(daemonLogPath) ? readFileSync(daemonLogPath, "utf-8") : "";
      const tailLines = rawText
        .split(/\r?\n/)
        .filter((l, idx, arr) => !(idx === arr.length - 1 && l === ""))
        .slice(-limit);
      if (asJson) {
        process.stdout.write(
          `${JSON.stringify({ path: daemonLogPath, lines: tailLines }, null, 2)}\n`,
        );
      } else {
        process.stdout.write(
          tailLines.length > 0
            ? `${tailLines.join("\n")}\n`
            : `(daemon.log is empty at ${daemonLogPath})\n`,
        );
      }
      if (follow) {
        await followRawTextFile(daemonLogPath);
      }
      return 0;
    }

    const rawLevel = strFlag(parsed.flags, "level");
    let minLevel: LogLevel | undefined;
    if (rawLevel) {
      const parsedLvl = LogLevelSchema.safeParse(rawLevel.toLowerCase());
      if (!parsedLvl.success) {
        throw new ContextError(
          "INVALID_INPUT",
          `Invalid --level "${rawLevel}". Expected debug | info | warn | error.`,
          400,
        );
      }
      minLevel = parsedLvl.data;
    }
    const moduleFilter = strFlag(parsed.flags, "module")?.trim().toLowerCase() || undefined;
    const date = strFlag(parsed.flags, "date");

    const records: LogRecord[] = engine.logger.readLogs({
      date,
      level: minLevel,
      module: moduleFilter,
      limit,
    });
    const useColor = Boolean(process.stdout.isTTY) && !asJson;

    if (asJson && !follow) {
      process.stdout.write(
        `${JSON.stringify({ logDir: engine.stateStore.paths.cacheDir, logs: records }, null, 2)}\n`,
      );
      return 0;
    }

    if (asJson && follow) {
      for (const rec of records) {
        process.stdout.write(`${JSON.stringify(rec)}\n`);
      }
    } else if (records.length === 0 && !follow) {
      process.stdout.write(
        `No matching logs in ${engine.stateStore.paths.cacheDir} (files: app-YYYY-MM-DD.jsonl).\n`,
      );
      return 0;
    } else {
      for (const rec of records) {
        process.stdout.write(`${formatLogLineHuman(rec, useColor)}\n`);
      }
    }

    if (follow) {
      await followStructuredLogs({
        logger: engine.logger,
        minLevel,
        moduleFilter,
        asJson,
        useColor,
      });
    }
    return 0;
  }

  if (command === "setup") {
    const patch: SetupPatch = {
      importBl: boolFlag(parsed.flags, "import-bl") || undefined,
      apiKey: strFlag(parsed.flags, "api-key"),
      workspaceId: strFlag(parsed.flags, "workspace-id"),
      baseUrl: strFlag(parsed.flags, "base-url"),
      userId: strFlag(parsed.flags, "user-id"),
      libraryId: strFlag(parsed.flags, "library-id"),
      obsProjectId: strFlag(parsed.flags, "obs-project-id"),
      skillProjectId: strFlag(parsed.flags, "skill-project-id"),
      categoryId: strFlag(parsed.flags, "category-id"),
      indexId: strFlag(parsed.flags, "index-id"),
      agentId: strFlag(parsed.flags, "agent-id"),
      summaryModel: strFlag(parsed.flags, "summary-model"),
      dreamModel: strFlag(parsed.flags, "dream-model"),
      enableCloud: boolFlag(parsed.flags, "enable-cloud") || undefined,
      disableCloud: boolFlag(parsed.flags, "disable-cloud") || undefined,
      syncPrivate: optBoolFlag(parsed.flags, ["sync-private"], ["no-sync-private"]),
      includePrivate: optBoolFlag(
        parsed.flags,
        ["include-private", "dream-include-private"],
        ["no-include-private", "no-dream-include-private"],
      ),
    };
    const hasMutation = Object.values(patch).some((v) => v !== undefined);
    const view =
      boolFlag(parsed.flags, "show") || !hasMutation
        ? inspectSetupStatus(engine.stateStore, blConfigPath)
        : applySetupPatch(engine.stateStore, patch, blConfigPath);

    writeOut(
      view,
      asJson,
      `pctx Bailian Setup (${view.enabled ? "cloud enabled" : "local-only"}):\n` +
        `  auth: apiKey=${view.auth.apiKey ?? "(unset)"} (${view.auth.apiKeySource}), workspaceId=${view.auth.workspaceId ?? "(unset)"} (${view.auth.workspaceIdSource})\n` +
        `  privacy: syncPrivate=${view.syncPrivate}, dreamIncludePrivate=${view.dreamIncludePrivate}\n` +
        `  memory: userId=${view.memory.userId ?? "(unset)"}, libraryId=${view.memory.libraryId ?? "(unset)"}, obsProjectId=${view.memory.obsProjectId ?? "(unset)"}, skillProjectId=${view.memory.skillProjectId ?? "(unset)"}\n` +
        `  knowledge: categoryId=${view.knowledge.categoryId ?? "(unset)"}, indexId=${view.knowledge.indexId ?? "(unset)"}, agentId=${view.knowledge.agentId ?? "(unset)"}\n` +
        `  Summary & Dream: local / 摘要与 Dream 本地运行 (SDK models: ${view.llm.summaryModel}, ${view.llm.dreamModel})`,
    );
    return 0;
  }

  if (command === "cloud") {
    const [sub] = restPos;
    if (sub !== "init") {
      throw new ContextError(
        "INVALID_INPUT",
        "Usage: pctx cloud init [--type <all|memory|knowledge>] [--prefix <name>] [--dry-run] [--json]",
        400,
      );
    }
    const rawType = strFlag(parsed.flags, "type") ?? "all";
    if (rawType !== "all" && rawType !== "memory" && rawType !== "knowledge") {
      throw new ContextError(
        "INVALID_INPUT",
        `Invalid --type "${rawType}". Expected all | memory | knowledge.`,
        400,
      );
    }
    const res = await runCloudInit({
      stateStore: engine.stateStore,
      transport: bundle.transport,
      knowledgeAdapter: bundle.bailianKnowledge,
      type: rawType as CloudInitType,
      prefix: strFlag(parsed.flags, "prefix"),
      dryRun: boolFlag(parsed.flags, "dry-run"),
      blConfigPath,
    });
    const lines = res.resources.map(
      (r) => `  - ${r.resource}: ${r.id} [${r.action}]${r.name ? ` (${r.name})` : ""}`,
    );
    writeOut(
      res,
      asJson,
      `pctx cloud init (${res.type}${res.dryRun ? ", dry-run" : ""}) in workspace ${res.workspaceId}:\n${lines.join("\n")}`,
    );
    return 0;
  }

  if (command === "status") {
    const pidInfo = readPidFile(homeDir);
    const fallbackUrl = `http://${pidInfo?.host ?? cfg.daemon.host}:${pidInfo?.port ?? cfg.daemon.port}`;
    const { client, health } = await resolveMatchingDaemon(
      homeDir,
      cfg.daemon.host,
      cfg.daemon.port,
      800,
    );
    if (!health || !client) {
      if (!boolFlag(parsed.flags, "quiet")) {
        writeOut(
          { running: false, url: fallbackUrl },
          asJson,
          `pctx daemon is not running (${fallbackUrl})`,
        );
      }
      return 1;
    }
    if (!boolFlag(parsed.flags, "quiet")) {
      writeOut(
        { running: true, url: client.url, ...health },
        asJson,
        `pctx daemon running at ${client.url} (pid=${health.pid}, docs=${health.docCount}, indexVersion=${health.indexVersion})`,
      );
    }
    return 0;
  }

  if (command === "stop") {
    const res = await stopDaemonGracefully(homeDir, {
      defaultHost: cfg.daemon.host,
      defaultPort: cfg.daemon.port,
      force: boolFlag(parsed.flags, "force"),
    });
    const msg = res.stopped
      ? `Stopped pctx daemon (pid=${res.pid}, ${res.reason}).`
      : res.reason === "stale_pid_cleaned"
        ? `Cleaned up stale daemon.pid (pid=${res.pid} was not running).`
        : "pctx daemon is not running.";
    writeOut(res, asJson, msg);
    return res.stopped ? 0 : 1;
  }

  if (command === "restart") {
    const host = strFlag(parsed.flags, "host") ?? cfg.daemon.host;
    const portStr = strFlag(parsed.flags, "port");
    const port = portStr ? Number(portStr) : cfg.daemon.port;

    const stopRes = await stopDaemonGracefully(homeDir, {
      defaultHost: host,
      defaultPort: port,
      force: boolFlag(parsed.flags, "force"),
    });

    const childArgs = [
      "serve",
      "--foreground",
      "--home",
      homeDir,
      "--host",
      host,
      "--port",
      String(port),
    ];
    if (blConfigPath) childArgs.push("--bl-config", blConfigPath);
    const started = await startBackgroundDaemon({
      home: homeDir,
      host,
      port,
      spawnCommand: buildSelfSpawnCommand(childArgs),
      blConfigPath,
    });
    writeOut(
      { previous: stopRes, ...started },
      asJson,
      `Restarted pctx daemon in background at ${started.url} (pid=${started.pid}, log=${started.logPath})`,
    );
    return 0;
  }

  if (command === "serve") {
    const host = strFlag(parsed.flags, "host") ?? cfg.daemon.host;
    const portStr = strFlag(parsed.flags, "port");
    const port = portStr ? Number(portStr) : cfg.daemon.port;
    const foreground = boolFlag(parsed.flags, "foreground") || boolFlag(parsed.flags, "F");

    if (!foreground) {
      const childArgs = [
        "serve",
        "--foreground",
        "--home",
        homeDir,
        "--host",
        host,
        "--port",
        String(port),
      ];
      if (blConfigPath) childArgs.push("--bl-config", blConfigPath);
      const started = await startBackgroundDaemon({
        home: homeDir,
        host,
        port,
        spawnCommand: buildSelfSpawnCommand(childArgs),
        blConfigPath,
      });
      writeOut(
        started,
        asJson,
        started.alreadyRunning
          ? `pctx daemon already running in background at ${started.url} (pid=${started.pid}, log=${started.logPath})`
          : `Started pctx daemon in background at ${started.url} (pid=${started.pid}, log=${started.logPath})`,
      );
      return 0;
    }

    const authToken = randomBytes(24).toString("hex");

    let pluginControl = Promise.resolve();
    function controlPlugins<T>(work: () => Promise<T>) {
      const next = pluginControl.then(work);
      pluginControl = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    }
    await pluginHost.startAll();

    const running = await startDaemonServer({
      engine,
      version: pkg.version,
      host,
      port,
      authToken,
      extensions: {
        dream: (opts) => (opts.ifDue && !opts.dryRun ? dream.maybeCatchUp() : dream.run(opts)),
        inboxList: async () => governance.listInbox(),
        inboxApprove: (id) => governance.approveInboxItem(id),
        inboxReject: (id) => governance.rejectInboxItem(id),
        kbSync: (req) => {
          if (!req.path) {
            throw new ContextError("INVALID_INPUT", "Missing file path for kb sync.", 400);
          }
          return governance.syncKnowledge({
            filePath: req.path,
            scope: req.scope,
            categoryId: req.categoryId,
            indexId: req.indexId,
            dryRun: req.dryRun,
          });
        },
        forget: (req) => governance.forgetSemantic(req),
        pluginsList: async () => pluginHost.listPlugins(),
        pluginsReload: () => controlPlugins(() => pluginHost.reload()),
        pluginsMode: (id, mode) => controlPlugins(() => pluginHost.setMode(id, mode)),
        pluginsToggle: (id, enabled, skipDoctor, since) =>
          controlPlugins(() =>
            enabled
              ? pluginHost.enablePlugin(id, { skipDoctor, since })
              : pluginHost.disablePlugin(id),
          ),
        setupStatus: async () => inspectSetupStatus(engine.stateStore, blConfigPath),
        setupUpdate: async (patch) => applySetupPatch(engine.stateStore, patch, blConfigPath),
        cloudInit: (req) =>
          runCloudInit({
            stateStore: engine.stateStore,
            transport: bundle.transport,
            knowledgeAdapter: bundle.bailianKnowledge,
            type: req.type,
            prefix: req.prefix,
            dryRun: req.dryRun,
            blConfigPath,
          }),
        renderWebUi: (tok) => renderLocalWebUi(pkg.version, tok),
        onStop: async () => {
          scheduler.stop();
          await controlPlugins(() => pluginHost.stopAll());
        },
      },
    });

    // Prune expired trace-*.jsonl & app-*.jsonl + enforce byte caps on startup and daily Dream ticks
    const runCacheHygiene = () => {
      const liveCfg = engine.getConfig();
      engine.sidecar.pruneOldTraces(liveCfg.daemon.traceRetentionDays, new Date(), {
        maxFileBytes: liveCfg.daemon.logMaxFileBytes,
        maxTotalBytes: liveCfg.daemon.logMaxTotalBytes,
      });
    };
    runCacheHygiene();
    scheduler.startPeriodic(
      async () => {
        await bundle.archive?.maintain();
        const catchUp = await pctxEntry("dream", () => dream.maybeCatchUp());
        if (catchUp.triggered) {
          runCacheHygiene();
        }
      },
      { intervalMs: 30_000, initialDelayMs: 2_000 },
    );

    writePidFile(homeDir, process.pid, running.port, { host, token: authToken });
    process.stdout.write(`pctx daemon listening on ${running.url}\n`);

    await new Promise<void>((resolveStop) => {
      const shutdown = () => {
        void running.stop().finally(() => {
          removePidFile(homeDir);
          resolveStop();
        });
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    });
    return 0;
  }

  if (command === "mcp-stdio") {
    await runMcpStdio(engine, pkg.version);
    return 0;
  }

  // Prefer routing through the running Daemon for this exact home (preserves T0/expandCache & SequentialQueue!)
  const { client: daemonClient } = forceLocal
    ? { client: undefined }
    : await resolveMatchingDaemon(homeDir, cfg.daemon.host, cfg.daemon.port, 300);

  if (command === "reindex") {
    const res = daemonClient
      ? await daemonClient.request<{ count: number; version: number }>("POST", "/v1/reindex", {})
      : engine.reindex();
    writeOut(res, asJson, `Reindexed ${res.count} local markdown files (version=${res.version}).`);
    return 0;
  }

  if (command === "profile") {
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    let data: ProfileResponse;
    if (daemonClient) {
      const qs = new URLSearchParams();
      if (scope) qs.set("scope", scope);
      if (hostProfile) qs.set("host", hostProfile);
      const qStr = qs.toString();
      data = await daemonClient.request<ProfileResponse>(
        "GET",
        `/v1/profile${qStr ? `?${qStr}` : ""}`,
      );
    } else {
      data = await engine.profile({ scope, host: hostProfile });
    }
    writeOut(
      data,
      asJson,
      `# pctx Profile (scopes: ${data.scopes.join(", ")}, ~${data.approxTokens} tokens)\n\n` +
        `${data.profile.trim()}\n\n${data.active.trim()}\n\n` +
        `Interests: ${data.interests.join(", ") || "(none)"}\n` +
        `Skills (${data.catalog.skills.length}): ${data.catalog.skills.map((s) => `${s.id} (${s.name})`).join(", ") || "(none)"}`,
    );
    return 0;
  }

  if (command === "query") {
    const queryText = restPos.join(" ").trim() || strFlag(parsed.flags, "q") || "";
    const mode = (strFlag(parsed.flags, "mode") ?? "memories") as QueryMode;
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const topKRaw = strFlag(parsed.flags, "top-k");
    const topK = topKRaw ? Number(topKRaw) : undefined;
    const asOf = strFlag(parsed.flags, "as-of");

    const data = daemonClient
      ? await daemonClient.request<QueryResponse>("POST", "/v1/query", {
          query: queryText,
          mode,
          scope,
          host: hostProfile,
          topK,
          asOf,
        })
      : await engine.query({
          query: queryText,
          mode,
          scope,
          host: hostProfile,
          topK,
          asOf,
        });
    const lines = data.items.map((item, idx) => {
      const body = item.content ?? item.preview ?? item.skill?.description ?? "";
      return `${idx + 1}. [${item.origin}/${item.kind}] ${item.title} (id=${item.id}, score=${item.score}${item.expandable ? ", expandable" : ""})\n   ${body}`;
    });
    writeOut(
      data,
      asJson,
      `[${data.tier}] ${data.items.length} hits (${data.latencyMs}ms, ~${data.approxTokens} tokens)\n` +
        (lines.join("\n") || "(no hits)"),
    );
    return 0;
  }

  if (command === "expand") {
    const ids = restPos;
    if (ids.length === 0) {
      throw new ContextError("INVALID_INPUT", "Usage: pctx expand <id...>", 400);
    }
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const items = daemonClient
      ? (
          await daemonClient.request<{ items: ExpandResultItem[] }>("POST", "/v1/expand", {
            ids,
            scope,
            host: hostProfile,
          })
        ).items
      : await engine.expand(ids, { scope, host: hostProfile });
    const text = items
      .map((it) =>
        it.found
          ? `## ${it.title} (${it.id})\n${it.content ?? ""}`
          : `## ${it.id} (not found)\n${it.message ?? ""}`,
      )
      .join("\n\n");
    writeOut({ items }, asJson, text);
    return 0;
  }

  if (command === "traverse") {
    const target = restPos[0];
    if (!target) {
      throw new ContextError("INVALID_INPUT", "Usage: pctx traverse <path_or_id>", 400);
    }
    const depth = Number(strFlag(parsed.flags, "depth") ?? "1");
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    let data: { root?: TraverseNode; neighbors: TraverseNode[] };
    if (daemonClient) {
      const qs = new URLSearchParams({ path: target, depth: String(depth) });
      if (scope) qs.set("scope", scope);
      if (hostProfile) qs.set("host", hostProfile);
      data = await daemonClient.request<{ root?: TraverseNode; neighbors: TraverseNode[] }>(
        "GET",
        `/v1/traverse?${qs.toString()}`,
      );
    } else {
      data = engine.traverse(target, { scope, host: hostProfile, depth });
    }
    writeOut(
      data,
      asJson,
      data.root
        ? `Root: ${data.root.title} (${data.root.key})\nNeighbors (${data.neighbors.length}):\n` +
            data.neighbors.map((n) => `  - ${n.title} (${n.key}): ${n.summary}`).join("\n")
        : `Node "${target}" not found.`,
    );
    return 0;
  }

  if (command === "skill") {
    const [sub, id] = restPos;
    if (sub !== "use" || !id) {
      throw new ContextError("INVALID_INPUT", "Usage: pctx skill use <id>", 400);
    }
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    let item: ExpandResultItem;
    if (daemonClient) {
      const qs = new URLSearchParams();
      if (scope) qs.set("scope", scope);
      if (hostProfile) qs.set("host", hostProfile);
      const qStr = qs.toString();
      item = await daemonClient.request<ExpandResultItem>(
        "GET",
        `/v1/skills/${encodeURIComponent(id)}${qStr ? `?${qStr}` : ""}`,
      );
    } else {
      item = await engine.skillUse(id, { scope, host: hostProfile });
    }
    writeOut(item, asJson, `# ${item.title}\n\n${item.content ?? ""}`);
    return 0;
  }

  if (command === "curate") {
    const text = restPos.join(" ").trim();
    const files = listFlag(parsed.flags, "f", "file");
    const tags = listFlag(parsed.flags, "tag");
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const title = strFlag(parsed.flags, "title");
    const kind = strFlag(parsed.flags, "kind") as
      | "daily"
      | "personal"
      | "procedure"
      | "wiki"
      | "skill"
      | undefined;
    const detach = boolFlag(parsed.flags, "detach");

    if (daemonClient) {
      const data = await daemonClient.request<CurateResponse | { accepted: boolean }>(
        "POST",
        "/v1/curate",
        {
          text,
          files,
          tags,
          scope,
          host: hostProfile,
          title,
          kind,
          detach,
        },
      );
      if (detach) {
        writeOut(data, asJson, "Queued curate asynchronously via pctx daemon.");
        return 0;
      }
      const syncRes = data as CurateResponse;
      writeOut(
        syncRes,
        asJson,
        `Curated ${syncRes.kind} entry (${syncRes.id}) -> ${syncRes.relPath}`,
      );
      return 0;
    }

    const res = await engine.curate({
      text,
      files,
      tags,
      scope,
      host: hostProfile,
      title,
      kind,
    });
    writeOut(res, asJson, `Curated ${res.kind} entry (${res.id}) -> ${res.relPath}`);
    return 0;
  }

  if (command === "dream") {
    const dryRun = boolFlag(parsed.flags, "dry-run");
    const ifDue = boolFlag(parsed.flags, "if-due");
    if (ifDue && !dryRun) {
      const res = daemonClient
        ? await daemonClient.request<DreamCatchUpResult>("POST", "/v1/dream", { ifDue: true })
        : await dream.maybeCatchUp();
      writeOut(
        res,
        asJson,
        res.triggered
          ? `Auto Dream catch-up (window=${res.matchedWindow}): scanned=${res.result?.scannedDailyFiles.length ?? 0}, applied=${res.result?.applied.length ?? 0}, inbox=${res.result?.queuedToInbox.length ?? 0}`
          : `Auto Dream skipped (${res.reason}).`,
      );
      return 0;
    }

    const res = daemonClient
      ? await daemonClient.request<DreamRunResult>("POST", "/v1/dream", { dryRun })
      : await dream.run({ dryRun });
    writeOut(
      res,
      asJson,
      res.reason === "disabled"
        ? "Dream disabled / Dream 已关闭"
        : `Auto Dream (${res.dryRun ? "dry-run" : "applied"}): scanned=${res.scannedDailyFiles.length}, applied=${res.applied.length}, inbox=${res.queuedToInbox.length}`,
    );
    return 0;
  }

  if (command === "inbox") {
    const [sub = "list", id] = restPos;
    if (sub === "list") {
      const inbox = daemonClient
        ? await daemonClient.request<PctxInbox>("GET", "/v1/inbox")
        : governance.listInbox();
      const pending = inbox.items.filter((i) => i.status === "pending");
      writeOut(
        inbox,
        asJson,
        pending.length > 0
          ? pending
              .map((i) => `- [${i.id}] (${i.kind}/${i.scope}) ${i.title}: ${i.reason}`)
              .join("\n")
          : "Inbox has no pending items.",
      );
      return 0;
    }
    if (sub === "approve" && id) {
      const res = daemonClient
        ? await daemonClient.request<{ item: { title: string }; applied: unknown }>(
            "POST",
            `/v1/inbox/${encodeURIComponent(id)}/approve`,
            {},
          )
        : await governance.approveInboxItem(id);
      writeOut(res, asJson, `Approved inbox item ${id} (${res.item.title}).`);
      return 0;
    }
    if (sub === "reject" && id) {
      const res = daemonClient
        ? await daemonClient.request<{ title: string }>(
            "POST",
            `/v1/inbox/${encodeURIComponent(id)}/reject`,
            {},
          )
        : await governance.rejectInboxItem(id);
      writeOut(res, asJson, `Rejected inbox item ${id} (${res.title}).`);
      return 0;
    }
    throw new ContextError("INVALID_INPUT", "Usage: pctx inbox <list|approve|reject> [id]", 400);
  }

  if (command === "kb") {
    const [sub, filePath] = restPos;
    if (sub !== "sync" || !filePath) {
      throw new ContextError(
        "INVALID_INPUT",
        "Usage: pctx kb sync <filePath> [--scope <default>] [--category <id>] [--index-id <id>] [--dry-run]",
        400,
      );
    }
    const resolvedFile = resolve(filePath);
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const categoryId = strFlag(parsed.flags, "category");
    const indexId = strFlag(parsed.flags, "index-id");
    const dryRun = boolFlag(parsed.flags, "dry-run");

    const res = daemonClient
      ? await daemonClient.request<{
          action: string;
          filePath: string;
          contentHash: string;
          docId?: string;
        }>("POST", "/v1/kb/sync", {
          path: resolvedFile,
          scope,
          categoryId,
          indexId,
          dryRun,
        })
      : await governance.syncKnowledge({
          filePath: resolvedFile,
          scope,
          categoryId,
          indexId,
          dryRun,
        });
    writeOut(
      res,
      asJson,
      `KB sync (${res.action}): ${res.filePath} (hash=${res.contentHash.slice(0, 12)}, docId=${res.docId ?? "n/a"})`,
    );
    return 0;
  }

  if (command === "forget") {
    const queryText = restPos.join(" ").trim();
    const dryRun = !boolFlag(parsed.flags, "apply");
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const res = daemonClient
      ? await daemonClient.request<ForgetResult>("POST", "/v1/forget", {
          query: queryText,
          scope,
          dryRun,
        })
      : await governance.forgetSemantic({
          query: queryText,
          scope,
          host: strFlag(parsed.flags, "host"),
          dryRun,
        });
    writeOut(
      res,
      asJson,
      dryRun
        ? `[dry-run] Matched ${res.candidates.length} entries (re-run with --apply to soft-invalidate):\n` +
            res.candidates.map((c) => `  - [${c.origin}/${c.scope}] ${c.id}: ${c.title}`).join("\n")
        : `Soft-invalidated ${res.invalidatedIds.length} entries: ${res.invalidatedIds.join(", ")}`,
    );
    return 0;
  }

  if (command === "plugin") {
    const [sub = "list", id, source] = restPos;
    if (sub === "list") {
      const list = daemonClient
        ? (
            await daemonClient.request<{ plugins: ReturnType<typeof pluginHost.listPlugins> }>(
              "GET",
              "/v1/plugins",
            )
          ).plugins
        : pluginHost.listPlugins();
      writeOut(
        { plugins: list },
        asJson,
        list
          .map(
            (p) =>
              `- ${p.id} [${p.enabled ? "enabled" : "disabled"} / ${p.status}] scope=${p.scope} source=${p.source}${p.mode ? ` mode=${p.mode} lastPoll=${p.lastPollAt ?? "-"} lastEvent=${p.lastEventAt ?? "-"}` : ""}`,
          )
          .join("\n") || "No plugins registered.",
      );
      return 0;
    }
    if (sub === "mode") {
      if (id !== "dingtalk-dws" || (source !== "poll" && source !== "live")) {
        throw new ContextError(
          "INVALID_INPUT",
          "Usage: pctx plugin mode dingtalk-dws <live|poll>",
          400,
        );
      }
      const summary = daemonClient
        ? await daemonClient.request("POST", "/v1/plugins/dingtalk-dws/mode", { mode: source })
        : await pluginHost.setMode(id, source);
      writeOut(summary, asJson, `Set ${id} mode to ${source}.`);
      return 0;
    }
    if (sub === "doctor") {
      const targetId = id ?? "dingtalk-dws";
      const res = await pluginHost.doctorPlugin(targetId);
      writeOut(
        res,
        asJson,
        `Doctor (${targetId}): ${res.ok ? "OK" : "FAILED"}\n${res.details.join("\n")}`,
      );
      return res.ok ? 0 : 1;
    }
    if (sub === "enable" && id) {
      const skipDoctor = boolFlag(parsed.flags, "skip-doctor");
      const since = strFlag(parsed.flags, "since");
      const summary = daemonClient
        ? await daemonClient.request<Awaited<ReturnType<typeof pluginHost.enablePlugin>>>(
            "POST",
            `/v1/plugins/${encodeURIComponent(id)}/enable`,
            { skipDoctor, since },
          )
        : await pluginHost.enablePlugin(id, { skipDoctor, since, start: false });
      writeOut(summary, asJson, `Enabled plugin "${id}" (status=${summary.status}).`);
      return 0;
    }
    if (sub === "disable" && id) {
      const summary = daemonClient
        ? await daemonClient.request("POST", `/v1/plugins/${encodeURIComponent(id)}/disable`, {})
        : await pluginHost.disablePlugin(id);
      writeOut(summary, asJson, `Disabled plugin "${id}".`);
      return 0;
    }
    if (sub === "add" && id && source) {
      const scope = (strFlag(parsed.flags, "scope") ?? "default") as Scope;
      const entry = pluginHost.addExternalPlugin(id, source, scope);
      await daemonClient?.request("POST", "/v1/plugins/reload", {}).catch(() => undefined);
      writeOut(entry, asJson, `Registered external plugin "${id}" (${source}, scope=${scope}).`);
      return 0;
    }
    if (sub === "remove" && id) {
      await pluginHost.removePlugin(id);
      await daemonClient?.request("POST", "/v1/plugins/reload", {}).catch(() => undefined);
      writeOut({ removed: id }, asJson, `Removed plugin "${id}".`);
      return 0;
    }
    throw new ContextError(
      "INVALID_INPUT",
      "Usage: pctx plugin <list|enable|disable|add|remove|doctor> [id] [source]",
      400,
    );
  }

  if (hooks.handleExtendedCommand) {
    const handled = await hooks.handleExtendedCommand(command, parsed, { home, asJson, bundle });
    if (handled !== undefined) return handled;
  }

  throw new ContextError("INVALID_INPUT", `Unknown command: ${command}`, 400);
}

const isMain =
  isCompiledStandaloneBinary() ||
  (typeof process !== "undefined" &&
    Boolean(process.argv[1]) &&
    (process.argv[1]!.endsWith("main.ts") ||
      process.argv[1]!.endsWith("pctx.mjs") ||
      process.argv[1]!.endsWith("pctx") ||
      process.argv[1]!.endsWith("pctx.exe")));

if (isMain) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`pctx error: ${msg}\n`);
      process.exitCode = 1;
    });
}
