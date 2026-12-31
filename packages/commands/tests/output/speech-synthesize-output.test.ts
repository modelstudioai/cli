import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "child_process";
import { fileURLToPath } from "node:url";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { parse as parseYaml } from "yaml";
import { buildSettings, Client, ExitCode, type LocalizedText } from "bailian-cli-core";
import { createOutputReporter } from "bailian-cli-runtime";
import synthesize, { writeStdoutBytes } from "../../src/commands/speech/synthesize.ts";
import { Writable } from "node:stream";
import { getEventListeners } from "node:events";
import * as delivery from "../../src/commands/shared/delivery.ts";

let directory: string;
let server: Server;
let origin: string;
let requests: Array<{ path: string; body: unknown; stream: boolean }>;
let downloads: number;
let failure:
  | "none"
  | "submit"
  | "submit-stall"
  | "empty"
  | "download"
  | "stalled-headers"
  | "stalled-body"
  | "combined-budget"
  | "concurrent-peer"
  | "hung-submit-peer"
  | "malformed-frame"
  | "corrupt-final-frame"
  | "stream-hold"
  | "nested-error-stop"
  | "nested-error-eof"
  | "plaintext-error"
  | "success-code"
  | "done-without-eof";
let failPeer: ServerResponse | undefined;
let stalledPeer: ServerResponse | undefined;
let stalledPeerWatchdogFired: boolean;
let downloadResponseClosed: boolean;
let downloadWatchdogFired: boolean;
let submitResponseClosed: boolean;
let submitWatchdogFired: boolean;
let streamHoldDest: string | undefined;
let streamResponseClosed: boolean;
let streamWatchdogFired: boolean;
const audio = Buffer.from([0, 255, 13, 10, 1, 2, 3]);
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "bl-synthesize-output-"));
  requests = [];
  downloads = 0;
  failure = "none";
  failPeer = stalledPeer = undefined;
  stalledPeerWatchdogFired = false;
  downloadResponseClosed = false;
  downloadWatchdogFired = false;
  submitResponseClosed = false;
  submitWatchdogFired = false;
  streamHoldDest = undefined;
  streamResponseClosed = false;
  streamWatchdogFired = false;
  server = createServer(async (request, response) => {
    if (request.url?.startsWith("/audio/")) {
      downloads++;
      if (failure === "concurrent-peer") {
        if (request.url === "/audio/1.mp3") {
          stalledPeer = response;
          const watchdog = setTimeout(() => {
            stalledPeerWatchdogFired = true;
            response.destroy();
          }, 1_500);
          response.on("close", () => clearTimeout(watchdog));
          response.writeHead(200, { "content-length": String(audio.length) });
          response.write(audio.subarray(0, 3));
        } else {
          failPeer = response;
        }
        if (stalledPeer && failPeer) {
          failPeer.writeHead(503).end();
          // The healthy peer completes after its sibling fails (W2b: no peer cancel).
          setTimeout(() => stalledPeer?.end(audio.subarray(3)), 50);
        }
        return;
      }
      if (failure === "download") {
        response.writeHead(503).end();
        return;
      }
      if (failure === "stalled-headers" || failure === "stalled-body") {
        response.on("close", () => {
          downloadResponseClosed = true;
        });
        const watchdog = setTimeout(() => {
          downloadWatchdogFired = true;
          response.destroy();
        }, 1_500);
        response.on("close", () => clearTimeout(watchdog));
        if (failure === "stalled-body") {
          response.writeHead(200, { "content-length": String(audio.length) });
          response.write(audio.subarray(0, 3));
        }
        return;
      }
      response.writeHead(200, { "content-length": String(audio.length) });
      response.write(audio.subarray(0, 3));
      if (failure === "combined-budget") {
        const finish = setTimeout(() => response.end(audio.subarray(3)), 600);
        response.on("close", () => clearTimeout(finish));
      } else {
        response.end(audio.subarray(3));
      }
      return;
    }
    let raw = "";
    for await (const chunk of request) raw += String(chunk);
    const stream = request.headers["x-dashscope-sse"] === "enable";
    requests.push({ path: request.url!, body: JSON.parse(raw), stream });
    if (failure === "submit") {
      response.writeHead(429, { "content-type": "application/json" }).end(
        JSON.stringify({
          code: "ServiceLimit",
          message: "Original service failure",
          request_id: "request-test",
        }),
      );
      return;
    }
    if (failure === "hung-submit-peer" && requests.length === 2) {
      response.on("close", () => {
        submitResponseClosed = true;
      });
      return;
    }
    if (failure === "submit-stall") {
      response.on("close", () => {
        submitResponseClosed = true;
      });
      const watchdog = setTimeout(() => {
        submitWatchdogFired = true;
        response.destroy();
      }, 1_500);
      response.on("close", () => clearTimeout(watchdog));
      return;
    }
    if (stream) {
      if (failure === "stream-hold") {
        if (streamHoldDest) writeFileSync(streamHoldDest, "racer");
        response.on("close", () => {
          streamResponseClosed = true;
        });
        const watchdog = setTimeout(() => {
          streamWatchdogFired = true;
          response.destroy();
        }, 1_500);
        response.on("close", () => clearTimeout(watchdog));
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(
          `data: ${JSON.stringify({ output: { audio: { data: audio.subarray(0, 3).toString("base64") } } })}\n\n`,
        );
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (failure === "malformed-frame") {
        response.write("data: malformed\n\n");
      }
      if (failure === "corrupt-final-frame") {
        response.write(
          `data: ${JSON.stringify({ output: { audio: { data: audio.subarray(0, 3).toString("base64") } } })}\n\n`,
        );
        response.end(
          `data: ${JSON.stringify({ output: { audio: { data: "AQ!D", url: `${origin}/audio/full.mp3` }, finish_reason: "stop" } })}\n\n`,
        );
        return;
      }
      if (
        failure === "nested-error-stop" ||
        failure === "nested-error-eof" ||
        failure === "plaintext-error" ||
        failure === "done-without-eof"
      ) {
        response.on("close", () => {
          streamResponseClosed = true;
        });
        const watchdog = setTimeout(() => {
          streamWatchdogFired = true;
          response.destroy();
        }, 1_500);
        response.on("close", () => clearTimeout(watchdog));
        response.write(
          `data: ${JSON.stringify({ output: { audio: { data: audio.subarray(0, 3).toString("base64") } } })}\n\n`,
        );
        if (failure === "plaintext-error") {
          response.write("event: error\ndata: plain stream failure\n\n");
          return;
        }
        if (failure === "done-without-eof") {
          response.write("data: [DONE]\n\n");
          return;
        }
        response.write(
          `event: error\ndata: ${JSON.stringify({
            error: { code: "Throttling.RateQuota", message: "Original stream failure" },
            request_id: "stream-error-request",
          })}\n\n`,
        );
        if (failure === "nested-error-stop") {
          response.write(
            `data: ${JSON.stringify({ output: { audio: { data: audio.subarray(3).toString("base64") }, finish_reason: "stop" } })}\n\n`,
          );
        }
        return;
      }
      if (failure === "success-code") {
        response.write(
          `data: ${JSON.stringify({
            code: "Success",
            output: { audio: { data: audio.subarray(0, 3).toString("base64") } },
          })}\n\n`,
        );
        response.end(
          `data: ${JSON.stringify({
            code: 200,
            output: {
              audio: {
                data: audio.subarray(3).toString("base64"),
                url: `${origin}/audio/full.mp3`,
              },
              finish_reason: "stop",
            },
          })}\n\n`,
        );
        return;
      }
      response.write(
        `data: ${JSON.stringify({ output: { audio: { data: audio.subarray(0, 3).toString("base64") } } })}\n\n`,
      );
      response.end(
        `data: ${JSON.stringify({ output: { audio: { data: audio.subarray(3).toString("base64"), url: `${origin}/audio/full.mp3` }, finish_reason: "stop" } })}\n\n`,
      );
    } else {
      if (failure === "combined-budget") {
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
      response.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          output: {
            audio:
              failure === "empty"
                ? {}
                : { url: `${origin}/audio/${requests.length}.mp3`, expires_at: 123456 },
          },
        }),
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected loopback address");
  origin = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(directory, { recursive: true, force: true });
});

async function invoke(
  flags: Record<string, unknown>,
  display: {
    format: "text" | "json";
    quiet: boolean;
    verbose?: boolean;
    tty?: boolean;
    dryRun?: boolean;
    chinese?: boolean;
    timeout?: number;
    stdoutFailAfterWrite?: number;
    stdoutBackpressure?: boolean;
    stdoutAsyncError?: string;
    stdoutHoldDrain?: boolean;
  },
) {
  const chunks: Buffer[] = [];
  let stderr = "";
  let stdoutWrites = 0;
  const stdoutSpy = vi
    .spyOn(process.stdout, "write")
    .mockImplementation((chunk, encoding, callback) => {
      stdoutWrites += 1;
      if (
        display.stdoutFailAfterWrite !== undefined &&
        stdoutWrites > display.stdoutFailAfterWrite
      ) {
        throw new Error("stdout write failed");
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      const done = typeof encoding === "function" ? encoding : callback;
      if (display.stdoutAsyncError) {
        queueMicrotask(() => {
          const error = Object.assign(new Error(display.stdoutAsyncError), { code: "EPIPE" });
          process.stdout.emit("error", error);
          done?.(error);
        });
        return true;
      }
      if (display.stdoutHoldDrain) return false;
      if (display.stdoutBackpressure) {
        queueMicrotask(() => {
          done?.();
          process.stdout.emit("drain");
        });
        return false;
      }
      done?.();
      return true;
    });
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  const descriptor = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
  Object.defineProperty(process.stderr, "isTTY", {
    value: display.tty ?? false,
    configurable: true,
  });
  const settings = buildSettings({
    flags: {
      output: display.format,
      quiet: display.quiet,
      verbose: display.verbose,
      dryRun: display.dryRun,
    },
    env: {},
    file: { output_dir: directory, timeout: display.timeout ?? 2 },
    configPath: join(directory, "config.json"),
  });
  const localize = (text: LocalizedText) =>
    typeof text === "string" ? text : text[display.chinese ? "zh-CN" : "en-US"];
  const reporter = createOutputReporter({ settings, localize });
  const identity = { binName: "bl", version: "test", npmPackage: "test", clientName: "test" };
  const client = new Client({
    settings,
    identity,
    baseUrl: origin,
    apiCred: { token: "test-placeholder", source: "flag", baseUrl: origin },
    debug: (diagnostic) => reporter.output.debug(diagnostic),
  });
  let exitCode = 0;
  try {
    try {
      await synthesize.run({
        flags,
        settings,
        localize,
        output: reporter.output,
        identity,
        client,
      } as Parameters<typeof synthesize.run>[0]);
    } catch (error) {
      exitCode = reporter.error(error);
    }
    return {
      bytes: Buffer.concat(chunks),
      stdout: Buffer.concat(chunks).toString(),
      stderr,
      exitCode,
    };
  } finally {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
    if (descriptor) Object.defineProperty(process.stderr, "isTTY", descriptor);
    else Reflect.deleteProperty(process.stderr, "isTTY");
  }
}
const flags = { text: "Hello", voice: "test-voice", model: "qwen-audio-3.0-tts-plus" };
const displays = (["text", "json"] as const).flatMap((format) =>
  [false, true].flatMap((verbose) => [false, true].map((quiet) => ({ format, verbose, quiet }))),
);
function readResult(result: Awaited<ReturnType<typeof invoke>>, format: "text" | "json") {
  return format === "json" ? JSON.parse(result.stdout) : parseYaml(result.stdout);
}
function verifyDiagnostics(
  result: Awaited<ReturnType<typeof invoke>>,
  format: "text" | "json",
  verbose: boolean,
) {
  if (format === "json") {
    const records = result.stderr.trim()
      ? result.stderr
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
    expect(records.every((record) => record.debug)).toBe(true);
    expect(records.length > 0).toBe(verbose);
  }
  expect(result.stderr).not.toContain("test-placeholder");
}

test.each(displays)(
  "single download preserves metadata and bytes: $format q=$quiet v=$verbose",
  async (display) => {
    const destination = join(directory, "explicit.mp3");
    const result = await invoke({ ...flags, out: destination }, { ...display, tty: true });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(readResult(result, display.format)).toEqual({
      saved: destination,
      audio_url: `${origin}/audio/1.mp3`,
      model: flags.model,
      voice: flags.voice,
      url_expires_at: 123456,
      artifacts: [
        {
          index: 0,
          status: "saved",
          path: realpathSync.native(destination),
          url: `${origin}/audio/1.mp3`,
          format: "mp3",
          size: audio.length,
        },
      ],
    });
    expect(readFileSync(destination)).toEqual(audio);
    verifyDiagnostics(result, display.format, display.verbose);
    if (display.format === "text")
      expect(result.stderr.includes("\rDownloading")).toBe(!display.quiet);
    expect(requests).toEqual([
      {
        path: "/api/v1/services/audio/tts/SpeechSynthesizer",
        stream: false,
        body: { model: flags.model, input: { text: "Hello", voice: "test-voice", format: "mp3" } },
      },
    ]);
  },
);
test.each(displays)(
  "concurrent downloads keep full results: $format q=$quiet v=$verbose",
  async (display) => {
    const result = await invoke({ ...flags, concurrent: 2 }, display);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = readResult(result, display.format);
    expect(data).toMatchObject({
      audio_urls: [`${origin}/audio/1.mp3`, `${origin}/audio/2.mp3`],
      total: 2,
      model: flags.model,
      voice: flags.voice,
    });
    expect(data.saved).toHaveLength(2);
    for (const saved of data.saved) {
      expect(saved).toMatch(/tts_[0-9]+_00[12]\.mp3$/);
      expect(readFileSync(saved)).toEqual(audio);
    }
    expect(requests).toHaveLength(2);
    expect(downloads).toBe(2);
    verifyDiagnostics(result, display.format, display.verbose);
  },
);
test.each(displays)(
  "stream-to-file keeps JSON metadata and PCM bytes: $format q=$quiet v=$verbose",
  async (display) => {
    const destination = join(directory, "stream.pcm");
    const result = await invoke({ ...flags, stream: true, out: destination }, display);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(readResult(result, display.format)).toEqual({
      saved: destination,
      audio_url: `${origin}/audio/full.mp3`,
      model: flags.model,
      voice: flags.voice,
      artifacts: [
        {
          index: 0,
          status: "saved",
          path: realpathSync.native(destination),
          url: `${origin}/audio/full.mp3`,
          format: "pcm",
          size: audio.length,
        },
      ],
    });
    expect(readFileSync(destination)).toEqual(audio);
    expect(requests[0]).toMatchObject({ stream: true, body: { input: { format: "pcm" } } });
    verifyDiagnostics(result, display.format, display.verbose);
  },
);
test("stream publish failure before reading cancels the unread response", async () => {
  failure = "stream-hold";
  const destination = join(directory, "stream-hold.pcm");
  streamHoldDest = destination;
  const started = Date.now();
  const result = await invoke(
    { ...flags, stream: true, out: destination },
    { format: "json", quiet: true },
  );
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(result.exitCode, result.stderr).toBe(ExitCode.GENERAL);
  expect(readFileSync(destination, "utf8")).toBe("racer");
  expect(`${result.stdout}\n${result.stderr}`).toMatch(/already exists|已存在/);
  await vi.waitFor(() => expect(streamResponseClosed).toBe(true), { timeout: 600 });
  expect(streamWatchdogFired).toBe(false);
});
test("stdout stream write failure cancels the unread response", async () => {
  failure = "stream-hold";
  const started = Date.now();
  const result = await invoke(
    { ...flags, stream: true },
    { format: "text", quiet: true, stdoutFailAfterWrite: 0 },
  );
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(result.exitCode).toBeGreaterThan(0);
  expect(`${result.stdout}\n${result.stderr}`).toMatch(/stdout write failed/);
  await vi.waitFor(() => expect(streamResponseClosed).toBe(true), { timeout: 600 });
  expect(streamWatchdogFired).toBe(false);
});
test("a corrupt final frame keeps the full audio URL and does not save", async () => {
  failure = "corrupt-final-frame";
  const destination = join(directory, "corrupt-final.pcm");
  const result = await invoke(
    { ...flags, stream: true, out: destination },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(existsSync(destination)).toBe(false);
  const data = JSON.parse(result.stdout);
  expect(data.artifacts[0]).toMatchObject({
    status: "failed",
    url: `${origin}/audio/full.mp3`,
  });
  expect(`${result.stdout}\n${result.stderr}`).toContain(`${origin}/audio/full.mp3`);
});

test.each(["nested-error-stop", "nested-error-eof"] as const)(
  "a nested stream error before %s fails and does not publish",
  async (mode) => {
    failure = mode;
    const destination = join(directory, `${mode}.pcm`);
    const result = await invoke(
      { ...flags, stream: true, out: destination },
      { format: "json", quiet: true },
    );
    expect(result.exitCode).toBe(ExitCode.GENERAL);
    expect(existsSync(destination)).toBe(false);
    const data = JSON.parse(result.stdout);
    expect(data.artifacts[0]).toMatchObject({
      status: "failed",
      stage: "download",
      error: expect.objectContaining({
        message: expect.stringContaining("Original stream failure"),
      }),
    });
    expect(JSON.stringify(data.artifacts[0].error)).toMatch(
      /Throttling.RateQuota|stream-error-request/,
    );
  },
);

test("a plaintext SSE error event fails the stream without publishing", async () => {
  failure = "plaintext-error";
  const destination = join(directory, "plaintext-error.pcm");
  const result = await invoke(
    { ...flags, stream: true, out: destination },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(existsSync(destination)).toBe(false);
  expect(`${result.stdout}\n${result.stderr}`).toMatch(/plain stream failure/);
});

test("success stream codes still publish the final audio frame", async () => {
  failure = "success-code";
  const destination = join(directory, "success-code.pcm");
  const result = await invoke(
    { ...flags, stream: true, out: destination },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(readFileSync(destination)).toEqual(audio);
});

test.each([
  { file: true, label: "file" },
  { file: false, label: "raw" },
] as const)("DONE without EOF fails incomplete $label stream promptly", async ({ file }) => {
  failure = "done-without-eof";
  const destination = join(directory, "done-open.pcm");
  const started = Date.now();
  const result = await invoke(
    file ? { ...flags, stream: true, out: destination } : { ...flags, stream: true },
    { format: file ? "json" : "text", quiet: true },
  );
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(result.exitCode).toBeGreaterThan(0);
  expect(`${result.stdout}\n${result.stderr}`).toMatch(/ended before completion|完成前结束/);
  if (file) expect(existsSync(destination)).toBe(false);
  await vi.waitFor(() => expect(streamResponseClosed).toBe(true), { timeout: 600 });
  expect(streamWatchdogFired).toBe(false);
});

test("stdout backpressure waits for drain before succeeding", async () => {
  const result = await invoke(
    { ...flags, stream: true },
    { format: "text", quiet: true, stdoutBackpressure: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.bytes).toEqual(audio);
});

test("stdout write callback EPIPE does not raise an unhandled Writable error", async () => {
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(new URL("../harness/stdout-write-epipe.ts", import.meta.url)),
    ],
    {
      env: { ...process.env, NODE_NO_WARNINGS: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const stderr = Buffer.concat(stderrChunks).toString();
  expect(exitCode, stderr).toBe(0);
  expect(stderr).toMatch(/EPIPE/);
  expect(stderr).not.toMatch(/Unhandled|uncaughtException/i);
  expect(Buffer.concat(stdoutChunks).toString()).toBe("");
});

test("repeated cancellation without write callbacks uses one shared stdout error guard", async () => {
  const callbacks: Array<(error?: Error | null) => void> = [];
  const dest = new Writable({
    write(_chunk, _encoding, callback) {
      callbacks.push(callback);
    },
  });
  const spies = [
    vi.spyOn(process.stdout, "write").mockImplementation(dest.write.bind(dest) as never),
    vi.spyOn(process.stdout, "on").mockImplementation(dest.on.bind(dest) as never),
    vi.spyOn(process.stdout, "once").mockImplementation(dest.once.bind(dest) as never),
    vi.spyOn(process.stdout, "off").mockImplementation(dest.off.bind(dest) as never),
    vi
      .spyOn(process.stdout, "listenerCount")
      .mockImplementation(dest.listenerCount.bind(dest) as never),
  ];
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const controller = new AbortController();
      const reason = new Error(`cancelled ${attempt}`);
      const pending = writeStdoutBytes(Buffer.from("audio"), controller.signal);
      controller.abort(reason);
      await expect(pending).rejects.toBe(reason);
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
      expect(dest.listenerCount("drain")).toBe(0);
      expect(dest.listenerCount("error")).toBe(1);
      expect(dest.listenerCount("close")).toBe(1);
    }
    callbacks[0]!(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(dest.listenerCount("error")).toBe(0);
    expect(dest.listenerCount("close")).toBe(0);
  } finally {
    for (const spy of spies) spy.mockRestore();
    dest.destroy();
  }
});

test("async stdout EPIPE fails the raw stream and closes the response", async () => {
  failure = "stream-hold";
  const started = Date.now();
  const result = await invoke(
    { ...flags, stream: true },
    { format: "text", quiet: true, stdoutAsyncError: "write EPIPE" },
  );
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(result.exitCode).toBeGreaterThan(0);
  expect(`${result.stdout}\n${result.stderr}`).toMatch(/EPIPE|stdout/);
  await vi.waitFor(() => expect(streamResponseClosed).toBe(true), { timeout: 600 });
  expect(streamWatchdogFired).toBe(false);
});

test("cancelling while stdout waits for drain exits promptly", async () => {
  failure = "stream-hold";
  const started = Date.now();
  const result = await invoke(
    { ...flags, stream: true },
    { format: "text", quiet: true, timeout: 0.2, stdoutHoldDrain: true },
  );
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(result.exitCode).toBeGreaterThan(0);
  await vi.waitFor(() => expect(streamResponseClosed).toBe(true), { timeout: 600 });
  expect(streamWatchdogFired).toBe(false);
});

test("a malformed stream frame fails download and leaves no published file", async () => {
  failure = "malformed-frame";
  const destination = join(directory, "malformed.pcm");
  const result = await invoke(
    { ...flags, stream: true, out: destination },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(existsSync(destination)).toBe(false);
  const data = JSON.parse(result.stdout);
  expect(data.artifacts[0]).toMatchObject({
    status: "failed",
    stage: "download",
  });
  expect(JSON.stringify(data.artifacts[0].error)).toMatch(/malformed|损坏/);
});

test.each([false, true])(
  "raw text streaming preserves exact stdout bytes with quiet=%s",
  async (quiet) => {
    const result = await invoke({ ...flags, stream: true }, { format: "text", quiet });
    expect(result.exitCode).toBe(0);
    expect(result.bytes).toEqual(audio);
    expect(result.stderr.includes("Full audio URL:")).toBe(false);
  },
);
test.each([false, true])(
  "JSON raw-stream conflict is rejected before API/file access with quiet=%s",
  async (quiet) => {
    const result = await invoke(
      { ...flags, text: undefined, textFile: join(directory, "missing.txt"), stream: true },
      { format: "json", quiet, chinese: true },
    );
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(requests).toEqual([]);
    expect(downloads).toBe(0);
    const error = JSON.parse(result.stderr).error;
    expect(error.message).toContain("--out");
    expect(error.message).toContain("--out-dir");
    expect(error.message).not.toContain("missing.txt");
  },
);
test.each([false, true])("V4 audio is saved with stream=%s", async (stream) => {
  const out = join(directory, stream ? "sample.pcm" : "sample.mp3");
  const input = {
    ...flags,
    model: "qwen-audio-4-tts",
    voice: "Claire_v4",
    duration: 1.5,
    stream,
    out,
  };
  const result = await invoke(input, { format: "json", quiet: true });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(readFileSync(out)).toEqual(audio);
  expect(requests[0]).toMatchObject({
    path: "/api/v1/services/audio/tts/SpeechSynthesizer",
    stream,
    body: {
      model: input.model,
      input: { voice: input.voice, duration: 1.5, format: stream ? "pcm" : "mp3" },
    },
  });
});

test("stream dry-run still allows JSON preview without --out", async () => {
  const result = await invoke(
    { ...flags, stream: true },
    { format: "json", quiet: true, dryRun: true },
  );
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ request: { input: { format: "pcm" } } });
  expect(requests).toEqual([]);
  expect(result.stderr).toBe("");
});
test.each([
  "qwen-audio-3.1-tts-flash",
  "qwen-audio-3.1-tts-plus",
  "qwen-audio-3.0-tts-plus",
  "cosyvoice-v3.5-flash",
  "unknown-model",
])("voice list returns one JSON result for %s", async (model) => {
  const result = await invoke({ listVoices: true, model }, { format: "json", quiet: true });
  expect(result.exitCode).toBe(0);
  const data = JSON.parse(result.stdout);
  expect(data.model).toBe(model);
  expect(data.voice_list_url).toBeTypeOf("string");
  if (model === "unknown-model") {
    expect(data.voices).toBeNull();
    expect(data.total).toBeNull();
  } else if (model === "cosyvoice-v3.5-flash") {
    expect(data.voices).toEqual([]);
    expect(data.total).toBe(0);
    expect(data.clone_design_docs_url).toBeTypeOf("string");
  } else if (model === "qwen-audio-3.1-tts-flash") {
    expect(data.total).toBe(20);
    expect(data.voices.map((entry: { voice: string }) => entry.voice).slice(0, 4)).toEqual([
      "longanlingxin_v3.1",
      "xunanchuan_v3.1",
      "longanhuan_v3.1",
      "longanfengyue_v3.1",
    ]);
  } else if (model === "qwen-audio-3.1-tts-plus") {
    expect(data.total).toBe(4);
    expect(data.voices.map((entry: { voice: string }) => entry.voice)).toEqual([
      "longanlingxin_v3.1",
      "xunanchuan_v3.1",
      "longanhuan_v3.1",
      "longanfengyue_v3.1",
    ]);
  } else {
    expect(data.total).toBe(2);
    expect(data.voices.map((entry: { voice: string }) => entry.voice)).toEqual([
      "longanlingxin",
      "longanlufeng",
    ]);
  }
  expect(requests).toEqual([]);
  expect(result.stderr).toBe("");
});
test.each(["submit", "empty", "download"] as const)(
  "nonstream %s failure retains one JSON error",
  async (mode) => {
    failure = mode;
    const result = await invoke(flags, { format: "json", quiet: true, verbose: true });
    expect(result.exitCode).toBe(1);
    const errors = result.stderr
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((record) => record.error);
    expect(errors).toHaveLength(1);
    if (mode === "submit") {
      // Nothing was created, so the original error is thrown without a report (O3a).
      expect(result.stdout).toBe("");
      expect(errors[0].error).toMatchObject({
        message: "Original service failure",
        api_code: "ServiceLimit",
        request_id: "request-test",
      });
    } else {
      expect(JSON.parse(result.stdout)).toEqual({
        artifacts: [
          expect.objectContaining({
            index: 0,
            status: "failed",
            stage: mode === "empty" ? "generate" : "download",
            error: expect.objectContaining({ code: 1 }),
          }),
        ],
      });
    }
  },
);
test.each(["stalled-headers", "stalled-body", "combined-budget"] as const)(
  "nonstream synthesis times out and leaves no incomplete output for %s",
  async (mode) => {
    failure = mode;
    const destination = join(directory, "timed-out.wav");
    const result = await invoke(
      { ...flags, model: "cosyvoice-v3-flash", format: "wav", out: destination },
      { format: "json", quiet: true, timeout: mode === "combined-budget" ? 1 : 0.3 },
    );
    expect(downloads).toBe(1);
    expect(result.exitCode, result.stderr).toBe(ExitCode.TIMEOUT);
    expect(JSON.parse(result.stdout).artifacts).toEqual([
      expect.objectContaining({
        index: 0,
        status: "failed",
        url: `${origin}/audio/1.mp3`,
        error: expect.objectContaining({ code: ExitCode.TIMEOUT }),
        recovery: { kind: "url" },
      }),
    ]);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: ExitCode.TIMEOUT } });
    expect(existsSync(destination)).toBe(false);
    expect(readdirSync(directory).some((name) => name.includes(".download-"))).toBe(false);
    if (mode !== "combined-budget") {
      await vi.waitFor(() => expect(downloadResponseClosed).toBe(true), { timeout: 600 });
      expect(downloadWatchdogFired).toBe(false);
    }
  },
);
test("a finished synthesis is saved while a peer submit is still hanging", async () => {
  failure = "hung-submit-peer";
  const result = await invoke(
    { ...flags, concurrent: 2 },
    { format: "json", quiet: true, timeout: 0.4 },
  );
  expect(result.exitCode).toBeGreaterThan(0);
  expect(downloads).toBeGreaterThan(0);
  const data = JSON.parse(result.stdout);
  const saved = data.artifacts.find((item: { status: string }) => item.status === "saved");
  expect(saved?.path).toBeTruthy();
  expect(readFileSync(saved.path)).toEqual(audio);
});

test("a stalled synthesis request is cancelled before any download starts", async () => {
  failure = "submit-stall";
  const destination = join(directory, "submit-timeout.wav");
  const result = await invoke(
    { ...flags, model: "cosyvoice-v3-flash", format: "wav", out: destination },
    { format: "json", quiet: true, timeout: 0.3 },
  );
  expect(result.exitCode, result.stderr).toBe(ExitCode.TIMEOUT);
  expect(result.stdout).toBe("");
  expect(downloads).toBe(0);
  expect(existsSync(destination)).toBe(false);
  expect(JSON.parse(result.stderr).error.hint).toMatch(/cannot be fetched later|无法稍后获取/);
  expect(JSON.parse(result.stderr).error.hint).not.toMatch(/task_id/);
  await vi.waitFor(() => expect(submitResponseClosed).toBe(true), { timeout: 600 });
  expect(submitWatchdogFired).toBe(false);
});
test("a timed-out forced retry preserves the existing WAV", async () => {
  failure = "stalled-body";
  const destination = join(directory, "existing.wav");
  writeFileSync(destination, audio);
  const result = await invoke(
    { ...flags, format: "wav", out: destination, force: true },
    { format: "json", quiet: true, timeout: 0.3 },
  );
  expect(result.exitCode).toBe(ExitCode.TIMEOUT);
  expect(readFileSync(destination)).toEqual(audio);
  expect(readdirSync(directory).some((name) => name.includes(".download-"))).toBe(false);
});
test("an existing --out is refused before synthesis unless --force is passed", async () => {
  const destination = join(directory, "existing.mp3");
  writeFileSync(destination, "original");
  const refused = await invoke({ ...flags, out: destination }, { format: "json", quiet: true });
  expect(refused.exitCode).toBe(ExitCode.USAGE);
  expect(refused.stdout).toBe("");
  expect(requests).toEqual([]);
  expect(JSON.parse(refused.stderr).error.message).toContain("--force");
  expect(readFileSync(destination, "utf8")).toBe("original");

  const forced = await invoke(
    { ...flags, out: destination, force: true },
    { format: "json", quiet: true },
  );
  expect(forced.exitCode, forced.stderr).toBe(0);
  expect(readFileSync(destination)).toEqual(audio);
});
test.each([
  { name: "--out with --concurrent", extra: { out: "a.mp3", concurrent: 2 } },
  { name: "--out with --out-dir", extra: { out: "a.mp3", outDir: "dir" } },
])("$name is rejected before synthesis", async ({ extra }) => {
  const result = await invoke({ ...flags, ...extra }, { format: "json", quiet: true });
  expect(result.exitCode).toBe(ExitCode.USAGE);
  expect(result.stdout).toBe("");
  expect(requests).toEqual([]);
  expect(synthesize.validate?.({ ...flags, ...extra } as never)).toBeDefined();
});
test("path allocation errors become per-item publish failures", async () => {
  vi.spyOn(delivery, "allocateDestPaths").mockImplementation(() => {
    throw new Error("ENOTDIR: not a directory");
  });
  const result = await invoke({ ...flags, concurrent: 2 }, { format: "json", quiet: true });
  expect(result.exitCode).toBe(1);
  const data = JSON.parse(result.stdout);
  expect(data.artifacts).toHaveLength(2);
  expect(
    data.artifacts.every((artifact: { status?: string }) => artifact.status === "failed"),
  ).toBe(true);
  expect(data.artifacts.map((artifact: { stage?: string }) => artifact.stage)).toEqual([
    "publish",
    "publish",
  ]);
  expect(data.artifacts.map((artifact: { url?: string }) => artifact.url)).toEqual([
    `${origin}/audio/1.mp3`,
    `${origin}/audio/2.mp3`,
  ]);
  expect(
    data.artifacts.map((artifact: { recovery?: { kind?: string } }) => artifact.recovery?.kind),
  ).toEqual(["url", "url"]);
  expect(
    data.artifacts.every((artifact: { error?: { message?: string } }) =>
      /ENOTDIR/.test(artifact.error?.message ?? ""),
    ),
  ).toBe(true);
  expect(requests).toHaveLength(2);
});
test("--out-dir saves auto-named audio in that directory", async () => {
  const outDir = join(directory, "custom");
  const result = await invoke({ ...flags, outDir }, { format: "json", quiet: true });
  expect(result.exitCode, result.stderr).toBe(0);
  const data = JSON.parse(result.stdout);
  expect(dirname(data.saved)).toBe(outDir);
  expect(basename(data.saved)).toMatch(/^tts_[0-9]+\.mp3$/);
  expect(readFileSync(data.saved)).toEqual(audio);
  expect(data.artifacts[0]).toMatchObject({ status: "saved", size: audio.length });
});
test("a failed download does not cancel its peer and both outcomes are reported", async () => {
  failure = "concurrent-peer";
  const result = await invoke(
    { ...flags, concurrent: 2 },
    { format: "json", quiet: true, timeout: 3 },
  );
  expect(downloads).toBe(2);
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  const data = JSON.parse(result.stdout);
  expect(data.artifacts.map((item: { status: string }) => item.status).sort()).toEqual([
    "failed",
    "saved",
  ]);
  const failed = data.artifacts.find((item: { status: string }) => item.status === "failed");
  expect(failed).toMatchObject({
    stage: "download",
    error: { message: "Download failed: HTTP 503" },
  });
  const saved = data.artifacts.find((item: { status: string }) => item.status === "saved");
  expect(readFileSync(saved.path)).toEqual(audio);
  expect(JSON.parse(result.stderr).error.code).toBe(ExitCode.GENERAL);
  expect(stalledPeerWatchdogFired).toBe(false);
});
test("text-file parsing and explicit audio parameters remain unchanged", async () => {
  const textFile = join(directory, "text.txt");
  writeFileSync(textFile, "  File text  ");
  const result = await invoke(
    {
      ...flags,
      text: undefined,
      textFile,
      out: join(directory, "custom.wav"),
      format: "wav",
      sampleRate: "24000",
      volume: "50",
      rate: "1.2",
      pitch: "1.1",
      seed: "42",
      enableSsml: true,
      language: "en",
      instruction: "Warm",
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(requests[0]!.body).toEqual({
    model: flags.model,
    input: {
      text: "File text",
      voice: flags.voice,
      format: "wav",
      sample_rate: 24000,
      volume: 50,
      rate: 1.2,
      pitch: 1.1,
      seed: 42,
      enable_ssml: true,
      language_hints: ["en"],
      instruction: "Warm",
    },
  });
});
test("ordinary non-TTY download keeps progress hidden", async () => {
  const result = await invoke(
    { ...flags, out: join(directory, "plain.mp3") },
    { format: "text", quiet: false, tty: false },
  );
  expect(result.exitCode).toBe(0);
  expect(result.stderr).not.toContain("\rDownloading");
  expect(result.stderr).toContain("[Model:");
});

test("JSON raw streaming with valid input is rejected before submission", async () => {
  const result = await invoke({ ...flags, stream: true }, { format: "json", quiet: true });
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe("");
  expect(requests).toEqual([]);
  expect(JSON.parse(result.stderr).error.message).toContain("--out");
  expect(JSON.parse(result.stderr).error.message).toContain("--out-dir");
});
test("JSON stream with --out-dir saves auto-named PCM and returns metadata", async () => {
  const outDir = join(directory, "stream-dir");
  const result = await invoke({ ...flags, stream: true, outDir }, { format: "json", quiet: true });
  expect(result.exitCode, result.stderr).toBe(0);
  const data = JSON.parse(result.stdout);
  expect(dirname(data.saved)).toBe(outDir);
  expect(basename(data.saved)).toMatch(/^tts_[0-9]+\.pcm$/);
  expect(readFileSync(data.saved)).toEqual(audio);
  expect(data.artifacts[0]).toMatchObject({ status: "saved", format: "pcm", size: audio.length });
  expect(requests[0]).toMatchObject({ stream: true });
});
test("model and voice-list process prose supports Chinese", async () => {
  const result = await invoke(
    { ...flags, out: join(directory, "zh.mp3") },
    { format: "text", quiet: false, chinese: true },
  );
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toContain("[模型：");
  const list = await invoke(
    { listVoices: true, model: "unknown-model" },
    { format: "text", quiet: false, chinese: true },
  );
  expect(list.stdout).toContain("未提供内置音色列表");
});

const cliModes = [
  "raw",
  "raw-quiet",
  "stream-file",
  "conflict",
  "download",
  "voices",
  "timeout",
] as const;
test.each(cliModes)("real CLI preserves binary/JSON boundaries for %s", async (mode) => {
  writeFileSync(join(directory, "config.json"), JSON.stringify({ language: "en-US" }));
  const destination = join(directory, mode === "stream-file" ? "cli.pcm" : "cli.mp3");
  const args = ["speech", "synthesize", "--model", flags.model];
  if (mode === "voices") args.push("--list-voices");
  else args.push("--text", "Hello", "--voice", flags.voice);
  if (["raw", "raw-quiet", "stream-file", "conflict"].includes(mode)) args.push("--stream");
  if (mode === "stream-file" || mode === "download" || mode === "timeout")
    args.push("--out", destination);
  if (mode === "timeout") {
    failure = "stalled-body";
    args.push("--timeout", "0.3");
  }
  const raw = mode === "raw" || mode === "raw-quiet";
  args.push("--output", raw ? "text" : "json");
  if (mode !== "raw") args.push("--quiet");
  if (!raw) args.push("--verbose");
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(new URL("../e2e/harness/main.ts", import.meta.url)),
      ...args,
    ],
    {
      env: {
        ...process.env,
        HOME: directory,
        BAILIAN_CONFIG_DIR: directory,
        BAILIAN_E2E_ROUTES: JSON.stringify([
          { path: "speech synthesize", export: "speechSynthesize" },
        ]),
        DASHSCOPE_API_KEY: "test-placeholder",
        DASHSCOPE_BASE_URL: origin,
        DASHSCOPE_QUIET: "0",
        DASHSCOPE_VERBOSE: "0",
        DO_NOT_TRACK: "1",
        BAILIAN_INSTALL_METHOD: "brew",
        NODE_NO_WARNINGS: "1",
        NODE_USE_ENV_PROXY: "0",
        HTTP_PROXY: "",
        http_proxy: "",
        HTTPS_PROXY: "",
        https_proxy: "",
        ALL_PROXY: "",
        all_proxy: "",
        NO_PROXY: "",
        no_proxy: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const chunks: Buffer[] = [];
  const errors: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const bytes = Buffer.concat(chunks);
  const stderr = Buffer.concat(errors).toString();
  if (raw) {
    expect(exitCode, stderr).toBe(0);
    expect(bytes).toEqual(audio);
    if (mode === "raw-quiet") expect(stderr).toBe("");
  } else {
    const records = stderr.trim()
      ? stderr
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
    if (mode === "timeout") {
      expect(exitCode, stderr).toBe(ExitCode.TIMEOUT);
      expect(JSON.parse(bytes.toString()).artifacts).toEqual([
        expect.objectContaining({ status: "failed", error: expect.objectContaining({ code: 5 }) }),
      ]);
      expect(records.filter((record) => record.error)).toMatchObject([
        { error: { code: ExitCode.TIMEOUT } },
      ]);
      expect(existsSync(destination)).toBe(false);
      expect(downloads).toBe(1);
    } else if (mode === "conflict") {
      expect(exitCode).toBe(2);
      expect(bytes.length).toBe(0);
      expect(records).toHaveLength(1);
      expect(requests).toEqual([]);
    } else {
      expect(exitCode, stderr).toBe(0);
      const data = JSON.parse(bytes.toString());
      if (mode === "voices") {
        expect(data.total).toBe(2);
        expect(requests).toEqual([]);
      } else {
        expect(data.saved).toBe(destination);
        expect(readFileSync(destination)).toEqual(audio);
        expect(requests).toHaveLength(1);
      }
      expect(records.every((record) => record.debug)).toBe(true);
    }
  }
});
