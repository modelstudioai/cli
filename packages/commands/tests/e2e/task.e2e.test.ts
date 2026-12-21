import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import {
  makeE2eOutputDir,
  parseStdoutJson,
  runCommandHelp,
  runCommandInProcess,
} from "./helpers.ts";
import { TASK_ROUTES } from "./topic-routes.ts";

const servers: Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
  for (const tempDir of tempDirs.splice(0)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

async function startServer(
  handler: (request: IncomingMessage, response: ServerResponse, body: string) => void,
): Promise<{ origin: string }> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      handler(request, response, body);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  return { origin: `http://127.0.0.1:${address.port}` };
}

describe("e2e: task get / task download", () => {
  test("task get --help exits 0", async () => {
    const { stderr, exitCode } = await runCommandHelp(TASK_ROUTES, ["task", "get", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--task-id/);
  });

  test("task download --help exits 0", async () => {
    const { stderr, exitCode } = await runCommandHelp(TASK_ROUTES, ["task", "download", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--task-id/);
    expect(stderr).toMatch(/--url/);
    expect(stderr).toMatch(/--index/);
  });

  test("task download requires exactly one of --task-id or --url", async () => {
    const missing = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--quiet",
      "--output",
      "json",
    ]);
    expect(missing.exitCode).toBe(2);

    const both = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--task-id",
      "task-1",
      "--url",
      "https://example.com/a.mp4",
      "--quiet",
      "--output",
      "json",
    ]);
    expect(both.exitCode).toBe(2);
  });

  test("task download --dry-run echoes the plan without requesting", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--task-id",
      "task-dry",
      "--index",
      "1",
      "--out",
      "out.bin",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "download",
      task_id: "task-dry",
      index: 1,
      out: "out.bin",
    });
  });

  test("task get collects artifact URLs from mixed task payloads", async () => {
    const { origin } = await startServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          output: {
            task_id: "task-mixed",
            task_status: "SUCCEEDED",
            video_url: "https://example.com/v.mp4",
            image_url: "https://example.com/i.jpg",
            Data: { TranslatedFileUrl: "https://example.com/t.pdf" },
            choices: [
              {
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: [{ image: "https://example.com/c.png", type: "image" }],
                },
              },
            ],
          },
          request_id: "req-mixed",
        }),
      );
    });

    const { stdout, stderr, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "get",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-mixed",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const body = parseStdoutJson<{
      artifacts?: Array<{ url?: string }>;
      choices?: unknown[];
    }>(stdout);
    expect(body.choices).toHaveLength(1);
    expect(body.artifacts?.map((item) => item.url)).toEqual([
      "https://example.com/v.mp4",
      "https://example.com/i.jpg",
      "https://example.com/t.pdf",
      "https://example.com/c.png",
    ]);
  });

  test("task download --task-id saves the selected index", async () => {
    const first = Buffer.from("first-bytes");
    const second = Buffer.from("second-bytes");
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-multi") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-multi",
              task_status: "SUCCEEDED",
              results: [{ url: `${origin}/one.png` }, { url: `${origin}/two.png` }],
            },
            request_id: "req-multi",
          }),
        );
        return;
      }
      if (url.pathname === "/one.png") {
        response.writeHead(200, { "content-type": "image/png" });
        response.end(first);
        return;
      }
      if (url.pathname === "/two.png") {
        response.writeHead(200, { "content-type": "image/png" });
        response.end(second);
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const outDir = makeE2eOutputDir("task-download-index");
    tempDirs.push(outDir);
    const dest = join(outDir, "picked.png");
    const { stdout, stderr, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-multi",
      "--index",
      "1",
      "--out",
      dest,
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const body = parseStdoutJson<{ saved?: string; url?: string }>(stdout);
    expect(body.saved).toBe(dest);
    expect(body.url).toBe(`${origin}/two.png`);
    expect(readFileSync(dest).equals(second)).toBe(true);
    expect(existsSync(join(outDir, "one.png"))).toBe(false);
  });

  test("task download --url saves a still-valid artifact", async () => {
    const bytes = Buffer.from("url-bytes");
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/direct.wav") {
        response.writeHead(200, { "content-type": "audio/wav" });
        response.end(bytes);
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const outDir = makeE2eOutputDir("task-download-url");
    tempDirs.push(outDir);
    const dest = join(outDir, "direct.wav");
    const { stdout, stderr, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--url",
      `${origin}/direct.wav`,
      "--out",
      dest,
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const body = parseStdoutJson<{ saved?: string; url?: string }>(stdout);
    expect(body.saved).toBe(dest);
    expect(readFileSync(dest).equals(bytes)).toBe(true);
  });

  test("task download reports a failed artifact when the task is not SUCCEEDED", async () => {
    const { origin } = await startServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          output: { task_id: "task-running", task_status: "RUNNING" },
          request_id: "req-running",
        }),
      );
    });

    const { stdout, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-running",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(1);
    const body = parseStdoutJson<{
      artifacts?: Array<{
        status?: string;
        task_id?: string;
        error?: { message?: string };
        recovery?: { kind?: string };
      }>;
    }>(stdout);
    expect(body.artifacts?.[0]?.status).toBe("failed");
    expect(body.artifacts?.[0]?.task_id).toBe("task-running");
    expect(body.artifacts?.[0]?.error?.message).toBe("Task is not complete (status: RUNNING).");
    expect(body.artifacts?.[0]?.recovery?.kind).toBe("task_get");
  });

  test("task download passes through the server message when a task FAILED", async () => {
    const { origin } = await startServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          output: {
            task_id: "task-failed",
            task_status: "FAILED",
            message: "Original service failure",
            code: "InternalError",
          },
          request_id: "req-failed",
        }),
      );
    });

    const { stdout, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-failed",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(1);
    const body = parseStdoutJson<{
      artifacts?: Array<{
        status?: string;
        task_id?: string;
        error?: { message?: string };
        recovery?: { kind?: string };
      }>;
    }>(stdout);
    expect(body.artifacts?.[0]?.status).toBe("failed");
    expect(body.artifacts?.[0]?.task_id).toBe("task-failed");
    expect(body.artifacts?.[0]?.error?.message).toBe("Original service failure");
    expect(body.artifacts?.[0]?.recovery?.kind).toBe("none");
  });

  test("task download rejects omni SUCCEEDED tasks when Success is not true", async () => {
    let downloaded = false;
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-omni-fail") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-omni-fail",
              task_status: "SUCCEEDED",
              Success: false,
              Code: 500,
              Message: "biz translation failed",
              Data: { TranslatedFileUrl: `${origin}/translated.pdf` },
            },
            request_id: "req-omni-fail",
          }),
        );
        return;
      }
      if (url.pathname === "/translated.pdf") {
        downloaded = true;
        response.writeHead(200, { "content-type": "application/pdf" });
        response.end(Buffer.from("should-not-download"));
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const { stdout, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-omni-fail",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(1);
    expect(downloaded).toBe(false);
    const body = parseStdoutJson<{
      artifacts?: Array<{
        status?: string;
        task_id?: string;
        error?: { message?: string; code?: string | number };
        recovery?: { kind?: string };
      }>;
    }>(stdout);
    expect(body.artifacts?.[0]?.status).toBe("failed");
    expect(body.artifacts?.[0]?.task_id).toBe("task-omni-fail");
    expect(body.artifacts?.[0]?.error?.message).toBe("biz translation failed");
    expect(body.artifacts?.[0]?.error?.code).toBe(500);
    expect(body.artifacts?.[0]?.recovery?.kind).toBe("none");
  });

  test("task download includes base_url when the task query fails", async () => {
    const { origin } = await startServer((_request, response) => {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: "query boom", request_id: "req-query-fail" }));
    });

    const { stdout, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-query-fail",
      "--output",
      "json",
    ]);
    expect(exitCode).not.toBe(0);
    const body = parseStdoutJson<{
      artifacts?: Array<{ status?: string; task_id?: string; base_url?: string }>;
    }>(stdout);
    expect(body.artifacts?.[0]?.status).toMatch(/failed|interrupted/);
    expect(body.artifacts?.[0]?.task_id).toBe("task-query-fail");
    expect(body.artifacts?.[0]?.base_url).toBe(origin);
  });
});
