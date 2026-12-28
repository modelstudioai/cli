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
  const trace = createTrace(base);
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
  const trace = createTrace(base);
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
