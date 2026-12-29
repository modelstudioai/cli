/**
 * `monitor summary` — one read-only command that runs the whole stability
 * review: totals, failing models, per-model cause classification, evidence and
 * prioritized todos. Deterministic rules only; no model calls, no writes.
 */
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  BailianError,
  ExitCode,
  buildSummaryReport,
  formatCommand,
  type LocalizedText,
  type MonitorSummaryReport,
  type SummaryDepth,
  type SummaryRequest,
} from "bailian-cli-core";
import { MONITOR_SUMMARY_DOCS } from "bailian-cli-runtime";
import { defineTelemetryCommand, telemetryGatewayPreview } from "../shared/telemetry.ts";
import { TELEMETRY_TIME_FLAGS, TELEMETRY_MONITOR_FILTER_FLAGS } from "../shared/telemetry.ts";
import { parseCommaList } from "../shared/params.ts";
import { STATISTIC_API } from "./overview.ts";
import { LIST_API as MODEL_STATISTIC_LIST_API } from "./models.ts";
import { ERROR_CODE_API } from "./errors.ts";
import { METRICS_API } from "./metrics.ts";
import { fetchSummaryEvidence } from "./summary/fetch.ts";
import { renderSummaryText } from "./summary/render.ts";

const DEFAULT_DAYS = 30;
const MAX_WINDOW_DAYS = 31;
/**
 * Times follow the machine's local timezone, exactly like the other monitor /
 * log commands: naive --start-time/--end-time values are local, and periods /
 * peak day / peak hour are labelled with that same local offset, so the report
 * lines up with what `bl log ...` and `bl monitor ...` print.
 */
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseSummaryTime(
  value: string,
  flagName: string,
  localize: (text: LocalizedText) => string,
): number {
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  // A date-only string would otherwise be parsed as UTC midnight; keep it local.
  // Values carrying Z or an explicit offset are honored as written.
  const parsed = Date.parse(DATE_ONLY_PATTERN.test(trimmed) ? `${trimmed}T00:00:00` : trimmed);
  if (Number.isNaN(parsed)) {
    throw new BailianError(
      localize({
        "en-US": `${flagName} must be an ISO date or a millisecond timestamp.`,
        "zh-CN": `${flagName} 必须是 ISO 日期或毫秒时间戳。`,
      }),
      ExitCode.USAGE,
    );
  }
  return parsed;
}

/** The machine's offset (minutes east of UTC) at an instant, plus its ±HH:MM label. */
function localTimezone(atMs: number): { label: string; offsetMinutes: number } {
  const offsetMinutes = -new Date(atMs).getTimezoneOffset();
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutes);
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    label: `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`,
    offsetMinutes,
  };
}

/** Summary-owned window resolution: local-time parsing, capped span. */
function resolveSummaryWindow(
  flags: { days?: number; startTime?: string; endTime?: string },
  localize: (text: LocalizedText) => string,
): { startTime: number; endTime: number } {
  const endTime = flags.endTime
    ? parseSummaryTime(flags.endTime, "--end-time", localize)
    : Date.now();
  const startTime = flags.startTime
    ? parseSummaryTime(flags.startTime, "--start-time", localize)
    : endTime - (flags.days || DEFAULT_DAYS) * 86_400_000;
  if (startTime >= endTime) {
    throw new BailianError(
      localize({
        "en-US": "--start-time must be earlier than --end-time.",
        "zh-CN": "--start-time 必须早于 --end-time。",
      }),
      ExitCode.USAGE,
    );
  }
  if (endTime - startTime > MAX_WINDOW_DAYS * 86_400_000) {
    throw new BailianError(
      localize({
        "en-US": `The summary window must not exceed ${MAX_WINDOW_DAYS} days.`,
        "zh-CN": `研判窗口不能超过 ${MAX_WINDOW_DAYS} 天。`,
      }),
      ExitCode.USAGE,
    );
  }
  return { startTime, endTime };
}

function isIntegerInRange(value: number | undefined, min: number, max: number): boolean {
  return value == null || (Number.isInteger(value) && value >= min && value <= max);
}

function validateSummaryFlags(flags: {
  days?: number;
  depth?: SummaryDepth;
  top?: number;
  sample?: number;
  concurrent?: number;
}): LocalizedText | undefined {
  if (!isIntegerInRange(flags.days, 1, MAX_WINDOW_DAYS)) {
    return {
      "en-US": `--days must be an integer between 1 and ${MAX_WINDOW_DAYS}.`,
      "zh-CN": `--days 必须是 1 到 ${MAX_WINDOW_DAYS} 之间的整数。`,
    };
  }
  if (!isIntegerInRange(flags.top, 1, 20)) {
    return {
      "en-US": "--top must be an integer between 1 and 20.",
      "zh-CN": "--top 必须是 1 到 20 之间的整数。",
    };
  }
  if (!isIntegerInRange(flags.sample, 0, 10)) {
    return {
      "en-US": "--sample must be an integer between 0 and 10.",
      "zh-CN": "--sample 必须是 0 到 10 之间的整数。",
    };
  }
  if (!isIntegerInRange(flags.concurrent, 1, 8)) {
    return {
      "en-US": "--concurrent must be an integer between 1 and 8.",
      "zh-CN": "--concurrent 必须是 1 到 8 之间的整数。",
    };
  }
  // --sample without --depth promotes the run to deep (handled in run).
  // An explicit quick/standard is a real conflict and must be reported.
  if (flags.sample != null && flags.depth != null && flags.depth !== "deep") {
    return {
      "en-US":
        "--sample cannot be combined with --depth quick or standard. Omit --depth to run deep, or drop --sample.",
      "zh-CN":
        "--sample 不能与 --depth quick/standard 同时使用。省略 --depth 即按 deep 执行，或去掉 --sample。",
    };
  }
  return undefined;
}

function drilldownCommands(
  identity: Parameters<typeof formatCommand>[0],
  report: MonitorSummaryReport,
  days: number,
): string[] {
  const model = report.models[0]?.model;
  if (!model) return [];
  return [
    formatCommand(identity, `monitor errors --model ${model} --days ${days}`),
    formatCommand(
      identity,
      `monitor metrics --metric model_call_429_count --model ${model} --step 3600 --days ${days}`,
    ),
    formatCommand(
      identity,
      `monitor log inference list --model ${model} --status-code CLIENT_ERROR,SERVER_ERROR --hours 168`,
    ),
  ];
}

export default defineTelemetryCommand({
  description: {
    "en-US":
      "Summarize recent model calls: totals, failing models, cause classification, evidence and prioritized todos",
    "zh-CN": "汇总近期模型调用：总量、失败模型、根因定性、证据与分级待办",
  },
  auth: "console",
  // A long read-only flow: per-request --timeout is not a useful knob here.
  hiddenGlobalFlags: ["timeout"],
  usageArgs: "[--days <days>] [--depth <quick|standard|deep>] [flags]",
  flags: {
    ...TELEMETRY_TIME_FLAGS,
    days: {
      ...TELEMETRY_TIME_FLAGS.days,
      description: {
        "en-US": `Number of days to look back (default: ${DEFAULT_DAYS}, max: ${MAX_WINDOW_DAYS})`,
        "zh-CN": `向前查询的天数（默认：${DEFAULT_DAYS}，上限：${MAX_WINDOW_DAYS}）`,
      },
    },
    ...TELEMETRY_MONITOR_FILTER_FLAGS,
    depth: {
      type: "string",
      valueHint: "<level>",
      choices: ["quick", "standard", "deep"] as const,
      description: {
        "en-US":
          "quick: first layer only; standard: + per-model cause, peaks and cross checks; deep: + log samples and request bodies (default: standard)",
        "zh-CN":
          "quick：仅首层；standard：加逐模型定性、峰值与交叉核对；deep：再加日志采样与请求正文（默认：standard）",
      },
    },
    top: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Failing models to drill into, 1-20 (default: 5)",
        "zh-CN": "下钻的失败模型个数，1-20（默认：5）",
      },
    },
    sample: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US":
          "Failure log samples per model, 0-10 (default: 3). Without --depth this promotes the run to deep; an explicit quick/standard is rejected.",
        "zh-CN":
          "每模型失败日志采样条数，0-10（默认：3）。未指定 --depth 时自动按 deep 执行；显式 quick/standard 会被拒绝。",
      },
    },
    concurrent: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Parallel read requests, 1-8 (default: 4)",
        "zh-CN": "并行只读请求数，1-8（默认：4）",
      },
    },
    failOn: {
      type: "string",
      valueHint: "<level>",
      choices: ["none", "warning", "alert"] as const,
      description: {
        "en-US":
          "Exit non-zero after printing the report when a model reaches this level (default: none)",
        "zh-CN": "有模型达到该等级时，先输出报告再以非零码退出（默认：none）",
      },
    },
    out: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US": "Archive the JSON report to this file; existing files are never overwritten",
        "zh-CN": "把 JSON 报告归档到该文件；已存在的文件不会被覆盖",
      },
    },
  },
  exampleArgs: [
    "",
    "--days 7",
    "--days 30 --depth deep --top 8",
    "--model qwen3.6-plus --depth quick",
    "--days 7 --fail-on alert --output json",
  ],
  notes: [
    {
      "en-US":
        "Read-only: quota increases, alert rules and log/delivery switches are only written into recommendations, never executed.",
      "zh-CN": "只读：提额、建告警、开日志/投递只写进建议，不执行。",
    },
    {
      "en-US":
        "Only real-time (online) inference calls are counted. Audit logs reach back at most 168 hours; missing data is reported as unknown, never as zero.",
      "zh-CN": "仅覆盖实时（在线）推理调用。审计日志最多回溯 168 小时；缺数标 unknown，不补零。",
    },
    {
      "en-US":
        "Classification uses each model's most frequent error code only. Hourly 429 peaks locate the relative peak and may be undersampled; quota pressure is an instantaneous 5-minute value.",
      "zh-CN":
        "定性只看该模型最高频错误码。小时级 429 仅用于相对峰值定位，可能欠采样；限流余量是当下 5 分钟瞬时值。",
    },
    {
      "en-US":
        "--out archives the same JSON document (also in text mode). Request/response bodies are included only when the platform retained them; review the file before sharing.",
      "zh-CN":
        "--out 归档同一份 JSON 文档（text 模式亦然）。请求/响应正文仅在平台保留时包含；分享前请先检查文件内容。",
    },
    {
      "en-US":
        "Long read-only flow: with --output text each step is announced on stderr as it runs. The flow is not time-capped and does not accept --timeout; control cost with --depth / --top / --sample / --concurrent.",
      "zh-CN":
        "只读长流程：--output text 时会在 stderr 逐步播报当前步骤。流程不设总时间上限，也不接受 --timeout；用 --depth / --top / --sample / --concurrent 控制成本。",
    },
    {
      "en-US":
        "--workspace-id binds the whole run: the workspace identity is resolved once and passed to every monitor, log, alert and rate-limit read that accepts it.",
      "zh-CN":
        "--workspace-id 绑定整次执行：空间身份只解析一次，并传递给所有接受该参数的监控、日志、告警与限流读取。",
    },
    {
      "en-US":
        "Platform buckets are stamped with the interval end; peak day/hour are reported as the interval start, and the daily peak probe queries whole calendar days.",
      "zh-CN":
        "平台时序桶以区间右端点打时间戳；峰值日/峰值时段按区间起点报告，日级峰值取数按整日历日查询。",
    },
    {
      "en-US":
        "Times use the machine's local timezone, like the other monitor/log commands: naive --start-time/--end-time values are local, and periods and peak day/hour carry the same local offset so they line up with the call times shown in logs. Pass an explicit offset (or Z) to pin an absolute window.",
      "zh-CN":
        "时间与其他 monitor/log 命令一致，使用机器本地时区：不带偏移的 --start-time/--end-time 按本地时间解释，时间范围与峰值日/峰值时段都标出同一本地偏移，与日志里的调用时间对得上。需要绝对窗口时请显式带偏移（或 Z）。",
    },
  ],
  validate: (flags) => validateSummaryFlags(flags),
  async run(ctx) {
    const { settings, flags, identity } = ctx;
    // Asking for samples only makes sense in deep; when the user did not pick a
    // depth, promote instead of leaving them with a rejected invocation.
    const depthPromoted = flags.sample != null && flags.depth == null;
    const depth: SummaryDepth = flags.depth ?? (depthPromoted ? "deep" : "standard");
    const { startTime, endTime } = resolveSummaryWindow(flags, ctx.localize);
    const days = Math.max(1, Math.round((endTime - startTime) / 86_400_000));
    const timezone = localTimezone(endTime);

    // An explicit flag that cannot take effect is announced, never silently dropped.
    if (flags.days != null && flags.startTime != null) {
      ctx.output.warning({
        code: "MONITOR_SUMMARY_DAYS_IGNORED",
        message: {
          "en-US": "--start-time overrides --days; the day count was not used.",
          "zh-CN": "--start-time 覆盖 --days；本次未使用天数参数。",
        },
        details: { days: flags.days, startTime: flags.startTime },
      });
    }

    const request: SummaryRequest = {
      startTime,
      endTime,
      timezone: timezone.label,
      timezoneOffsetMinutes: timezone.offsetMinutes,
      depth,
      top: flags.top ?? 5,
      sample: flags.sample ?? 3,
      concurrent: flags.concurrent ?? 4,
      filters: {
        models: flags.model ? parseCommaList(flags.model) : undefined,
        apikeyIds: flags.apiKeyId ? parseCommaList(flags.apiKeyId) : undefined,
        channels: flags.channel ? parseCommaList(flags.channel) : undefined,
        sources: flags.source ? parseCommaList(flags.source) : undefined,
      },
      workspaceId: settings.workspaceId,
    };

    if (settings.dryRun) {
      ctx.output.result({
        command: "monitor.summary",
        depth,
        depthPromoted,
        period: { startTime, endTime, days, timezone: timezone.label },
        limits: { concurrent: request.concurrent, top: request.top, sample: request.sample },
        planned: [
          { stage: "S1", api: STATISTIC_API },
          { stage: "S1", api: MODEL_STATISTIC_LIST_API, sortField: "callFailedCount" },
          { stage: "S1", api: ERROR_CODE_API },
          { stage: "S1", api: METRICS_API, metric: "model_call_count" },
          ...(depth === "quick"
            ? []
            : [
                { stage: "S2", api: ERROR_CODE_API, perModel: true, dependsOn: "S1.models" },
                {
                  stage: "S2",
                  api: METRICS_API,
                  metric: "model_call_failed_count,model_call_429_count",
                  step: 86400,
                  perModel: true,
                },
                { stage: "S3", api: "alertRule.listAlertRules" },
                { stage: "S3", api: "activate.getTelemetryServiceStatus" },
                { stage: "S3", api: "telemetryGroup.getTelemetryGroupStatus" },
                { stage: "S3", api: "monitor.getMonitorData", perModel: true },
                {
                  stage: "S2",
                  api: METRICS_API,
                  metric: "model_call_429_count",
                  step: 3600,
                  perModel: true,
                  dependsOn: "S2.daily",
                },
              ]),
          ...(depth === "deep"
            ? [
                { stage: "S4", api: "platform-model.listModelLogs", perModel: true },
                { stage: "S4", api: "model.listModelLogs", perModel: true },
                { stage: "S4", api: "model.getModelOriginLog", perModel: true },
                { stage: "S4", api: "modelInstance.listModelLimitApplications" },
                { stage: "S4", api: "alertRule.listAlertHistories" },
                { stage: "S4", api: "alertTemplate.listAlertTemplates" },
                { stage: "S4", api: "listFoundationModels" },
              ]
            : []),
        ],
        ...telemetryGatewayPreview(settings),
      });
      return;
    }

    if (depthPromoted) {
      ctx.output.warning({
        code: "MONITOR_SUMMARY_DEPTH_PROMOTED",
        message: {
          "en-US":
            "--sample was given without --depth, so this run uses deep: it additionally reads failure-log samples, request bodies and the extra evidence (quota history, alert history/templates, model catalog).",
          "zh-CN":
            "指定了 --sample 但未指定 --depth，本次按 deep 执行：会额外读取失败日志采样、请求正文与补充证据（配额变更史、告警历史/模板、模型目录）。",
        },
        details: { depth, sample: request.sample },
      });
    }

    const outcome = await fetchSummaryEvidence(ctx.client, request, {
      progress: (text) => ctx.output.progress(text),
      debug: (details) =>
        ctx.output.debug({ code: "MONITOR_SUMMARY_FETCH", message: "fetch", details }),
    });

    const report = buildSummaryReport({
      request,
      evidence: outcome.evidence,
      docs: MONITOR_SUMMARY_DOCS,
      localize: ctx.localize,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
      timing: outcome.timing,
      calls: outcome.calls,
      depthPromoted,
      drilldownCommands: [],
    });
    // Handoff commands name the classified models, so they are rendered after assembly.
    report.handoff.drilldown = drilldownCommands(identity, report, days);

    if (outcome.evidence.workspacePinned) {
      ctx.output.warning({
        code: "MONITOR_SUMMARY_WORKSPACE_PINNED",
        message: {
          "en-US":
            "The platform returned default-workspace monitor data for the requested workspace; this report only covers the default workspace.",
          "zh-CN": "平台对请求的空间返回了默认空间的监控数据；本报告只覆盖默认空间。",
        },
        details: { workspaceId: settings.workspaceId },
      });
    }
    if (report.analysis.fetchErrors.length > 0) {
      ctx.output.warning({
        code: "MONITOR_SUMMARY_PARTIAL",
        message: {
          "en-US": `${report.analysis.fetchErrors.length} data source(s) failed; see analysis.fetchErrors. Missing data is reported as unknown.`,
          "zh-CN": `${report.analysis.fetchErrors.length} 个数据源取数失败，见 analysis.fetchErrors；缺数按 unknown 报告。`,
        },
        details: { sources: report.analysis.fetchErrors.map((failure) => failure.source) },
      });
    }
    if (report.analysis.validation.length > 0) {
      ctx.output.warning({
        code: "MONITOR_SUMMARY_VALIDATION",
        message: {
          "en-US": "Report contract self-check found violations.",
          "zh-CN": "报告契约自检发现违规项。",
        },
        details: { validation: report.analysis.validation },
      });
    }

    ctx.output.result(
      report,
      settings.output === "text" ? { text: renderSummaryText(report, ctx.localize) } : undefined,
    );

    if (flags.out) {
      archiveReport(ctx, flags.out, report);
    }

    const failOn = flags.failOn ?? "none";
    if (failOn !== "none") {
      const hit = report.models.filter((finding) =>
        failOn === "alert" ? finding.level === "alert" : finding.level !== "info",
      );
      if (hit.length > 0) {
        throw new BailianError(
          ctx.localize({
            "en-US": `Stability summary reached --fail-on ${failOn}: ${hit.length} model(s) — ${hit.map((finding) => finding.model).join(", ")}.`,
            "zh-CN": `稳定性研判达到 --fail-on ${failOn}：${hit.length} 个模型 — ${hit.map((finding) => finding.model).join("、")}。`,
          }),
          ExitCode.GENERAL,
        );
      }
    }
  },
});

/** Archive the report after it has been emitted; never overwrite an existing file. */
function archiveReport(
  ctx: { localize: (text: LocalizedText) => string },
  path: string,
  report: MonitorSummaryReport,
): void {
  const target = resolve(path);
  if (existsSync(target)) {
    throw new BailianError(
      ctx.localize({
        "en-US": `File already exists: ${target}`,
        "zh-CN": `文件已存在：${target}`,
      }),
      ExitCode.USAGE,
    );
  }
  try {
    writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new BailianError(
      ctx.localize({
        "en-US": `Failed to write the summary report to ${target}.`,
        "zh-CN": `写入研判报告失败：${target}。`,
      }),
      ExitCode.GENERAL,
      code === "EACCES" || code === "EPERM"
        ? ctx.localize({
            "en-US": "Permission denied; pick a writable path.",
            "zh-CN": "权限不足，请换一个可写路径。",
          })
        : code === "ENOENT"
          ? ctx.localize({
              "en-US": "The parent directory does not exist; create it first.",
              "zh-CN": "父目录不存在，请先创建。",
            })
          : ctx.localize({
              "en-US": `Filesystem error: ${code ?? "unknown"}.`,
              "zh-CN": `文件系统错误：${code ?? "未知"}。`,
            }),
      { cause: error },
    );
  }
}
