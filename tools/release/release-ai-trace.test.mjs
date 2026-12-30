import { expect, test } from "vite-plus/test";
import { readFileSync, mkdtempSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { createTrace } from "./release-ai-trace.mjs";

const secret = "private-canary-DO-NOT-EXPORT";
const base = Date.parse("2026-12-28T12:00:00.000Z");
function record(name, elapsed, fields) {
  const data = {
    "event.name": "codex." + name,
    "event.timestamp": new Date(base + elapsed).toISOString(),
    "conversation.id": secret,
    prompt: secret,
    output: secret,
    ...fields,
  };
  return {
    attributes: Object.entries(data).map(([key, value]) => ({
      key,
      value: { stringValue: String(value) },
    })),
  };
}
function packet(...logRecords) {
  return { resourceLogs: [{ scopeLogs: [{ logRecords }] }] };
}
function command(id, cmd, status = "in_progress") {
  return {
    id,
    type: "command_execution",
    command: "/bin/bash -lc '" + cmd + " " + secret + "'",
    status,
    aggregated_output: secret,
  };
}
test("keeps only safe categories and numeric metrics, separates model headers and streaming", () => {
  const trace = createTrace(() => base);
  trace.line(JSON.stringify({ type: "turn.started" }), 1);
  trace.line(
    JSON.stringify({ type: "item.started", item: command(secret, "git diff -- CHANGELOG.zh.md") }),
    300,
  );
  trace.line(JSON.stringify({ type: "item.started", item: command("two", "rg") }), 330);
  trace.line(
    JSON.stringify({ type: "item.completed", item: command(secret, "git diff", "completed") }),
    400,
  );
  trace.line(JSON.stringify({ type: "item.completed", item: command("two", "rg", "failed") }), 460);
  trace.line(
    JSON.stringify({
      type: "item.completed",
      item: { type: "file_change", changes: [{ path: secret, kind: secret }] },
    }),
    470,
  );
  for (const type of ["agent_message", "reasoning", "error", "__proto__", secret]) {
    trace.line(
      JSON.stringify({ type: "item.completed", item: { type, text: secret, message: secret } }),
      480,
    );
  }
  trace.line(
    JSON.stringify({
      type: "turn.completed",
      usage: {
        input_tokens: 21,
        output_tokens: 7,
        cached_input_tokens: 5,
        reasoning_output_tokens: 2,
        unknown: secret,
      },
    }),
    790,
  );
  trace.batch(
    packet(
      record("api_request", 100, { duration_ms: 60, attempt: 0, "http.response.status_code": 200 }),
      record("sse_event", 260, { "event.kind": "response.completed", duration_ms: 2 }),
      record("sse_event", 260, { "event.kind": "response.completed" }),
      record("api_request", 530, { duration_ms: 40, attempt: 0, "http.response.status_code": 503 }),
      record("api_request", 660, { duration_ms: 50, attempt: 1, "http.response.status_code": 200 }),
      record("sse_event", 760, { "event.kind": "response.completed" }),
    ),
  );
  const result = trace.report(800, true);
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(result.summary).toContain("21");
  expect(result.summary).toContain("7");
  expect(result.timeline).toContain("git diff · 中文日志");
  expect(result.timeline).toContain("rg");
  expect(result.events.filter((event) => event.type === "model")).toMatchObject([
    { at: 40, headersMs: 60, ms: 220, status: 200, retry: false },
    { at: 490, headersMs: 40, ms: 40, status: 503, retry: false },
    { at: 610, headersMs: 50, ms: 150, status: 200, retry: true },
  ]);
  expect(result.events.filter((event) => event.type === "tool")).toMatchObject([
    { at: 300, ms: 100 },
    { at: 330, ms: 130 },
  ]);
  expect(result.summary).toContain("160 ms");
  expect(result.events.at(-1)).toMatchObject({ type: "exit", ok: true, at: 800 });
});
test("partial, invalid and unknown events never become data or fabricated timings", () => {
  const trace = createTrace(() => base);
  trace.line(secret, 12);
  trace.line(JSON.stringify({ type: "item.started", item: command("one", secret) }), 13);
  trace.line(
    JSON.stringify({ type: "turn.completed", usage: { input_tokens: secret, output_tokens: -1 } }),
    14,
  );
  trace.batch(
    packet(
      record("api_request", 70, { duration_ms: 30, attempt: 0, "http.response.status_code": 200 }),
    ),
  );
  const result = trace.report(500, false);
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(result.events.find((event) => event.type === "model").ms).toBeNull();
  expect(result.events.find((event) => event.type === "tool").ms).toBeNull();
  expect(result.summary).toContain("未采集");
  expect(result.summary).toContain("失败");
});
test("trace upload is isolated, best effort and independent of the candidate and beta", () => {
  const { jobs } = parse(
    readFileSync(new URL("../../.github/workflows/publish.yml", import.meta.url), "utf8"),
  );
  const steps = jobs.generate.steps;
  const upload = steps.find((step) => step.with?.name === "release-ai-trace");
  expect(upload).toMatchObject({
    uses: "actions/upload-artifact@v7",
    "continue-on-error": true,
    with: { "retention-days": 7, "if-no-files-found": "ignore" },
  });
  expect(upload.if).toContain("always()");
  expect(upload.if).toContain("steps.agent.outputs.trace_dir != ''");
  expect(upload.with.path.trim().split("\n")).toEqual(
    ["summary.md", "timeline.md", "events.jsonl"].map(
      (name) => "${{ steps.agent.outputs.trace_dir }}/" + name,
    ),
  );
  expect(steps.find((step) => step.id === "agent").env.RELEASE_AI_TRACE).toBe("1");
  expect(steps.find((step) => step.with?.name === "release-candidate").with.path).toBe(
    "${{ runner.temp }}/release-candidate",
  );
  for (const [name, job] of Object.entries(jobs))
    if (name !== "generate")
      expect(JSON.stringify(job)).not.toMatch(/RELEASE_AI_TRACE|release-ai-trace/);
});

test("generation preserves the final message and exit result even if tracing fails", async () => {
  const { runTracedCodex } = await import("./run-traced-codex.mjs");
  const dir = mkdtempSync(join(tmpdir(), "release-test-"));
  try {
    const executable = join(dir, "codex");
    const body = join(dir, "body");
    const output = join(dir, "output");
    const summary = join(dir, "summary");
    const env = {
      PATH: process.env.PATH,
      RUNNER_TEMP: dir,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
    };
    writeFileSync(
      executable,
      `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv;
if(!args.includes('--json') || fs.readFileSync(0,'utf8')!=='input')process.exit(71);
fs.writeFileSync(args[args.indexOf('--output-last-message')+1],'approved');
console.error("${secret}");
console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"${secret}"}}));
console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:13,output_tokens:3}}));
if (args.includes("--fail"))process.exit(9);
`,
      { mode: 0o755 },
    );
    await expect(
      runTracedCodex(
        ["exec", secret, "-"],
        secret,
        { ...env, GITHUB_OUTPUT: join(dir, "missing") },
        join(dir, secret),
      ),
    ).rejects.toThrow(/^Could not run Codex$/);
    const args = ["exec", "--output-last-message", body, "-"];
    await runTracedCodex(args, "input", env, executable);
    expect(readFileSync(body, "utf8")).toBe("approved");
    expect(readFileSync(summary, "utf8")).toContain("13");
    await expect(runTracedCodex(["--fail", ...args], "input", env, executable)).rejects.toThrow(
      /9/,
    );
    const dirs = readFileSync(output, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("=")[1]);
    expect(dirs).toHaveLength(2);
    for (const folder of dirs) {
      const names = readdirSync(folder).sort();
      expect(names).toEqual(["events.jsonl", "summary.md", "timeline.md"]);
      for (const name of names)
        expect(readFileSync(join(folder, name), "utf8")).not.toContain(secret);
    }
    expect(readFileSync(join(dirs[1], "summary.md"), "utf8")).toContain("失败");
    await runTracedCodex(
      args,
      "input",
      { ...env, RUNNER_TEMP: body, GITHUB_STEP_SUMMARY: dir },
      executable,
    );
    expect(readFileSync(body, "utf8")).toBe("approved");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function detailTrace() {
  return createTrace(() => base, {
    prompt: "核对发版说明\n" + secret,
    paths: ["CHANGELOG.md", "tools/check.mjs"],
    lines: ["export const example = true;", "核对发版说明"],
    refs: ["a".repeat(40), "b".repeat(40)],
    secrets: [secret],
  });
}

test("links filtered commands, outputs, edits and progress after delayed telemetry", () => {
  const trace = detailTrace();
  for (const at of [100, 200]) {
    const item = {
      id: String(at),
      type: "command_execution",
      command: "/bin/bash -lc 'sed -n 1,3p tools/check.mjs'",
      aggregated_output: "export const example = true;\n" + secret,
      exit_code: 0,
    };
    trace.line(JSON.stringify({ type: "item.started", item }), at);
    trace.line(
      JSON.stringify({ type: "item.completed", item: { ...item, status: "completed" } }),
      at + 2,
    );
  }
  trace.line(
    JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", text: "核对发版说明\n" + secret },
    }),
    220,
  );
  trace.line(
    JSON.stringify({
      type: "item.completed",
      item: {
        type: "file_change",
        id: "edit",
        status: "completed",
        changes: [
          { path: "CHANGELOG.md", kind: "update" },
          { path: secret, kind: "add" },
        ],
      },
    }),
    230,
  );
  trace.batch(
    packet(
      ...[90, 190].map((time) =>
        record("api_request", time, {
          duration_ms: 10,
          attempt: 0,
          "http.response.status_code": 200,
        }),
      ),
    ),
  );
  const result = trace.report(280, true);
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(result.events[0].prompt).toContain("核对发版说明");
  const tools = result.events.filter((event) => event.type === "tool");
  expect(tools[1]).toMatchObject({
    request: 2,
    repeatOf: 1,
    command: "sed -n 1,3p tools/check.mjs",
    outputLines: 2,
    exitCode: 0,
  });
  expect(tools[1].output).toContain("export const example = true;");
  expect(tools[2].changes).toEqual([{ path: "CHANGELOG.md", kind: "update" }]);
  expect(result.events.find((event) => event.type === "message").text).toContain("核对发版说明");
  expect(result.timeline).toContain("tools/check.mjs");
  expect(result.summary).not.toContain("tools/check.mjs");
});

test("public artifacts exclude private content even on failure", () => {
  const trace = detailTrace();
  const privateLines = [
    "Authorization: Bearer opaque",
    "api_key=opaque",
    "https://private.invalid/?Signature=opaque",
    "opaque@example.org",
    "-----BEGIN PRIVATE KEY-----",
    "opaque",
    "-----END PRIVATE KEY-----",
    "/Users/opaque/x",
    "127.0.0.1",
    "token: opaque",
  ];
  for (const item of [
    {
      type: "command_execution",
      id: "1",
      command: "cat tools/check.mjs && env",
      aggregated_output: privateLines.join("\n"),
      exit_code: 1,
      status: "failed",
    },
    { type: "agent_message", text: privateLines.join("\n") },
    { type: "reasoning", text: "核对发版说明" },
    { type: "error", message: secret },
  ])
    trace.line(JSON.stringify({ type: "item.completed", item }), 10);
  const result = trace.report(30, false);
  expect(JSON.stringify(result)).not.toMatch(
    /opaque|private\.invalid|PRIVATE KEY|127\.0\.0\.1|DO-NOT-EXPORT/,
  );
  expect(result.events.filter((event) => event.type === "message")).toHaveLength(1);
  expect(result.events.find((event) => event.type === "tool")).toMatchObject({
    exitCode: 1,
    ok: false,
  });
});

test("safe ranges and file references remain useful without publishing incidental values", () => {
  const trace = detailTrace();
  const command = "git diff aaaaaaaa..bbbbbbbb -- tools/check.mjs";
  const messages = [
    "检查版本更新",
    "api_key: opaque",
    "密码：不应显示",
    "token = opaque",
    "Authorization: Bearer opaque",
    "https://opaque",
    "------BEGIN PRIVATE KEY-----",
    "opaque",
  ];
  for (const [index, entry] of [
    command,
    "cat tools/check.mjs",
    "rg --password opaque tools/check.mjs",
  ].entries()) {
    trace.line(
      JSON.stringify({
        type: "item.completed",
        item: {
          id: String(index),
          type: "command_execution",
          command: entry,
          status: "completed",
          aggregated_output: "+export const example = true;\nnot-committed-value",
        },
      }),
      20 + index,
    );
  }
  for (const text of messages)
    trace.line(
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }),
      40,
    );
  trace.line(
    JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "绝对禁止写入" } }),
    42,
  );
  const report = trace.report(50, true);
  expect(report.events[1].command).toBe(command);
  expect(report.events[1].output).toContain("+export const example = true;");
  expect(report.events[2].files).toEqual(["tools/check.mjs"]);
  expect(report.timeline).toContain("tools/check.mjs（2 次）");
  expect(JSON.stringify(report)).not.toMatch(/not-committed-value|opaque|不应显示|绝对禁止写入/);
});

test("records pipeline steps and CLI telemetry only when observed, with bounded output", () => {
  const trace = detailTrace();
  trace.line(
    JSON.stringify({
      type: "item.completed",
      item: {
        type: "command_execution",
        id: "one",
        status: "completed",
        command: "git show HEAD:tools/check.mjs | sed -n '1,3p'",
        aggregated_output: "export const example = true;\n".repeat(4000),
      },
    }),
    125,
  );
  trace.batch(
    packet(
      record("api_request", 100, { duration_ms: 10, attempt: 0, "http.response.status_code": 200 }),
      record("sse_event", 120, {
        "event.kind": "response.completed",
        input_token_count: 22,
        output_token_count: 5,
        cached_token_count: 17,
        reasoning_token_count: 2,
      }),
    ),
  );
  const report = trace.report(150, true);
  expect(report.events[1]).toMatchObject({
    usage: { input: 22, output: 5, cached: 17, reasoning: 2 },
  });
  expect(report.events[2].command).toContain("HEAD:tools/check.mjs | sed");
  expect(report.events[2].output).toContain("[truncated]");
  expect(report.events[2].outputLines).toBe(4000);
  expect(report.summary).not.toContain("example");
});

test("Codex 0.162.1 sends usage on a second completion, not on the timing event", () => {
  const trace = createTrace(() => base);
  trace.batch(
    packet(
      record("api_request", 100, { duration_ms: 10, attempt: 0, "http.response.status_code": 200 }),
      record("sse_event", 120, { "event.kind": "response.completed" }),
    ),
  );
  trace.batch(
    packet(
      record("sse_event", 121, {
        "event.kind": "response.completed",
        input_token_count: 123,
        output_token_count: 17,
        cached_token_count: 4,
        reasoning_token_count: 3,
      }),
      record("api_request", 200, { duration_ms: 10, attempt: 0, "http.response.status_code": 200 }),
    ),
  );
  const events = trace.report(220, true).events;
  expect(events[1]).toMatchObject({
    ms: 30,
    usage: { input: 123, output: 17, cached: 4, reasoning: 3 },
  });
  expect(events[2].usage).toBeUndefined();
});

test("classifies failures without persisting raw errors and handles untrusted item values", () => {
  const trace = detailTrace();
  trace.line(JSON.stringify({ type: "error", message: "Request timed out: " + secret }), 12);
  trace.line(
    JSON.stringify({
      type: "item.completed",
      item: {
        id: "failure",
        type: "command_execution",
        status: "failed",
        command: "cat .env",
        aggregated_output: "permission denied " + secret,
      },
    }),
    15,
  );
  const report = trace.report(80, false);
  expect(report.events[1].reason).toBe("timeout");
  expect(report.events[2].reason).toBe("permission");
  expect(JSON.stringify(report)).not.toContain(secret);
  expect(report.events[2].command).not.toContain(".env");
});

test("credential phrases are filtered before public vocabulary matching", () => {
  const trace = detailTrace();
  for (const text of [
    "密码为「示例中文口令」",
    "访问口令是模拟私有口令",
    "password is example",
    "API Key is example",
    "access token 为 example",
    "密钥：\n\n模拟内容",
    "Token Plan 支持状态查询",
  ]) {
    trace.line(
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }),
      10,
    );
  }
  const messages = trace.report(20, true).events.filter((event) => event.type === "message");
  for (const event of messages.slice(0, -1)) expect(event.text.trim()).toBe("[redacted]");
  expect(messages.at(-1).text).toContain("支持状态查询");
});

test("starts the request clock after indexing, alongside the CLI tool clock", () => {
  let now = base;
  const trace = createTrace(() => now, {
    get lines() {
      now += 2000;
      return [];
    },
    paths: [],
    refs: [],
    secrets: [],
    prompt: "生成说明",
  });
  trace.line(JSON.stringify({ type: "item.started", item: command("one", "git status") }), 100);
  trace.batch(
    packet(
      record("api_request", 2050, {
        duration_ms: 20,
        attempt: 0,
        "http.response.status_code": 200,
      }),
    ),
  );
  const events = trace.report(120, true).events;
  expect(events[1]).toMatchObject({ type: "model", at: 30, request: 1 });
  expect(events[2]).toMatchObject({ type: "tool", at: 100, request: 1 });
});
