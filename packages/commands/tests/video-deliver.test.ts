import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  httpTransport,
  type CommandOutput,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import { withDeliveryBudget } from "../src/commands/shared/delivery.ts";
import { deliverVideosPipelined } from "../src/commands/video/deliver-shared.ts";

const localize = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);
let directory = "";

function captureOutput(
  results: Array<{
    artifacts?: Array<{
      status?: string;
      stage?: string;
      task_id?: string;
      recovery?: { kind?: string };
      url?: string;
    }>;
  }>,
): CommandOutput {
  return {
    result: (data) => {
      results.push(data as (typeof results)[number]);
    },
    progress: () => {},
    info: () => {},
    warning: () => {},
    debug: () => {},
  };
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "bl-video-deliver-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

test("path allocation errors become per-item publish failures", async () => {
  const blocked = join(directory, "not-a-dir");
  writeFileSync(blocked, "file");
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("payload"));
          controller.close();
        },
      }),
      { headers: { "content-length": "7" } },
    ),
  );

  const budget = withDeliveryBudget({ timeoutSec: 30, localize });
  const results: Array<{
    artifacts?: Array<{
      status?: string;
      stage?: string;
      task_id?: string;
      url?: string;
      recovery?: { kind?: string };
    }>;
  }> = [];
  try {
    await expect(
      deliverVideosPipelined(
        [
          Promise.resolve({
            kind: "videos" as const,
            taskId: "task-ok",
            urls: ["https://example.invalid/ok.mp4"],
          }),
          Promise.resolve({
            kind: "videos" as const,
            taskId: "task-blocked",
            urls: ["https://example.invalid/blocked.mp4"],
          }),
        ],
        {
          explicitOut: undefined,
          outDir: undefined,
          force: false,
          settings: { outputDir: blocked, quiet: true, output: "json" } as Settings,
          output: captureOutput(results),
          budget,
          localize,
        },
      ),
    ).rejects.toMatchObject({ exitCode: 1 });
  } finally {
    budget.release();
  }

  expect(results).toHaveLength(1);
  expect(results[0]?.artifacts).toHaveLength(2);
  expect(results[0]?.artifacts?.every((artifact) => artifact.status === "failed")).toBe(true);
  expect(results[0]?.artifacts?.map((artifact) => artifact.stage)).toEqual(["publish", "publish"]);
  expect(results[0]?.artifacts?.map((artifact) => artifact.task_id)).toEqual([
    "task-ok",
    "task-blocked",
  ]);
  expect(results[0]?.artifacts?.map((artifact) => artifact.url)).toEqual([
    "https://example.invalid/ok.mp4",
    "https://example.invalid/blocked.mp4",
  ]);
  expect(results[0]?.artifacts?.map((artifact) => artifact.recovery?.kind)).toEqual([
    "task_get",
    "task_get",
  ]);
});

test("no-download empty URL uses recoveryFor instead of task_get", async () => {
  const budget = withDeliveryBudget({ timeoutSec: 30, localize });
  const results: Array<{
    artifacts?: Array<{ status?: string; recovery?: { kind?: string }; task_id?: string }>;
  }> = [];
  try {
    await expect(
      deliverVideosPipelined(
        [
          Promise.resolve({
            kind: "videos" as const,
            taskId: "task-empty",
            urls: [],
          }),
        ],
        {
          explicitOut: undefined,
          outDir: undefined,
          force: false,
          noDownload: true,
          settings: { outputDir: directory, quiet: true, output: "json" } as Settings,
          output: captureOutput(results),
          budget,
          localize,
          recoveryFor: () => ({ kind: "none" }),
        },
      ),
    ).rejects.toMatchObject({ exitCode: 1 });
  } finally {
    budget.release();
  }

  expect(results[0]?.artifacts).toEqual([
    expect.objectContaining({
      status: "failed",
      task_id: "task-empty",
      recovery: { kind: "none" },
    }),
  ]);
});
