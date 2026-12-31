import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { runCommandHelp, runCommandInProcess } from "./helpers.ts";
import { IMAGE_ROUTES, MUSIC_ROUTES, TASK_ROUTES, VIDEO_ROUTES } from "./topic-routes.ts";

const routes = { ...IMAGE_ROUTES, ...MUSIC_ROUTES, ...TASK_ROUTES, ...VIDEO_ROUTES };
const page = "https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage";
const unpurchased = "AccessDenied.Unpurchased";
const music = ["music", "generate", "--prompt", "test"];
const query = ["music", "task", "get", "--task-id", "task-123"];
const video = ["video", "generate", "--prompt", "test"];
const image = ["image", "generate", "--prompt", "test"];
const media = "https://example.com/media.jpg";

test.each([
  "music generate",
  "music ref",
  "music edit",
  "music task get",
  "image generate",
  "image edit",
  "video generate",
  "video ref",
  "video edit",
  "video task get",
  "video download",
  "task get",
  "task download",
])("%s help links to activation", async (command) => {
  const help = await runCommandHelp(routes, [...command.split(" "), "--help"]);
  expect(help.stderr).toContain(page);
});

async function simulate(
  args: string[],
  code = unpurchased,
  failedTask = false,
  language = "en-US",
) {
  const directory = mkdtempSync(join(tmpdir(), "activation-"));
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.method!);
    response.setHeader("content-type", "application/json");
    if (failedTask) {
      const output =
        request.method === "POST"
          ? { task_status: "PENDING" }
          : { task_status: "FAILED", code, message: "Server message" };
      response.end(
        JSON.stringify({ output: { task_id: "task-123", ...output }, request_id: "req-1" }),
      );
    } else {
      response.writeHead(403);
      response.end(JSON.stringify({ code, message: "Server message", request_id: "req-1" }));
    }
  });
  try {
    writeFileSync(join(directory, "config.json"), JSON.stringify({ language, telemetry: false }));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const result = await runCommandInProcess(
      routes,
      [...args, "--api-key", "sk-test", "--base-url", origin, "--quiet", "--output", "json"],
      { BAILIAN_CONFIG_DIR: directory },
    );
    return { ...result, requests };
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

test.each([
  { args: music, family: "HappyShrimp" },
  {
    args: ["music", "ref", "--prompt", "test", "--audio", "https://example.org/a.wav"],
    family: "HappyShrimp",
  },
  {
    args: ["music", "edit", "--prompt", "test", "--audio", "https://example.org/a.wav"],
    family: "HappyShrimp",
  },
  { args: query, family: "HappyShrimp" },
  { args: video, family: "HappyWan" },
  { args: [...video, "--model", "wan3.0-video"], family: "Wan" },
  {
    args: ["video", "edit", "--video", "https://example.com/movie.mp4", "--prompt", "test"],
    family: "HappyHorse",
  },
  {
    args: ["video", "ref", "--image", media, "--model", "happyhorse-1.1-r2v", "--prompt", "test"],
    family: "HappyHorse",
  },
  { args: [...image, "--model", "wan2.6-t2i"], family: "Wan" },
  {
    args: ["image", "edit", "--image", media, "--model", "wan2.7-image", "--prompt", "test"],
    family: "Wan",
  },
])("activation hint for $args", async ({ args, family }) => {
  const result = await simulate(args);
  expect(result.exitCode, result.stderr).toBe(1);
  expect(result.requests).toHaveLength(1);
  const { error } = JSON.parse(result.stderr);
  expect(error).toMatchObject({
    message: "Server message",
    api_code: unpurchased,
    http_status: 403,
    request_id: "req-1",
  });
  expect(error.hint).toContain(family);
  expect(error.hint).toContain(page);
});

test("unrelated permission errors and other models keep their original error", async () => {
  for (const result of [
    await simulate(music, "AccessDenied"),
    await simulate([...image, "--model", "qwen-image-3.0"]),
  ]) {
    expect(result.exitCode, result.stderr).toBe(1);
    expect(result.stderr).toContain("Server message");
    expect(result.stderr).not.toContain(page);
  }
});

test.each(
  [music, [...video, "--model", "wan3.0-video"], [...image, "--model", "wan2.6-t2i"]].map(
    (args) => ({ args }),
  ),
)("failed task for $args keeps the service fields and adds Chinese guidance", async ({ args }) => {
  const result = await simulate(args, unpurchased, true, "zh-CN");
  expect(result.requests).toEqual(["POST", "GET"]);
  expect(result.exitCode, result.stderr).toBe(1);
  const error = serviceFailure(result);
  expect(error).toMatchObject({
    message: "Server message",
    api_code: unpurchased,
    request_id: "req-1",
  });
  expect(error.hint).toContain("模型开通管理");
  expect(error.hint).toContain(page);
});

test("a failed task remains queryable with an activation hint", async () => {
  const result = await simulate(query, unpurchased, true);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    task_id: "task-123",
    task_status: "FAILED",
    code: unpurchased,
    message: "Server message",
    hint: expect.stringContaining(page),
  });
});

test("task ID lookup gives guidance without guessing the original video model", async () => {
  const args = ["video", "task", "get", "--task-id", "task-123"];
  const result = await simulate(args, unpurchased, true);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    task_status: "FAILED",
    code: unpurchased,
    request_id: "req-1",
    hint: expect.stringContaining(page),
  });
  const download = await simulate(
    ["video", "download", "--task-id", "task-123", "--out", "sample.mp4"],
    unpurchased,
    true,
  );
  expect(download.exitCode, download.stderr).toBe(1);
  expect(serviceFailure(download)).toMatchObject({
    message: "Server message",
    api_code: unpurchased,
    request_id: "req-1",
    hint: expect.stringContaining(page),
  });
});

test("generic task lookup and download keep activation guidance", async () => {
  const query = await simulate(["task", "get", "--task-id", "task-123"], unpurchased, true);
  expect(query.exitCode, query.stderr).toBe(0);
  expect(JSON.parse(query.stdout)).toMatchObject({
    task_status: "FAILED",
    code: unpurchased,
    request_id: "req-1",
    hint: expect.stringContaining(page),
  });
  const failedDownload = await simulate(
    ["task", "download", "--task-id", "task-123"],
    unpurchased,
    true,
  );
  expect(failedDownload.exitCode, failedDownload.stderr).toBe(1);
  expect(serviceFailure(failedDownload)).toMatchObject({
    message: "Server message",
    api_code: unpurchased,
    request_id: "req-1",
    hint: expect.stringContaining(page),
  });
  const deniedDownload = await simulate(["task", "download", "--task-id", "task-123"]);
  expect(deniedDownload.exitCode, deniedDownload.stderr).toBe(1);
  expect(serviceFailure(deniedDownload)).toMatchObject({
    message: "Server message",
    api_code: unpurchased,
    request_id: "req-1",
    hint: expect.stringContaining(page),
  });
});

test.each(["video generate", "video ref"])(
  "%s help lists 480P resolution tiers",
  async (command) => {
    const help = await runCommandHelp(routes, [...command.split(" "), "--help"]);
    expect(help.stderr).toContain("480P");
    expect(help.stderr).toContain("720P");
    expect(help.stderr).toContain("1080P");
  },
);

/** Delivery wait-mode reports artifacts[] on stdout; older commands still throw on stderr. */
function serviceFailure(result: { stdout: string; stderr: string }) {
  const stdout = result.stdout.trim();
  if (stdout.startsWith("{")) {
    const data = JSON.parse(stdout) as {
      artifacts?: Array<{ error?: { message?: string; hint?: string } }>;
    };
    if (data.artifacts?.[0]?.error) return data.artifacts[0].error;
  }
  return JSON.parse(result.stderr).error as { message?: string; hint?: string };
}
