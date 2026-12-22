import { BailianError, ExitCode } from "bailian-cli-core";
import {
  USAGE_METRIC_CLI_TO_CODE,
  type UsageTimePeriod as Period,
} from "../usage/model-usage-query.ts";
import { checkPeriod, invalid, periods, type Kind } from "./period.ts";

export type DailySeries = Map<string, { date: string; value: number }[]>;
export function modelSeriesKey(code: string, model: string) {
  return JSON.stringify([code, model]);
}
type Row = Record<string, unknown>;
type Metric = { code: string; unit: string; value: number };
type Series = {
  total: Map<string, Metric>;
  models: Map<string, Map<string, Metric>>;
  complete: boolean;
};
const calls = "MODEL_USAGE_CALL_COUNT";
const others = "DIMENSION_GROUP_OTHERS_VALUE";
const allowed = new Set<string>(Object.values(USAGE_METRIC_CLI_TO_CODE));
const round = (value: number) => Number(value.toFixed(12));
const ratio = (value: number, base?: number) =>
  base ? Number(((100 * value) / base).toFixed(4)) : undefined;
function row(raw: unknown): Row {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid();
  const data = raw as Row;
  if (data.error || data.success === false || data.Success === false || data.adjusted === true)
    invalid();
  return data;
}
function rows(raw: unknown): Row[] {
  if (!Array.isArray(raw)) invalid();
  return raw.map(row);
}
function number(raw: unknown): number {
  if (typeof raw !== "number" && (typeof raw !== "string" || !/^-?\d+(\.\d+)?$/.test(raw)))
    invalid();
  const value = Number(raw);
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) invalid();
  return value;
}
function name(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 256 || /[\p{Cc}\p{Cf}]/u.test(raw))
    invalid();
  return raw;
}
function compare(current: number, previous?: number) {
  return {
    current,
    ...(previous === undefined
      ? {}
      : {
          previous,
          delta: round(current - previous),
          changePercent: ratio(current - previous, previous),
        }),
  };
}
// Only align explicitly identified rows. A missing row in a top-N list is not a zero.
function drivers(entries: { name: string; delta?: number }[], missing = false) {
  let increase: { name: string; delta: number } | undefined;
  let decrease: { name: string; delta: number } | undefined;
  let unmatched = missing;
  for (const { name, delta } of entries) {
    if (delta === undefined) {
      unmatched = true;
      continue;
    }
    if (delta > (increase?.delta ?? 0)) increase = { name, delta };
    if (delta < (decrease?.delta ?? 0)) decrease = { name, delta };
  }
  return { increase, decrease, unmatched };
}
function samePeriod(raw: unknown, period: Period) {
  const data = row(raw);
  const actual = checkPeriod(data.period);
  if (period.start !== actual.start || period.end !== actual.end) invalid();
  return data;
}
function dateOf(raw: unknown, period: Period) {
  const date = name(raw).replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3");
  if (date < period.start || date > period.end) invalid();
  return checkPeriod({ start: date, end: date }).start;
}
// Dates have already been normalized and checked against the requested range.
// A partial series may still have a usable total, but cannot establish a peak.
function completeDays(period: Period, points: { date: string; value: number }[], total: number) {
  const days = 1 + (Date.parse(period.end) - Date.parse(period.start)) / 86_400_000;
  return (
    points.length === days &&
    new Set(points.map((point) => point.date)).size === days &&
    points.every((point) => point.value >= 0) &&
    Math.abs(points.reduce((sum, point) => sum + point.value, 0) - total) < 0.000001
  );
}
// Match the implicit units accepted by usage models. Keep distinct units
// (e.g. seconds and milliseconds) separate, without guessing conversions.
function metricUnit(code: string, raw: unknown) {
  const unit = typeof raw === "string" ? raw.trim() : raw;
  if (code === "TOKEN" && (unit == null || unit === "" || /^tokens?$/i.test(name(unit))))
    return "tokens";
  if (
    (code === calls || code === "TOOL_CALL_COUNT") &&
    (unit == null || unit === "" || /^(?:times|次|calls?|count)$/i.test(name(unit)))
  )
    return "times";
  return name(unit);
}
function metric(data: Row): Metric {
  const code = name(data.metricCode);
  const unit = metricUnit(code, data.unit);
  const value = number(data.value);
  if (!allowed.has(code) || value < 0 || unit.length > 32) invalid();
  return { code, unit, value };
}
function addMetric(values: Map<string, Metric>, item: Metric) {
  if (values.has(item.code)) invalid();
  values.set(item.code, item);
}
function usageSeries(data: Row): Series {
  const total = new Map<string, Metric>();
  const models = new Map<string, Map<string, Metric>>();
  const complete = data.items !== undefined;
  if (complete) {
    const items = rows(data.items);
    if (data.pagination !== undefined) {
      const page = row(data.pagination);
      if (page.page !== 1 || page.hasMore !== false || page.total !== items.length) invalid();
    }
    for (const item of items) {
      const key = name(item.model);
      if (models.has(key) || key === "-") invalid();
      const metrics = new Map<string, Metric>();
      models.set(key, metrics);
      const entries = rows(item.metrics);
      if (!entries.length) invalid();
      for (const entry of entries) {
        const value = metric(entry);
        addMetric(metrics, value);
        const current = total.get(value.code);
        if (current && current.unit !== value.unit) invalid();
        total.set(value.code, {
          ...value,
          value: number(round((current?.value ?? 0) + value.value)),
        });
      }
    }
  } else {
    const overview = data.metrics !== undefined;
    const entries = overview
      ? rows(data.metrics)
      : [
          {
            ...data,
            value: data.total,
            groups: data.groupBy === "MODEL_NAME" ? data.groupByTotal : [],
          },
        ];
    for (const entry of entries) {
      const value = metric(entry);
      addMetric(total, value);
      for (const group of rows(entry.groups ?? [])) {
        const key = name(group.key);
        if (key === others) continue;
        const metrics = models.get(key) ?? new Map<string, Metric>();
        addMetric(metrics, metric({ ...entry, value: group.value }));
        models.set(key, metrics);
      }
    }
  }
  return { total, models, complete };
}
function usageFacts(
  groupName: ReturnType<typeof anonymousGroups>,
  data: Row,
  prior?: Row,
  billPeak?: { date: string; leader?: { name: string } },
  daily?: DailySeries,
) {
  const current = usageSeries(data);
  const previous = prior ? usageSeries(prior) : undefined;
  const metrics = Array.from(current.total.values(), ({ code, unit, value }) => {
    const before = previous?.total.get(code);
    if (before && unit !== before.unit) invalid();
    const deltas = Array.from(current.models, ([name, entries]) => {
      const actual = entries.get(code)?.value;
      const old = previous?.models.get(name)?.get(code)?.value;
      return actual === undefined
        ? []
        : [{ name, delta: old === undefined ? undefined : round(actual - old) }];
    }).flat();
    const missing =
      previous &&
      (!current.complete ||
        !previous.complete ||
        Array.from(previous.models).some(
          ([key, entries]) => entries.has(code) && !current.models.get(key)?.has(code),
        ));
    return {
      code,
      unit,
      ...compare(value, before?.value),
      drivers: before ? drivers(deltas, missing) : undefined,
    };
  });
  const models = Array.from(current.models, ([key, entries]) => {
    const before = previous?.models.get(key);
    const count = entries.get(calls)?.value;
    const priorCount = before?.get(calls)?.value;
    return {
      name: key,
      ...(previous?.complete && !before && count ? { absentFromPreviousList: true } : {}),
      metrics: Array.from(entries.values(), ({ code, unit, value }) => {
        const old = before?.get(code)?.value;
        const perCall = code !== calls && count ? round(value / count) : undefined;
        const previousPerCall =
          code !== calls && priorCount && old !== undefined ? round(old / priorCount) : undefined;
        return {
          code,
          unit,
          ...compare(value, old),
          sharePercent: ratio(value, current.total.get(code)?.value),
          perCall,
          previousPerCall,
          ...(perCall !== undefined && previousPerCall && count && priorCount
            ? {
                callFactor: round(count / priorCount),
                perCallFactor: round(perCall / previousPerCall),
              }
            : {}),
          perCallDelta:
            perCall !== undefined && previousPerCall !== undefined
              ? round(perCall - previousPerCall)
              : undefined,
        };
      }),
    };
  });
  const byCalls = (item: (typeof models)[number]) =>
    item.metrics.find((entry) => entry.code === calls)?.current ?? 0;
  models.sort((left, right) => byCalls(right) - byCalls(left));
  const inactive =
    current.complete && previous?.complete
      ? Array.from(previous.models)
          .filter(([key, entries]) => !current.models.has(key) && entries.get(calls)?.value)
          .map(([key]) => key)
      : undefined;
  const trends: Row[] = data.resultByTime !== undefined ? [data] : rows(data.trends ?? []);
  // Keep group identity stable across metrics without copying workspace or key IDs.
  const distributions = trends.flatMap((trend) => {
    const dimension = trend.groupBy;
    if (dimension !== "WORKSPACE_ID" && dimension !== "API_KEY_ID") return [];
    const code = name(trend.metricCode);
    const groups = rows(trend.groupByTotal).map((entry) => {
      const value = number(entry.value);
      return {
        name: groupName(name(entry.key), dimension),
        value,
        sharePercent: ratio(value, number(trend.total)),
      };
    });
    return [{ code, dimension, groups }];
  });
  const atBillingPeak: { date: string; name: string; code: string; value: number; unit: string }[] =
    [];
  const modelPeaks: {
    date: string;
    value: number;
    name: string;
    code: string;
    unit: string;
    sharePercent?: number;
  }[] = [];
  const peaks = trends.flatMap((trend) => {
    if (trend.period !== undefined) samePeriod(trend, checkPeriod(data.period));
    const code = name(trend.metricCode);
    const expected = current.total.get(code);
    if (!expected || number(trend.total) !== expected.value) invalid();
    if (trend.unit !== undefined && metricUnit(code, trend.unit) !== expected.unit) invalid();
    const period = checkPeriod(data.period);
    const points = rows(trend.resultByTime).map((point) => {
      const date = dateOf(point.period, period);
      const value = number(point.total);
      return { date, value, point };
    });
    if (!completeDays(period, points, expected.value)) return [];
    for (const { date, value, point } of points) {
      const leader = billPeak?.leader?.name;
      if (
        trend.groupBy === "MODEL_NAME" &&
        date === billPeak?.date &&
        leader &&
        leader !== "Other" &&
        current.models.has(leader)
      ) {
        const matched = rows(point.periodDetails ?? []).find((entry) => entry.key === leader);
        const modelTotal = current.models.get(leader)?.get(code)?.value;
        if (matched && modelTotal !== undefined) {
          const amount = number(matched.value);
          if (amount < 0 || amount > value || amount > modelTotal) invalid();
          atBillingPeak.push({ code, date, unit: expected.unit, name: leader, value: amount });
        }
      }
    }
    if (trend.groupBy === "MODEL_NAME") {
      // Only trust a model trace if every day appears exactly once and its
      // sum reconciles with that model's total, not the whole account.
      const series = new Map<string, { date: string; value: number }[]>();
      for (const { date, value, point } of points) {
        for (const detail of rows(point.periodDetails ?? [])) {
          if (
            typeof detail.key !== "string" ||
            !current.models.has(detail.key) ||
            detail.value == null
          )
            continue;
          const amount = number(detail.value);
          const trace = series.get(detail.key) ?? [];
          if (amount > value) continue;
          trace.push({ date, value: amount });
          series.set(detail.key, trace);
        }
      }
      for (const [model, trace] of series) {
        const total = current.models.get(model)?.get(code)?.value;
        if (!total || !completeDays(period, trace, total)) continue;
        const peak = trace.reduce((best, point) => (point.value > best.value ? point : best));
        modelPeaks.push({
          name: model,
          code,
          unit: expected.unit,
          ...peak,
          sharePercent: ratio(peak.value, total),
        });
        daily?.set(modelSeriesKey(code, model), trace);
      }
    }
    const values = points.map(({ date, value }) => ({ date, value }));
    daily?.set(code, values);
    const peak = values.reduce((best, point) => (point.value > best.value ? point : best));
    return peak && peak.value
      ? [{ code, unit: expected.unit, ...peak, sharePercent: ratio(peak.value, expected.value) }]
      : [];
  });
  return {
    metrics,
    models,
    inactive,
    peaks,
    modelPeaks,
    atBillingPeak,
    distributions,
    completeModelList: current.complete,
  };
}

function money(data: Row) {
  const totals = data.costTotals === undefined ? data : row(data.costTotals);
  const currency = name(totals.currency);
  if (!/^[A-Z]{3}$/.test(currency)) invalid();
  return {
    currency,
    value: number(data.costTotals === undefined ? data.totalAmount : totals.amount),
  };
}
function anonymousGroups() {
  const ids = new Map<string, string>();
  return (key: string, dimension: unknown) => {
    if (key === others) return "Other";
    key = String(dimension) + ":" + key;
    if (!ids.has(key)) ids.set(key, "Group " + (ids.size + 1));
    return ids.get(key)!;
  };
}
function billGroups(raw: unknown, dimension: unknown, groupName = anonymousGroups()) {
  const seen = new Set<string>();
  return rows(raw ?? [])
    .map((entry) => {
      const key = name(entry.key);
      if (seen.has(key)) invalid();
      seen.add(key);
      const label =
        key === others ? "Other" : dimension === "BASE_MODEL" ? key : groupName(key, dimension);
      return { name: label, amount: number(entry.amount) };
    })
    .sort((left, right) => right.amount - left.amount);
}
function billFacts(
  groupName: ReturnType<typeof anonymousGroups>,
  data: Row,
  prior?: Row,
  budget?: number,
  daily?: DailySeries,
) {
  const { currency, value } = money(data);
  const before = prior ? money(prior) : undefined;
  if (before && (before.currency !== currency || prior?.groupBy !== data.groupBy)) invalid();
  const dimension =
    data.groupBy === "BASE_MODEL"
      ? "BASE_MODEL"
      : data.groupBy === "WORKSPACE_ID"
        ? "WORKSPACE_ID"
        : data.groupBy === "API_KEY_ID"
          ? "API_KEY_ID"
          : "OTHER";
  const oldGroups = billGroups(prior?.groups ?? prior?.groupByTotal, dimension, groupName);
  const groups = billGroups(data.groups ?? data.groupByTotal, dimension, groupName).map((group) => {
    const old =
      dimension !== "OTHER" && group.name !== "Other"
        ? oldGroups.find((item) => item.name === group.name)
        : undefined;
    return {
      name: group.name,
      sharePercent: ratio(group.amount, value),
      ...compare(group.amount, old?.amount),
    };
  });
  // Keep unmatched prior bills available for masking and questions, never
  // as current rows. Absence from a top-N result does not imply zero spend.
  const previousOnly =
    dimension === "BASE_MODEL"
      ? oldGroups.filter(
          (item) => item.name !== "Other" && !groups.some((group) => group.name === item.name),
        )
      : [];
  const points = rows(data.resultByTime ?? []).map((point) => {
    const total = row(point.total);
    if (total.currency !== undefined && total.currency !== currency) invalid();
    const amount = number(total.amount);
    return {
      date: dateOf(point.period, checkPeriod(data.period)),
      amount,
      sharePercent: ratio(amount, value),
      leader:
        dimension === "BASE_MODEL" ? billGroups(point.periodDetails, dimension)[0] : undefined,
    };
  });
  const values = points.map(({ date, amount }) => ({ date, value: amount }));
  const complete = completeDays(checkPeriod(data.period), values, value);
  if (complete) daily?.set("bill", values);
  return {
    currency,
    ...compare(value, before?.value),
    dimension,
    groups,
    ...(previousOnly.length ? { previousOnly } : {}),
    drivers: before
      ? drivers(
          groups,
          oldGroups.some(
            (item) => item.name === "Other" || !groups.some((group) => group.name === item.name),
          ),
        )
      : undefined,
    peak: complete ? points.sort((left, right) => right.amount - left.amount)[0] : undefined,
    ...(budget !== undefined ? { budget, budgetRemaining: round(budget - value) } : {}),
  };
}
// Standalone trend responses may already carry comparison totals. Never label
// a rolling or partial history as an adjacent full period.
function embeddedHistory(data: Row | undefined, expected: Period) {
  if (!data?.historyPeriod || data.resultByTime === undefined) return;
  const history = row(data.historyPeriod);
  const points = rows(history.resultByTime ?? []);
  if (
    !points.length ||
    points.length !== 1 + (Date.parse(expected.end) - Date.parse(expected.start)) / 86_400_000
  )
    return;
  const dates = new Set(points.map((point) => name(point.period).replace(/-/g, "")));
  if (
    dates.size !== points.length ||
    points.some(
      (_, index) =>
        !dates.has(
          new Date(Date.parse(expected.start) + index * 86_400_000)
            .toISOString()
            .slice(0, 10)
            .replace(/-/g, ""),
        ),
    )
  )
    return;
  if (!history.costTotals && history.total == null) return;
  return {
    ...history,
    period: expected,
    groupBy: data.groupBy,
    metricCode: data.metricCode,
    unit: data.unit,
  };
}
export function analyzeFacts(kind: Kind, raw: unknown, budget?: number, daily?: DailySeries) {
  const input = row(raw);
  const bundle = input[kind] === undefined ? { [kind]: input } : input;
  const { period, previousPeriod } = periods(checkPeriod(row(bundle[kind]).period));
  const get = (key: string, range: Period) =>
    bundle[key] === undefined ? undefined : samePeriod(bundle[key], range);
  if ((bundle.previousUsage && !bundle.usage) || (bundle.previousBilling && !bundle.billing))
    invalid();
  const currentUsage = get("usage", period);
  const currentBill = get("billing", period);
  const previousUsage =
    get("previousUsage", previousPeriod) ?? embeddedHistory(currentUsage, previousPeriod);
  const previousBilling =
    get("previousBilling", previousPeriod) ?? embeddedHistory(currentBill, previousPeriod);
  const groupName = anonymousGroups();
  const billing = currentBill
    ? billFacts(groupName, currentBill, previousBilling, budget, daily)
    : undefined;
  const usage = currentUsage
    ? usageFacts(groupName, currentUsage, previousUsage, billing?.peak, daily)
    : undefined;
  if (
    kind === "billing"
      ? !billing || (!billing.current && !billing.groups.some((group) => group.current))
      : !usage?.metrics.some((item) => item.current)
  ) {
    throw new BailianError(
      "No data to analyze. No model call made. / 没有可分析的数据，未调用模型。",
      ExitCode.GENERAL,
    );
  }
  return {
    kind,
    period,
    ...(previousUsage || previousBilling ? { previousPeriod } : {}),
    usage,
    billing,
  };
}
export type Facts = ReturnType<typeof analyzeFacts>;
