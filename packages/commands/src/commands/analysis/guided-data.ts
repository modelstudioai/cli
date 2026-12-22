import { modelSeriesKey, type DailySeries } from "./facts.ts";
import type { Evidence } from "./prompt.ts";

type Fact = Evidence[string];
export type Chart = {
  title: string;
  type: "series" | "rank" | "changes" | "compare" | "budget" | "drivers";
  rows: Fact[];
};
const metrics: Record<string, [string, string]> = {
  MODEL_USAGE_CALL_COUNT: ["调用次数", "Calls"],
  TOKEN: ["Token", "Tokens"],
  MEDIA_DURATION: ["媒体时长", "Media duration"],
  IMAGE_COUNT: ["图片数", "Images"],
  SPEECH_SYNTHESIS_CHARACTER: ["语音合成字符", "Speech characters"],
  VOICE_REPLICA_COUNT: ["音色复刻", "Voice replicas"],
  TOOL_CALL_COUNT: ["工具调用", "Tool calls"],
  PDF_PAGE_COUNT: ["PDF 页数", "PDF pages"],
};
export function metricName(row: Fact, zh: boolean) {
  if (row.currency) return zh ? "费用" : "Amount";
  return metrics[String(row.code)]?.[zh ? 0 : 1] ?? String(row.code ?? "");
}
export function amount(value: number, zh: boolean, currency = false) {
  return value.toLocaleString(zh ? "zh-CN" : "en-US", {
    minimumFractionDigits: currency ? 2 : 0,
    maximumFractionDigits: value !== 0 && Math.abs(value) < 0.01 ? 12 : 2,
  });
}
function unit(row: Fact, zh: boolean) {
  const raw = String(row.currency ?? row.unit ?? "");
  const translations: Record<string, string> = {
    times: "次",
    seconds: "秒",
    images: "张",
    characters: "字符",
    pages: "页",
    count: "次",
    tokens: "Token",
    CNY: "元",
  };
  return zh ? (translations[raw] ?? raw) : raw;
}
export function formatted(row: Fact, key: string, zh: boolean) {
  const value = row[key];
  if (key === "date" && typeof value === "string") return value;
  if (typeof value !== "number" || !Number.isFinite(value)) return;
  if (key === "currentUsageModelsOmitted") return amount(value, zh);
  const ratio = key.endsWith("Percent");
  const factor = key.endsWith("Factor") || key === "factor";
  const suffix = ratio
    ? "%"
    : factor
      ? zh
        ? " 倍"
        : "×"
      : " " + unit(row, zh) + (/perCall|previousPerCall/.test(key) ? (zh ? "/次" : "/call") : "");
  const sign =
    (key === "delta" || key === "perCallDelta" || key === "changePercent") && value > 0 ? "+" : "";
  return sign + amount(value, zh, Boolean(row.currency) && !ratio && !factor) + suffix;
}
export function fieldLabel(row: Fact, key: string, zh: boolean) {
  const label = metricName(row, zh);
  const labels: Record<string, [string, string]> = {
    previous: ["上期" + label, "Previous " + label],
    current: ["本期" + label, "Current " + label],
    delta: [label + "增减", label + " change"],
    factor: [label + "倍数", label + " multiple"],
    sharePercent:
      row.kind === "model-peak"
        ? ["峰值日占该模型本期比例", "Peak share of model total"]
        : ["本期占比", "Period share"],
    changePercent: ["变化率", "Change rate"],
    perCall: ["单次" + label, label + " per call"],
    previousPerCall: ["上期单次" + label, "Previous " + label + " per call"],
    perCallFactor: ["单次用量倍数", "Per-call multiple"],
    callFactor: ["调用次数倍数", "Call multiple"],
    budgetRemaining: ["剩余预算", "Remaining budget"],
    budget: ["预算", "Budget"],
    budgetUsedPercent: ["预算使用率", "Budget used"],
    date: ["峰值日", "Peak date"],
    amount: ["峰值日费用", "Peak-day amount"],
    value: row.kind === "usage-group" ? [label, label] : ["当日" + label, "Daily " + label],
    currentUsageModelsOmitted: ["本期未列出的用量模型数", "Current usage models omitted"],
    increaseAmount: ["最大可比增量", "Largest matched increase"],
    decreaseAmount: ["最大可比减量", "Largest matched decrease"],
    perCallDelta: ["单次用量增减", "Per-call change"],
  };
  return labels[key]?.[zh ? 0 : 1] ?? label;
}
function comparable(row: Fact) {
  return typeof row.previous === "number" && typeof row.current === "number";
}
export function catalog(
  source: Evidence,
  daily: DailySeries,
  zh: boolean,
  aliases: Record<string, string> = {},
) {
  const evidence: Evidence = {};
  for (const [id, sourceRow] of Object.entries(source)) {
    const row = { ...sourceRow };
    if (row.kind === "coverage") {
      row.currentUsageModelsOmitted = row.omittedModels;
      delete row.omittedModels;
    }
    if (comparable(row) && Number(row.previous) > 0)
      row.factor = Number((Number(row.current) / Number(row.previous)).toFixed(8));
    if (row.code === "MODEL_USAGE_CALL_COUNT" && typeof row.factor === "number")
      row.callFactor = row.factor;
    if (row.kind === "usage-group") {
      row.unit = Object.values(source).find(
        (total) => total.kind === "usage" && total.code === row.code,
      )?.unit;
    }
    if (typeof row.budget === "number" && row.budget > 0)
      row.budgetUsedPercent = Number(((Number(row.current) * 100) / row.budget).toFixed(6));
    evidence[id] = row;
  }
  const all = Object.values(evidence);
  const charts: Record<string, Chart> = {};
  let count = 0;
  function add(type: Chart["type"], title: string, rows: Fact[]) {
    if (rows.length) charts["C" + ++count] = { type, title, rows };
  }
  for (const total of all.filter((row) => row.kind === "bill" || row.kind === "usage")) {
    const billing = total.kind === "bill";
    const metric = metricName(total, zh);
    const groups = all.filter((row) =>
      billing ? row.kind === "bill-group" : row.kind === "model-usage" && row.code === total.code,
    );
    const ranked = groups.sort((left, right) => Number(right.current) - Number(left.current));
    const matched = ranked
      .filter(comparable)
      .sort((left, right) => Math.abs(Number(right.delta)) - Math.abs(Number(left.delta)));
    add("rank", metric + (zh ? " · 本期分布" : " · Current distribution"), ranked.slice(0, 5));
    add("changes", metric + (zh ? " · 可比增减" : " · Matched changes"), matched.slice(0, 5));
    if (matched.length || comparable(total))
      add(
        "compare",
        metric + (zh ? " · 两期明细" : " · Period comparison"),
        matched.length ? matched.slice(0, 5) : [{ ...total, name: metric }],
      );
    else if (!ranked.length)
      add("rank", metric + (zh ? " · 本期合计" : " · Current total"), [{ ...total, name: metric }]);
    const distributed = all
      .filter((row) => row.kind === "usage-group" && row.code === total.code && !billing)
      .sort((left, right) => Number(right.value) - Number(left.value));
    if (distributed.length) {
      const dimension =
        distributed[0]!.dimension === "API_KEY_ID" ? "API Key" : zh ? "工作空间" : "Workspace";
      add(
        "rank",
        metric + " · " + dimension,
        distributed.slice(0, 5).map((row) => ({ ...row, current: row.value })),
      );
    }
    if (billing && Number(total.budget) > 0)
      add("budget", zh ? "本期预算使用情况" : "Budget usage", [total]);
    function addSeries(key: string, title: string) {
      const points = daily
        .get(key)
        ?.slice()
        .sort((left, right) => left.date.localeCompare(right.date));
      if (!points || points.length < 2) return;
      add(
        "series",
        title + (zh ? " · 每日趋势" : " · Daily trend"),
        points.map((point) => ({
          ...point,
          current: point.value,
          unit: total.unit,
          currency: total.currency,
        })),
      );
    }
    addSeries(billing ? "bill" : String(total.code), metric);
    if (!billing) {
      for (const peak of all.filter(
        (row) => row.kind === "model-peak" && row.code === total.code,
      )) {
        const alias = String(peak.name);
        if (aliases[alias])
          addSeries(modelSeriesKey(String(total.code), aliases[alias]), alias + " · " + metric);
      }
    }
  }
  for (const measure of all) {
    if (
      measure.kind !== "model-usage" ||
      typeof measure.perCallFactor !== "number" ||
      typeof measure.factor !== "number"
    )
      continue;
    const calls = all.find(
      (row) =>
        row.kind === "model-usage" &&
        row.name === measure.name &&
        row.code === "MODEL_USAGE_CALL_COUNT",
    );
    if (!calls || !comparable(calls)) continue;
    const metric = metricName(measure, zh);
    add("drivers", String(measure.name) + " · " + metric + (zh ? "变化拆解" : " drivers"), [
      { ...calls, name: metricName(calls, zh) },
      {
        ...measure,
        name: zh ? "单次" + metric : metric + " per call",
        previous: measure.previousPerCall,
        current: measure.perCall,
        factor: measure.perCallFactor,
        unit: unit(measure, zh) + (zh ? "/次" : "/call"),
      },
      { ...measure, name: metric },
    ]);
  }
  return { evidence, charts };
}
