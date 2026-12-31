import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { httpTransport } from "bailian-cli-core";
import { expect, test, vi } from "vite-plus/test";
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
const ref = ["music", "ref", "--prompt", "Instrumental"];
const edit = ["music", "edit", "--prompt", "Rearrange audio 1"];
const audioArgs = ["--audio", "https://example.org/source.wav"];
const query = ["music", "task", "get", "--task-id", "task-123"];
const preview = ["--dry-run", "--output", "json", "--base-url", endpoint];
const run = (args: string[]) => runCommandInProcess(MUSIC_ROUTES, args);

test("music help and required prompt", async () => {
  const help = await runCommandHelp(MUSIC_ROUTES, ["music", "generate", "--help"]);
  expect(help.stderr).not.toContain("--audio");
  expect(help.stderr).not.toContain("--ref-audios");
  expect(help.stderr).toContain("happyshrimp-2.0");
  expect(help.stderr).toContain("--out");
  expect(help.stderr).toContain("--out-dir");
  expect(help.stderr).toContain("--force");
  expect(help.stderr).toContain("--no-download");
  expect((await run(["music", "generate", ...preview])).exitCode).toBe(2);
  expect((await run(["music", "task", "get", ...preview])).exitCode).toBe(2);
  const queryHelp = await runCommandHelp(MUSIC_ROUTES, ["music", "task", "get", "--help"]);
  expect(queryHelp.stderr).toContain("--download");
  expect(queryHelp.stderr).toContain("--force");
  expect(queryHelp.stderr).toContain("task download");
  expect(
    (await run(["music", "task", "get", "--task-id", "task-123", "--download", "   ", ...preview]))
      .exitCode,
  ).toBe(2);
  expect(
    (await run(["music", "task", "get", "--task-id", "task-123", "--force", ...preview])).exitCode,
  ).toBe(2);
});

test("preview uses the workspace host and omits optional input", async () => {
  const result = await run([...generate, ...preview]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    endpoint: endpoint + path,
    model: "happyshrimp-2.0",
    input: { prompt: "Instrumental" },
    parameters: { enable_aigc_watermark: true },
  });
  const lookup = await run([...query, ...preview]);
  expect(lookup.exitCode, lookup.stderr).toBe(0);
  expect(JSON.parse(lookup.stdout).endpoint).toBe(endpoint + "/api/v1/tasks/task-123");
});

const submissions = [generate, [...ref, ...audioArgs], [...edit, ...audioArgs]];
const commands = [...submissions, query];

test("music uses model authentication flags only", async () => {
  for (const command of commands) {
    const help = await runCommandHelp(MUSIC_ROUTES, [
      ...command.slice(
        0,
        command.findIndex((value) => value.startsWith("--")),
      ),
      "--help",
    ]);
    expect(help.stderr).not.toContain("--workspace-id");
    expect(help.stderr).toContain("--base-url");
    const invalid = await run([...command, ...preview, "--workspace-id", "ws-demo"]);
    expect(invalid.exitCode, invalid.stderr).toBe(2);
    expect(invalid.stderr).toContain("--workspace-id");
  }
});

test("music distinguishes text generation from reference and editing inputs", async () => {
  for (const input of [audioArgs, ["--ref-audios", '[{"url":"https://example.org/a.wav"}]']]) {
    expect((await run([...generate, ...input, ...preview])).exitCode).toBe(2);
  }
  for (const command of [ref, edit]) {
    const missing = await run([...command, ...preview]);
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toContain("--audio");
    expect(missing.stderr).toContain("--ref-audios");
    const help = await runCommandHelp(MUSIC_ROUTES, [...command.slice(0, 2), "--help"]);
    expect(help.stderr).toContain("--audio");
    expect(help.stderr).toContain("--ref-audios");
  }
});

test("music uses profile watermark and honors explicit overrides on every submission", async ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(join(tmpdir(), "bl-music-profile-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(
    join(directory, "config.json"),
    JSON.stringify({ watermark: false, base_url: endpoint, telemetry: false }),
  );
  for (const command of submissions) {
    for (const enabled of [false, true]) {
      const result = await runCommandInProcess(
        MUSIC_ROUTES,
        [...command, "--dry-run", "--output", "json", ...(enabled ? ["--watermark", "true"] : [])],
        { BAILIAN_CONFIG_DIR: directory, DASHSCOPE_BASE_URL: "" },
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        endpoint: endpoint + path,
        parameters: { enable_aigc_watermark: enabled },
      });
    }
  }
});

test.for([
  { console_region: "ap-southeast-1" },
  { console_region: "cn-beijing", base_url: "https://dashscope.aliyuncs.com" },
])(
  "music rejects incompatible Console profiles before automatic key creation %j",
  async (profile, { onTestFinished }) => {
    const directory = mkdtempSync(join(tmpdir(), "bl-music-region-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const fetch = vi
      .spyOn(httpTransport, "fetch")
      .mockRejectedValue(new Error("Unexpected request"));
    onTestFinished(() => fetch.mockRestore());
    const config = JSON.stringify({
      ...profile,
      access_token: "offline-console-token",
      workspace_id: "ws-demo",
      telemetry: false,
    });
    const file = join(directory, "config.json");
    writeFileSync(file, config);
    const env = { BAILIAN_CONFIG_DIR: directory, DASHSCOPE_API_KEY: "", DASHSCOPE_BASE_URL: "" };
    for (const command of commands) {
      const result = await runCommandInProcess(MUSIC_ROUTES, command, env, {
        modelKeyProvisioning: true,
      });
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stderr).toContain("--base-url");
    }
    const explicit = await runCommandInProcess(
      MUSIC_ROUTES,
      [...generate, ...preview, "--api-key", "sk-test"],
      env,
      { modelKeyProvisioning: true },
    );
    expect(explicit.exitCode, explicit.stderr).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(readFileSync(file, "utf8")).toBe(config);
  },
);

test.each([
  "https://dashscope.aliyuncs.com",
  "https://trial.cn-beijing.maas.aliyuncs.com",
  "https://dashscope.aliyuncs.com.",
  "https://ws-demo.ap-southeast-1.maas.aliyuncs.com",
  "https://token-plan.cn-beijing.maas.aliyuncs.com",
])("rejects unsupported official host %s", async (host) => {
  for (const command of commands) {
    const result = await run([...command, "--base-url", host, "--dry-run"]);
    expect(result.exitCode, result.stderr).toBe(2);
  }
});

test.each([
  ["--download", "   "],
  ["--out", "   "],
  ["--title", "x".repeat(51)],
  ["--lyrics", "x".repeat(5001)],
  ["--model", "unknown"],
  ["--poll-interval", "0"],
  ["--async", "--download", "song.wav"],
  ["--async", "--out", "song.mp3"],
  ["--async", "--no-download"],
  ["--no-download", "--download", "song.mp3"],
  ["--async", "--poll-interval", "2"],
])("invalid submission option %s", async (...args: string[]) => {
  for (const command of submissions) {
    const result = await run([...command, ...args, ...preview]);
    expect(result.exitCode, result.stderr).toBe(2);
  }
});

test.each([
  [
    "--audio",
    "https://example.com/test.mp3",
    "--ref-audios",
    '[{"url":"https://example.org/a.wav"}]',
  ],
  ["--ref-audios", '[{"url":"https://example.com/test.wav","start_ms":42}]'],
  ["--audio", "data:audio/mpeg;base64,QQ=="],
  Array(4).fill(["--audio", "https://example.org/ref.wav"]).flat(),
])("invalid audio option %s", async (...args: string[]) => {
  for (const command of [ref, edit]) {
    const result = await run([...command, ...args, ...preview]);
    expect(result.exitCode, result.stderr).toBe(2);
  }
});

test("music inputs cannot double as the output file", async ({ onTestFinished }) => {
  const directory = mkdtempSync(join(tmpdir(), "bl-music-source-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const source = join(directory, "track.wav");
  writeFileSync(source, Buffer.alloc(330000));
  for (const command of [ref, edit]) {
    for (const input of [
      ["--audio", source],
      ["--ref-audios", JSON.stringify([{ url: source }])],
    ]) {
      const result = await run([...command, ...input, "--download", source, ...preview]);
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stderr).toMatch(/--download|--out/);
      const valid = await run([
        ...command,
        ...input,
        "--download",
        join(directory, "new.wav"),
        ...preview,
      ]);
      expect(valid.exitCode, valid.stderr).toBe(0);
    }
  }
});

test("typed references carry tags and paired clip boundaries", async () => {
  const refs = [
    { url: "https://example.org/ref.wav", start_ms: 0, end_ms: 20000, tags: ["vocals"] },
  ];
  const result = await run([...edit, ...preview, "--ref-audios", JSON.stringify(refs)]);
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
      ...ref,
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
      artifacts: [
        { url: base + "/media/song.mp3", format: "mp3" },
        { url: base + "/media/song.wav", format: "wav" },
      ],
    });
    expect(requests[1]).toMatchObject({
      method: "GET",
      url: "/api/v1/tasks/task-123",
      auth: "Bearer sk-e2e",
    });
    const querySaved = join(directory, "from-get.wav");
    const queryDownload = await run([...query, ...common, "--download", querySaved]);
    expect(queryDownload.exitCode, queryDownload.stderr).toBe(0);
    expect(readFileSync(querySaved, "utf8")).toBe("fixture");
    expect(JSON.parse(queryDownload.stdout).artifacts?.[0]).toMatchObject({ status: "saved" });
    const saved = join(directory, "song.wav");
    // Real subprocess exercises file persistence and machine-readable stdout.
    const waitWav = await runCommandE2e(MUSIC_ROUTES, [
      ...generate,
      ...common,
      "--download",
      saved,
    ]);
    expect(waitWav.exitCode, waitWav.stderr).toBe(0);
    expect(readFileSync(saved, "utf8")).toBe("fixture");
    expect(requests.at(-1)).toMatchObject({ url: "/media/song.wav", auth: undefined });
    const wait = await run([...generate, ...common, "--download", join(directory, "song.mp3")]);
    expect(wait.exitCode, wait.stderr).toBe(0);
    expect(JSON.parse(wait.stdout).artifacts?.[0]).toMatchObject({ status: "saved" });
    expect(readFileSync(join(directory, "song.mp3"), "utf8")).toBe("fixture");
    expect(requests.slice(-3).map((request) => request.url)).toEqual([
      path,
      "/api/v1/tasks/task-123",
      "/media/song.mp3",
    ]);
    status = "RUNNING";
    const pending = await run([...query, ...common]);
    expect(JSON.parse(pending.stdout)).toMatchObject({ task_status: "RUNNING" });
    expect(requests.at(-1)?.url).toBe("/api/v1/tasks/task-123");
    for (status of ["FAILED", "CANCELED", "UNKNOWN"]) {
      const failure = await run([...generate, ...common, "--timeout", "2"]);
      expect(failure.exitCode).toBe(1);
      expect(failure.stderr + failure.stdout).toContain("task-123");
      expect(failure.stderr + failure.stdout).toContain("Server message");
      const body = JSON.parse(failure.stdout) as {
        artifacts?: Array<{ recovery?: { kind?: string }; error?: { hint?: string } }>;
      };
      expect(body.artifacts?.[0]?.recovery?.kind).toBe("none");
      expect(body.artifacts?.[0]?.error?.hint ?? "").not.toMatch(/task get --task-id/);
    }
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("music URL-only delivery keeps mp3 format when results repeat a suffix-less audio URL", async () => {
  const requests: string[] = [];
  let base = "";
  const server = createServer((incoming, outgoing) => {
    requests.push(`${incoming.method} ${incoming.url}`);
    if (incoming.url?.startsWith("/media/")) {
      outgoing.end("fixture");
      return;
    }
    outgoing.setHeader("Content-Type", "application/json");
    const shared = `${base}/media/audio`;
    outgoing.end(
      JSON.stringify(
        incoming.method === "POST"
          ? { output: { task_id: "task-dup", task_status: "PENDING" } }
          : {
              request_id: "req-dup",
              output: {
                task_id: "task-dup",
                task_status: "SUCCEEDED",
                results: [{ url: shared }],
                audio_url: shared,
              },
            },
      ),
    );
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const common = ["--api-key", "sk-e2e", "--base-url", base, "--output", "json", "--quiet"];
    const listed = await run(["music", "task", "get", "--task-id", "task-dup", ...common]);
    expect(listed.exitCode, listed.stderr).toBe(0);
    expect(JSON.parse(listed.stdout).artifacts).toEqual([
      { url: `${base}/media/audio`, format: "mp3" },
    ]);

    const urlOnly = await run([...generate, ...common, "--poll-interval", "1", "--no-download"]);
    expect(urlOnly.exitCode, urlOnly.stderr).toBe(0);
    const body = JSON.parse(urlOnly.stdout) as {
      artifacts?: Array<{ url?: string; format?: string; path?: string; status?: string }>;
    };
    expect(body.artifacts).toEqual([
      expect.objectContaining({
        url: `${base}/media/audio`,
        format: "mp3",
      }),
    ]);
    expect(body.artifacts?.[0]?.path).toBeUndefined();
    expect(requests.some((entry) => entry.includes("/media/audio"))).toBe(false);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("validates local files before a missing API key can be provisioned", async () => {
  const missing = await run([...edit, "--audio", "does-not-exist.wav"]);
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
    for (const command of commands) {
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
  !isBailianE2EMediaEnabled() || !isDashScopeE2EReady() || !process.env.DASHSCOPE_BASE_URL?.trim(),
)(
  "live HappyShrimp task and MP3",
  async () => {
    const common = [
      "--base-url",
      process.env.DASHSCOPE_BASE_URL!.trim(),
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
