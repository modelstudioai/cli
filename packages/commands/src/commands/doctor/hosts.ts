import { accessSync, constants, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import {
  DoctorReason,
  DoctorSection,
  DoctorStatus,
  formatCommand,
  getConfigDir,
  getSkillsDir,
  localizedSuggestion,
  type AgentTarget,
  type BilingualText,
  type DoctorCheckResult,
  type DoctorSubcheck,
  type Identity,
  type LocalizedText,
} from "bailian-cli-core";
import type { NativeMcpAgent } from "../mcp/agent-config.ts";
import { inventoryConnectedMcp } from "./mcp-inventory.ts";
import type { Localize } from "./checks.ts";

const SKILL_PREFIX = "bailian";

/**
 * Whether a resolved link target belongs to `canonicalRoot`.
 *
 * When the fixture root *is* the product's canonical dir we can delegate to
 * core outright; otherwise the caller passed a test root, so replicate the same
 * comparison (platform-correct separator, case-insensitive on Windows).
 */
function isManagedTarget(realTarget: string, canonicalRoot: string): boolean {
  const fold = (value: string): string =>
    process.platform === "win32" ? value.toLowerCase() : value;
  const target = fold(realTarget);
  const root = fold(canonicalRoot);
  return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/**
 * What one `<agent>/skills/<name>` entry actually is on disk.
 *
 * `foreign_link` and `copy` are **shapes, not faults**. A host that reads a
 * skill installed by another tool (`npx skills add`, an older bl, a shared
 * `~/.agents/skills` dir) still loads it, and the installer deliberately leaves
 * such content alone instead of deleting user data. On a real machine most
 * hosts are in that state, so promoting it to a warning would bury the two
 * things that actually break: a dangling link and a missing SKILL.md. They are
 * reported in the detail line so the shape stays visible.
 */
export type EntryState =
  | "installed"
  | "copy"
  | "foreign_link"
  | "broken_link"
  | "missing_manifest"
  | "unreadable";

export type SkillsDirState = "populated" | "absent" | "unreadable";

export interface HostScan {
  target: AgentTarget;
  entries: { name: string; state: EntryState }[];
  /**
   * `absent` (ENOENT / ENOTDIR) is a fact about this host, not a fault: the
   * skill family was never fanned out there. Only `unreadable` (EACCES/EPERM…)
   * means the CLI could not look, and only a broken link means a real failure.
   */
  dirState: SkillsDirState;
}

/**
 * Whether a path is there, or `undefined` when the filesystem refused to answer.
 *
 * `existsSync` folds EACCES and ENOTDIR-on-an-unsearchable-parent into `false`, so
 * a skill sitting under a directory this process may not traverse read exactly like
 * a missing one. Absence is a verdict; being blocked is not, and reporting it as
 * absence invented a broken link, which fails the row and the exit code, on a
 * machine where nothing is broken.
 */
function existsOrUnknown(path: string): boolean | undefined {
  try {
    statSync(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return false;
    if (code === "ENOTDIR") return false;
    return undefined;
  }
}

function readableFileOrUnknown(path: string): boolean | undefined {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.R_OK);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    return undefined;
  }
}

export function inspectEntry(path: string, canonicalRoot = getSkillsDir()): EntryState {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      // Ask the filesystem about the link instead of only its spelled-out target:
      // when a parent directory of the target is itself a symlink, the lexical path
      // does not exist even though the link resolves fine, and the old check called
      // that a broken link.
      const targetPresent = existsOrUnknown(path);
      if (targetPresent === undefined) return "unreadable";
      if (!targetPresent) return "broken_link";
      let realTarget: string;
      try {
        realTarget = realpathSync(path);
      } catch {
        // The link exists but its canonical target cannot be resolved, so the
        // managed-vs-foreign decision is unknown rather than guessed lexically.
        return "unreadable";
      }
      // Same rule the installer uses to decide "managed by bl", so the two
      // can never disagree — including Windows, where the comparison is
      // case-insensitive and the separator is not "/".
      if (!isManagedTarget(realTarget, canonicalRoot)) {
        // Still require SKILL.md so an empty foreign directory is not a pass.
        const foreignManifest = readableFileOrUnknown(join(path, "SKILL.md"));
        if (foreignManifest === undefined) return "unreadable";
        if (!foreignManifest) return "missing_manifest";
        return "foreign_link";
      }
    }
    const manifest = readableFileOrUnknown(join(path, "SKILL.md"));
    if (manifest === undefined) return "unreadable";
    if (!manifest) return "missing_manifest";
    // A real directory here is a local copy, not the managed fan-out link.
    return stat.isSymbolicLink() ? "installed" : "copy";
  } catch {
    return "unreadable";
  }
}

export function scanHost(target: AgentTarget, canonicalRoot = getSkillsDir()): HostScan {
  let names: string[];
  try {
    names = readdirSync(target.skillsDir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const absent = code === "ENOENT" || code === "ENOTDIR";
    return { target, entries: [], dirState: absent ? "absent" : "unreadable" };
  }
  const entries = names
    .filter((name) => name.startsWith(SKILL_PREFIX))
    .map((name) => ({ name, state: inspectEntry(join(target.skillsDir, name), canonicalRoot) }));
  return { target, entries, dirState: "populated" };
}

/** States that mean "this host cannot load the skill at all". */
const WARN_STATES: EntryState[] = ["missing_manifest", "unreadable"];

/**
 * Verdict for one host on its own terms.
 *
 * `emptyMeansMissing` is what makes the two entry points agree: asking about a
 * specific host (`doctor agent --host claude-code`) treats "no bailian skill
 * here" as a warning worth acting on, while the sweep across all hosts treats
 * it as out of scope — on a machine with 59 agent directories, most of them
 * legitimately never received the family.
 *
 * In the sweep an empty result is out of scope whichever way it came about: a
 * missing directory was never fanned out, and a directory that exists but holds
 * no `bailian-*` entry was equally never fanned out (the installer only links
 * into hosts the user asked for). Reporting the second shape as a warning would
 * blame the user for a host that merely exists, and would contradict
 * {@link aggregateStatus}, whose own comment says an untouched host is not a
 * problem. "Nothing is installed anywhere" is still a warning, and that is
 * `aggregateStatus`'s job — not a per-host one.
 */
export function hostState(
  scan: HostScan,
  options: { emptyMeansMissing?: boolean } = {},
): DoctorCheckResult["status"] {
  if (scan.entries.some((entry) => entry.state === "broken_link")) return DoctorStatus.Fail;
  if (scan.dirState === "unreadable") return DoctorStatus.Warn;
  if (scan.entries.length === 0) {
    return options.emptyMeansMissing ? DoctorStatus.Warn : DoctorStatus.Unknown;
  }
  if (scan.entries.some((entry) => WARN_STATES.includes(entry.state))) return DoctorStatus.Warn;
  return DoctorStatus.Pass;
}

/** Per-host verdict when the host was asked for explicitly. */
export function worstState(scan: HostScan): DoctorCheckResult["status"] {
  return hostState(scan, { emptyMeansMissing: true });
}

/**
 * Aggregate verdict for the bare `bl doctor`. A host that never received the
 * skill family is out of scope, not a warning: on a machine with 59 agent dirs
 * the honest signal is "the hosts that do have links are intact". Only a broken
 * link fails, and only an unreadable dir or an incomplete install warns.
 */
export function aggregateStatus(scans: HostScan[]): DoctorCheckResult["status"] {
  // One rule for every entry point: a broken link fails, anything that stops a
  // host from loading the skill warns, and a host that never received the
  // family is out of scope rather than a problem.
  if (scans.some((scan) => hostState(scan) === DoctorStatus.Fail)) return DoctorStatus.Fail;
  if (scans.some((scan) => hostState(scan) === DoctorStatus.Warn)) return DoctorStatus.Warn;
  if (scans.every((scan) => scan.entries.length === 0)) return DoctorStatus.Warn;
  return DoctorStatus.Pass;
}

/**
 * Hosts worth naming in a sweep report, worst first.
 *
 * Derived from the same {@link hostState} the aggregate verdict uses, so the
 * headline count, the machine fields and the top-level status cannot disagree.
 * A per-host `worstState` reading here would instead flag every directory that
 * merely exists, and on a machine with dozens of agent dirs the report would
 * claim a row of problems that {@link aggregateStatus} simultaneously calls fine.
 */
export function attentionHosts(scans: HostScan[]): HostScan[] {
  return scans
    .filter((scan) => {
      const status = hostState(scan);
      return status === DoctorStatus.Fail || status === DoctorStatus.Warn;
    })
    .sort((left, right) => {
      const leftBroken = left.entries.some((entry) => entry.state === "broken_link") ? 0 : 1;
      const rightBroken = right.entries.some((entry) => entry.state === "broken_link") ? 0 : 1;
      return leftBroken - rightBroken || left.target.id.localeCompare(right.target.id);
    });
}

const STATE_WORD: Record<EntryState, BilingualText> = {
  installed: { "en-US": "linked", "zh-CN": "正常" },
  copy: { "en-US": "local copy", "zh-CN": "本地副本" },
  broken_link: { "en-US": "broken link", "zh-CN": "断链" },
  missing_manifest: { "en-US": "missing SKILL.md", "zh-CN": "缺 SKILL.md" },
  foreign_link: {
    "en-US": "link to an install managed elsewhere",
    "zh-CN": "链接指向别处托管的安装",
  },
  unreadable: { "en-US": "unreadable", "zh-CN": "不可读" },
};

const NO_SKILL_WORD: BilingualText = {
  "en-US": "no bailian skill installed here",
  "zh-CN": "该宿主未安装 bailian 技能",
};

/**
 * The one advice precedence shared by the per-host text, its risk label and the
 * combined summary, so the three cannot disagree about the same host.
 *
 * `blocked` is read-only advice by definition: nothing was proven about the install,
 * only that this process could not look.
 */
type RepairKind = "blocked" | "broken" | "incomplete" | "none";

function repairKind(scan: HostScan): RepairKind {
  if (scan.dirState === "unreadable") return "blocked";
  if (scan.entries.some((entry) => entry.state === "broken_link")) return "broken";
  if (scan.entries.some((entry) => entry.state === "missing_manifest")) return "incomplete";
  // A single entry that could not be read is a permissions question. Sending the user
  // to reinstall instead would overwrite files the check never saw.
  if (scan.entries.some((entry) => entry.state === "unreadable")) return "blocked";
  return "none";
}

export function agentRepairText(scan: HostScan, installCommand: string): BilingualText {
  const kind = repairKind(scan);
  if (kind === "blocked") {
    return scan.dirState === "unreadable"
      ? {
          "en-US": "Check directory read and traversal permissions, then retry.",
          "zh-CN": "请检查技能目录的读取权限及父目录的访问权限，再复查。",
        }
      : {
          "en-US":
            "One skill entry could not be read; check its permissions, then re-run this check before reinstalling.",
          "zh-CN": "有技能条目无法读取，请先检查其权限并重跑本检查，不要直接重装。",
        };
  }
  if (kind === "broken") {
    return {
      "en-US": `A broken link means the shared install dir was moved or deleted; re-run ${installCommand} to relink.`,
      "zh-CN": `断链说明公共安装目录被移动或删除，请重跑 ${installCommand} 重新建立链接。`,
    };
  }
  if (kind === "incomplete") {
    return {
      "en-US": `This host has an incomplete skill installation; re-run ${installCommand} to repair it.`,
      "zh-CN": `该宿主的技能安装不完整，请重跑 ${installCommand} 修复。`,
    };
  }
  return {
    "en-US": `Install or repair the skill fan-out with ${installCommand}.`,
    "zh-CN": `请用 ${installCommand} 安装或修复技能分发。`,
  };
}

export function agentRepairRisk(scan: HostScan): "read" | "write-user-exec" {
  return repairKind(scan) === "blocked" ? "read" : "write-user-exec";
}

export function agentRepairSummaryRisk(scans: HostScan[]): "read" | "write-user-exec" {
  const kinds = scans.map((scan) => repairKind(scan));
  const needsWrite = kinds.some((kind) => kind === "broken" || kind === "incomplete");
  // Hosts with nothing to repair never force a write: an untouched directory is out of
  // scope, and a blocked one only asks for a permissions check.
  return needsWrite || !kinds.includes("blocked") ? "write-user-exec" : "read";
}

export function agentRepairSummary(
  scans: HostScan[],
  installCommand: string,
  options: { omitBrokenHostNames?: boolean } = {},
): BilingualText {
  const blocked = scans.filter((scan) => repairKind(scan) === "blocked");
  const broken = scans.filter((scan) => repairKind(scan) === "broken");
  const incomplete = scans.filter((scan) => repairKind(scan) === "incomplete");
  const parts: BilingualText[] = [];
  const ids = (items: HostScan[]) => items.map((scan) => scan.target.id).join(", ");
  if (blocked.length > 0)
    parts.push({
      "en-US": `${ids(blocked)}: check read and traversal permissions, then retry.`,
      "zh-CN": `${ids(blocked)}：请检查技能目录与条目的读取权限及父目录的访问权限，再复查。`,
    });
  if (broken.length > 0)
    parts.push(
      options.omitBrokenHostNames
        ? {
            "en-US": `Run ${installCommand} to relink broken links${incomplete.length > 0 ? "." : ""}`,
            "zh-CN": `执行 ${installCommand} 重新建立断链${incomplete.length > 0 ? "。" : ""}`,
          }
        : {
            "en-US": `${ids(broken)}: re-run ${installCommand} to relink broken links.`,
            "zh-CN": `${ids(broken)}：请重跑 ${installCommand} 重新建立断链。`,
          },
    );
  if (incomplete.length > 0)
    parts.push({
      "en-US": `${ids(incomplete)}: re-run ${installCommand} to repair incomplete skill installations.`,
      "zh-CN": `${ids(incomplete)}：请重跑 ${installCommand} 修复不完整的技能安装。`,
    });
  if (parts.length === 0)
    parts.push({
      "en-US": `Install or repair the skill fan-out with ${installCommand}.`,
      "zh-CN": `请用 ${installCommand} 安装或修复技能分发。`,
    });
  return {
    "en-US": parts.map((part) => part["en-US"]).join(" "),
    "zh-CN": parts.map((part) => part["zh-CN"]).join(""),
  };
}

export function summarizeStatesText(scan: HostScan): BilingualText {
  if (scan.dirState === "unreadable") {
    return { "en-US": "directory unreadable", "zh-CN": "目录不可读" };
  }
  const counts = new Map<EntryState, number>();
  for (const entry of scan.entries) counts.set(entry.state, (counts.get(entry.state) ?? 0) + 1);
  const parts = [...counts.entries()].map(([state, count]) => {
    const word = STATE_WORD[state];
    return {
      "en-US": `${count} ${word["en-US"]}`,
      "zh-CN": `${count} ${word["zh-CN"]}`,
    };
  });
  if (parts.length === 0) return NO_SKILL_WORD;
  return {
    "en-US": parts.map((part) => part["en-US"]).join(", "),
    "zh-CN": parts.map((part) => part["zh-CN"]).join(", "),
  };
}

export function summarizeStates(scan: HostScan, localize: Localize): string {
  return localize(summarizeStatesText(scan));
}

/**
 * Per-host subcheck, keyed `<hostId>.skill_link` as the plan's contract states.
 *
 * A subcheck is a row in a *sweep*, so it follows the sweep rule: a host that
 * never received the family is out of scope, matching what {@link
 * aggregateStatus} concluded one line above it. Asking about a specific host is
 * the `--host` path and keeps its stricter reading, where "no skill here" really
 * is the answer the user came for.
 */
export function hostSubcheck(scan: HostScan, localize: Localize): DoctorSubcheck {
  const name = `${scan.target.id}.skill_link`;
  // Checked before the empty-list branch: an unreadable directory yields no entries
  // at all, so ordering these the other way round would report "nothing installed
  // here, out of scope" for a host the CLI was merely blocked from reading, and
  // `not_applicable` is excluded from `unverified`, hiding a real open question.
  if (scan.dirState === "unreadable") {
    return {
      name,
      status: DoctorStatus.Warn,
      reason: null,
      detail: `${scan.target.displayName}: ${localize({
        "en-US": "directory unreadable",
        "zh-CN": "目录不可读",
      })}`,
    };
  }
  if (scan.dirState === "absent" || scan.entries.length === 0) {
    return {
      name,
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NotApplicable,
      detail: `${scan.target.displayName}: ${localize(NO_SKILL_WORD)}`,
    };
  }
  return {
    name,
    status: hostState(scan),
    // Decided statuses (pass/warn/fail) carry a null reason per the report contract.
    reason: null,
    detail: `${scan.target.displayName}: ${summarizeStates(scan, localize)}`,
  };
}

/**
 * MCP registration is an offline filesystem read of managed `mcp-registrations.json`
 * joined to native Agent configs (same join as `bl mcp list`). Connectivity still
 * requires a live MCP session, so it stays `not_run` under offline doctor.
 */
export function observeMcp(
  identity: Identity,
  localize: Localize,
  options: { configDir?: string; home?: string; agent?: NativeMcpAgent } = {},
): {
  subchecks: DoctorSubcheck[];
  registeredSummary: string;
  registeredSummaryI18n: LocalizedText;
  registeredDetail: string;
  registeredStatus: DoctorCheckResult["status"];
  serverCodes: string[];
  agents: string[];
} {
  const inventory = inventoryConnectedMcp(
    options.configDir ?? getConfigDir(),
    options.home ?? homedir(),
    options.agent,
  );
  const sampleServers = inventory.serverCodes.slice(0, 5);
  const sampleAgents = inventory.agents.slice(0, 5);
  const moreServers =
    inventory.serverCodes.length > sampleServers.length
      ? `, +${inventory.serverCodes.length - sampleServers.length}`
      : "";
  const moreAgents =
    inventory.agents.length > sampleAgents.length
      ? `, +${inventory.agents.length - sampleAgents.length}`
      : "";
  const toolsCommand = formatCommand(identity, "mcp tools --server <code>");
  const listCommand = formatCommand(identity, "mcp list");
  const connectivityDetail = localize({
    "en-US": `Offline doctor does not open MCP sessions. Verify online with ${toolsCommand} (or ${listCommand}).`,
    "zh-CN": `离线不打开 MCP 会话。在线核验请用 ${toolsCommand}（或 ${listCommand}）。`,
  });

  let registered: DoctorSubcheck;
  let registeredSummary: string;
  let registeredSummaryI18n: LocalizedText;
  // Entries that name no server or no agent cannot be joined against anything. When the
  // manifest also has usable records the row stays in its normal verdict, but saying
  // nothing about the dropped ones would make a partly corrupt file look maintained.
  const malformedDisclosure =
    inventory.malformedCount === 0 || inventory.status === "malformed"
      ? ""
      : localize({
          "en-US": `; ${inventory.malformedCount} registration(s) ignored for naming no server or no agent`,
          "zh-CN": `；另有 ${inventory.malformedCount} 条因缺少服务名或宿主被忽略`,
        });
  if (inventory.status === "unreadable") {
    registeredSummaryI18n = {
      "en-US": "MCP registrations unreadable",
      "zh-CN": "MCP 注册不可读",
    };
    registeredSummary = localize(registeredSummaryI18n);
    registered = {
      name: "mcp_registered",
      status: DoctorStatus.Warn,
      reason: null,
      detail: localize({
        "en-US": `could not read all managed MCP registrations or native Agent configs (${inventory.unreadable.join(", ") || inventory.manifest}); ${inventory.matchedRegistrationCount}/${inventory.managedCount} registration(s) matched`,
        "zh-CN": `无法读取全部托管 MCP 注册或宿主配置（${inventory.unreadable.join(", ") || inventory.manifest}）；${inventory.matchedRegistrationCount}/${inventory.managedCount} 条注册匹配`,
      }),
    };
  } else if (inventory.status === "malformed") {
    // The manifest read fine but every entry lacked a server code or an agent, so
    // nothing could be joined. Answering "no managed MCP registrations" here would
    // turn a corrupt file into a clean row.
    registeredSummaryI18n = {
      "en-US": "MCP registrations could not be interpreted",
      "zh-CN": "MCP 注册无法解析",
    };
    registeredSummary = localize(registeredSummaryI18n);
    registered = {
      name: "mcp_registered",
      status: DoctorStatus.Warn,
      reason: null,
      detail: localize({
        "en-US": `${inventory.malformedCount} registration(s) in ${inventory.manifest} name no server or no agent, so none could be joined; this is not an empty registration list`,
        "zh-CN": `${inventory.manifest} 中 ${inventory.malformedCount} 条注册缺少服务名或宿主，无法参与比对；这不代表注册表为空`,
      }),
    };
  } else if (inventory.status === "empty") {
    registeredSummaryI18n = {
      "en-US": "no managed MCP registrations",
      "zh-CN": "无托管 MCP 注册",
    };
    registeredSummary = localize(registeredSummaryI18n);
    registered = {
      name: "mcp_registered",
      status: DoctorStatus.Pass,
      reason: null,
      detail: localize({
        "en-US": options.agent
          ? `no managed Bailian MCP registrations for ${options.agent}${malformedDisclosure}`
          : `no managed Bailian MCP registrations on this machine${malformedDisclosure}`,
        "zh-CN": options.agent
          ? `${options.agent} 无托管的百炼 MCP 注册${malformedDisclosure}`
          : `本机无托管的百炼 MCP 注册${malformedDisclosure}`,
      }),
    };
  } else if (inventory.status === "stale") {
    registeredSummaryI18n = {
      "en-US": "MCP registrations stale",
      "zh-CN": "MCP 注册已失效",
    };
    registeredSummary = localize(registeredSummaryI18n);
    registered = {
      name: "mcp_registered",
      status: DoctorStatus.Warn,
      reason: null,
      detail: localize({
        "en-US": `${inventory.matchedRegistrationCount}/${inventory.managedCount} managed registration(s) match native Agent configs${malformedDisclosure}`,
        "zh-CN": `${inventory.managedCount} 条托管注册中有 ${inventory.matchedRegistrationCount} 条与宿主 MCP 配置一致${malformedDisclosure}`,
      }),
    };
  } else {
    registeredSummaryI18n = {
      "en-US": `${inventory.matchedCount} server(s) → ${sampleAgents.join(", ")}${moreAgents}`,
      "zh-CN": `${inventory.matchedCount} 个服务 → ${sampleAgents.join(", ")}${moreAgents}`,
    };
    registeredSummary = localize(registeredSummaryI18n);
    registered = {
      name: "mcp_registered",
      status: DoctorStatus.Pass,
      reason: null,
      detail: localize({
        "en-US": `${inventory.matchedCount} server(s) registered in ${inventory.agents.length} agent(s) (${sampleServers.join(", ")}${moreServers} → ${sampleAgents.join(", ")}${moreAgents})${malformedDisclosure}`,
        "zh-CN": `${inventory.matchedCount} 个服务已注册到 ${inventory.agents.length} 个宿主（${sampleServers.join(", ")}${moreServers} → ${sampleAgents.join(", ")}${moreAgents}）${malformedDisclosure}`,
      }),
    };
  }

  return {
    registeredSummary,
    registeredSummaryI18n,
    registeredDetail: registered.detail ?? registeredSummary,
    registeredStatus: registered.status,
    serverCodes: inventory.serverCodes,
    agents: inventory.agents,
    subchecks: [
      registered,
      {
        name: "mcp_connectivity",
        status: DoctorStatus.Unknown,
        reason: DoctorReason.NotRun,
        detail: connectivityDetail,
      },
    ],
  };
}

/** Top-level `agent.mcp` row: registration offline; connectivity left as an explicit gap. */
export function buildAgentMcpCheck(
  identity: Identity,
  localize: Localize,
  options: { configDir?: string; home?: string; agent?: NativeMcpAgent } = {},
): DoctorCheckResult {
  const mcp = observeMcp(identity, localize, options);
  const listCommand = formatCommand(identity, "mcp list");
  const connectCommand = formatCommand(identity, "mcp connect");
  const check: DoctorCheckResult = {
    id: "agent.mcp",
    section: DoctorSection.Access,
    scope: localize({
      "en-US": "Managed Bailian MCP registrations in native Agent configs (offline)",
      "zh-CN": "托管百炼 MCP 在宿主原生配置中的注册（离线）",
    }),
    status: mcp.registeredStatus,
    reason: null,
    headline: mcp.registeredSummary,
    ...(typeof mcp.registeredSummaryI18n === "string"
      ? {}
      : { headlineI18n: mcp.registeredSummaryI18n }),
    evidence: [mcp.registeredDetail, mcp.subchecks[1]!.detail!],
    subchecks: mcp.subchecks,
    structured: {
      mcp_registered: mcp.registeredStatus,
      servers: mcp.serverCodes,
      agents: mcp.agents,
    },
  };
  if (mcp.registeredStatus !== DoctorStatus.Pass) {
    Object.assign(
      check,
      localizedSuggestion(localize, {
        "en-US": `Inspect with ${listCommand}, then reconnect with ${connectCommand} if needed.`,
        "zh-CN": `请用 ${listCommand} 查看，必要时再用 ${connectCommand} 重新连接。`,
      }),
    );
    check.suggestionRisk = "write-user-exec";
  }
  return check;
}

export function mcpSubchecks(
  identity: Identity,
  localize: Localize,
  options: { configDir?: string; home?: string } = {},
): DoctorSubcheck[] {
  return observeMcp(identity, localize, options).subchecks;
}
