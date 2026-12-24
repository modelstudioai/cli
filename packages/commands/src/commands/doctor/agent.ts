import {
  localizedHeadline,
  localizedSuggestion,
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
import type { NativeMcpAgent } from "../mcp/agent-config.ts";
import type { Localize } from "./checks.ts";
import { emitDoctorReport } from "./emit.ts";
import { buildDoctorLocalContext, doctorCredentialState } from "./local-context.ts";
import { doctorRuntimeSources } from "./runtime-sources.ts";
import {
  aggregateStatus,
  buildAgentMcpCheck,
  attentionHosts,
  hostState,
  hostSubcheck,
  scanHost,
  summarizeStates,
  summarizeStatesText,
  worstState,
  type HostScan,
} from "./hosts.ts";

/** Sample host ids in a compact evidence line before pointing at JSON. */
const MAX_SAMPLE_HOST_IDS = 8;
/** When few hosts need attention, keep one detail line each. */
const MAX_DETAIL_HOSTS = 3;
const MAX_LISTED_HOSTS = 12;

const MCP_AGENT_BY_HOST: Readonly<Record<string, NativeMcpAgent>> = {
  codex: "codex",
  "claude-code": "claude-code",
  cursor: "cursor",
  qoder: "qoder",
  "qwen-code": "qwen-code",
  "gemini-cli": "gemini",
  opencode: "opencode",
  openclaw: "openclaw",
  dsh: "deepseek-harness",
  zcode: "zcode",
  workbuddy: "workbuddy",
  pi: "pi",
};

function hostMcpCheck(
  identity: Parameters<typeof buildAgentMcpCheck>[0],
  localize: Localize,
  hostId: string,
): DoctorCheckResult {
  const agent = MCP_AGENT_BY_HOST[hostId];
  if (agent) return buildAgentMcpCheck(identity, localize, { agent });
  return {
    id: "agent.mcp",
    section: DoctorSection.Access,
    scope: localize({
      "en-US": "Managed Bailian MCP registrations in native Agent configs (offline)",
      "zh-CN": "托管百炼 MCP 在宿主原生配置中的注册（离线）",
    }),
    status: DoctorStatus.Unknown,
    reason: DoctorReason.NotApplicable,
    ...localizedHeadline(localize, {
      "en-US": `${hostId}: no MCP configuration adapter`,
      "zh-CN": `${hostId}：无 MCP 配置适配器`,
    }),
    subchecks: [
      {
        name: "mcp_registered",
        status: DoctorStatus.Unknown,
        reason: DoctorReason.NotApplicable,
        detail: localize({
          "en-US": "MCP registration checking is not supported for this host",
          "zh-CN": "该宿主暂不支持 MCP 注册检查",
        }),
      },
    ],
  };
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
    const mcpCheck = flags.host
      ? hostMcpCheck(identity, localize, String(flags.host))
      : buildAgentMcpCheck(identity, localize);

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
          ...localizedHeadline(localize, {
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
      const stateText = summarizeStatesText(scan);
      const headlineText = {
        "en-US": `${target.displayName}: ${stateText["en-US"]}`,
        "zh-CN": `${target.displayName}：${stateText["zh-CN"]}`,
      };
      const headline = localize(headlineText);
      const check: DoctorCheckResult = {
        id: `agent.${target.id}`,
        section: DoctorSection.Access,
        scope: localize(LABELS.scopeOne),
        status,
        reason: null,
        headline,
        headlineI18n: headlineText,
        evidence: [
          `${localize({ "en-US": "skills dir", "zh-CN": "技能目录" })} ${target.skillsDir}`,
          headline,
        ],
      };
      if (status !== DoctorStatus.Pass) {
        Object.assign(
          check,
          localizedSuggestion(
            localize,
            scan.entries.some((entry) => entry.state === "broken_link")
              ? LABELS.fixBroken
              : LABELS.fixAll,
            (value) => value.replace("{command}", installCommand),
          ),
        );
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
    const inventoryText = {
      "en-US": `${scans.length} host(s) · ${linkCount} link(s)`,
      "zh-CN": `${scans.length} 个宿主 · ${linkCount} 个软链`,
    };
    // Derived from the aggregate status rather than from `attention` alone: "nothing
    // is installed anywhere" is a warning whose attention list is empty, and calling
    // that "all clear" would print a green sentence on a yellow row.
    const headlineText =
      status === DoctorStatus.Pass
        ? {
            "en-US": `${inventoryText["en-US"]} · all clear`,
            "zh-CN": `${inventoryText["zh-CN"]} · 全部正常`,
          }
        : attention.length === 0
          ? {
              "en-US": `${inventoryText["en-US"]} · no bailian skill installed anywhere`,
              "zh-CN": `${inventoryText["zh-CN"]} · 均未安装 bailian 技能`,
            }
          : {
              "en-US": `${inventoryText["en-US"]} · ${broken.length} with broken links · ${attention.length} need attention`,
              "zh-CN": `${inventoryText["zh-CN"]} · 断链宿主 ${broken.length} · 需处理 ${attention.length}`,
            };
    const headline = localize(headlineText);
    const linksCheck: DoctorCheckResult = {
      id: "agent.links",
      section: DoctorSection.Access,
      scope: localize(LABELS.scopeAll),
      status,
      reason: null,
      headline,
      headlineI18n: headlineText,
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
      Object.assign(
        linksCheck,
        localizedSuggestion(
          localize,
          broken.length > 0 ? LABELS.fixBroken : LABELS.fixAll,
          (value) => value.replace("{command}", installCommand),
        ),
      );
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
