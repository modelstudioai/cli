import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  BailianError,
  buildSettings,
  Client,
  ExitCode,
  type LocalizedText,
} from "bailian-cli-core";
import { createOutputReporter } from "bailian-cli-runtime";
import generate from "../../src/commands/speech/generate.ts";

let directory: string;
let server: Server;
let origin: string;
let downloads: number;
let failure: "none" | "submit-stall" | "stalled-body" | "combined-budget";
let submitResponseClosed: boolean;
let submitWatchdogFired: boolean;
let downloadResponseClosed: boolean;
let downloadWatchdogFired: boolean;

const audio = Buffer.from([0, 255, 13, 10, 1, 2, 3]);

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "bl-speech-generate-output-"));
  downloads = 0;
  failure = "none";
  submitResponseClosed = false;
  submitWatchdogFired = false;
  downloadResponseClosed = false;
  downloadWatchdogFired = false;

  server = createServer((request, response) => {
    if (request.url?.startsWith("/audio/")) {
      downloads++;
      if (failure === "stalled-body") {
        response.on("close", () => {
          downloadResponseClosed = true;
        });
        const watchdog = setTimeout(() => {
          downloadWatchdogFired = true;
          response.destroy();
        }, 1_500);
        response.on("close", () => clearTimeout(watchdog));
        response.writeHead(200, { "content-length": String(audio.length) });
        response.write(audio.subarray(0, 3));
        return;
      }
      response.writeHead(200, { "content-length": String(audio.length) });
      response.write(audio.subarray(0, 3));
      if (failure === "combined-budget") {
        const finish = setTimeout(() => response.end(audio.subarray(3)), 900);
        response.on("close", () => clearTimeout(finish));
      } else {
        response.end(audio.subarray(3));
      }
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

    const body = JSON.stringify({
      request_id: "req-gen-1",
      output: {
        audio: {
          url: `${origin}/audio/gen.wav`,
        },
      },
    });
    if (failure === "combined-budget") {
      const send = setTimeout(() => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(body);
      }, 200);
      response.on("close", () => clearTimeout(send));
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(body);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected tcp address");
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(directory, { recursive: true, force: true });
});

async function invoke(timeout: number) {
  let stdout = "";
  let stderr = "";
  const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  const settings = buildSettings({
    flags: {
      output: "json",
      quiet: true,
    },
    env: {},
    file: { output_dir: directory, timeout },
    configPath: join(directory, "config.json"),
  });
  const localize = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);
  const reporter = createOutputReporter({ settings, localize });
  const identity = { binName: "bl", version: "test", npmPackage: "test", clientName: "test" };
  const client = new Client({
    settings,
    identity,
    baseUrl: origin,
    apiCred: { token: "test-placeholder", source: "flag", baseUrl: origin },
    debug: (diagnostic) => reporter.output.debug(diagnostic),
  });
  const ctx = {
    settings,
    client,
    output: reporter.output,
    localize,
    identity,
    flags: {
      textPrompt: "Hello world",
      outDir: directory,
      outPrefix: "out",
      format: "wav",
    },
    positional: [],
    rawArgs: [],
  };
  try {
    await generate.run(ctx as never);
    return { error: undefined, stdout, stderr };
  } catch (error) {
    return { error, stdout, stderr };
  } finally {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  }
}

test("speech generate succeeds within --timeout and writes audio file", async () => {
  const { error } = await invoke(3);
  expect(error).toBeUndefined();
  expect(downloads).toBe(1);
  expect(readFileSync(join(directory, "out.wav"))).toEqual(audio);
});

test("speech generate enforces --timeout when generation request stalls", async () => {
  failure = "submit-stall";
  const { error } = await invoke(0.3);
  expect(error).toBeInstanceOf(BailianError);
  expect((error as BailianError).exitCode).toBe(ExitCode.TIMEOUT);
  expect(downloads).toBe(0);
  expect(existsSync(join(directory, "out.wav"))).toBe(false);
  await vi.waitFor(() => expect(submitResponseClosed).toBe(true), { timeout: 600 });
  expect(submitWatchdogFired).toBe(false);
});

test("speech generate enforces --timeout when audio download stalls and keeps re-download hint", async () => {
  failure = "stalled-body";
  const { error } = await invoke(0.3);
  expect(error).toBeInstanceOf(BailianError);
  const bailianError = error as BailianError;
  expect(bailianError.exitCode).toBe(ExitCode.TIMEOUT);
  expect(bailianError.message).toContain("request_id=req-gen-1");
  expect(bailianError.hint).toContain(`${origin}/audio/gen.wav`);
  expect(existsSync(join(directory, "out.wav"))).toBe(false);
  expect(readdirSync(directory).some((name) => name.includes(".download-"))).toBe(false);
  await vi.waitFor(() => expect(downloadResponseClosed).toBe(true), { timeout: 600 });
  expect(downloadWatchdogFired).toBe(false);
});

test("speech generate enforces a single --timeout budget across generation and download", async () => {
  failure = "combined-budget";
  const { error } = await invoke(0.6);
  expect(error).toBeInstanceOf(BailianError);
  expect((error as BailianError).exitCode).toBe(ExitCode.TIMEOUT);
  expect(downloads).toBe(1);
  expect(existsSync(join(directory, "out.wav"))).toBe(false);
});
