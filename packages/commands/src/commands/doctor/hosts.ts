import { existsSync, lstatSync, readlinkSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
  DoctorReason,
  DoctorStatus,
  getSkillsDir,
  isUnderCanonicalDir,
  type AgentTarget,
  type DoctorCheckResult,
  type DoctorSubcheck,
  type LocalizedText,
} from "bailian-cli-core";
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
 * MCP registration and connectivity are reported as unverified, not as healthy.
 *
 * "Registered" would require reading each host's own MCP config format
 * (`config.toml`, `.claude.json`, `mcp.json`, …), which is not modelled in the
 * agent registry yet; "connected" would require spawning the server. Both stay
 * `not_run` so a green `agent` row never implies the MCP path works.
 */
export function mcpSubchecks(localize: Localize): DoctorSubcheck[] {
  return [
    {
      name: "mcp_registered",
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NotRun,
      detail: localize({
        "en-US": "host MCP config formats are not modelled yet; registration is not read",
        "zh-CN": "宿主 MCP 配置格式尚未建模，注册状态未读取",
      }),
    },
    {
      name: "mcp_connectivity",
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NotRun,
      detail: localize({
        "en-US": "registered is not reachable; connectivity is never probed offline",
        "zh-CN": "已注册不等于已连通，离线不验证连接",
      }),
    },
  ];
}
