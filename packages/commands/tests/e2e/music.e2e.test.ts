import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { expect, test } from "vite-plus/test";
import {
  isBailianE2EMediaEnabled,
  isDashScopeE2EReady,
  makeE2eOutputDir,
  runCommandHelp,
  runCommandE2e,
  runCommandInProcess,
} from "./helpers.ts";
import { MUSIC_ROUTES } from "./topic-routes.ts";

const endpoint = "https://ws-demo.cn-beijing.maas.aliyuncs.com";
const path = "/api/v1/services/aigc/music-generation/music-synthesis";
const generate = ["music", "generate", "--prompt", "Instrumental"];
const query = ["music", "task", "get", "--task-id", "task-123"];
const preview = ["--dry-run", "--output", "json", "--base-url", endpoint];
const run = (args: string[]) => runCommandInProcess(MUSIC_ROUTES, args);

test("music help and required prompt", async () => {
  const help = await runCommandHelp(MUSIC_ROUTES, ["music", "generate", "--help"]);
  expect(help.stderr).toContain("--audio");
  expect(help.stderr).toContain("happyshrimp-2.0");
  expect((await run(["music", "generate", ...preview])).exitCode).toBe(2);
  expect((await run(["music", "task", "get", ...preview])).exitCode).toBe(2);
});

test("preview uses the workspace host and omits optional input", async () => {
  const result = await run([...generate, ...preview]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    endpoint: endpoint + path,
    model: "happyshrimp-2.0",
    input: { prompt: "Instrumental" },
  });
  const pending = await run([
    ...query,
    "--workspace-id",
    "ws_demo",
    "--dry-run",
    "--output",
    "json",
  ]);
  expect(pending.exitCode, pending.stderr).toBe(0);
  expect(JSON.parse(pending.stdout).endpoint).toMatch(/\/api\/v1\/tasks\/task-123$/);
});

test.each([
  "https://dashscope.aliyuncs.com",
  "https://trial.cn-beijing.maas.aliyuncs.com",
  "https://dashscope.aliyuncs.com.",
  "https://ws-demo.ap-southeast-1.maas.aliyuncs.com",
  "https://token-plan.cn-beijing.maas.aliyuncs.com",
])("rejects unsupported official host %s", async (host) => {
  for (const command of [generate, query]) {
    const result = await run([...command, "--base-url", host, "--dry-run"]);
    expect(result.exitCode, result.stderr).toBe(2);
  }
});

test.each([
  ["--download", "   "],
  ["--title", "x".repeat(51)],
  ["--lyrics", "x".repeat(5001)],
  ["--model", "unknown"],
  ["--poll-interval", "0"],
  ["--async", "--download", "song.wav"],
  ["--audio", "https://example.com/test.mp3", "--ref-audios", "[]"],
  ["--ref-audios", '[{"url":"https://example.com/test.wav","start_ms":42}]'],
  ["--audio", "data:audio/mpeg;base64,QQ=="],
  Array(4).fill(["--audio", "https://example.org/ref.wav"]).flat(),
])("invalid option %s", async (...args: string[]) => {
  const result = await run([...generate, ...args, ...preview]);
  expect(result.exitCode, result.stderr).toBe(2);
});

test("typed references carry tags and paired clip boundaries", async () => {
  const refs = [
    { url: "https://example.org/ref.wav", start_ms: 0, end_ms: 20000, tags: ["vocals"] },
  ];
  const result = await run([...generate, ...preview, "--ref-audios", JSON.stringify(refs)]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).input.ref_audios).toEqual(refs);
});

test("async submission, status, and download use the same origin without sending credentials to files", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bl-music-"));
  const audio = join(directory, "ref.wav");
  const bytes = Buffer.alloc(330000, 1);
  writeFileSync(audio, bytes);
  const requests: {
    method?: string;
    url?: string;
    auth?: string;
    async?: string | string[];
    body?: unknown;
  }[] = [];
  let status = "SUCCEEDED";
  let base = "";
  const server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      requests.push({
        method: incoming.method,
        url: incoming.url,
        auth: incoming.headers.authorization,
        async: incoming.headers["x-dashscope-async"],
        body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined,
      });
      if (incoming.url?.startsWith("/media/")) {
        outgoing.end("fixture");
        return;
      }
      outgoing.setHeader("Content-Type", "application/json");
      const task = { task_id: "task-123" };
      outgoing.end(
        JSON.stringify(
          incoming.method === "POST"
            ? { output: { ...task, task_status: "PENDING" } }
            : {
                request_id: "req-123",
                output: {
                  ...task,
                  task_status: status,
                  ...(status === "SUCCEEDED"
                    ? {
                        audio_url: base + "/media/song.mp3",
                        raw_audio_url: base + "/media/song.wav",
                      }
                    : { message: "Server message", code: "TestError" }),
                },
                usage: { song_count: 1 },
              },
        ),
      );
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const common = ["--api-key", "sk-e2e", "--base-url", base, "--output", "json", "--quiet"];
    const args = [
      ...generate,
      ...common,
      "--title",
      "Test",
      "--lyrics",
      "Line one\nLine two",
      "--watermark",
      "false",
      "--audio",
      audio,
      "--audio",
      "https://example.org/ref.mp3",
      "--async",
    ];
    const dry = await run([...args, "--dry-run"]);
    expect(dry.exitCode, dry.stderr).toBe(0);
    expect(dry.stdout).not.toContain(bytes.toString("base64").slice(0, 32));
    expect(requests).toHaveLength(0);
    const submit = await run(args);
    expect(submit.exitCode, submit.stderr).toBe(0);
    expect(JSON.parse(submit.stdout)).toMatchObject({
      task_id: "task-123",
      base_url: base,
      config: "default",
    });
    expect(requests).toEqual([
      {
        method: "POST",
        url: path,
        auth: "Bearer sk-e2e",
        async: "enable",
        body: {
          model: "happyshrimp-2.0",
          input: {
            prompt: "Instrumental",
            title: "Test",
            lyrics: "Line one\nLine two",
            ref_audios: [
              { url: "data:audio/wav;base64," + bytes.toString("base64") },
              { url: "https://example.org/ref.mp3" },
            ],
          },
          parameters: { enable_aigc_watermark: false },
        },
      },
    ]);
    const read = await run([...query, ...common]);
    expect(read.exitCode, read.stderr).toBe(0);
    expect(JSON.parse(read.stdout)).toMatchObject({
      task_status: "SUCCEEDED",
      usage: { song_count: 1 },
      raw_audio_url: base + "/media/song.wav",
    });
    expect(requests[1]).toMatchObject({
      method: "GET",
      url: "/api/v1/tasks/task-123",
      auth: "Bearer sk-e2e",
    });
    const saved = join(directory, "song.wav");
    // Real subprocess exercises file persistence and machine-readable stdout.
    const download = await runCommandE2e(MUSIC_ROUTES, [...query, ...common, "--download", saved]);
    expect(download.exitCode, download.stderr).toBe(0);
    expect(readFileSync(saved, "utf8")).toBe("fixture");
    expect(requests.at(-1)).toMatchObject({ url: "/media/song.wav", auth: undefined });
    const wait = await run([...generate, ...common, "--download", join(directory, "song.mp3")]);
    expect(wait.exitCode, wait.stderr).toBe(0);
    expect(requests.slice(-3).map((request) => request.url)).toEqual([
      path,
      "/api/v1/tasks/task-123",
      "/media/song.mp3",
    ]);
    status = "RUNNING";
    const pending = await run([...query, ...common, "--download", saved]);
    expect(JSON.parse(pending.stdout)).toMatchObject({ task_status: "RUNNING" });
    expect(requests.at(-1)?.url).toBe("/api/v1/tasks/task-123");
    for (status of ["FAILED", "CANCELED", "UNKNOWN"]) {
      const failure = await run([...generate, ...common, "--timeout", "2"]);
      expect(failure.exitCode).toBe(1);
      expect(failure.stderr + failure.stdout).toContain("task-123");
      expect(failure.stderr + failure.stdout).toContain('"message":"Server message"');
    }
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("validates local files before a missing API key can be provisioned", async () => {
  const missing = await run([...generate, "--audio", "does-not-exist.wav"]);
  expect(missing.stderr + missing.stdout).toMatch(/ENOENT/);
});

test("rejects a subscription key on a workspace host", async () => {
  const result = await run([...generate, ...preview, "--api-key", "sk-sp-test"]);
  expect(result.exitCode).toBe(2);
});

test("lookup errors in quiet JSON mode keep the submitted ID", async () => {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify(
        request.method === "POST"
          ? { output: { task_status: "PENDING", task_id: "task-123" } }
          : {},
      ),
    );
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    for (const command of [generate, query]) {
      const result = await run([
        ...command,
        "--base-url",
        origin,
        "--api-key",
        "sk-e2e",
        "--output",
        "json",
        "--quiet",
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr + result.stdout).toContain("task-123");
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

// Explicit live integration only. Submit once and re-read the same task independently.
test.skipIf(
  !isBailianE2EMediaEnabled() ||
    !isDashScopeE2EReady() ||
    !process.env.BAILIAN_WORKSPACE_ID?.trim(),
)(
  "live HappyShrimp task and MP3",
  async () => {
    const common = [
      "--workspace-id",
      process.env.BAILIAN_WORKSPACE_ID!.trim(),
      "--output",
      "json",
      "--quiet",
    ];
    const saved = join(makeE2eOutputDir("music"), "sample.mp3");
    const result = await runCommandE2e(MUSIC_ROUTES, [
      ...generate,
      ...common,
      "--timeout",
      "900",
      "--download",
      saved,
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const task = JSON.parse(result.stdout);
    expect(task.task_status).toBe("SUCCEEDED");
    expect(readFileSync(saved).length).toBeGreaterThan(0);
    const lookup = await runCommandE2e(MUSIC_ROUTES, [
      "music",
      "task",
      "get",
      "--task-id",
      task.task_id,
      ...common,
    ]);
    expect(lookup.exitCode, lookup.stderr).toBe(0);
    expect(JSON.parse(lookup.stdout)).toMatchObject({
      task_id: task.task_id,
      task_status: "SUCCEEDED",
      audio_url: expect.any(String),
    });
  },
  960000,
);
