import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { spawnCommandE2e } from "./helpers.ts";
import { VIDEO_ROUTES } from "./topic-routes.ts";

const TASK_ID = "sigint-task";
const POLL_START_TIMEOUT_MS = 30_000;
const EXIT_TIMEOUT_MS = 15_000;

interface PollFixture {
  origin: string;
  /** Resolves once the CLI has issued its first task poll (handlers are registered by then). */
  firstPoll: Promise<void>;
  requests: string[];
}

let workDirectory: string;
let server: Server | undefined;

beforeEach(() => {
  workDirectory = mkdtempSync(join(tmpdir(), "bl-delivery-sigint-"));
  writeFileSync(join(workDirectory, "config.json"), "{}");
});

afterEach(async () => {
  const closing = server;
  server = undefined;
  if (closing) {
    closing.closeAllConnections();
    await new Promise<void>((resolve) => closing.close(() => resolve()));
  }
  rmSync(workDirectory, { recursive: true, force: true });
});

/** Local mock: submit returns a task id, the task stays RUNNING forever (long poll). */
async function startLongPollServer(options: { hangPoll?: boolean } = {}): Promise<PollFixture> {
  const requests: string[] = [];
  let notifyFirstPoll!: () => void;
  const firstPoll = new Promise<void>((resolve) => {
    notifyFirstPoll = resolve;
  });
  server = createServer((request, response) => {
    const path = request.url ?? "";
    requests.push(`${request.method} ${path}`);
    request.resume();
    response.setHeader("content-type", "application/json");
    if (request.method === "POST") {
      response.end(
        JSON.stringify({
          request_id: "req-submit",
          output: { task_id: TASK_ID, task_status: "PENDING" },
        }),
      );
      return;
    }
    notifyFirstPoll();
    if (options.hangPoll) return;
    response.end(
      JSON.stringify({
        request_id: "req-poll",
        output: { task_id: TASK_ID, task_status: "RUNNING" },
      }),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  return { origin: `http://127.0.0.1:${address.port}`, firstPoll, requests };
}

function spawnVideoGenerate(origin: string, extraArgs: string[], extraEnv: NodeJS.ProcessEnv = {}) {
  return spawnCommandE2e(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--model",
      "wan3.0-video",
      "--prompt",
      "sigint regression",
      "--base-url",
      origin,
      "--poll-interval",
      "1",
      "--out-dir",
      join(workDirectory, "videos"),
      "--output",
      "json",
      ...extraArgs,
    ],
    {
      BAILIAN_CONFIG_DIR: workDirectory,
      HOME: workDirectory,
      USERPROFILE: workDirectory,
      DASHSCOPE_API_KEY: "sk-sigint-fixture",
      DASHSCOPE_BASE_URL: "",
      BAILIAN_WORKSPACE_ID: "",
      HTTP_PROXY: "",
      HTTPS_PROXY: "",
      http_proxy: "",
      https_proxy: "",
      NO_PROXY: "127.0.0.1",
      no_proxy: "127.0.0.1",
      ...extraEnv,
    },
  );
}

async function withDeadline<Value>(promise: Promise<Value>, ms: number, label: string) {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function savedFiles(): string[] {
  try {
    return readdirSync(join(workDirectory, "videos"));
  } catch {
    return [];
  }
}

describe("e2e: delivery SIGINT (local mock long poll, subprocess)", () => {
  test("Ctrl-C during poll exits 130 and reports the interrupted task", async () => {
    const fixture = await startLongPollServer();
    const spawned = spawnVideoGenerate(fixture.origin, ["--timeout", "120"]);
    try {
      await withDeadline(fixture.firstPoll, POLL_START_TIMEOUT_MS, "first poll");
      const interruptedAt = Date.now();
      spawned.child.kill("SIGINT");
      const result = await withDeadline(spawned.result, EXIT_TIMEOUT_MS, "exit after SIGINT");
      const elapsedMs = Date.now() - interruptedAt;

      expect(result.exitCode, result.stderr).toBe(130);
      expect(result.stderr).toMatch(/Interrupted|已中断/);
      expect(result.stdout).toContain(TASK_ID);
      expect(result.stdout).toMatch(/"status":\s*"interrupted"/);
      expect(savedFiles()).toEqual([]);
      // Interrupt must not wait for the 120s budget or a full poll interval chain.
      expect(elapsedMs).toBeLessThan(EXIT_TIMEOUT_MS);
    } finally {
      spawned.child.kill("SIGKILL");
      await spawned.result;
      spawned.dispose();
    }
  }, 60_000);

  test("second Ctrl-C exits immediately while the first interrupt is held", async () => {
    // Hold the first interrupt so a lone Ctrl-C cannot finish cleanup by itself.
    const fixture = await startLongPollServer({ hangPoll: true });
    const spawned = spawnVideoGenerate(fixture.origin, ["--timeout", "120"], {
      BAILIAN_E2E_HOLD_INTERRUPT_MS: "8000",
    });
    try {
      await withDeadline(fixture.firstPoll, POLL_START_TIMEOUT_MS, "first poll");
      spawned.child.kill("SIGINT");
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(spawned.child.exitCode).toBeNull();
      const interruptedAt = Date.now();
      spawned.child.kill("SIGINT");
      const result = await withDeadline(spawned.result, 3_000, "exit after held 2x SIGINT");
      expect(result.exitCode, result.stderr).toBe(130);
      expect(Date.now() - interruptedAt).toBeLessThan(3_000);
    } finally {
      spawned.child.kill("SIGKILL");
      await spawned.result;
      spawned.dispose();
    }
  }, 60_000);

  test("pure timeout without SIGINT stays exit 5 with a timeout artifact", async () => {
    const fixture = await startLongPollServer();
    const spawned = spawnVideoGenerate(fixture.origin, ["--timeout", "2"]);
    try {
      const result = await withDeadline(spawned.result, EXIT_TIMEOUT_MS, "timeout exit");
      expect(result.exitCode, result.stderr).toBe(5);
      expect(result.stdout).toContain(TASK_ID);
      expect(result.stdout).not.toMatch(/"status":\s*"interrupted"/);
      expect(fixture.requests.some((entry) => entry.startsWith("GET "))).toBe(true);
      expect(savedFiles()).toEqual([]);
    } finally {
      spawned.child.kill("SIGKILL");
      await spawned.result;
      spawned.dispose();
    }
  }, 60_000);
});
