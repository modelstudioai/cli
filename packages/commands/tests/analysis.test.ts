import { includeRequestedModels } from "../src/commands/analysis/billing-models.ts";
import { bindingIssue } from "../src/commands/analysis/claims.ts";
import { describe, expect, test } from "vite-plus/test";
import { evidenceLines } from "../src/commands/analysis/report.ts";
import { readAdvice } from "../src/commands/analysis/advice.ts";
import { analyzeFacts } from "../src/commands/analysis/facts.ts";
import { periods } from "../src/commands/analysis/period.ts";
import { preparePrompt } from "../src/commands/analysis/prompt.ts";

const period = { start: "2026-12-10", end: "2026-12-16" };
const previous = { start: "2026-12-03", end: "2026-12-09" };
function models(range = period, calls = 4, duration = 60) {
  return {
    period: range,
    items: [
      {
        model: "custom-model",
        attributes: ["secretId"],
        metrics: [
          { metricCode: "MODEL_USAGE_CALL_COUNT", unit: "times", value: String(calls) },
          { metricCode: "MEDIA_DURATION", unit: "seconds", value: String(duration) },
        ],
      },
    ],
  };
}
const bill = {
  period,
  groupBy: "BASE_MODEL",
  costTotals: { amount: "100.01", currency: "CNY" },
  groupByTotal: [{ key: "custom-model", amount: "80" }],
  resultByTime: Array.from({ length: 7 }, (_, index) => ({
    period: "202612" + (index + 10),
    total: { amount: index === 2 ? "80" : index === 0 ? "20.01" : "0", currency: "CNY" },
    periodDetails: index === 2 ? [{ key: "custom-model", amount: "70" }] : [],
  })),
};
describe("analysis evidence", () => {
  test("reuses exact previous periods in trend JSON but never mislabels missing days", () => {
    const dates = Array.from({ length: 7 }, (_, index) => ({
      period: "2026120" + (index + 3),
      total: { amount: "1", currency: "CNY" },
    }));
    const historyPeriod = { costTotals: { amount: "7", currency: "CNY" }, resultByTime: dates };
    expect(analyzeFacts("billing", { ...bill, historyPeriod }).billing).toMatchObject({
      previous: 7,
      delta: 93.01,
    });
    expect(
      analyzeFacts("billing", {
        ...bill,
        historyPeriod: { ...historyPeriod, resultByTime: dates.slice(1) },
      }).previousPeriod,
    ).toBeUndefined();
    const trend = {
      period,
      metricCode: "TOKEN",
      unit: "tokens",
      total: "9",
      resultByTime: [{ period: "20261210", total: "9" }],
      historyPeriod: { total: "7", resultByTime: dates.map((day) => ({ ...day, total: "1" })) },
    };
    expect(analyzeFacts("usage", trend).usage?.metrics[0]?.delta).toBe(2);
  });
  test("rejects a nested trend from a different date range", () => {
    expect(() =>
      analyzeFacts("usage", {
        ...models(),
        trends: [
          { period: previous, metricCode: "MODEL_USAGE_CALL_COUNT", total: 4, resultByTime: [] },
        ],
      }),
    ).toThrow();
  });
  test("rejects uncited text and malformed model JSON", () => {
    const prompt = preparePrompt(analyzeFacts("usage", models()), undefined, "zh-CN");
    for (const text of ["raw text", "{bad", '{"findings":[{"text":"unknown"}]}'])
      expect(readAdvice(text, prompt).findings).toEqual([]);
  });
  test("a prior drop outside the leading group offsets its increase", () => {
    const facts = analyzeFacts("billing", {
      billing: bill,
      previousBilling: {
        period: previous,
        groupBy: "BASE_MODEL",
        currency: "CNY",
        totalAmount: "87.11",
        groups: [{ key: "custom-model", amount: "50" }],
      },
    });
    expect(evidenceLines(facts, true).join("\n")).toContain("-17.1 CNY");
  });
  test("resolves values from the referenced row and rejects cross-row placeholders", () => {
    const prompt = preparePrompt(analyzeFacts("billing", bill), undefined, "zh-CN");
    const result = readAdvice(
      JSON.stringify({
        findings: [
          { text: "金额 {F1.current} 元", evidence: ["F1"] },
          { text: "金额 {F2.current} 元", evidence: ["F1"] },
          { text: "金额 {F1.secret} 元", evidence: ["F1"] },
        ],
      }),
      prompt,
    );
    expect(result.findings).toEqual([{ text: "金额 100.01 元", evidence: ["F1"] }]);
  });
  test("peak total and group share use distinct denominators", () => {
    const data = analyzeFacts("billing", { billing: bill, usage: models() });
    const text = evidenceLines(data, true).join("\n");
    expect(text).toContain("80 CNY");
    expect(text).toContain("custom-model");
    expect(text).toContain("70 CNY");
    expect(text).toContain("79.99%");
    expect(text).toContain("69.99%");
  });
  test("unsupported model arithmetic is excluded", () => {
    const prompt = preparePrompt(analyzeFacts("billing", bill), undefined, "zh-CN");
    expect(
      readAdvice(
        JSON.stringify({
          findings: [{ text: "M1 产生了 236.4 元，占 91.3%。", evidence: ["F2"] }],
        }),
        prompt,
      ).findings,
    ).toHaveLength(0);
  });
  test("default range excludes today at UTC+8 even across years", () => {
    expect(periods({}, new Date("2026-12-31T16:01:00Z"))).toEqual({
      period: { start: "2026-12-25", end: "2026-12-31" },
      previousPeriod: { start: "2026-12-18", end: "2026-12-24" },
    });
  });
  test("keeps separate units, previous values, model share and per-call data", () => {
    const facts = analyzeFacts("usage", {
      usage: models(),
      previousUsage: models(previous, 2, 10),
    });
    expect(facts.usage?.metrics).toContainEqual(
      expect.objectContaining({
        code: "MEDIA_DURATION",
        unit: "seconds",
        current: 60,
        previous: 10,
        changePercent: 500,
      }),
    );
    expect(facts.usage?.models[0]?.metrics).toContainEqual(
      expect.objectContaining({
        code: "MEDIA_DURATION",
        sharePercent: 100,
        perCall: 15,
        previousPerCall: 5,
      }),
    );
  });
  test("links bills to usage, keeps precise changes, budgets, peak and missing comparisons", () => {
    const facts = analyzeFacts(
      "billing",
      {
        billing: bill,
        previousBilling: {
          period: previous,
          groupBy: "BASE_MODEL",
          currency: "CNY",
          totalAmount: "87.11",
          groups: [],
        },
        usage: models(),
      },
      110,
    );
    expect(facts.billing).toMatchObject({
      current: 100.01,
      previous: 87.11,
      delta: 12.9,
      budgetRemaining: 9.99,
      peak: { date: "2026-12-12", amount: 80, leader: { name: "custom-model", amount: 70 } },
    });
    expect(facts.billing?.groups[0]).not.toHaveProperty("previous");
    expect(facts.usage?.models[0]?.name).toBe("custom-model");
    const prompt = preparePrompt(facts, "check custom-model", "en-US");
    const serialized = JSON.stringify(prompt.messages);
    expect(serialized).not.toMatch(/custom-model|secretId/);
    expect(prompt.restore("M1")).toBe("custom-model");
  });
  test("never sends workspace or key identifiers from a trend", () => {
    const facts = analyzeFacts("billing", { ...bill, groupBy: "WORKSPACE_ID" });
    expect(JSON.stringify(facts)).not.toContain("custom-model");
  });
  test.each([
    {},
    { period, items: [] },
    { ...models(), pagination: { page: 1, total: 10, hasMore: true } },
    { ...models(), period: { start: "bad", end: "bad" } },
    { usage: models(), previousUsage: models() },
    models(period, 0, 0),
    models(period, 1, Number.NaN),
  ])("rejects empty, invalid, partial or inconsistent data", (data) => {
    expect(() => analyzeFacts("usage", data)).toThrow();
  });
  test("never compares inconsistent periods or currency", () => {
    expect(() => analyzeFacts("billing", { billing: bill, usage: models(previous) })).toThrow();
    expect(() =>
      analyzeFacts("billing", {
        billing: bill,
        previousBilling: { period: previous, totalAmount: "10", currency: "USD" },
      }),
    ).toThrow();
  });
});

describe("drivers, peak-day evidence and grounded advice", () => {
  test("a smaller model can drive growth while another offsets it and the largest stays flat", () => {
    const distribution = (range: typeof period, amounts: number[]) => ({
      period: range,
      groupBy: "BASE_MODEL",
      currency: "CNY",
      totalAmount: amounts.reduce((sum, item) => sum + item, 0),
      groups: amounts.map((amount, index) => ({
        key: ["steady", "driver", "offset", "unknown"][index],
        amount,
      })),
    });
    const facts = analyzeFacts("billing", {
      billing: distribution(period, [1000, 500, 50, 600]),
      previousBilling: distribution(previous, [1000, 10, 100]),
    });
    expect(facts.billing?.drivers).toMatchObject({
      increase: { name: "driver", delta: 490 },
      decrease: { name: "offset", delta: -50 },
      unmatched: true,
    });
    const lines = evidenceLines(facts, true).join("\n");
    expect(lines).toContain("driver");
    expect(lines).toContain("offset");
    expect(JSON.stringify(preparePrompt(facts, undefined, "zh-CN").messages)).not.toMatch(
      /steady|driver"|offset"|unknown"/,
    );
  });
  test("model-level peak-day duration is distinct from overall duration peak", () => {
    const usage = {
      ...models(),
      trends: [
        {
          groupBy: "MODEL_NAME",
          metricCode: "MEDIA_DURATION",
          total: 60,
          resultByTime: Array.from({ length: 7 }, (_, index) => ({
            period: "202612" + (index + 10),
            total: index === 2 ? 10 : index === 3 ? 50 : 0,
            periodDetails: index === 2 ? [{ key: "custom-model", value: "8" }] : [],
          })),
        },
      ],
    };
    const facts = analyzeFacts("billing", {
      billing: bill,
      usage,
      previousUsage: models(previous, 2, 10),
    });
    expect(facts.usage?.atBillingPeak).toContainEqual({
      code: "MEDIA_DURATION",
      date: "2026-12-12",
      unit: "seconds",
      name: "custom-model",
      value: 8,
    });
    expect(facts.usage?.peaks[0]?.date).toBe("2026-12-13");
    expect(facts.usage?.models[0]?.metrics[1]?.perCallDelta).toBe(10);
    expect(facts.usage?.metrics[1]?.drivers?.increase?.delta).toBe(50);
    expect(evidenceLines(facts, true).join("\n")).toContain("8 秒");
    expect(JSON.stringify(preparePrompt(facts, undefined, "zh-CN").messages)).not.toContain(
      "custom-model",
    );
  });
  test("flat, missing and aggregated groups do not invent a numeric driver", () => {
    const facts = analyzeFacts("billing", {
      billing: {
        ...bill,
        groupByTotal: [
          { key: "DIMENSION_GROUP_OTHERS_VALUE", amount: "90" },
          { key: "custom-model", amount: 10 },
        ],
      },
      previousBilling: { ...bill, period: previous, groupByTotal: [] },
    });
    expect(facts.billing?.drivers).toEqual({ unmatched: true });
    expect(facts.billing?.groups[0]?.delta).toBeUndefined();
  });
});

describe("analysis citations", () => {
  test("retains supported numbers and uncertainty but rejects unrelated numbers, speculative causes, unknown groups and citations", () => {
    const prompt = preparePrompt(analyzeFacts("billing", bill), undefined, "zh-CN");
    const ref = Object.keys(prompt.evidence).find(
      (key) => prompt.evidence[key]?.name === "M1" && prompt.evidence[key]?.current === 80,
    )!;
    const text = JSON.stringify({
      findings: [
        { text: "M1 占本期 79.99%。", evidence: [ref] },
        { text: "无法确定 M1 是否为新接入模型。", evidence: [ref] },
        { text: "M1 占本期 27%。", evidence: [ref] },
        { text: "M1 因单价较低导致费用少。", evidence: [ref] },
        { text: "M1 涨价了。", evidence: [ref] },
        { text: "M2 费用最高。", evidence: [ref] },
        { text: "Group 1 是主因。", evidence: [ref] },
        { text: "未验证。", evidence: ["F999"] },
      ],
    });
    expect(readAdvice(text, prompt).findings.map((item) => item.text)).toEqual([
      "custom-model 占本期 79.99%。",
      "无法确定 custom-model 是否为新接入模型。",
    ]);
  });
});

test("keeps a supported conclusion even when the same response appends an unsupported claim", () => {
  const prompt = preparePrompt(analyzeFacts("billing", bill), undefined, "zh-CN");
  const advice = readAdvice(
    JSON.stringify({
      findings: [
        { text: "M1 费用为 {F2.current} 元。M1 涨价了。", evidence: ["F2"] },
        { text: "M1 占 {F2.current}%。", evidence: ["F2"] },
        { text: "M1 调用 {F2.current} 次。", evidence: ["F2"] },
      ],
    }),
    prompt,
  );
  expect(advice.findings.map((item) => item.text)).toEqual(["custom-model 费用为 80 元。"]);
});
test("a model series can distinguish increased frequency from per-call change", () => {
  const facts = analyzeFacts("usage", { usage: models(), previousUsage: models(previous, 2, 10) });
  expect(facts.usage?.models[0]?.metrics[1]).toMatchObject({ callFactor: 2, perCallFactor: 3 });
});
test("group aliases do not merge unrelated billing and usage sources", () => {
  const facts = analyzeFacts("billing", {
    billing: { ...bill, groupBy: "WORKSPACE_ID" },
    usage: {
      ...models(),
      trends: [
        {
          groupBy: "WORKSPACE_ID",
          metricCode: "MODEL_USAGE_CALL_COUNT",
          total: 4,
          groupByTotal: [
            { key: "ws-other", value: 3 },
            { key: "custom-model", value: 1 },
          ],
          resultByTime: [],
        },
      ],
    },
  });
  expect(facts.usage?.distributions[0]?.groups.map((entry) => entry.name)).toEqual([
    "Group 2",
    "Group 1",
  ]);
});
test("current shares cannot explain growth when the previous model was not observed", () => {
  const previousData = models(previous);
  previousData.items[0]!.model = "old-model";
  const prompt = preparePrompt(
    analyzeFacts("usage", { usage: models(), previousUsage: previousData }),
    undefined,
    "zh-CN",
  );
  const ref = Object.keys(prompt.evidence).find((id) => prompt.evidence[id]?.name === "M1")!;
  const result = readAdvice(
    JSON.stringify({
      findings: [
        { text: "增量主要来自 M1。", evidence: [ref] },
        { text: "M1 本期占比较高，无法确认增长量。", evidence: [ref] },
        { text: "M1 增幅最大。", evidence: [ref] },
      ],
    }),
    prompt,
  );
  expect(result.findings.map((item) => item.text)).toEqual([
    "custom-model 本期占比较高，无法确认增长量。",
  ]);
});
test("a decline in absolute language never has a second negative sign", () => {
  const prompt = preparePrompt(
    analyzeFacts("billing", {
      billing: bill,
      previousBilling: {
        ...bill,
        period: previous,
        groupByTotal: [{ key: "custom-model", amount: "99" }],
      },
    }),
    undefined,
    "zh-CN",
  );
  const result = readAdvice(
    JSON.stringify({ findings: [{ text: "M1 减少 {F2.delta} 元。", evidence: ["F2"] }] }),
    prompt,
  );
  expect(result.findings[0]?.text).toBe("custom-model 减少 19 元。");
});
test("same-model peak-day amount cannot exceed period amount", () => {
  const usage = {
    ...models(),
    trends: [
      {
        groupBy: "MODEL_NAME",
        metricCode: "MEDIA_DURATION",
        total: 100,
        resultByTime: Array.from({ length: 7 }, (_, index) => ({
          period: "202612" + (index + 10),
          total: index === 2 ? 100 : 0,
          periodDetails: index === 2 ? [{ key: "custom-model", value: "95" }] : [],
        })),
      },
    ],
  };
  usage.items.push({ ...models(period, 1, 40).items[0]!, model: "other-model" });
  expect(() => analyzeFacts("billing", { billing: bill, usage })).toThrow();
});
test("citations cannot swap models, units, currencies, or apply a period total to a day", () => {
  const prompt = preparePrompt(
    analyzeFacts("billing", {
      ...bill,
      costTotals: { amount: "200", currency: "USD" },
      groupByTotal: [
        { key: "foo", amount: "180" },
        { key: "bar", amount: "20" },
      ],
      resultByTime: Array.from({ length: 7 }, (_, index) => ({
        period: "202612" + (index + 10),
        total: { amount: index === 2 ? "50" : "25", currency: "USD" },
      })),
    }),
    undefined,
    "zh-CN",
  );
  const findings = [
    "M1 费用是 {F3.current} USD。",
    "M1 本期费用 {F2.sharePercent} 元。",
    "M1 在 {F4.date} 花了 {F2.current} USD。",
    "{F2.current} 元。",
    "M1 费用是 20 USD。",
    "M1 费用是 {F2.current} USD。",
  ].map((text) => ({ text, evidence: ["F2", "F3", "F4"] }));
  expect(
    readAdvice(JSON.stringify({ findings }), prompt).findings.map((item) => item.text),
  ).toEqual(["foo 费用是 180 USD。"]);
});
test("the aggregate reference can support the largest observed absolute increase", () => {
  const prompt = preparePrompt(
    analyzeFacts("usage", { usage: models(), previousUsage: models(previous, 2, 10) }),
    undefined,
    "zh-CN",
  );
  expect(
    readAdvice(
      JSON.stringify({
        findings: [{ text: "增长主要来自 M1，增加 {F1.increaseAmount} 次。", evidence: ["F1"] }],
      }),
      prompt,
    ).findings[0]?.text,
  ).toBe("增长主要来自 custom-model，增加 2 次。");
});

describe("multiple entities in one cited finding", () => {
  const fixture = (groupBy = "BASE_MODEL") =>
    preparePrompt(
      analyzeFacts("billing", {
        ...bill,
        groupBy,
        costTotals: { amount: "200", currency: "CNY" },
        groupByTotal: [
          { key: "alpha", amount: "180" },
          { key: "beta", amount: "20" },
        ],
      }),
      undefined,
      "zh-CN",
    );
  const read = (text: string, groupBy?: string) =>
    readAdvice(
      JSON.stringify({ findings: [{ text, evidence: ["F1", "F2", "F3"] }] }),
      fixture(groupBy),
    ).findings.map((item) => item.text);
  test.each([
    "M1 花了 200 元。",
    "M1，本期总费用为 {F1.current} 元。",
    "M1 花了 {F1.current} 元。",
    "M1 花了 {F2.current} 元，增加 {F1.current} 元。",
    "M1 cost 200 CNY.",
    "M1 花了 {F3.current} 元，M2 花了 {F2.current} 元。",
    "M1 花了 20 元，M2 花了 180 元。",
    "M1 和 M2 分别花费 20 元和 180 元。",
    "M1、M2 分别占 {F3.sharePercent}%、{F2.sharePercent}%。",
    "M1 accounted for 10%, M2 accounted for 90%.",
    "M1 花费 {F1.current} 元，M2 花费 20 元。",
    "M1 占 90%，M2 占 90%。",
  ])("does not accept values from the other row or the report total: %s", (text) =>
    expect(read(text)).toEqual([]),
  );
  test("separates a single subject from explicit totals in the same sentence", () => {
    expect(read("M1 本期费用为 {F2.current} 元，本期总费用为 {F1.current} 元。")).toEqual([
      "alpha 本期费用为 180 元，本期总费用为 200 元。",
    ]);
    expect(read("M1，本期总费用为 {F2.current} 元。")).toEqual(["alpha，本期总费用为 180 元。"]);
    expect(read("M1 花了 180 元，账单总计 {F1.current} 元。")).toEqual([
      "alpha 花了 180 元，账单总计 200 元。",
    ]);
    expect(read("本期账单 {F1.current} 元，其中 M1 花了 {F2.current} 元。")).toEqual([
      "本期账单 200 元，其中 alpha 花了 180 元。",
    ]);
    expect(read("M1 花了 180 元，占账单总额的 {F2.sharePercent}%。")).toEqual([
      "alpha 花了 180 元，占账单总额的 90%。",
    ]);
    expect(read("Group 1 花了 200 元。", "WORKSPACE_ID")).toEqual([]);
  });
  test("also binds anonymized workspaces to their own amounts", () => {
    expect(read("Group 1 花了 20 元，Group 2 花了 180 元。", "WORKSPACE_ID")).toEqual([]);
    expect(read("Group 1 花了 180 元，Group 2 花了 20 元。", "WORKSPACE_ID")).toEqual([
      "Group 1 花了 180 元，Group 2 花了 20 元。",
    ]);
  });
  test("retains valid comparisons, including separate amounts and references in the same sentence", () => {
    expect(read("M1 花了 {F2.current} 元，M2 花了 {F3.current} 元。")).toEqual([
      "alpha 花了 180 元，beta 花了 20 元。",
    ]);
    expect(read("M1 花了 180 元，M2 花了 20 元。")).toEqual([
      "alpha 花了 180 元，beta 花了 20 元。",
    ]);
    expect(read("M1 占 {F2.sharePercent}%；M2 占 10%。")).toEqual(["alpha 占 90%；beta 占 10%。"]);
  });
  test("retains the total and each subject's following change or share without crossing subjects", () => {
    expect(
      read("本期账单 {F1.current} 元，M1 花了 {F2.current} 元，M2 花了 {F3.current} 元。"),
    ).toEqual(["本期账单 200 元，alpha 花了 180 元，beta 花了 20 元。"]);
    expect(
      read("M1 花了 180 元，占 {F2.sharePercent}%；M2 花了 20 元，占 {F3.sharePercent}%。"),
    ).toEqual(["alpha 花了 180 元，占 90%；beta 花了 20 元，占 10%。"]);
    expect(
      read("M1 花了 180 元，占 {F3.sharePercent}%；M2 花了 20 元，占 {F2.sharePercent}%。"),
    ).toEqual([]);
    expect(read("M1 和 M2，花了 180 元。")).toEqual([]);
  });
  test("one bad comparison cannot suppress a separate, verifiable claim", () => {
    expect(read("M1 花了 20 元，M2 花了 180 元。M1 占 90%。")).toEqual(["alpha 占 90%。"]);
  });
});

describe("question-specific evidence", () => {
  const items = Array.from({ length: 17 }, (_, index) => ({
    model: "model-" + (index + 1),
    metrics: [{ metricCode: "MODEL_USAGE_CALL_COUNT", unit: "times", value: 17 - index }],
  }));
  test("includes named models outside the usual selection without changing totals or exposing names", () => {
    const facts = analyzeFacts("usage", { period, items });
    const prompt = preparePrompt(facts, "model-16 和 model-17 各调用了多少次？", "zh-CN");
    const payload = JSON.parse(prompt.messages[1]!.content as string);
    expect(payload.question).not.toMatch(/omitted|model-/);
    expect(prompt.restore(payload.question)).toBe("model-16 和 model-17 各调用了多少次？");
    const details = Object.values(prompt.evidence).filter((row) => row.kind === "model-usage");
    expect(details).toHaveLength(15);
    expect(prompt.evidence.F1?.current).toBe(153);
    for (const item of items.slice(-2)) {
      expect(
        details.some(
          (row) =>
            prompt.modelAliases[String(row.name)] === item.model &&
            row.current === item.metrics[0]!.value,
        ),
      ).toBe(true);
    }
  });
  test("also keeps named bill groups beyond the first ten", () => {
    const facts = analyzeFacts("billing", {
      period,
      groupBy: "BASE_MODEL",
      currency: "CNY",
      totalAmount: 153,
      groups: items.map((item) => ({ key: item.model, amount: item.metrics[0]!.value })),
    });
    const prompt = preparePrompt(facts, "model-16 的费用", "zh-CN");
    expect(
      Object.values(prompt.evidence).some(
        (row) => row.kind === "bill-group" && prompt.modelAliases[String(row.name)] === "model-16",
      ),
    ).toBe(true);
  });
  test("does not silently drop names when the question alone exceeds the detail limit", () => {
    expect(() =>
      preparePrompt(
        analyzeFacts("usage", { period, items }),
        items.map((item) => item.model).join(", "),
        "en-US",
      ),
    ).toThrow(/scope|范围/);
  });
});

describe("only reconciled days support peak claims", () => {
  const range = { start: "2026-12-10", end: "2026-12-11" };
  test.each([
    { days: [["20261210", 4]], valid: false },
    { days: [["20261210", 100]], valid: false },
    {
      days: [
        ["20261210", 4],
        ["2026-12-10", 96],
      ],
      valid: false,
    },
    {
      days: [
        ["20261210", 4],
        ["20261211", 90],
      ],
      valid: false,
    },
    {
      days: [
        ["20261211", 96],
        ["20261210", 4],
      ],
      valid: true,
    },
  ])("uses both dates and totals for usage and billing %j", ({ days, valid }) => {
    const usage = {
      period: range,
      metricCode: "MODEL_USAGE_CALL_COUNT",
      unit: "times",
      total: 100,
      resultByTime: days.map(([date, total]) => ({ period: date, total })),
    };
    const billing = {
      period: range,
      currency: "CNY",
      totalAmount: 100,
      resultByTime: days.map(([date, amount]) => ({ period: date, total: { amount } })),
    };
    const daily = new Map();
    const facts = analyzeFacts("billing", { usage, billing }, undefined, daily);
    expect(facts.billing?.current).toBe(100);
    expect(facts.usage?.metrics[0]?.current).toBe(100);
    expect(facts.billing?.peak?.date).toBe(valid ? range.end : undefined);
    expect(facts.usage?.peaks[0]?.date).toBe(valid ? range.end : undefined);
    expect(daily.size).toBe(valid ? 2 : 0);
    const rows = Object.values(preparePrompt(facts, undefined, "en-US").evidence);
    expect(rows.some((row) => String(row.kind).includes("peak"))).toBe(valid);
  });
});

test("matching a model never rewrites its alias as another model name", () => {
  const facts = analyzeFacts("usage", {
    period,
    items: ["model-long", "m1"].map((model) => ({ ...models().items[0], model })),
  });
  const prompt = preparePrompt(facts, "MODEL-LONG 本周用了多少？", "zh-CN");
  const question = JSON.parse(prompt.messages[1]!.content as string).question;
  expect(prompt.restore(question)).toBe("model-long 本周用了多少？");
});

describe("scope of numeric claims", () => {
  const usage = models();
  usage.items.push({ ...models(period, 7).items[0]!, model: "second" });
  const prompt = preparePrompt(analyzeFacts("usage", usage), "custom-model", "zh-CN");
  const own = Object.keys(prompt.evidence).find(
    (id) =>
      prompt.evidence[id]?.name === "M1" && prompt.evidence[id]?.code === "MODEL_USAGE_CALL_COUNT",
  )!;
  test.each([
    "M1 调用 {F1.current} 次。",
    "M1 调用 11 次。",
    "M1 调用 {F1.current} 次，占全部调用的一部分。",
    "本期 {F1.current} 次均来自 M1。",
  ])("rejects aggregate usage attributed to one model: %s", (text) => {
    expect(
      readAdvice(JSON.stringify({ findings: [{ text, evidence: ["F1", own] }] }), prompt).findings,
    ).toEqual([]);
  });
  test("keeps the explicitly named model's own calls", () => {
    const text = "M1 调用 {" + own + ".current} 次。";
    expect(
      readAdvice(JSON.stringify({ findings: [{ text, evidence: ["F1", own] }] }), prompt)
        .findings[0]?.text,
    ).toContain("4 次");
  });
});

test.each([
  [[65, 15], 0],
  [[35, 45], 1],
  [[65, 14], -1],
  [[65, undefined], -1],
] as const)("retains only reconciled model peaks %j", (values, peak) => {
  const range = { start: "2026-12-10", end: "2026-12-11" };
  const metricCode = "MODEL_USAGE_CALL_COUNT";
  const usage = {
    period: range,
    items: ["alpha", "beta"].map((model, index) => ({
      model,
      metrics: [{ metricCode, unit: "times", value: index ? 40 : 80 }],
    })),
    trends: [
      {
        groupBy: "MODEL_NAME",
        metricCode,
        total: 120,
        resultByTime: [range.start, range.end].map((date, index) => ({
          period: date,
          total: index ? 50 : 70,
          periodDetails:
            values[index] === undefined ? [] : [{ key: "alpha", value: values[index] }],
        })),
      },
    ],
  };
  const daily = new Map();
  const facts = analyzeFacts("usage", usage, undefined, daily);
  const prompt = preparePrompt(facts, "alpha", "zh-CN");
  const row = Object.values(prompt.evidence).find(
    (item) => item.kind === "model-peak" && item.name === "M1",
  );
  if (peak < 0) expect(row).toBeUndefined();
  else
    expect(row).toMatchObject({
      date: peak ? range.end : range.start,
      value: values[Number(peak)],
    });
  expect(JSON.stringify(prompt.messages)).not.toContain("alpha");
});

test("rejects literal period values applied to a single day in normal output", () => {
  const prompt = preparePrompt(analyzeFacts("billing", bill), undefined, "zh-CN");
  for (const text of ["M1 当天花了 80 元。", "M1 spent 80 CNY that day."]) {
    expect(
      readAdvice(JSON.stringify({ findings: [{ text, evidence: ["F2"] }] }), prompt).findings,
    ).toEqual([]);
  }
});

describe("attribution across modifiers", () => {
  const evidence = {
    F1: { kind: "usage", code: "MODEL_USAGE_CALL_COUNT", current: 100 },
    F2: { kind: "model-usage", name: "M1", code: "MODEL_USAGE_CALL_COUNT", current: 80 },
    F3: { kind: "usage-group", name: "Group 1", code: "MODEL_USAGE_CALL_COUNT", value: 60 },
    F4: {
      kind: "model-peak",
      name: "M1",
      code: "MODEL_USAGE_CALL_COUNT",
      date: "2026-12-12",
      value: 30,
    },
  };
  test.each([
    ["本期 {F1.current} 次，均来自 M1。", false],
    ["本期 {F1.current} 次，全部由 M1 产生。", false],
    ["{F1.current} calls, all from M1.", false],
    ["峰值当天，M1 调用 {F2.current} 次。", false],
    ["On the peak day, M1 had {F2.current} calls.", false],
    ["M2 在 {F4.date} 达到峰值。", false],
    ["M1 在 {F4.date} 达到峰值。", true],
    ["Group 1 当日调用 {F3.value} 次。", false],
    ["峰值当天，M1 调用 {F4.value} 次，本期调用 {F2.current} 次。", true],
    ["本期 {F2.current} 次，均来自 M1。", true],
    ["本期 {F1.current} 次，其中 M1 调用了 {F2.current} 次。", true],
  ])("validates the whole sentence %s", (text, valid) => {
    expect(bindingIssue(text, evidence) === undefined).toBe(valid);
    if (!valid) {
      const prompt = preparePrompt(analyzeFacts("usage", models()), undefined, "zh-CN");
      prompt.evidence = evidence;
      expect(
        readAdvice(
          JSON.stringify({ findings: [{ text, evidence: Object.keys(evidence) }] }),
          prompt,
        ).findings,
      ).toEqual([]);
    }
  });
});

test("masks exact model codes beside punctuation without swallowing versioned suffixes", () => {
  const prompt = preparePrompt(
    analyzeFacts("usage", models()),
    "Model:custom-model; custom-model: check usage.",
    "en-US",
  );
  expect(JSON.parse(prompt.messages[1]!.content as string).question).toBe(
    "Model:M1; M1: check usage.",
  );
});

test.each([true, false])(
  "checks previously listed daily amounts on days skipped by a supplemental query (%s)",
  async (conflict) => {
    const other = "DIMENSION_GROUP_OTHERS_VALUE";
    const extra = { key: "extra", amount: 12 };
    const costTotals = { currency: "CNY", amount: 36 };
    const input = {
      period: { start: "2026-12-10", end: "2026-12-11" },
      groupBy: "BASE_MODEL",
      costTotals,
      groupByTotal: [
        { key: "main", amount: 12 },
        { key: other, amount: 24 },
      ],
      resultByTime: [
        {
          period: "20261210",
          total: { amount: 20 },
          periodDetails: [
            { key: "main", amount: 8 },
            conflict ? extra : { key: other, amount: 12 },
          ],
        },
        {
          period: "20261211",
          total: { amount: 16 },
          periodDetails: [
            { key: "main", amount: 4 },
            { key: other, amount: 12 },
          ],
        },
      ],
    };
    await includeRequestedModels(
      "extra",
      [input],
      new Set(["extra"]),
      async () => [],
      async () => ({
        costTotals: { currency: "CNY", amount: 12 },
        groupByTotal: [extra],
        resultByTime: [{ period: "2026-12-11", total: { amount: 12 }, periodDetails: [extra] }],
      }),
    );
    const peak = analyzeFacts("billing", input).billing?.peak;
    expect(peak?.amount).toBe(20);
    expect(peak?.leader).toEqual(conflict ? undefined : { name: "Other", amount: 12 });
  },
);

describe("units from usage queries", () => {
  test("normalizes implicit counts and token spelling across models, periods and trends", () => {
    const items = [undefined, "tokens", "Tokens"].map((unit, index) => ({
      model: "model-" + index,
      metrics: [
        { metricCode: "MODEL_USAGE_CALL_COUNT", value: 2, unit: index ? "次" : undefined },
        { metricCode: "TOKEN", value: 45, unit },
      ],
    }));
    const usage = analyzeFacts("usage", {
      usage: {
        period,
        items,
        trends: [{ metricCode: "TOKEN", total: 135, unit: "TOKEN", resultByTime: [] }],
      },
      previousUsage: {
        period: previous,
        metrics: [
          { metricCode: "TOKEN", unit: "Tokens", value: 100 },
          { metricCode: "MODEL_USAGE_CALL_COUNT", unit: "times", value: 4 },
        ],
      },
    }).usage!;
    expect(usage.metrics).toMatchObject([
      { current: 6, previous: 4, unit: "times" },
      { current: 135, previous: 100, unit: "tokens" },
    ]);
  });
  test.each(["ms", undefined])("rejects unverified media units %s", (unit) => {
    const input = models();
    expect(() =>
      analyzeFacts("usage", {
        usage: input,
        previousUsage: {
          period: previous,
          metrics: [{ metricCode: "MEDIA_DURATION", value: 500, unit }],
        },
      }),
    ).toThrow();
  });
});

describe("explicit direction of signed changes", () => {
  const sample = (amount: number) =>
    preparePrompt(
      analyzeFacts("billing", {
        billing: { period, currency: "CNY", totalAmount: amount },
        previousBilling: { period: previous, currency: "CNY", totalAmount: 100 },
      }),
      undefined,
      "zh-CN",
    );
  test.each([
    [120, "费用下降了 20%。", false],
    [80, "费用增长 20 元。", false],
    [80, "费用下降了 20%。", true],
    [120, "费用增长 20 元。", true],
  ] as const)("checks the direction of an explicit literal for %i: %s", (amount, text, keep) => {
    const prompt = sample(amount);
    expect(
      readAdvice(JSON.stringify({ findings: [{ text, evidence: ["F1"] }] }), prompt).findings,
    ).toHaveLength(keep ? 1 : 0);
  });
  test.each([
    [120, "费用下降了 {F1.changePercent}%。"],
    [80, "费用增加了 {F1.delta} 元。"],
    [80, "Expenses rose by {F1.changePercent}%."],
    [120, "Costs dropped by {F1.delta} CNY."],
  ] as const)("drops reversed claims for %i: %s", (amount, text) => {
    const prompt = sample(amount);
    expect(
      readAdvice(JSON.stringify({ findings: [{ text, evidence: ["F1"] }] }), prompt).findings,
    ).toEqual([]);
    expect(bindingIssue(text, prompt.evidence)).toBe("direction");
  });
  test.each([
    [80, "费用下降了 {F1.changePercent}%。", "费用下降了 20%。"],
    [120, "费用增加 {F1.delta} 元。", "费用增加 20 元。"],
    [80, "变化率为 {F1.changePercent}%。", "变化率为 -20%。"],
    [80, "Costs fell by {F1.delta} CNY.", "Costs fell by 20 CNY."],
  ] as const)("keeps supported or neutral claims for %i: %s", (amount, text, expected) => {
    expect(
      readAdvice(JSON.stringify({ findings: [{ text, evidence: ["F1"] }] }), sample(amount))
        .findings[0]?.text,
    ).toBe(expected);
  });
});

test("keeps prior-only model amounts out of current rankings and masks names in the question", () => {
  const facts = analyzeFacts("billing", {
    billing: {
      period,
      currency: "CNY",
      totalAmount: 50,
      groupBy: "BASE_MODEL",
      groups: [{ key: "active-model", amount: 50 }],
    },
    previousBilling: {
      period: previous,
      currency: "CNY",
      totalAmount: 30,
      groupBy: "BASE_MODEL",
      groups: [{ key: "old-model", amount: 30 }],
    },
  });
  const prompt = preparePrompt(facts, "OLD-MODEL 和 active-model 的费用？", "zh-CN");
  expect(JSON.stringify(prompt.messages)).not.toMatch(/old-model|active-model/i);
  expect(prompt.modelAliases).toMatchObject({ M1: "old-model", M2: "active-model" });
  const prior = Object.values(prompt.evidence).find((row) => row.name === "M1");
  expect(prior).toMatchObject({ previous: 30, currency: "CNY" });
  expect(prior?.current).toBeUndefined();
  expect(prior?.delta).toBeUndefined();
  expect(facts.billing?.groups.map((group) => group.name)).toEqual(["active-model"]);
});
