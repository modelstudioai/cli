import { Client } from "bailian-cli-core";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi, afterEach, beforeEach } from "vite-plus/test";
import { runCommandInProcess } from "./helpers.ts";
import { USAGE_ROUTES } from "./topic-routes.ts";

let folder: string;
let path: string;
let input: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "analyze-report-"));
  path = join(folder, "report.html");
  input = join(folder, "data.json");
  const period = { start: "2026-12-10", end: "2026-12-16" };
  const metrics = [{ metricCode: "MODEL_USAGE_CALL_COUNT", unit: "times", value: "4" }];
  writeFileSync(
    input,
    JSON.stringify({
      usage: { period, items: [{ model: "private-model", metrics }] },
      billing: {
        period,
        totalAmount: "12.50",
        currency: "CNY",
        groupBy: "BASE_MODEL",
        groups: [{ key: "private-model", amount: "12.50" }],
      },
    }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});
function answer(content: string, finish_reason = "stop") {
  return vi.spyOn(Client.prototype, "requestJson").mockResolvedValue({
    choices: [{ message: { content, reasoning_content: "private thought" }, finish_reason }],
  });
}
function run(kind: string, ...options: string[]) {
  return runCommandInProcess(USAGE_ROUTES, [
    kind,
    "analyze",
    "--input",
    input,
    "--output",
    "json",
    "--api-key",
    "fake-model-key",
    "--base-url",
    "https://ws-test.cn-beijing.maas.aliyuncs.com",
    ...options,
  ]);
}
const fragment =
  "<main><header><h1>M1 · 费用</h1><p>原文 &amp; {F1.current}</p></header><aside>F1.current F2.sharePercent</aside><section><h2>模型分布</h2><figure>C1</figure><p>M1 的本期金额为 {F2.current}。</p></section><footer>核对账单。</footer></main>";
test.each(["usage", "billing"])("%s rejects a removed mode before inference", async (kind) => {
  const chat = answer(fragment);
  for (const mode of ["direct", "template", "guided"]) {
    const result = await run(kind, "--report", path, "--report-mode", mode);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stderr).toContain("--report-mode");
    expect(existsSync(path)).toBe(false);
  }
  expect(chat).not.toHaveBeenCalled();
});
test("rejects an unsupported report extension", async () => {
  const result = await run("usage", "--report", "bad.md", "--dry-run");
  expect(result.exitCode, result.stderr).toBe(2);
});
test("existing file is rejected before Chat", async () => {
  const chat = answer(fragment);
  writeFileSync(path, "original");
  const result = await run("usage", "--report", path);
  expect(result.exitCode).not.toBe(0);
  expect(readFileSync(path, "utf8")).toBe("original");
  expect(chat).not.toHaveBeenCalled();
});
test.each([
  [fragment, "length"],
  ["```html\n" + fragment + "```", "stop"],
  ["<!DOCTYPE html><html><body>Incomplete</body></html>", "stop"],
  ['{"title":"incomplete"}', "stop"],
])("does not repair or retry invalid report responses %#", async (content, finish) => {
  const chat = answer(content, finish);
  const result = await run("usage", "--report", path);
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(path)).toBe(false);
});
test("an output created during inference is never replaced", async () => {
  vi.spyOn(Client.prototype, "requestJson").mockImplementation(async () => {
    writeFileSync(path, "created while waiting");
    return { choices: [{ message: { content: fragment } }] };
  });
  const result = await run("billing", "--report", path);
  expect(result.exitCode).not.toBe(0);
  expect(readFileSync(path, "utf8")).toBe("created while waiting");
});
test("does not require qwen4-specific settings for alternate models", async () => {
  const chat = answer(fragment);
  const result = await run("billing", "--report", path, "--analysis-model", "other");
  expect(result.exitCode, result.stderr).toBe(0);
  const body = chat.mock.calls[0]?.[0].body;
  expect(body).toMatchObject({ enable_thinking: false, model: "other" });
  expect(body).not.toHaveProperty("thinking_budget");
});
test("no paid call when the destination directory is missing", async () => {
  const chat = answer(fragment);
  const result = await run("billing", "--report", join(folder, "missing", "report.html"));
  expect(result.exitCode).not.toBe(0);
  expect(chat).not.toHaveBeenCalled();
});

test.each(["usage", "billing"])(
  "%s previews PDF and generates a validated HTML report",
  async (kind) => {
    // The combined input includes both cost and calls. Select the matching metric and chart.
    const chat = answer(
      kind === "billing"
        ? fragment
        : "<main><header><h1>Calls</h1><p>Total {F3.current}</p></header><aside>F3.current F5.current</aside><section><h2>Models</h2><figure>C2</figure></section><footer>Check usage.</footer></main>",
    );
    const pdf = join(folder, "report.pdf");
    const preview = await run(kind, "--report", pdf, "--dry-run");
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout)).toMatchObject({
      inferenceCalls: 0,
      report: { format: "pdf", path: pdf, mode: "guided" },
    });
    expect(existsSync(pdf)).toBe(false);
    expect(chat).not.toHaveBeenCalled();
    const result = await run(kind, "--report", path);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(chat).toHaveBeenCalledOnce();
    expect(chat.mock.calls[0]?.[0].body).toMatchObject({
      model: "qwen4-max",
      enable_thinking: true,
      max_tokens: 4800,
    });
    expect(result.stdout).not.toContain("private thought");
    expect(JSON.parse(result.stdout).report).toMatchObject({
      format: "html",
      path,
      mode: "guided",
    });
    const document = readFileSync(path, "utf8");
    expect(document).toContain("private-model");
    expect(document).toContain(kind === "billing" ? "12.50 CNY" : "4 times");
  },
);
test("guided renders the selected chart, KPI references and model-written text in a single masked call", async () => {
  const chat = answer(fragment);
  const result = await run(
    "billing",
    "--report",
    path,
    "--question",
    "费用 private-model ws-test sk-abcdef",
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(chat).toHaveBeenCalledOnce();
  const body = JSON.stringify(chat.mock.calls[0]?.[0].body);
  expect(body).not.toMatch(/private-model|ws-test|sk-abcdef/);
  expect(body).toContain("C1");
  const document = readFileSync(path, "utf8");
  expect(document).toContain("private-model");
  expect(document).toContain("原文 &amp; ");
  expect(document).toContain("12.50");
  expect(document).toContain("<figure");
  expect(document).not.toMatch(/private thought|\{F\d+\.|预估金额/);
  expect(JSON.parse(result.stdout).report.mode).toBe("guided");
});
test.each([
  "<script>alert(1)</script>",
  "<div onclick='go()'>test</div>",
  "<style>@import 'x';</style>",
  "<style>p{background:image-set('x' 1x)}</style>",
  "<p style='background:u&#114;l(https://example.org)'>text</p>",
  "<svg></svg>",
  "<meta http-equiv='refresh' content='0;url=x'>",
  "<a href='file:///'>x</a>",
  "<img src='https://example.org'>",
])("guided rejects unsafe markup %s", async (part) => {
  const chat = answer(fragment.replace("原文", part));
  const result = await run("billing", "--report", path);
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(path)).toBe(false);
});
test.each([
  ["{F1.previous}", "reference"],
  ["{F88.delta}", "reference"],
  ["{F1.__proto__}", "number"],
  ["M999", "model"],
  ["95%", "number"],
  ["5.0 倍", "number"],
  ["增幅最大", "ranking"],
])("omits %s without losing adjacent verified prose or the chart", async (part, issue) => {
  const chat = answer(
    fragment.replace(
      "原文 &amp; {F1.current}",
      "总计 {F1.current}。不可信 " + part + "。核对分布。",
    ),
  );
  const result = await run("billing", "--report", path);
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ status: "partial", issues: [issue] });
  expect(result.stderr).toContain("ANALYSIS_PARTIAL");
  const html = readFileSync(path, "utf8");
  expect(html).toContain("总计 12.50 CNY。核对分布。");
  expect(html).toContain("<figure>");
  expect(html).toMatch(/部分解读|Partial report/);
  expect(html + result.stderr + result.stdout).not.toContain("不可信");
});
test("keeps local metrics and charts when all prose is invalid", async () => {
  const chat = answer(
    fragment.replace(/<(h1|p|h2|footer)>[^<]+<\/\1>/g, "<$1>unsafe-value {F99.current}</$1>"),
  );
  const result = await run("billing", "--report", path, "--question", "费用");
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ status: "partial", issues: ["reference"] });
  const html = readFileSync(path, "utf8");
  expect(html).toContain("部分解读");
  expect(html).toContain("12.50 元");
  expect(html).toContain("<figure>");
  expect(html).not.toMatch(/unsafe-value|<footer>|<p><\/p>|\{F99/);
});
test("a bad paragraph never hides unsafe markup", async () => {
  const chat = answer(
    fragment.replace("原文", "{F99.current}").replace("核对账单。", "<script>bad()</script>"),
  );
  const result = await run("billing", "--report", path);
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(path)).toBe(false);
});
test.each(["，", "。"])("keeps totals after a named model with %s", async (punctuation) => {
  answer(
    fragment.replace(
      "原文 &amp; {F1.current}",
      "M1 本期费用为 {F2.current}" + punctuation + "本期总费用为 {F1.current}。",
    ),
  );
  const result = await run("billing", "--report", path);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).status).toBe("ok");
  expect(readFileSync(path, "utf8")).toContain(
    "private-model 本期费用为 12.50 CNY" + punctuation + "本期总费用为 12.50 CNY。",
  );
});
test("guided rejects a chart without an evidence source", async () => {
  const chat = answer(fragment.replace("C1", "C900"));
  const result = await run("usage", "--report", path);
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(path)).toBe(false);
});
test("guided keeps call growth, duration growth and duration per call distinct", async () => {
  const series = (calls: number, seconds: number, start: string, end: string) => ({
    period: { start, end },
    items: [
      {
        model: "video",
        metrics: [
          { metricCode: "MODEL_USAGE_CALL_COUNT", unit: "times", value: calls },
          { metricCode: "MEDIA_DURATION", unit: "seconds", value: seconds },
        ],
      },
    ],
  });
  writeFileSync(
    input,
    JSON.stringify({
      usage: series(15, 426, "2026-12-10", "2026-12-16"),
      previousUsage: series(3, 15, "2026-12-03", "2026-12-09"),
    }),
  );
  answer(
    "<main><header><h1>视频</h1><p>总量 {F5.factor}，次数 {F4.factor}，单次 {F5.perCallFactor}。</p></header><aside>F4.current F5.current</aside><section><h2>两期比较</h2><figure>C1</figure></section><footer>核查用量。</footer></main>",
  );
  const result = await run("usage", "--report", path, "--question", "视频时长");
  expect(result.exitCode, result.stderr).toBe(0);
  const output = readFileSync(path, "utf8").replace(/<[^>]+>/g, "");
  expect(output).toMatch(/总量 28.4 倍，次数 5 倍，单次 5.68 倍/);
});

test("guided distribution shows the share of the total, not the share of the leader", async () => {
  const data = JSON.parse(readFileSync(input, "utf8"));
  data.usage.items.push({
    model: "sk-personal-secret",
    metrics: [{ metricCode: "MODEL_USAGE_CALL_COUNT", unit: "times", value: 12 }],
  });
  writeFileSync(input, JSON.stringify(data.usage));
  const chat = answer(
    "<main><header><h1>量</h1><p>总共 {F1.current}</p></header><aside>F1.current F3.current</aside><section><h2>分布</h2><figure>C1</figure></section><footer>核查。</footer></main>",
  );
  const result = await run("usage", "--report", path);
  expect(result.exitCode, result.stderr).toBe(0);
  const output = readFileSync(path, "utf8");
  expect(output).toContain("width:75%");
  expect(output).toContain("width:25%");
  expect(output).toContain("private-model");
  expect(output + result.stdout + JSON.stringify(chat.mock.calls)).not.toContain(
    "sk-personal-secret",
  );
});
test("guided offers daily charts only when all dates reconcile with the period total", async () => {
  const { billing } = JSON.parse(readFileSync(input, "utf8"));
  billing.period.end = "2026-12-11";
  billing.resultByTime = [
    { period: "20261210", total: { amount: "4.5" } },
    { period: "20261211", total: { amount: "8" } },
  ];
  const chat = answer(fragment);
  for (const [index, expected] of [true, false, false].entries()) {
    if (index === 1) billing.resultByTime[1].total.amount = "3";
    if (index === 2) billing.resultByTime.pop();
    writeFileSync(input, JSON.stringify(billing));
    const result = await run("billing", "--report", join(folder, "daily-" + index + ".html"));
    expect(result.exitCode, result.stderr).toBe(0);
    const body = chat.mock.calls[index]?.[0].body as { messages: { content: string }[] };
    const charts = JSON.parse(body.messages[1]!.content).charts as Record<string, { type: string }>;
    expect(Object.values(charts).some((chart) => chart.type === "series")).toBe(expected);
  }
});
test("guided omits references to a multiplier with zero baseline", async () => {
  const { billing } = JSON.parse(readFileSync(input, "utf8"));
  const previousBilling = {
    ...billing,
    period: { start: "2026-12-03", end: "2026-12-09" },
    totalAmount: "0",
    groups: [{ key: "private-model", amount: "0" }],
  };
  writeFileSync(input, JSON.stringify({ billing, previousBilling }));
  const chat = answer(fragment.replace("F1.current", "F1.factor"));
  const result = await run("billing", "--report", path);
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).issues).toContain("reference");
  expect(readFileSync(path, "utf8")).not.toContain("原文");
});

test("guided exposes the actual call multiplier on a call-count row", async () => {
  const { usage } = JSON.parse(readFileSync(input, "utf8"));
  const previousUsage = structuredClone(usage);
  previousUsage.period = { start: "2026-12-03", end: "2026-12-09" };
  previousUsage.items[0].metrics[0].value = "2";
  writeFileSync(input, JSON.stringify({ usage, previousUsage }));
  const chat = answer(
    "<main><header><h1>M1</h1><p>本期调用是上期的 {F3.callFactor}</p></header><aside>F1.current F3.callFactor</aside><section><h2>调用次数</h2><figure>C1</figure></section><footer>核查</footer></main>",
  );
  const result = await run("usage", "--report", path, "--question", "调用变化");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.stringify(chat.mock.calls[0]?.[0].body)).toContain("callFactor");
  expect(readFileSync(path, "utf8")).toContain("上期的 2 倍");
});

test.each(["Group 1", "Group 99"])(
  "guided checks anonymous labels against evidence: %s",
  async (group) => {
    const { billing } = JSON.parse(readFileSync(input, "utf8"));
    billing.groupBy = "WORKSPACE_ID";
    writeFileSync(input, JSON.stringify(billing));
    const chat = answer(fragment.replaceAll("M1", group));
    const result = await run("billing", "--report", path);
    expect(JSON.stringify(chat.mock.calls)).not.toContain("private-model");
    if (group === "Group 1") {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(readFileSync(path, "utf8")).toContain(group);
    } else {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).issues).toContain("model");
      expect(readFileSync(path, "utf8")).not.toContain(group);
    }
  },
);

test("guided supports a single current total with no comparison values", async () => {
  const { billing } = JSON.parse(readFileSync(input, "utf8"));
  delete billing.groups;
  writeFileSync(input, JSON.stringify(billing));
  answer(
    "<main><header><h1>费用</h1><p>本期 {F1.current}</p></header><aside>F1.current</aside><section><h2>账单</h2><figure>C1</figure></section><footer>核查</footer></main>",
  );
  const result = await run("billing", "--report", path, "--question", "本期费用");
  expect(result.exitCode, result.stderr).toBe(0);
  const document = readFileSync(path, "utf8");
  expect(document).toContain("12.50 元");
  expect(document).not.toContain("两期明细");
});

test("guided keeps anonymous usage group values and units in a chart", async () => {
  const { usage } = JSON.parse(readFileSync(input, "utf8"));
  usage.trends = [
    {
      groupBy: "API_KEY_ID",
      metricCode: "MODEL_USAGE_CALL_COUNT",
      groupByTotal: [{ key: "secret-key-id", value: "4" }],
      total: "4",
      resultByTime: [],
    },
  ];
  writeFileSync(input, JSON.stringify(usage));
  const chat = answer(
    "<main><header><h1>分组</h1><p>Group 1 调用 {F2.value}</p></header><aside>F1.current F2.sharePercent</aside><section><h2>分组</h2><figure>C2</figure></section><footer>核查</footer></main>",
  );
  const result = await run("usage", "--report", path, "--question", "分组");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.stringify(chat.mock.calls)).not.toContain("secret-key-id");
  const document = readFileSync(path, "utf8");
  expect(document).toContain("Group 1 调用 4 次");
  expect(document).toContain("API Key");
  expect(document).not.toContain("secret-key-id");
});

test("guided identifies the omitted count as current usage detail only", async () => {
  const { usage } = JSON.parse(readFileSync(input, "utf8"));
  usage.items = Array.from({ length: 16 }, (_, index) => ({
    ...usage.items[0],
    model: "model-" + index,
  }));
  writeFileSync(input, JSON.stringify(usage));
  const chat = answer(
    "<main><header><h1>用量</h1><p>本期明细省略 {F2.currentUsageModelsOmitted} 个模型</p></header><aside>F1.current F3.current</aside><section><h2>分布</h2><figure>C1</figure></section><footer>核查</footer></main>",
  );
  const result = await run("usage", "--report", path);
  const request = chat.mock.calls[0]?.[0].body as { messages: { content: string }[] };
  const evidence = JSON.parse(request.messages[1]!.content).evidence;
  expect(evidence.F2).toMatchObject({
    kind: "coverage",
    currentUsageModelsOmitted: 1,
    completeList: true,
  });
  expect(evidence.F2).not.toHaveProperty("omittedModels");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(readFileSync(path, "utf8")).toContain("本期明细省略 1 个模型");
});

test.each([
  ["M1 本期费用 {F3.current}，M2 本期费用 {F2.current}。", false],
  ["M1 费用 {F2.current}，占 {F3.sharePercent}。", false],
  ["M1 费用 {F1.current}。", false],
  ["M1 和 M2 分别为 {F2.current} 和 {F3.current}。", false],
  ["M1 spent {F3.current} and M2 spent {F2.current}.", false],
  ["M1 spent {F2.current} and M2 spent {F3.current}.", true],
  ["M1、M2 分别花费 {F3.current} 和 {F2.current}。", false],
  ["M1，费用为 {F1.current}。", false],
  ["M1 费用 {F2.current}，账单总额 {F1.current}。", true],
  ["M1 费用 {F2.current}，占 {F2.sharePercent}；M2 费用 {F3.current}。", true],
  ["本期账单 {F1.current}，其中 M1 为 {F2.current}、M2 为 {F3.current}。", true],
])("checks the subject of report values: %s", async (summary, valid) => {
  const { billing } = JSON.parse(readFileSync(input, "utf8"));
  billing.groups = [
    { key: "alpha", amount: "9" },
    { key: "beta", amount: "3.50" },
  ];
  writeFileSync(input, JSON.stringify(billing));
  const chat = answer(fragment.replace("原文 &amp; {F1.current}", summary));
  const result = await run("billing", "--report", path);
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).status).toBe(valid ? "ok" : "partial");
  const html = readFileSync(path, "utf8");
  expect(html).toContain("<figure>");
  expect(html.includes("</h1><p>")).toBe(valid);
});
test("checks report values for anonymized workspace groups", async () => {
  const { billing } = JSON.parse(readFileSync(input, "utf8"));
  billing.groupBy = "WORKSPACE_ID";
  billing.groups = [
    { key: "first", amount: 10 },
    { key: "second", amount: 2.5 },
  ];
  writeFileSync(input, JSON.stringify(billing));
  answer(fragment.replaceAll("M1", "Group 2"));
  const result = await run("billing", "--report", path);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).issues).toContain("subject");
  expect(readFileSync(path, "utf8")).not.toContain("Group 2 的本期金额");
});

test.each([
  ["M1 在 {F4.date} 当天花了 {F2.current}。", false],
  ["M1 本周费用 {F5.amount}。", false],
  ["M1 当日费用 {F2.current}。", false],
  ["M2 花了 {F3.current}，峰值日 {F4.date} 花了 {F5.amount}。", false],
  ["M1，本期总费用为 {F1.current}。", false],
  ["M1，本期总费用为 {F2.current}。", true],
  ["本期费用 {F2.current} 来自 M2。", false],
  ["本期费用 {F2.current}，来自 M2。", false],
  ["{F4.date} 费用为 {F2.current}，来自 M1。", false],
  ["{F2.current} was spent by M2.", false],
  ["M1 spent {F2.current} on {F4.date}.", false],
  ["M1 在 {F4.date} 当天花了 {F5.amount}。", true],
  ["本周 M1 花了 {F2.current}，峰值日 {F4.date} 花了 {F5.amount}。", true],
  ["M1 本期费用 {F2.current}，优先核查 {F4.date}。", true],
])("binds report numbers to period and subject: %s", async (text, valid) => {
  const billing = {
    period: { start: "2026-12-10", end: "2026-12-11" },
    totalAmount: 100,
    currency: "CNY",
    groupBy: "BASE_MODEL",
    groups: [
      { key: "alpha", amount: 80 },
      { key: "beta", amount: 20 },
    ],
    resultByTime: [
      { period: "20261210", total: { amount: 60 }, periodDetails: [{ key: "alpha", amount: 50 }] },
      { period: "20261211", total: { amount: 40 } },
    ],
  };
  writeFileSync(input, JSON.stringify(billing));
  answer(fragment.replace("原文 &amp; {F1.current}", text));
  const result = await run("billing", "--report", path);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).status).toBe(valid ? "ok" : "partial");
  const html = readFileSync(path, "utf8");
  expect(html).toContain("<figure>");
  expect(html.includes("</h1><p>")).toBe(valid);
  if (valid) expect(readFileSync(path, "utf8")).toMatch(/输入文件|Input file/);
});

test("live scope is shown locally with masked filters and resolved region", async () => {
  vi.spyOn(Client.prototype, "openApiJson").mockImplementation(async (opts) => ({
    Success: true,
    data:
      opts.action === "GetBillingTrend"
        ? {
            costTotals: { amount: 5, currency: "CNY" },
            groupByTotal: [{ key: "alpha", amount: 5 }],
          }
        : { list: [], totalCount: 0 },
  }));
  const chat = answer(fragment);
  const result = await runCommandInProcess(USAGE_ROUTES, [
    "billing",
    "analyze",
    "--region-id",
    "cn-beijing",
    "--workspace-id",
    "ws-privatered",
    "--api-key-id",
    "private-keyxyz",
    "--model",
    "alpha",
    "--api-key",
    "fake-key",
    "--base-url",
    "https://ws-test.cn-beijing.maas.aliyuncs.com",
    "--access-key-id",
    "fake-access",
    "--access-key-secret",
    "fake-secret",
    "--report",
    path,
    "--output",
    "json",
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  const html = readFileSync(path, "utf8");
  expect(html).toContain("cn-beijing");
  expect(html).toMatch(/Model filter.*alpha|模型筛选.*alpha/);
  expect(html).toMatch(/后付费|Postpaid/i);
  expect(html).toMatch(/…red/);
  expect(html).toMatch(/…xyz/);
  expect(html + JSON.stringify(chat.mock.calls)).not.toMatch(/ws-privatered|private-keyxyz/);
});

test("offers a chart of the selected model's own daily usage without sending raw names", async () => {
  const metricCode = "MODEL_USAGE_CALL_COUNT";
  writeFileSync(
    input,
    JSON.stringify({
      period: { start: "2026-12-10", end: "2026-12-11" },
      groupBy: "MODEL_NAME",
      unit: "times",
      metricCode,
      total: 120,
      groupByTotal: [
        { key: "alpha", value: 80 },
        { key: "beta", value: 40 },
      ],
      resultByTime: [
        {
          period: "20261210",
          total: 70,
          periodDetails: [
            { key: "alpha", value: 35 },
            { key: "beta", value: 35 },
          ],
        },
        {
          period: "20261211",
          total: 50,
          periodDetails: [
            { key: "alpha", value: 45 },
            { key: "beta", value: 5 },
          ],
        },
      ],
    }),
  );
  const chat = vi.spyOn(Client.prototype, "requestJson").mockImplementation(async (opts) => {
    const body = opts.body as { messages: { content: string }[] };
    const payload = JSON.parse(body.messages[1]!.content);
    const chart = Object.keys(payload.charts).find(
      (id) => payload.charts[id].type === "series" && payload.charts[id].title.includes("M1"),
    );
    const peak = Object.keys(payload.evidence).find(
      (id) => payload.evidence[id].kind === "model-peak" && payload.evidence[id].name === "M1",
    );
    return {
      choices: [
        {
          message: {
            content: fragment
              .replace("{F1.current}", "M1 在 {" + peak + ".date} 调用了 {" + peak + ".value}")
              .replace("F2.sharePercent", peak + ".date")
              .replace("C1", chart ?? "missing")
              .replace("M1 的本期金额为 {F2.current}。", "核对日期。"),
          },
        },
      ],
    };
  });
  const result = await run("usage", "--question", "alpha 哪天用得最多？", "--report", path);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.stringify(chat.mock.calls)).not.toContain("alpha");
  const html = readFileSync(path, "utf8");
  expect(html).toContain("alpha 在 2026-12-11 调用了 45");
  expect(html).toContain("12-10 · 35");
});

test.each([" ", "\n"])(
  "guided report rejects an explicit decrease against a positive rate (%j)",
  async (space) => {
    const data = JSON.parse(readFileSync(input, "utf8"));
    data.previousBilling = {
      ...data.billing,
      period: { start: "2026-12-03", end: "2026-12-09" },
      totalAmount: "10",
      groups: [{ key: "private-model", amount: "10" }],
    };
    writeFileSync(input, JSON.stringify(data));
    answer(
      fragment.replace("原文 &amp; {F1.current}", "费用下降了" + space + "{F1.changePercent}"),
    );
    const result = await run("billing", "--report", path);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).issues).toContain("direction");
    expect(readFileSync(path, "utf8")).not.toContain("费用下降");
  },
);

test("guided report masks a previous-only model and retains its previous value", async () => {
  const data = JSON.parse(readFileSync(input, "utf8"));
  data.previousBilling = {
    ...data.billing,
    period: { start: "2026-12-03", end: "2026-12-09" },
    totalAmount: "10",
    groups: [{ key: "prior-only", amount: "10" }],
  };
  writeFileSync(input, JSON.stringify(data));
  const chat = answer(fragment.replace("原文 &amp; {F1.current}", "M2 上期费用为 {F3.previous}"));
  const result = await run(
    "billing",
    "--report",
    path,
    "--question",
    "private-model 和 prior-only 的费用？",
  );
  expect(JSON.stringify(chat.mock.calls[0]![0].body)).not.toMatch(/private-model|prior-only/);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(readFileSync(path, "utf8")).toContain("prior-only 上期费用为 10.00 元");
});

test("plain analysis marks the kept response partial when one sentence was omitted", async () => {
  const chat = answer(
    JSON.stringify({
      findings: [
        { text: "本期账单 {F1.current} 元。M1 花费 {F1.current} 元。", evidence: ["F1", "F2"] },
      ],
    }),
  );
  const result = await run("billing");
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    status: "partial",
    analysis: "本期账单 12.5 元。",
  });
  expect(result.stderr).toContain("ANALYSIS_PARTIAL");
});

test("does not reattribute a share when dropping the sentence introducing its owner", async () => {
  const { billing } = JSON.parse(readFileSync(input, "utf8"));
  billing.groups = [
    { key: "alpha", amount: 10 },
    { key: "beta", amount: 2.5 },
  ];
  writeFileSync(input, JSON.stringify(billing));
  answer(
    fragment.replace(
      "原文 &amp; {F1.current}",
      "M1 花了 {F2.current}。M2 花了 {F99.current}。它占总额 {F3.sharePercent}。M2 本期费用 {F3.current}。",
    ),
  );
  const result = await run("billing", "--report", path);
  expect(result.exitCode, result.stderr).toBe(0);
  const html = readFileSync(path, "utf8");
  expect(html).toContain("alpha 花了 10.00 CNY。");
  expect(html).not.toContain("它占总额");
  expect(html).toContain("beta 本期费用 2.50 CNY。");
  expect(JSON.parse(result.stdout).status).toBe("partial");
});
