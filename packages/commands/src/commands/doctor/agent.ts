import {
  DoctorReason,
  DoctorSection,
  DoctorStatus,
  buildDoctorReport,
  defineCommand,
  detectInstalledAgents,
  formatCommand,
  getAgentTargets,
  type DoctorCheckResult,
  type LocalizedText,
} from "bailian-cli-core";
import type { Localize } from "./checks.ts";
import { emitDoctorReport } from "./emit.ts";
import { buildDoctorLocalContext, doctorCredentialState } from "./local-context.ts";
import { doctorRuntimeSources } from "./runtime-sources.ts";
import {
  aggregateStatus,
  buildAgentMcpCheck,
  hostState,
  hostSubcheck,
  scanHost,
  summarizeStates,
  worstState,
  type HostScan,
} from "./hosts.ts";

/** Sample host ids in a compact evidence line before pointing at JSON. */
const MAX_SAMPLE_HOST_IDS = 8;
/** When few hosts need attention, keep one detail line each. */
const MAX_DETAIL_HOSTS = 3;
const MAX_LISTED_HOSTS = 12;

/** Hosts that move the aggregate away from pass (same rule as {@link hostState}). */
function attentionHosts(scans: HostScan[]): HostScan[] {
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

function sampleHostIds(scans: HostScan[], limit: number): string {
  const ids = scans.map((scan) => scan.target.id);
  const shown = ids.slice(0, limit);
  const rest = ids.length - shown.length;
  return shown.join(", ") + (rest > 0 ? `, +${rest}` : "");
}

/** Terminal evidence: compact when many hosts fail the same way; detail only for a short list. */
function attentionEvidence(attention: HostScan[], localize: Localize): string[] {
  if (attention.length === 0) return [];
  if (attention.length <= MAX_DETAIL_HOSTS) {
    return attention.map((scan) => `${scan.target.id} ${summarizeStates(scan, localize)}`);
  }
  const broken = attention.filter((scan) =>
    scan.entries.some((entry) => entry.state === "broken_link"),
  );
  const other = attention.filter(
    (scan) => !scan.entries.some((entry) => entry.state === "broken_link"),
  );
  const lines: string[] = [];
  if (broken.length > 0) {
    lines.push(
      localize({
        "en-US": `broken links: ${sampleHostIds(broken, MAX_SAMPLE_HOST_IDS)}`,
        "zh-CN": `断链：${sampleHostIds(broken, MAX_SAMPLE_HOST_IDS)}`,
      }),
    );
  }
  if (other.length > 0) {
    lines.push(
      localize({
        "en-US": `other hosts needing attention: ${sampleHostIds(other, MAX_SAMPLE_HOST_IDS)}`,
        "zh-CN": `其它需处理：${sampleHostIds(other, MAX_SAMPLE_HOST_IDS)}`,
      }),
    );
  }
  lines.push(
    localize({
      "en-US": "Per-host detail: --output json or doctor agent --host <id>",
      "zh-CN": "逐宿主明细见 --output json，或 doctor agent --host <id>",
    }),
  );
  return lines;
}

const LABELS = {
  scopeAll: {
    "en-US": "Per-host skill links: legal target, readable, SKILL.md present",
    "zh-CN": "逐宿主技能软链：目标存在、可读、含 SKILL.md",
  },
  scopeOne: {
    "en-US": "Skill links for one host: legal target, readable, SKILL.md present",
    "zh-CN": "指定宿主的技能软链：目标存在、可读、含 SKILL.md",
  },
  fixAll: {
    "en-US": `Install or repair the skill fan-out with {command}.`,
    "zh-CN": `请用 {command} 安装或修复技能分发。`,
  },
  fixBroken: {
    "en-US": `A broken link means the shared install dir was moved or deleted; re-run {command} to relink.`,
    "zh-CN": `断链说明公共安装目录被移动或删除，请重跑 {command} 重新建立链接。`,
  },
} satisfies Record<string, LocalizedText>;

/**
 * `bl doctor agent` — skill links and managed MCP registrations as separate
 * top-level rows so repair text never mixes `skill init` with `mcp connect`.
 */
export default defineCommand({
  description: {
    "en-US": "Check skill installation links and managed MCP registrations (offline)",
    "zh-CN": "检查本机 Agent 技能软链与托管 MCP 注册（离线）",
  },
  auth: "none",
  offline: true,
  usageArgs: "[--host <id>] [flags]",
  exampleArgs: ["", "--host claude-code", "--output json"],
  flags: {
    host: {
      type: "string",
      valueHint: "<id>",
      description: {
        "en-US": "Check one agent host by id (known ids are listed when the value is unknown)",
        "zh-CN": "只检查指定宿主 ID（ID 写错时会在报错里列出可选值）",
      },
    },
  },
  validate: (flags) => {
    if (!flags.host) return undefined;
    const known = getAgentTargets().map((target) => target.id);
    if (known.includes(flags.host)) return undefined;
    // There are ~68 known hosts; dumping all of them buries the actual answer.
    const shown = known.slice(0, MAX_LISTED_HOSTS);
    const rest = known.length - shown.length;
    const list = shown.join(", ") + (rest > 0 ? `, +${rest}` : "");
    return {
      "en-US": `Unknown --host "${flags.host}". Known ids: ${list}.`,
      "zh-CN": `--host "${flags.host}" 不存在。可选 ID：${list}。`,
    };
  },
  notes: [
    {
      "en-US":
        "Offline by design: reads skill links and managed MCP registrations from disk. It does not start any agent, install or relink skills, or probe MCP connectivity.",
      "zh-CN":
        "离线设计：只读技能软链与托管 MCP 注册；不启动宿主、不安装或重建链接、不探测 MCP 连通性。",
    },
  ],
  async run(ctx) {
    const { identity, settings, localize, flags } = ctx;
    const context = buildDoctorLocalContext(identity, settings, doctorRuntimeSources(ctx));
    const installCommand = formatCommand(identity, "skill init");
    const mcpCheck = buildAgentMcpCheck(identity, localize);

    if (flags.host) {
      const target = getAgentTargets().find((item) => item.id === flags.host);
      if (!target) {
        // `validate` should have caught this. Reaching it means the registry
        // changed under us, so report the gap instead of throwing on `!`.
        const missing = {
          id: `agent.${String(flags.host)}`,
          section: DoctorSection.Access,
          scope: localize(LABELS.scopeOne),
          status: DoctorStatus.Unknown,
          reason: DoctorReason.NotRun,
          headline: localize({
            "en-US": `host "${String(flags.host)}" is not in the current registry`,
            "zh-CN": `宿主 "${String(flags.host)}" 不在当前注册表内`,
          }),
        };
        const missingReport = buildDoctorReport({
          command: "doctor agent",
          mode: "offline",
          checks: [missing, mcpCheck],
          target: { profile: context.profileName, host: flags.host },
          credentials: doctorCredentialState(context),
        });
        emitDoctorReport(ctx, missingReport, "doctor agent");
        return;
      }
      const scan = scanHost(target);
      const status = worstState(scan);
      const headline = `${target.displayName}: ${summarizeStates(scan, localize)}`;
      const check: DoctorCheckResult = {
        id: `agent.${target.id}`,
        section: DoctorSection.Access,
        scope: localize(LABELS.scopeOne),
        status,
        reason: null,
        headline,
        evidence: [
          `${localize({ "en-US": "skills dir", "zh-CN": "技能目录" })} ${target.skillsDir}`,
          headline,
        ],
      };
      if (status !== DoctorStatus.Pass) {
        check.suggestion = localize(
          scan.entries.some((entry) => entry.state === "broken_link")
            ? LABELS.fixBroken
            : LABELS.fixAll,
        ).replace("{command}", installCommand);
      }
      const report = buildDoctorReport({
        command: "doctor agent",
        mode: "offline",
        checks: [check, mcpCheck],
        target: { profile: context.profileName, host: target.id },
        credentials: doctorCredentialState(context),
      });
      emitDoctorReport(ctx, report, "doctor agent");
      return;
    }

    const scans = detectInstalledAgents().map((target) => scanHost(target));
    // Same rule as the bare report, so the two entries can never disagree.
    const broken = scans.filter((scan) => hostState(scan) === DoctorStatus.Fail);
    const attention = attentionHosts(scans);
    const status = aggregateStatus(scans);
    const linkCount = scans.reduce((total, scan) => total + scan.entries.length, 0);
    const inventory = localize({
      "en-US": `${scans.length} host(s) · ${linkCount} link(s)`,
      "zh-CN": `${scans.length} 个宿主 · ${linkCount} 个软链`,
    });
    const headline =
      attention.length === 0
        ? localize({
            "en-US": `${inventory} · all clear`,
            "zh-CN": `${inventory} · 全部正常`,
          })
        : localize({
            "en-US": `${inventory} · ${broken.length} with broken links · ${attention.length} need attention`,
            "zh-CN": `${inventory} · 断链宿主 ${broken.length} · 需处理 ${attention.length}`,
          });
    const linksCheck: DoctorCheckResult = {
      id: "agent.links",
      section: DoctorSection.Access,
      scope: localize(LABELS.scopeAll),
      status,
      reason: null,
      headline,
      evidence: attention.length === 0 ? [headline] : attentionEvidence(attention, localize),
      structured: {
        hosts: scans.length,
        links: linkCount,
        attention_hosts: attention.length,
        broken_hosts: broken.length,
      },
      subchecks: scans.map((scan) => hostSubcheck(scan, localize)),
    };
    if (status !== DoctorStatus.Pass) {
      linksCheck.suggestion = localize(
        broken.length > 0 ? LABELS.fixBroken : LABELS.fixAll,
      ).replace("{command}", installCommand);
    }

    const report = buildDoctorReport({
      command: "doctor agent",
      mode: "offline",
      checks: [linksCheck, mcpCheck],
      target: { profile: context.profileName, hosts: scans.map((scan) => scan.target.id) },
      credentials: doctorCredentialState(context),
    });
    emitDoctorReport(ctx, report, "doctor agent");
  },
});
