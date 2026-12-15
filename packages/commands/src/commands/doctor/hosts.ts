import { existsSync, lstatSync, readlinkSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import {
  DoctorReason,
  DoctorSection,
  DoctorStatus,
  formatCommand,
  getConfigDir,
  getSkillsDir,
  isUnderCanonicalDir,
  type AgentTarget,
  type DoctorCheckResult,
  type DoctorSubcheck,
  type Identity,
  type LocalizedText,
} from "bailian-cli-core";
import { inventoryConnectedMcp } from "../mcp/agent-config.ts";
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
  if (canonicalRoot === getSkillsDir()) return isUnderCanonicalDir(realTarget);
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

export function inspectEntry(path: string, canonicalRoot = getSkillsDir()): EntryState {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      const linkTarget = resolve(dirname(path), readlinkSync(path));
      if (!existsSync(linkTarget)) return "broken_link";
      let realTarget = linkTarget;
      try {
        realTarget = realpathSync(linkTarget);
      } catch {
        /* keep the lexical target when it cannot be resolved */
      }
      // Same rule the installer uses to decide "managed by bl", so the two
      // can never disagree — including Windows, where the comparison is
      // case-insensitive and the separator is not "/".
      if (!isManagedTarget(realTarget, canonicalRoot)) {
        // Still require SKILL.md so an empty foreign directory is not a pass.
        if (!existsSync(join(path, "SKILL.md"))) return "missing_manifest";
        return "foreign_link";
      }
    }
    if (!existsSync(join(path, "SKILL.md"))) return "missing_manifest";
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
 */
export function hostState(
  scan: HostScan,
  options: { emptyMeansMissing?: boolean } = {},
): DoctorCheckResult["status"] {
  if (scan.entries.some((entry) => entry.state === "broken_link")) return DoctorStatus.Fail;
  if (scan.dirState === "unreadable") return DoctorStatus.Warn;
  if (scan.entries.length === 0) {
    return options.emptyMeansMissing || scan.dirState === "populated"
      ? DoctorStatus.Warn
      : DoctorStatus.Unknown;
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

const STATE_WORD: Record<EntryState, LocalizedText> = {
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

const NO_SKILL_WORD: LocalizedText = {
  "en-US": "no bailian skill installed here",
  "zh-CN": "该宿主未安装 bailian 技能",
};

export function summarizeStates(scan: HostScan, localize: Localize): string {
  const counts = new Map<EntryState, number>();
  for (const entry of scan.entries) counts.set(entry.state, (counts.get(entry.state) ?? 0) + 1);
  const parts = [...counts.entries()].map(
    ([state, count]) => `${count} ${localize(STATE_WORD[state])}`,
  );
  return parts.length > 0 ? parts.join(", ") : localize(NO_SKILL_WORD);
}

/** Per-host subcheck, keyed `<hostId>.skill_link` as the plan's contract states. */
export function hostSubcheck(scan: HostScan, localize: Localize): DoctorSubcheck {
  if (scan.dirState === "absent") {
    return {
      name: `${scan.target.id}.skill_link`,
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NotApplicable,
      detail: `${scan.target.displayName}: ${localize(NO_SKILL_WORD)}`,
    };
  }
  const status = hostState(scan, { emptyMeansMissing: true });
  return {
    name: `${scan.target.id}.skill_link`,
    status,
    // Decided statuses (pass/warn/fail) carry a null reason per the report contract.
    reason: null,
    detail:
      scan.dirState === "unreadable"
        ? `${scan.target.displayName}: ${localize({ "en-US": "directory unreadable", "zh-CN": "目录不可读" })}`
        : `${scan.target.displayName}: ${summarizeStates(scan, localize)}`,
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
  options: { configDir?: string; home?: string } = {},
): {
  subchecks: DoctorSubcheck[];
  registeredSummary: string;
  registeredDetail: string;
  registeredStatus: DoctorCheckResult["status"];
  serverCodes: string[];
  agents: string[];
} {
  const inventory = inventoryConnectedMcp(
    options.configDir ?? getConfigDir(),
    options.home ?? homedir(),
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
  if (inventory.status === "unreadable") {
    registeredSummary = localize({
      "en-US": "MCP registrations unreadable",
      "zh-CN": "MCP 注册不可读",
    });
    registered = {
      name: "mcp_registered",
      status: DoctorStatus.Warn,
      reason: null,
      detail: localize({
        "en-US": `could not read managed MCP registrations (${inventory.manifest})`,
        "zh-CN": `无法读取托管 MCP 注册记录（${inventory.manifest}）`,
      }),
    };
  } else if (inventory.status === "empty") {
    registeredSummary = localize({
      "en-US": "no managed MCP registrations",
      "zh-CN": "无托管 MCP 注册",
    });
    registered = {
      name: "mcp_registered",
      status: DoctorStatus.Pass,
      reason: null,
      detail: localize({
        "en-US": "no managed Bailian MCP registrations on this machine",
        "zh-CN": "本机无托管的百炼 MCP 注册",
      }),
    };
  } else if (inventory.status === "stale") {
    registeredSummary = localize({
      "en-US": "MCP registrations stale",
      "zh-CN": "MCP 注册已失效",
    });
    registered = {
      name: "mcp_registered",
      status: DoctorStatus.Warn,
      reason: null,
      detail: localize({
        "en-US": `${inventory.managedCount} managed registration(s), but none still match native Agent configs`,
        "zh-CN": `有 ${inventory.managedCount} 条托管注册，但均已与宿主 MCP 配置不一致`,
      }),
    };
  } else {
    registeredSummary = localize({
      "en-US": `${inventory.matchedCount} server(s) → ${sampleAgents.join(", ")}${moreAgents}`,
      "zh-CN": `${inventory.matchedCount} 个服务 → ${sampleAgents.join(", ")}${moreAgents}`,
    });
    registered = {
      name: "mcp_registered",
      status: DoctorStatus.Pass,
      reason: null,
      detail: localize({
        "en-US": `${inventory.matchedCount} server(s) registered in ${inventory.agents.length} agent(s) (${sampleServers.join(", ")}${moreServers} → ${sampleAgents.join(", ")}${moreAgents})`,
        "zh-CN": `${inventory.matchedCount} 个服务已注册到 ${inventory.agents.length} 个宿主（${sampleServers.join(", ")}${moreServers} → ${sampleAgents.join(", ")}${moreAgents}）`,
      }),
    };
  }

  return {
    registeredSummary,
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
  options: { configDir?: string; home?: string } = {},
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
    evidence: [mcp.registeredDetail, mcp.subchecks[1]!.detail!],
    subchecks: mcp.subchecks,
    structured: {
      mcp_registered: mcp.registeredStatus,
      servers: mcp.serverCodes,
      agents: mcp.agents,
    },
  };
  if (mcp.registeredStatus !== DoctorStatus.Pass) {
    check.suggestion = localize({
      "en-US": `Inspect with ${listCommand}, then reconnect with ${connectCommand} if needed.`,
      "zh-CN": `请用 ${listCommand} 查看，必要时再用 ${connectCommand} 重新连接。`,
    });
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
