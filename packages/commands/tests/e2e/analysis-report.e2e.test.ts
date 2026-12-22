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
    ...options,
  ]);
}
const html =
  '<!DOCTYPE html><html><head><meta charset="utf-8"><style>@page {size:A4} p {color:#143;}</style></head><body><p>  结论 &amp; 核对 M1  </p></body></html>\n';
test.each(["usage", "billing"])(
  "%s explicit direct saves the only model answer byte-for-byte",
  async (kind) => {
    const chat = answer(html);
    const result = await run(
      kind,
      "--report",
      path,
      "--report-mode",
      "direct",
      "--question",
      "Check private-model ws-test sk-abcdef",
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(chat).toHaveBeenCalledOnce();
    const request = JSON.stringify(chat.mock.calls[0]?.[0].body);
    expect(request).not.toMatch(/private-model|ws-test|sk-abcdef/);
    expect(request).toContain('"enable_thinking":true');
    expect(readFileSync(path, "utf8")).toBe(html);
    expect(JSON.parse(result.stdout)).toMatchObject({
      report: { mode: "direct", path, format: "html" },
    });
    expect(result.stdout).not.toContain("private thought");
  },
);
test("template escapes and retains prose while chart values come from evidence", async () => {
  const chat = answer(
    JSON.stringify({
      title: "原题",
      summary: "  原文 <b>结论</b> & 下一句  ",
      sections: [{ heading: "分析", body: "金额 12.50\n另起一行。", chart: "F1" }],
      next: "核查记录",
    }),
  );
  const result = await run("billing", "--report", path, "--report-mode", "template");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(chat).toHaveBeenCalledOnce();
  const document = readFileSync(path, "utf8");
  for (const text of [
    "原题",
    "  原文 &lt;b&gt;结论&lt;/b&gt; &amp; 下一句  ",
    "金额 12.50\n另起一行。",
    "核查记录",
    "12.5",
    "CNY",
  ])
    expect(document).toContain(text);
  expect(document).not.toContain("private thought");
});
test("dry-run plans the PDF without writing or calling Chat", async () => {
  const chat = answer(html);
  const pdf = join(folder, "new.pdf");
  const result = await run("billing", "--report", pdf, "--report-mode", "template", "--dry-run");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    inferenceCalls: 0,
    report: { format: "pdf", mode: "template" },
  });
  expect(existsSync(pdf)).toBe(false);
  expect(chat).not.toHaveBeenCalled();
});
test.each([
  ["--report", "bad.md"],
  ["--report-mode", "direct"],
  ["--report", "out.html", "--report-mode", "oops"],
])("rejects invalid report flags %j", async (...options) => {
  const result = await run("usage", ...options, "--dry-run");
  expect(result.exitCode, result.stderr).toBe(2);
});
test("existing file is rejected before Chat", async () => {
  const chat = answer(html);
  writeFileSync(path, "original");
  const result = await run("usage", "--report", path);
  expect(result.exitCode).not.toBe(0);
  expect(readFileSync(path, "utf8")).toBe("original");
  expect(chat).not.toHaveBeenCalled();
});
test.each([
  "<script>alert(1)</script>",
  "<img src=x>",
  "<div onclick='go()'>test</div>",
  "<style>@import 'x';</style>",
  "<style>p{background:image-set('x' 1x)}</style>",
  "<p style='background:u&#114;l(https://example.org)'>text</p>",
  "<svg></svg>",
  "<meta http-equiv='refresh' content='0;url=x'>",
])("rejects active or external HTML %s", async (part) => {
  const chat = answer(html.replace("<body>", "<body>" + part));
  const result = await run("usage", "--report", path, "--report-mode", "direct");
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(path)).toBe(false);
});
test.each([
  ["direct", html, "length"],
  ["direct", "```html\n" + html + "```", "stop"],
  ["template", '{"title":"incomplete"}', "stop"],
  [
    "template",
    '{"title":"x","summary":"y","sections":[{"heading":"h","body":"b","chart":"F999"}],"next":"z"}',
    "stop",
  ],
])("does not silently repair or retry %s", async (mode, content, finish) => {
  const chat = answer(content, finish);
  const result = await run("usage", "--report", path, "--report-mode", mode);
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(path)).toBe(false);
});

test("single group shares use the overall denominator and render a local model key", async () => {
  const data = JSON.parse(readFileSync(input, "utf8"));
  data.usage.items.push({
    model: "sk-personal-secret",
    metrics: [{ metricCode: "MODEL_USAGE_CALL_COUNT", unit: "times", value: "12" }],
  });
  writeFileSync(input, JSON.stringify(data.usage));
  const chat = answer(
    JSON.stringify({
      title: "M1",
      summary: "M1 & M2",
      sections: [{ heading: "Group", body: "Model M1", chart: "F3" }],
      next: "Next",
    }),
  );
  const result = await run("usage", "--report", path, "--report-mode", "template");
  expect(result.exitCode, result.stderr).toBe(0);
  const document = readFileSync(path, "utf8");
  expect(document).toContain("75%");
  expect(document).toContain("private-model");
  expect(document + result.stdout + JSON.stringify(chat.mock.calls)).not.toContain(
    "sk-personal-secret",
  );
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
  const chat = answer(html);
  const result = await run("billing", "--report", join(folder, "missing", "report.html"));
  expect(result.exitCode).not.toBe(0);
  expect(chat).not.toHaveBeenCalled();
});

const guidedArgs = () => ["--report", path, "--report-mode", "guided"];
const fragment =
  "<main><header><h1>M1 · 费用</h1><p>原文 &amp; {F1.current}</p></header><aside>F1.current F2.sharePercent</aside><section><h2>模型分布</h2><figure>C1</figure><p>M1 的本期金额为 {F2.current}。</p></section><footer>核对账单。</footer></main>";
test.each(["usage", "billing"])("%s defaults to guided for HTML and PDF", async (kind) => {
  const chat = answer(fragment.replace("F2.sharePercent", "F2.current"));
  const preview = await run(kind, "--report", path + ".pdf", "--dry-run");
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(JSON.parse(preview.stdout).report).toMatchObject({ format: "pdf", mode: "guided" });
  expect(chat).not.toHaveBeenCalled();
  const result = await run(kind, "--report", path);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(chat).toHaveBeenCalledOnce();
  expect(JSON.parse(result.stdout).report).toMatchObject({ format: "html", mode: "guided" });
  expect(readFileSync(path, "utf8")).toContain("private-model");
});
test("guided renders the selected chart, KPI references and model-written text in a single masked call", async () => {
  const chat = answer(fragment);
  const result = await run(
    "billing",
    ...guidedArgs(),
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
  "{F1.previous}",
  "{F88.delta}",
  "{F1.__proto__}",
  "M999",
  "95%",
  "5.0 倍",
  "增幅最大",
  "<script>alert(1)</script>",
  "<a href='file:///'>x</a>",
  "<img src='https://example.org'>",
])("guided rejects unbound, unsafe or unsupported content %s", async (part) => {
  const chat = answer(fragment.replace("原文", part));
  const result = await run("billing", ...guidedArgs());
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(path)).toBe(false);
});
test("guided rejects a chart without an evidence source", async () => {
  const chat = answer(fragment.replace("C1", "C900"));
  const result = await run("usage", ...guidedArgs());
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
  const result = await run("usage", ...guidedArgs(), "--question", "视频时长");
  expect(result.exitCode, result.stderr).toBe(0);
  const output = readFileSync(path, "utf8").replace(/<[^>]+>/g, "");
  expect(output).toMatch(/总量 28.4 倍，次数 5 倍，单次 5.68 倍/);
});

test("guided distribution shows the share of the total, not the share of the leader", async () => {
  const data = JSON.parse(readFileSync(input, "utf8"));
  data.usage.items.push({
    model: "second-model",
    metrics: [{ metricCode: "MODEL_USAGE_CALL_COUNT", unit: "times", value: 12 }],
  });
  writeFileSync(input, JSON.stringify(data.usage));
  answer(
    "<main><header><h1>量</h1><p>总共 {F1.current}</p></header><aside>F1.current F3.current</aside><section><h2>分布</h2><figure>C1</figure></section><footer>核查。</footer></main>",
  );
  const result = await run("usage", ...guidedArgs());
  expect(result.exitCode, result.stderr).toBe(0);
  const output = readFileSync(path, "utf8");
  expect(output).toContain("width:75%");
  expect(output).toContain("width:25%");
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
    const result = await run(
      "billing",
      "--report",
      join(folder, "daily-" + index + ".html"),
      "--report-mode",
      "guided",
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const body = chat.mock.calls[index]?.[0].body as { messages: { content: string }[] };
    const charts = JSON.parse(body.messages[1]!.content).charts as Record<string, { type: string }>;
    expect(Object.values(charts).some((chart) => chart.type === "series")).toBe(expected);
  }
});
test("guided rejects references to a multiplier with zero baseline", async () => {
  const { billing } = JSON.parse(readFileSync(input, "utf8"));
  const previousBilling = {
    ...billing,
    period: { start: "2026-12-03", end: "2026-12-09" },
    totalAmount: "0",
    groups: [{ key: "private-model", amount: "0" }],
  };
  writeFileSync(input, JSON.stringify({ billing, previousBilling }));
  const chat = answer(fragment.replace("F1.current", "F1.factor"));
  const result = await run("billing", ...guidedArgs());
  expect(chat).toHaveBeenCalledOnce();
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(path)).toBe(false);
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
      expect(result.exitCode).not.toBe(0);
      expect(existsSync(path)).toBe(false);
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
