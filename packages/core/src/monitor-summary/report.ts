/**
 * Report assembly: turns the evidence bundle into the fixed monitor-summary
 * schema. All prose comes from deterministic bilingual templates; nothing here
 * calls a model, and missing data is never filled with zero.
 */
import { classifyModel, diagnoseParam, isSporadic, severityLevel } from "./classify.ts";
import {
  DAY_STEP_MS,
  HOUR_STEP_MS,
  calendarDay,
  formatOffsetIso,
  formatOffsetTimestamp,
  metricPoints,
  peakCalendarDay,
  peakSeriesPoint,
} from "./normalize.ts";
import { CAUSE_BY_KEY, OWNER_LABELS, PARAM_RULES, SUMMARY_THRESHOLDS } from "./rules.ts";
import type {
  CauseSummary,
  DiagnosticRow,
  DocLinkKey,
  ErrorCodeRow,
  LogSampleRow,
  ModelFinding,
  MonitorSummaryReport,
  Recommendation,
  SourceResult,
  SummaryEvidence,
  SummaryLanguage,
  SummaryLevel,
  SummaryRequest,
  TodoItem,
  TodoPriority,
} from "./types.ts";
import type { LocalizedText } from "../types/command.ts";

const numberFormat = new Intl.NumberFormat("en-US");
const PRIORITY_ORDER: Readonly<Record<TodoPriority, number>> = { P0: 0, P1: 1, P2: 2 };

export interface BuildReportInput {
  request: SummaryRequest;
  evidence: SummaryEvidence;
  /** Whitelisted doc URLs, injected by the product layer (core stays URL-free). */
  docs: Readonly<Record<DocLinkKey, string>>;
  localize: (text: LocalizedText) => string;
  language: SummaryLanguage;
  timing: { elapsedMs: number };
  calls: { planned: number; executed: number; retried: number; failed: number };
  depthPromoted?: boolean;
  /** Reproducible drill-down commands rendered with the product identity. */
  drilldownCommands: string[];
  now?: number;
}

function groupNumber(value: number): string {
  return numberFormat.format(value);
}

function percentText(value: number | null | undefined): string {
  return value == null ? "—" : `${(value * 100).toFixed(2)}%`;
}

function sourceData<T>(source: SourceResult<T> | undefined): T | undefined {
  return source?.status === "ok" ? source.data : undefined;
}

function missingReasons(sources: Array<SourceResult<unknown> | undefined>): string[] {
  const reasons = new Set<string>();
  for (const source of sources) {
    if (!source) {
      reasons.add("not_run");
      continue;
    }
    if (source.status !== "ok") reasons.add(source.reasonCode ?? "fetch_error");
  }
  return [...reasons];
}

function collectFetchErrors(
  evidence: SummaryEvidence,
): MonitorSummaryReport["analysis"]["fetchErrors"] {
  const sources: Array<SourceResult<unknown>> = [
    evidence.overview,
    evidence.models,
    evidence.globalErrors,
    evidence.trend,
    ...Object.values(evidence.cross),
    ...Object.values(evidence.perModel).flatMap((perModel) => Object.values(perModel)),
  ];
  return sources
    .filter((source) => source.error)
    .map((source) => ({
      source: source.source,
      ...(source.api ? { api: source.api } : {}),
      ...(source.error?.exitCode != null ? { exitCode: source.error.exitCode } : {}),
      ...(source.error?.apiCode ? { apiCode: source.error.apiCode } : {}),
      ...(source.error?.requestId ? { requestId: source.error.requestId } : {}),
      message: source.error!.message,
    }));
}

function mergeSamples(
  audit: LogSampleRow[],
  inference: LogSampleRow[],
  bodies: LogSampleRow[],
): LogSampleRow[] {
  const bodyByRequest = new Map<string, LogSampleRow>();
  for (const body of bodies) {
    if (body.requestId) bodyByRequest.set(body.requestId, body);
  }
  const merged = new Map<string, LogSampleRow>();
  for (const sample of [...audit, ...inference]) {
    const key = sample.requestId ?? `${sample.model}-${sample.startTime}-${sample.errorCode}`;
    const body = sample.requestId ? bodyByRequest.get(sample.requestId) : undefined;
    const combined: LogSampleRow = {
      ...sample,
      request: sample.request ?? body?.request,
      response: sample.response ?? body?.response,
    };
    combined.contentAvailable = combined.request != null || combined.response != null;
    merged.set(key, combined);
  }
  return [...merged.values()];
}

function errorCodeText(row: ErrorCodeRow | null): string {
  if (!row) return "unknown";
  const status = row.httpStatusCode ?? "?";
  return row.errorCode ? `${status} ${row.errorCode}` : `${status} (no error code)`;
}

export function buildSummaryReport(input: BuildReportInput): MonitorSummaryReport {
  const { request, evidence, docs, localize, language } = input;
  const offset = request.timezoneOffsetMinutes;
  const days = Math.max(1, Math.round((request.endTime - request.startTime) / 86_400_000));
  const now = input.now ?? Date.now();

  const overview = sourceData(evidence.overview);
  const callCount = overview?.callCount ?? null;
  const failedCount = overview?.callFailedCount ?? null;
  const failureRate =
    callCount != null && callCount > 0 && failedCount != null ? failedCount / callCount : null;

  const globalErrors = sourceData(evidence.globalErrors) ?? [];
  const global429 = globalErrors
    .filter((row) => String(row.httpStatusCode) === "429")
    .reduce((total, row) => total + (row.callCount ?? 0), 0);

  const catalog = sourceData(evidence.cross.catalog);
  const catalogByName = new Map((catalog ?? []).map((entry) => [entry.name, entry.type]));

  const modelRows = sourceData(evidence.models) ?? [];
  const findings: ModelFinding[] = [];
  const recommendations: Recommendation[] = [];
  const todos: TodoItem[] = [];
  const deepDiveMissing: string[] = [];

  if (request.depth === "quick") {
    deepDiveMissing.push(
      localize({
        "en-US":
          "quick depth: all drill-downs skipped (peak hour, error text, request samples, cross checks).",
        "zh-CN": "quick 深度：跳过全部下钻（峰值时段、报错原文、请求采样、交叉核对）。",
      }),
    );
  }
  if (request.depth === "deep" && request.sample === 0) {
    deepDiveMissing.push(
      localize({
        "en-US":
          "deep with --sample 0: log sampling and request bodies are disabled; evidence stops at error-code granularity.",
        "zh-CN": "deep 且 --sample 0：已关闭日志采样与请求正文，证据只到错误码粒度。",
      }),
    );
  }
  if (request.depth === "standard") {
    deepDiveMissing.push(
      localize({
        "en-US":
          "standard depth does not sample logs; use --depth deep for raw error text and request bodies.",
        "zh-CN": "standard 深度不做日志采样；需要报错原文与请求正文请用 --depth deep。",
      }),
    );
  }
  if (
    request.depth === "deep" &&
    request.sample > 0 &&
    (request.filters.channels?.length || request.filters.sources?.length)
  ) {
    deepDiveMissing.push(
      localize({
        "en-US":
          "Inference-log sampling cannot filter by channel/source (the API exposes no such fields); audit samples are narrowed, inference samples are not.",
        "zh-CN":
          "推理日志采样无法按 channel/source 过滤（接口无该字段）；审计采样已收窄，推理采样未按这些维度收窄。",
      }),
    );
  }

  for (const model of evidence.drilled) {
    const row = modelRows.find((item) => item.model === model);
    const perModel = evidence.perModel[model];
    const errors = sourceData(perModel?.errors) ?? globalErrors;
    const samples = mergeSamples(
      sourceData(perModel?.audit) ?? [],
      sourceData(perModel?.inference) ?? [],
      sourceData(perModel?.bodies) ?? [],
    );
    const inCatalog = catalog ? catalogByName.has(model) : null;
    const classification = classifyModel({
      inCatalog,
      errors,
      samples,
      modalityType: catalogByName.get(model) ?? null,
    });
    const meta = CAUSE_BY_KEY[classification.key];

    const calls = row?.callCount ?? null;
    const failed = row?.callFailedCount ?? null;
    const percent =
      row?.callFailedPercent ??
      (calls != null && calls > 0 && failed != null ? failed / calls : null);
    const sporadic = percent != null && failed != null ? isSporadic(percent, failed) : false;
    const level: SummaryLevel =
      sporadic || percent == null || failed == null ? "info" : severityLevel(percent, failed);

    const dailyPoints = metricPoints(sourceData(perModel?.daily), "model_call_failed_count");
    const peakDay = peakCalendarDay(dailyPoints, offset, DAY_STEP_MS);
    const hourlyPoints = metricPoints(sourceData(perModel?.hourly429), "model_call_429_count");
    const hourlyPeak = peakSeriesPoint(hourlyPoints);
    const dailyPeakTotal = peakDay
      ? dailyPoints
          .filter((point) => calendarDay(point.timestamp - DAY_STEP_MS, offset) === peakDay)
          .reduce((total, point) => total + point.value, 0)
      : 0;
    const hourlyTotal = hourlyPoints.reduce((total, point) => total + point.value, 0);
    const peakHour = hourlyPeak
      ? {
          // Report the hour the bucket covers, not its right edge.
          timestamp: hourlyPeak.timestamp - HOUR_STEP_MS,
          count: hourlyPeak.value,
          undersampled: dailyPeakTotal > 0 && hourlyTotal < dailyPeakTotal,
        }
      : null;

    const model429 = errors
      .filter((errorRow) => String(errorRow.httpStatusCode) === "429")
      .reduce((total, errorRow) => total + (errorRow.callCount ?? 0), 0);
    const share429 = global429 > 0 ? model429 / global429 : null;

    const missing = missingReasons([
      perModel?.errors,
      perModel?.daily,
      perModel?.hourly429,
      perModel?.audit,
      perModel?.inference,
      perModel?.bodies,
    ]);

    const cause: CauseSummary = {
      key: meta.key,
      label: localize(meta.label),
      owner: meta.owner,
      ownerLabel: localize(OWNER_LABELS[meta.owner]),
      caution: meta.caution ? localize(meta.caution) : null,
      link: meta.link,
    };

    const top = classification.topError;
    findings.push({
      model,
      apikeyId: row?.apikeyId ?? null,
      callCount: calls,
      callFailedCount: failed,
      callFailedPercent: percent,
      level,
      sporadic,
      share429,
      cause,
      topError: top
        ? {
            httpStatusCode: top.httpStatusCode != null ? String(top.httpStatusCode) : null,
            errorCode: top.errorCode ?? null,
            callCount: top.callCount ?? 0,
            callPercent: top.callPercent ?? null,
          }
        : null,
      peakDay,
      peakHour,
      status: perModel?.errors?.status ?? "unknown",
      missing: missing as ModelFinding["missing"],
    });

    // --- evidence -----------------------------------------------------------
    const evidenceLines: string[] = [
      localize({
        "en-US": `Failure rate ${percentText(percent)} (${groupNumber(failed ?? 0)}/${groupNumber(calls ?? 0)} calls)`,
        "zh-CN": `失败率 ${percentText(percent)}（${groupNumber(failed ?? 0)}/${groupNumber(calls ?? 0)} 次）`,
      }),
    ];
    if (peakHour) {
      evidenceLines.push(
        localize({
          "en-US": `Peak hour ${formatOffsetTimestamp(peakHour.timestamp, offset)}, ${groupNumber(peakHour.count)} 429s${peakHour.undersampled ? " (hourly series undersampled; relative peak only)" : ""}`,
          "zh-CN": `峰值时段 ${formatOffsetTimestamp(peakHour.timestamp, offset)}，${groupNumber(peakHour.count)} 次 429${peakHour.undersampled ? "（小时级欠采样，仅用于相对峰值定位）" : ""}`,
        }),
      );
    }
    if (top) {
      // Without a per-model drill-down the mix is workspace-wide; say so explicitly.
      const mixScope = perModel
        ? ""
        : localize({ "en-US": " [workspace-wide mix]", "zh-CN": "［全局构成］" });
      evidenceLines.push(
        localize({
          "en-US": `Top error ${errorCodeText(top)} (${groupNumber(top.callCount ?? 0)} calls, ${percentText(top.callPercent)} of failures)${mixScope}`,
          "zh-CN": `最高频错误码 ${errorCodeText(top)}（${groupNumber(top.callCount ?? 0)} 次，占失败 ${percentText(top.callPercent)}）${mixScope}`,
        }),
      );
    }
    const requestIds = samples
      .map((sample) => sample.requestId)
      .filter((value): value is string => !!value);
    for (const requestId of [...new Set(requestIds)].slice(0, 2)) {
      evidenceLines.push(`requestId ${requestId}`);
    }
    const apiKeys = [
      ...new Set(
        samples.map((sample) => sample.apiKeyId).filter((value): value is string => !!value),
      ),
    ];
    if (apiKeys.length > 0) {
      evidenceLines.push(
        localize({
          "en-US": `Source API keys: ${apiKeys.slice(0, 2).join(", ")}`,
          "zh-CN": `来源 API Key：${apiKeys.slice(0, 2).join("、")}`,
        }),
      );
    }
    const clientIps = [
      ...new Set(
        samples.map((sample) => sample.clientIp).filter((value): value is string => !!value),
      ),
    ];
    if (clientIps.length > 0) {
      evidenceLines.push(
        localize({
          "en-US": `Client IPs: ${clientIps.slice(0, 2).join(", ")}`,
          "zh-CN": `客户端 IP：${clientIps.slice(0, 2).join("、")}`,
        }),
      );
    }

    // --- diagnostics --------------------------------------------------------
    const diagnostics: DiagnosticRow[] = samples
      .slice(0, Math.max(1, request.sample) * 2)
      .map((sample) => {
        const param = diagnoseParam(sample.errorCode, sample.errorMessage, sample.request);
        const rule = param ? PARAM_RULES[param.ruleIndex] : undefined;
        return {
          ...sample,
          model,
          parameter: param?.parameter ?? (rule?.parameter ? localize(rule.parameter) : null),
          value: param?.value ?? null,
          issue: rule ? localize(rule.issue) : null,
          fix: rule ? localize(rule.fix) : null,
        };
      });

    // Only claim retention/delivery reasons when sampling was actually attempted.
    if (request.depth === "deep" && request.sample > 0 && samples.length === 0) {
      deepDiveMissing.push(
        localize({
          "en-US": `${model}: no audit/inference samples (failures outside the 168h retention or delivery off); evidence stops at error-code granularity.`,
          "zh-CN": `${model}：审计/推理日志无采样（失败超出 168 小时保留期或开关关闭），证据只到错误码粒度。`,
        }),
      );
    }
    if (!perModel) {
      deepDiveMissing.push(
        localize({
          "en-US": `${model}: not drilled down; classification uses the workspace-wide error mix.`,
          "zh-CN": `${model}：未下钻，定性使用全局错误码构成。`,
        }),
      );
    }

    // --- action steps -------------------------------------------------------
    const callerLine =
      apiKeys.length > 0
        ? localize({
            "en-US": `Caller: source API keys ${apiKeys.slice(0, 2).join(", ")}; confirm with the business owner whether that traffic is still expected.`,
            "zh-CN": `调用方：来源 API Key ${apiKeys.slice(0, 2).join("、")}；请找对应业务负责人确认该时段业务是否仍在使用。`,
          })
        : clientIps.length > 0
          ? localize({
              "en-US": `Caller: client IPs ${clientIps.slice(0, 2).join(", ")}; confirm the owning service with the business team.`,
              "zh-CN": `调用方：客户端 IP ${clientIps.slice(0, 2).join("、")}；请与业务侧确认归属服务。`,
            })
          : localize({
              "en-US":
                "Caller: no samples (outside retention or delivery off); capture client request logs to identify the caller.",
              "zh-CN": "调用方：失败超出日志保留期或采样为空，来源需抓客户端请求日志补证。",
            });
    const problemDetail =
      classification.detail === "quota_family"
        ? localize({
            "en-US": `Top error is 429 without a code; quota/token family ${groupNumber(classification.quotaFamilyCount ?? 0)} >= rate family ${groupNumber(classification.rateFamilyCount ?? 0)}.`,
            "zh-CN": `最高频为 429（平台未返回错误码）；429 子码构成中额度/token 族 ${groupNumber(classification.quotaFamilyCount ?? 0)} 次 ≥ 超频族 ${groupNumber(classification.rateFamilyCount ?? 0)} 次。`,
          })
        : classification.detail === "rate_family"
          ? localize({
              "en-US": `Top error is 429 without a code; rate family ${groupNumber(classification.rateFamilyCount ?? 0)} dominates.`,
              "zh-CN": `最高频为 429（平台未返回错误码）；子码构成中超频族 ${groupNumber(classification.rateFamilyCount ?? 0)} 次主导。`,
            })
          : localize({
              "en-US": `Cause: ${cause.label}.`,
              "zh-CN": `定性：${cause.label}。`,
            });
    const docLink = docs[meta.link];
    const actionSteps = [
      localize({
        "en-US": `Scope: over the last ${days} day(s) failures concentrate on ${model} (failure rate ${percentText(percent)})${peakHour ? `, peak hour ${formatOffsetTimestamp(peakHour.timestamp, offset)}` : peakDay ? `, peak day ${peakDay}` : "; see monitor for the failure distribution"}.`,
        "zh-CN": `排查范围：近 ${days} 天失败集中在 ${model}（失败率 ${percentText(percent)}）${peakHour ? `，峰值时段 ${formatOffsetTimestamp(peakHour.timestamp, offset)}` : peakDay ? `，峰值日 ${peakDay}` : "，失败分布见监控"}。`,
      }),
      callerLine,
      localize({
        "en-US": `Problem: ${evidenceLines[0]}; ${problemDetail}`,
        "zh-CN": `具体问题：${evidenceLines[0]}；${problemDetail}`,
      }),
      localize({
        "en-US": `Fix: ${localize(meta.fix)}`,
        "zh-CN": `改法：${localize(meta.fix)}`,
      }),
      localize({
        "en-US":
          "Verify: re-run the same window after the change; a failure rate back under 1% counts as fixed.",
        "zh-CN": "验证：处理后重跑同窗口研判，失败率回落到 1% 以下算修好。",
      }),
      localize({ "en-US": `Reference: ${docLink}`, "zh-CN": `参考文档：${docLink}` }),
    ];

    recommendations.push({
      level,
      model,
      title: `${model} (${percentText(percent)}) → ${cause.label}`,
      problem: localize({
        "en-US": `Over the last ${days} day(s) this model failed ${groupNumber(failed ?? 0)} times; cause: ${cause.label}.`,
        "zh-CN": `近 ${days} 天该模型失败 ${groupNumber(failed ?? 0)} 次，定性：${cause.label}。`,
      }),
      tags: [
        top?.httpStatusCode != null ? String(top.httpStatusCode) : "unknown",
        top?.errorCode ?? "no-error-code",
        meta.key,
      ],
      caution: cause.caution,
      evidence: evidenceLines,
      links: [docLink],
      actionSteps,
      diagnostics,
    });

    // --- todos --------------------------------------------------------------
    const shareOk = share429 != null && share429 >= SUMMARY_THRESHOLDS.todo429Share;
    if (!sporadic || shareOk) {
      const priority: TodoPriority = level === "alert" ? "P0" : level === "warning" ? "P1" : "P2";
      todos.push({
        priority,
        title: localize({
          "en-US": `Identify the peak caller of ${model} and confirm the workload`,
          "zh-CN": `定位 ${model} 峰值调用方并确认业务性质`,
        }),
        action: localize({
          "en-US":
            "Match the peak-hour source keys/IPs, confirm batch jobs or retry storms, then shift peaks or move to batch inference.",
          "zh-CN": "核对峰值时段来源 Key/客户端，确认批量任务或重试风暴后错峰/改批量推理。",
        }),
        owner: "business_dev",
        ownerLabel: localize(OWNER_LABELS.business_dev),
        evidence: evidenceLines[evidenceLines.length - 1] ?? evidenceLines[0]!,
        links: [],
      });
      if (meta.key === "quota_exhausted") {
        todos.push({
          priority: "P1",
          title: localize({
            "en-US": `Evaluate a quota increase or PTU for ${model}`,
            "zh-CN": `评估 ${model} 提额或 PTU`,
          }),
          action: localize({
            "en-US":
              "Quota increase / PTU are write actions for a human; check quota history for a recent reduction first.",
            "zh-CN": "提额/PTU 为写操作，由人执行；先核对配额变更史有无下调记录。",
          }),
          owner: "platform_ops",
          ownerLabel: localize(OWNER_LABELS.platform_ops),
          evidence: evidenceLines[0]!,
          links: [docs.rate_limit],
        });
      } else if (meta.key === "not_activated" || meta.key === "permission") {
        todos.push({
          priority: "P1",
          title: localize({
            "en-US": `Resolve activation / permission for ${model}`,
            "zh-CN": `处理 ${model} 的开通/权限`,
          }),
          action: localize(meta.fix),
          owner: meta.owner,
          ownerLabel: localize(OWNER_LABELS[meta.owner]),
          evidence: evidenceLines[0]!,
          links: [docLink],
        });
      }
    }
  }

  // --- cross-check todos ----------------------------------------------------
  const alertRules = sourceData(evidence.cross.alertRules) ?? [];
  const coveredModels = new Set(alertRules.flatMap((rule) => rule.models));
  const uncoveredFailedModels = evidence.drilled.filter((model) => !coveredModels.has(model));
  if (evidence.cross.alertRules.status === "ok" && uncoveredFailedModels.length > 0) {
    todos.push({
      priority: "P1",
      title: localize({
        "en-US": `Add 429/5xx/failure-rate alert rules for ${uncoveredFailedModels.slice(0, 3).join(", ")}`,
        "zh-CN": `为 ${uncoveredFailedModels.slice(0, 3).join("、")} 补建 429/5xx/失败率告警`,
      }),
      action: localize({
        "en-US": "Creating alert rules is a write action; a human executes it.",
        "zh-CN": "补建告警规则为写操作，由人执行。",
      }),
      owner: "platform_ops",
      ownerLabel: localize(OWNER_LABELS.platform_ops),
      evidence: localize({
        "en-US": `None of the ${alertRules.length} existing rules covers the failing models above.`,
        "zh-CN": `现有 ${alertRules.length} 条规则均未覆盖上述失败模型。`,
      }),
      links: [docs.model_telemetry],
    });
  }
  const delivery = sourceData(evidence.cross.delivery);
  if (delivery && delivery.deliverySwitch === false) {
    todos.push({
      priority: "P2",
      title: localize({
        "en-US": "Enable metric delivery and integrate CloudMonitor",
        "zh-CN": "开启监控投递并接入云监控",
      }),
      action: localize({
        "en-US": "Enabling delivery is a write action; a human executes it.",
        "zh-CN": "开启投递为写操作，由人执行。",
      }),
      owner: "platform_ops",
      ownerLabel: localize(OWNER_LABELS.platform_ops),
      evidence: localize({
        "en-US": "monitor delivery status: delivery switch Off",
        "zh-CN": "monitor delivery status：投递开关 Off",
      }),
      links: [docs.cloud_monitor],
    });
  }

  todos.sort((left, right) => PRIORITY_ORDER[left.priority] - PRIORITY_ORDER[right.priority]);
  const trimmedTodos = todos.slice(0, SUMMARY_THRESHOLDS.todosMax);

  // --- headline / summary ---------------------------------------------------
  const first = findings[0];
  const totalsUnavailableNote = localize({
    "en-US": " (totals unavailable)",
    "zh-CN": "（总量不可用）",
  });
  const headline = first
    ? localize({
        "en-US": `Over the last ${days} day(s) failures concentrate on ${first.model} (failure rate ${percentText(first.callFailedPercent)}); cause = ${first.cause.label}`,
        "zh-CN": `近 ${days} 天失败集中在 ${first.model}（失败率 ${percentText(first.callFailedPercent)}），定性 = ${first.cause.label}`,
      }) + (evidence.overview.status !== "ok" ? totalsUnavailableNote : "")
    : evidence.overview.status !== "ok"
      ? localize({
          "en-US": `Totals unavailable for the last ${days} day(s); see analysis.fetchErrors for the evidence gap.`,
          "zh-CN": `近 ${days} 天总量不可用，证据缺口见 analysis.fetchErrors。`,
        })
      : localize({
          "en-US": `No failed calls in the last ${days} day(s); stability looks normal.`,
          "zh-CN": `近 ${days} 天无失败调用，稳定性正常。`,
        });
  const summary = localize({
    "en-US": `Total calls ${callCount == null ? "unknown" : groupNumber(callCount)}, failures ${failedCount == null ? "unknown" : groupNumber(failedCount)}, failure rate ${percentText(failureRate)}; drilled models ${evidence.drilled.length}; todos ${trimmedTodos.length}.`,
    "zh-CN": `总调用 ${callCount == null ? "未知" : groupNumber(callCount)}，失败 ${failedCount == null ? "未知" : groupNumber(failedCount)}，失败率 ${percentText(failureRate)}；下钻模型 ${evidence.drilled.length} 个；待办 ${trimmedTodos.length} 条。`,
  });

  const trendSeries = sourceData(evidence.trend);
  const trendPoints = metricPoints(trendSeries, "model_call_count");
  const logStatus = sourceData(evidence.cross.logStatus);
  const quotaPressure = sourceData(evidence.cross.quotaPressure) ?? [];
  const quotaChanges = sourceData(evidence.cross.quotaHistory) ?? [];

  // Empty pressure rows are not "healthy": the drilled models may simply be absent
  // from the self-service quota catalog, so say which of the two it is.
  if (
    evidence.drilled.length > 0 &&
    quotaPressure.length === 0 &&
    evidence.cross.quotaPressure.status !== "unknown"
  ) {
    deepDiveMissing.push(
      localize({
        "en-US":
          "Rate-limit pressure: none of the drilled models appears in the self-service quota catalog, so instantaneous RPM/TPM could not be measured.",
        "zh-CN": "限流余量：下钻模型不在自助提额目录内，无法取瞬时 RPM/TPM。",
      }),
    );
  }

  const report: MonitorSummaryReport = {
    schemaVersion: 1,
    command: "monitor.summary",
    generatedAt: formatOffsetIso(now, offset),
    language,
    period: {
      start: formatOffsetIso(request.startTime, offset),
      end: formatOffsetIso(request.endTime, offset),
      days,
      timezone: request.timezone,
      trendStep: trendSeries?.[0]?.step ?? null,
    },
    scope: {
      workspaceId: request.workspaceId ?? null,
      workspaceResolution: evidence.workspacePinned
        ? "platform-pinned"
        : request.workspaceId
          ? "explicit"
          : "default",
      filters: request.filters,
    },
    headline,
    summary,
    totals: {
      ...overview,
      failureRate,
      status: evidence.overview.status,
      ...(evidence.overview.reasonCode ? { reasonCode: evidence.overview.reasonCode } : {}),
    },
    trend: {
      step: trendSeries?.[0]?.step ?? null,
      points: trendPoints,
      status: evidence.trend.status,
    },
    errorComposition: globalErrors,
    models: findings,
    recommendations,
    todos: trimmedTodos,
    coverage: {
      workspaces: [
        request.workspaceId ?? localize({ "en-US": "default workspace", "zh-CN": "默认空间" }),
      ],
      workspaceResolution: evidence.workspacePinned
        ? "platform-pinned"
        : request.workspaceId
          ? "explicit"
          : "default",
      alertRules: {
        count: evidence.cross.alertRules.status === "ok" ? alertRules.length : null,
        coveredModels: [...coveredModels],
        uncoveredFailedModels,
        pagesTruncated: evidence.alertRulesTruncated,
      },
      alertHistories: sourceData(evidence.cross.alertHistories) ?? null,
      alertTemplates: sourceData(evidence.cross.alertTemplates) ?? null,
      logSwitches: {
        audit: logStatus?.auditSwitch ?? null,
        inference: logStatus?.inferenceSwitch ?? null,
      },
      deliverySwitch: delivery?.deliverySwitch ?? null,
      auditRetentionHours: SUMMARY_THRESHOLDS.auditMaxHours,
      // Rows actually requested per model; 0 when this depth does not sample.
      sampling: { rowsPerModel: request.depth === "deep" ? request.sample : 0, fullScan: false },
      quotaPressure,
      quotaChanges,
    },
    analysis: {
      depth: request.depth,
      depthPromoted: input.depthPromoted ?? false,
      modelsDrilled: evidence.drilled,
      modelsSkipped: evidence.skipped,
      deepDiveMissing,
      notRun: evidence.notRun,
      fetchErrors: collectFetchErrors(evidence),
      timing: input.timing,
      calls: input.calls,
      validation: [],
    },
    handoff: { drilldown: input.drilldownCommands },
  };
  report.analysis.validation = validateSummaryReport(report, docs);
  return report;
}

/** Hard constraints; an empty array means the report satisfies the contract. */
export function validateSummaryReport(
  report: MonitorSummaryReport,
  docs: Readonly<Record<DocLinkKey, string>>,
): string[] {
  const allowed = new Set(Object.values(docs));
  const violations: string[] = [];
  if (!report.headline) violations.push("headline is empty");
  for (const [index, recommendation] of report.recommendations.entries()) {
    const steps = recommendation.actionSteps.length;
    if (steps < SUMMARY_THRESHOLDS.actionStepsMin || steps > SUMMARY_THRESHOLDS.actionStepsMax) {
      violations.push(`recommendations[${index}].actionSteps=${steps} outside 3-6`);
    }
    for (const link of recommendation.links) {
      if (!allowed.has(link))
        violations.push(`recommendations[${index}] link not whitelisted: ${link}`);
    }
    for (const [diagIndex, diagnostic] of recommendation.diagnostics.entries()) {
      if (typeof diagnostic.contentAvailable !== "boolean") {
        violations.push(
          `recommendations[${index}].diagnostics[${diagIndex}] missing contentAvailable`,
        );
      }
    }
  }
  if (report.todos.length > SUMMARY_THRESHOLDS.todosMax) {
    violations.push(`todos=${report.todos.length} exceeds ${SUMMARY_THRESHOLDS.todosMax}`);
  }
  const order = report.todos.map((todo) => PRIORITY_ORDER[todo.priority]);
  if (order.some((value, index) => index > 0 && value < order[index - 1]!)) {
    violations.push("todos are not sorted by priority");
  }
  for (const todo of report.todos) {
    for (const link of todo.links) {
      if (!allowed.has(link)) violations.push(`todos link not whitelisted: ${link}`);
    }
  }
  return violations;
}
