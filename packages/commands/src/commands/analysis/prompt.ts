import { replaceModels } from "./model-names.ts";
import { BailianError, ExitCode, type Language, type ChatMessage } from "bailian-cli-core";
import type { Facts } from "./facts.ts";

export type Evidence = Record<string, Record<string, string | number | boolean | undefined>>;
export function preparePrompt(
  facts: Facts,
  question: string | undefined,
  language: Language,
  live = false,
  identifiers: string[] = [],
) {
  const aliases = new Map<string, string>();
  const alias = (name: string) => {
    if (!aliases.has(name)) aliases.set(name, "M" + (aliases.size + 1));
    return aliases.get(name)!;
  };
  // Each citation resolves to exactly the aggregate sent to Chat. No raw rows or IDs.
  const evidence: Evidence = {};
  let count = 0;
  const add = (kind: string, fields: Evidence[string]) => {
    evidence["F" + ++count] = { kind, ...fields };
  };
  const bill = facts.billing;
  const usage = facts.usage;
  let task = question?.trim();
  const important = new Set<string>();
  if (task) {
    for (const id of identifiers) if (id.trim()) task = task.replaceAll(id.trim(), "[redacted]");
    const known = new Set([
      ...(usage?.models ?? []).map((item) => item.name),
      ...(usage?.inactive ?? []),
      ...(bill?.previousOnly ?? []).map((item) => item.name),
      ...(bill?.dimension === "BASE_MODEL" ? bill.groups.map((item) => item.name) : []),
    ]);
    if (bill?.peak?.leader) known.add(bill.peak.leader.name);
    task = replaceModels(task, known, (name) => {
      important.add(name);
      return alias(name);
    });
  }
  const asked = new Set(important);
  const priority = (name?: string) => {
    if (name) important.add(name);
  };
  if (bill) {
    const label = (name: string) =>
      bill.dimension === "BASE_MODEL" && name !== "Other" ? alias(name) : name;
    const {
      currency,
      current,
      previous,
      delta,
      changePercent,
      dimension,
      budget,
      budgetRemaining,
    } = bill;
    add("bill", {
      currency,
      current,
      previous,
      delta,
      changePercent,
      dimension,
      budget,
      budgetRemaining,
      unmatched: bill.drivers?.unmatched,
    });
    if (dimension === "BASE_MODEL") {
      priority(bill.drivers?.increase?.name);
      priority(bill.drivers?.decrease?.name);
      priority(bill.peak?.leader?.name);
    }
    const groups = bill.groups.filter((group, index) => index < 10 || important.has(group.name));
    for (const group of groups) {
      add("bill-group", { ...group, name: label(group.name), currency });
    }
    for (const group of bill.previousOnly ?? []) {
      if (asked.has(group.name)) {
        add("previous-bill-group", { name: alias(group.name), previous: group.amount, currency });
      }
    }
    if (bill.peak) {
      const { date, amount, sharePercent, leader } = bill.peak;
      add("bill-peak", { date, amount, sharePercent, currency });
      if (leader)
        add("bill-peak-group", { date, name: label(leader.name), amount: leader.amount, currency });
    }
  }
  if (usage) {
    for (const item of usage.atBillingPeak)
      add("usage-on-bill-peak", { ...item, name: alias(item.name) });
    for (const metric of usage.metrics) {
      const { drivers, ...totals } = metric;
      add("usage", {
        ...totals,
        unmatched: drivers?.unmatched,
        ...(drivers?.increase
          ? {
              largestMatchedIncrease: alias(drivers.increase.name),
              increaseAmount: drivers.increase.delta,
            }
          : {}),
        ...(drivers?.decrease
          ? {
              largestMatchedDecrease: alias(drivers.decrease.name),
              decreaseAmount: drivers.decrease.delta,
            }
          : {}),
      });
      priority(drivers?.increase?.name);
      priority(drivers?.decrease?.name);
    }
    for (const peak of usage.peaks) add("usage-peak", peak);
    for (const distribution of usage.distributions) {
      for (const group of distribution.groups.slice(0, 10))
        add("usage-group", {
          code: distribution.code,
          dimension: distribution.dimension,
          ...group,
        });
    }
    const byName = new Map(usage.models.map((item) => [item.name, item]));
    for (const metric of usage.metrics) {
      const values = usage.models.map((item) => ({
        name: item.name,
        value: item.metrics.find((entry) => entry.code === metric.code)?.current ?? 0,
      }));
      for (const item of values.sort((left, right) => right.value - left.value).slice(0, 3))
        if (item.value) priority(item.name);
    }
    if (bill?.dimension === "BASE_MODEL")
      for (const item of bill.groups.slice(0, 10)) priority(item.name);
    for (const name of byName.keys()) priority(name);
    const selected = [...important].filter((name) => byName.has(name)).slice(0, 15);
    add("coverage", {
      completeList: usage.completeModelList,
      omittedModels: byName.size - selected.length,
    });
    for (const name of selected) {
      const item = byName.get(name)!;
      for (const metric of item.metrics)
        add("model-usage", {
          name: alias(name),
          ...metric,
          absentFromPreviousList: item.absentFromPreviousList,
        });
    }
    for (const metric of usage.metrics) {
      const ranked = usage.modelPeaks
        .filter((item) => item.code === metric.code && selected.includes(item.name))
        .sort((left, right) => {
          const amount = (model: string) =>
            byName.get(model)?.metrics.find((row) => row.code === metric.code)?.current ?? 0;
          return amount(right.name) - amount(left.name);
        });
      for (const peak of ranked.filter((item, index) => index < 3 || asked.has(item.name))) {
        add("model-peak", { ...peak, name: alias(peak.name) });
      }
    }
    const inactive = [...(usage.inactive ?? [])].sort(
      (left, right) => Number(aliases.has(right)) - Number(aliases.has(left)),
    );
    for (const name of inactive.slice(0, 15))
      add("absent-from-current-list", { name: alias(name) });
  }
  for (const entry of Object.values(evidence)) {
    if (
      entry.unit &&
      !/^(times|tokens?|seconds?|images?|characters?|pages?|count|次|个|张|秒|页|字符)$/i.test(
        String(entry.unit),
      )
    )
      delete entry.unit;
  }
  if (Buffer.byteLength(JSON.stringify(evidence)) > 32768)
    throw new BailianError("Narrow the scope before analysis. / 请缩小分析范围。", ExitCode.USAGE);
  const redact = (value: string) =>
    value.replace(
      /(?:sk-|LTAI|ws-|wksp-|Bearer\s+)[a-zA-Z0-9_.-]+|[\w.+-]+@[\w.-]+\.\w+|\b\d{12,}\b/gi,
      "[redacted]",
    );
  if (task) task = redact(task);
  const focus =
    facts.kind === "billing"
      ? "Explain net bill changes using comparable group deltas and offsets, separately from largest current amount. Link usage only for identical model aliases. Distinguish peak-day figures from period totals and media duration from calls."
      : "Explain changes in online usage, concentration, peak days and per-call changes. Keep units separate. Never infer charges.";
  const context = [
    "Analyze Alibaba Cloud Model Studio aggregates. Answer the question directly. If absent, explain the main change. Use only the evidence provided.",
    focus,
    "A model-peak is for one named model only. Its share is of that model’s own period total. A usage-peak is for all selected models combined. If no model-peak is provided, do not infer one from a usage-peak.",
    live
      ? "Postpaid bills and online usage have different coverage."
      : "Do not assume billing type, filters or complete coverage.",
    "A missing previous value is unknown, never zero. Distinguish current concentration from measured growth. A model missing from a list does not imply new activation. Do not claim business causes, activation, unit prices, discounts, actual payment, free quota or misconfiguration. If asked, explain that those facts are unavailable. Do not infer trends from a single peak.",
  ];
  const system = [
    ...context,
    'Return one JSON object only: {"findings":[{"text":"...","evidence":["F1","F2"]}],"checks":["..."]}. First finding answers the question. Give up to 3 further short observations, one claim each, citing all supporting IDs. Do not repeat fields like unmatched in prose. Keep model aliases like M1 unchanged. No commands or checklists in text.',
    "Use exact references {F1.current}, {F2.date}, {F3.sharePercent}% for values when present in the cited row. CLI formats them. Never calculate or type new numbers. State uncertainties clearly.",
    "Do not rank the relative importance of frequency versus per-call growth. When both changed, report both callFactor and perCallFactor as multiples of the prior period (not percentages). Keep each finding to one sentence. State dates and quantities with the correct units. No internal field names, bullets, disclaimers or checklists in the prose.",
    "For usage growth questions, lead with largestMatchedIncrease and its absolute delta within matched rows, then separately describe models with high current shares and missing prior amounts. Never rank growth rates. sharePercent is CURRENT share only, never share of the increase. For billing growth include the largest comparable change and offset.",
    "Each numeric claim must identify exactly one model or group and cite its own row. Give separate findings for different entities. Keep period totals separate from model amounts. Never assign values by position in a list.",
    "Select up to two relevant checks: sources, peak-day, call-volume, media-duration, tokens-per-call" +
      (bill ? ", billing-details" : "") +
      (bill?.budget !== undefined ? ", budget" : "") +
      ".",
    language === "zh-CN" || /[\u4e00-\u9fff]/.test(task ?? "")
      ? "请用简体中文。每条只写一句话，最多 4 条，每条不超过 90 个汉字。正文用次、秒、元、Token 等自然单位。首条直接回答用户的问题，后续分别给主要模型、峰值日、或变化依据。未知价格和额度不能归因。不要把周期总量当作单日量。排查步骤只放 checks。不要出现原始字段名。上期没有记录的模型只说本期占比，严禁断言它们带来增长。问用量增长时，首句先讲两期均有记录的模型中谁增加最多及其增量，区分增量与增幅。若询问价格或额度，首句先说明无法判断。"
      : "Use the language of the question, default English.",
  ].join("\n");
  const messages: ChatMessage[] = [
    { role: "system", content: system },
    {
      role: "user",
      content: JSON.stringify({
        question: task,
        period: facts.period,
        previousPeriod: facts.previousPeriod,
        evidence,
      }),
    },
  ];
  const reverse = new Map([...aliases].map(([name, id]) => [id, name]));
  const restore = (text: string) => text.replace(/\bM\d+\b/g, (id) => reverse.get(id) ?? id);
  return {
    messages,
    restore,
    evidence,
    context,
    modelAliases: Object.fromEntries(
      [...reverse].map(([id, name]) => [
        id,
        identifiers.includes(name) ? "[redacted]" : redact(name),
      ]),
    ),
  };
}
