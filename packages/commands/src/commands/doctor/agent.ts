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
import { emitDoctorReport } from "./emit.ts";
import { buildDoctorLocalContext } from "./local-context.ts";
import { doctorRuntimeSources } from "./runtime-sources.ts";
import {
  aggregateStatus,
  hostSubcheck,
  mcpSubchecks,
  scanHost,
  summarizeStates,
  worstState,
} from "./hosts.ts";

const MAX_HOST_EVIDENCE_LINES = 20;
const MAX_LISTED_HOSTS = 12;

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
 * `bl doctor agent` — the deep half of the `agent` line. Legality of every
 * `bailian-*` link is decided from the filesystem only, so this stays offline
 * and never launches a host process. MCP registration and connectivity are
 * reported as `not_run`, never as healthy.
 */
export default defineCommand({
  description: {
    "en-US": "Check skill installation links for each local agent host (offline)",
    "zh-CN": "检查本机各 Agent 宿主的技能安装软链（离线）",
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
        "Offline by design: reads the filesystem only. It does not start any agent, does not install or relink anything, and does not probe MCP connectivity.",
      "zh-CN":
        "离线设计：只读文件系统，不启动任何宿主进程、不安装或重建链接、也不探测 MCP 连通性。",
    },
  ],
  async run(ctx) {
    const { identity, settings, localize, flags } = ctx;
    const context = buildDoctorLocalContext(identity, settings, doctorRuntimeSources(ctx));
    const installCommand = formatCommand(identity, "skill init");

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
          checks: [missing],
          target: { profile: context.profileName, host: flags.host },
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
        subchecks: mcpSubchecks(localize),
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
        checks: [check],
        target: { profile: context.profileName, host: target.id },
      });
      emitDoctorReport(ctx, report, "doctor agent");
      return;
    }

    const scans = detectInstalledAgents().map((target) => scanHost(target));
    // Same rule as the bare report, so the two entries can never disagree.
    const broken = scans.filter((scan) => worstState(scan) === DoctorStatus.Fail);
    const status = aggregateStatus(scans);
    const linkCount = scans.reduce((total, scan) => total + scan.entries.length, 0);
    const headline = localize({
      "en-US": `${scans.length} host(s) scanned, ${linkCount} link(s)`,
      "zh-CN": `扫描 ${scans.length} 个宿主，共 ${linkCount} 个软链`,
    });
    const check: DoctorCheckResult = {
      id: "agent.links",
      section: DoctorSection.Access,
      scope: localize(LABELS.scopeAll),
      status,
      reason: null,
      headline,
      // The full ledger lives in the JSON; the terminal list is capped so a
      // machine with 59 agent dirs still fits one screen.
      evidence: [
        ...scans
          .slice(0, MAX_HOST_EVIDENCE_LINES)
          .map((scan) => `${scan.target.id} ${summarizeStates(scan, localize)}`),
        ...(scans.length > MAX_HOST_EVIDENCE_LINES
          ? [
              localize({
                "en-US": `+${scans.length - MAX_HOST_EVIDENCE_LINES} more host(s) in --output json`,
                "zh-CN": `另有 ${scans.length - MAX_HOST_EVIDENCE_LINES} 个宿主，完整列表见 --output json`,
              }),
            ]
          : []),
      ],
      subchecks: [...scans.map((scan) => hostSubcheck(scan, localize)), ...mcpSubchecks(localize)],
    };
    if (status !== DoctorStatus.Pass) {
      check.suggestion = localize(broken.length > 0 ? LABELS.fixBroken : LABELS.fixAll).replace(
        "{command}",
        installCommand,
      );
    }

    const report = buildDoctorReport({
      command: "doctor agent",
      mode: "offline",
      checks: [check],
      target: { profile: context.profileName, hosts: scans.map((scan) => scan.target.id) },
    });
    emitDoctorReport(ctx, report, "doctor agent");
  },
});
