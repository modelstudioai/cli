import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import * as delivery from "../../src/commands/shared/delivery.ts";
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

  test("task get collects HappyShrimp audio URLs", async () => {
    const { origin } = await startServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          output: {
            task_id: "task-music",
            task_status: "SUCCEEDED",
            audio_url: "https://example.com/song.mp3",
            raw_audio_url: "https://example.com/song.wav",
            title: "Demo",
          },
          request_id: "req-music",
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
      "task-music",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const body = parseStdoutJson<{
      audio_url?: string;
      raw_audio_url?: string;
      artifacts?: Array<{ url?: string; format?: string }>;
    }>(stdout);
    expect(body.audio_url).toBe("https://example.com/song.mp3");
    expect(body.raw_audio_url).toBe("https://example.com/song.wav");
    expect(body.artifacts).toEqual([
      { url: "https://example.com/song.mp3", format: "mp3" },
      { url: "https://example.com/song.wav", format: "wav" },
    ]);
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

  test("task download saves HappyShrimp audio from a music task", async () => {
    const mp3 = Buffer.from("music-mp3");
    const wav = Buffer.from("music-wav");
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-music-dl") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-music-dl",
              task_status: "SUCCEEDED",
              audio_url: `${origin}/song.mp3`,
              raw_audio_url: `${origin}/song.wav`,
            },
            request_id: "req-music-dl",
          }),
        );
        return;
      }
      if (url.pathname === "/song.mp3") {
        response.writeHead(200, { "content-type": "audio/mpeg" });
        response.end(mp3);
        return;
      }
      if (url.pathname === "/song.wav") {
        response.writeHead(200, { "content-type": "audio/wav" });
        response.end(wav);
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const outDir = makeE2eOutputDir("task-download-music");
    tempDirs.push(outDir);
    const dest = join(outDir, "song.wav");
    const { stdout, stderr, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-music-dl",
      "--index",
      "1",
      "--out",
      dest,
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const body = parseStdoutJson<{
      artifacts?: Array<{ index?: number; url?: string }>;
    }>(stdout);
    expect(body.artifacts?.[0]?.index).toBe(1);
    expect(body.artifacts?.[0]?.url).toBe(`${origin}/song.wav`);
    expect(readFileSync(dest).equals(wav)).toBe(true);

    const defaultMusic = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-music-dl",
      "--index",
      "0",
      "--output",
      "json",
    ]);
    expect(defaultMusic.exitCode, defaultMusic.stderr).toBe(0);
    const defaultMusicBody = parseStdoutJson<{ saved?: string }>(defaultMusic.stdout);
    expect(defaultMusicBody.saved).toMatch(/[/\\]music[/\\]task-music-dl_0\.mp3$/);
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
    const body = parseStdoutJson<{
      saved?: string;
      url?: string;
      artifacts?: Array<{ index?: number; url?: string }>;
    }>(stdout);
    expect(body.saved).toBe(dest);
    expect(body.url).toBe(`${origin}/two.png`);
    expect(body.artifacts?.[0]?.index).toBe(1);
    expect(body.artifacts?.[0]?.url).toBe(`${origin}/two.png`);
    expect(readFileSync(dest).equals(second)).toBe(true);
    expect(existsSync(join(outDir, "one.png"))).toBe(false);
  });

  test("task download --index keeps original numbers after a failed translation", async () => {
    const videoBytes = Buffer.from("keep-video");
    const imageBytes = Buffer.from("keep-image");
    const choiceBytes = Buffer.from("keep-choice");
    const hits: string[] = [];
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-mixed-fail") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-mixed-fail",
              task_status: "SUCCEEDED",
              Success: false,
              Code: 500,
              Message: "biz translation failed",
              video_url: `${origin}/clip.mp4`,
              image_url: `${origin}/poster.jpg`,
              Data: { TranslatedFileUrl: `${origin}/translated.pdf` },
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: [{ image: `${origin}/choice.png`, type: "image" }],
                  },
                },
              ],
            },
            request_id: "req-mixed-fail",
          }),
        );
        return;
      }
      hits.push(url.pathname);
      if (url.pathname === "/clip.mp4") {
        response.writeHead(200, { "content-type": "video/mp4" });
        response.end(videoBytes);
        return;
      }
      if (url.pathname === "/poster.jpg") {
        response.writeHead(200, { "content-type": "image/jpeg" });
        response.end(imageBytes);
        return;
      }
      if (url.pathname === "/choice.png") {
        response.writeHead(200, { "content-type": "image/png" });
        response.end(choiceBytes);
        return;
      }
      if (url.pathname === "/translated.pdf") {
        response.writeHead(200, { "content-type": "application/pdf" });
        response.end(Buffer.from("should-not-download"));
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const outDir = makeE2eOutputDir("task-download-index-original");
    tempDirs.push(outDir);
    const selected = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-mixed-fail",
      "--index",
      "3",
      "--out-dir",
      outDir,
      "--output",
      "json",
    ]);
    expect(selected.exitCode, selected.stderr).toBe(0);
    const selectedBody = parseStdoutJson<{
      artifacts?: Array<{ index?: number; url?: string; status?: string }>;
    }>(selected.stdout);
    expect(selectedBody.artifacts).toEqual([
      expect.objectContaining({
        index: 3,
        url: `${origin}/choice.png`,
        status: "saved",
      }),
    ]);
    expect(hits).toEqual(["/choice.png"]);

    hits.length = 0;
    const failedTranslation = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-mixed-fail",
      "--index",
      "2",
      "--out-dir",
      outDir,
      "--output",
      "json",
    ]);
    expect(failedTranslation.exitCode).toBe(1);
    const failedBody = parseStdoutJson<{
      artifacts?: Array<{
        index?: number;
        status?: string;
        error?: { message?: string; api_code?: string; request_id?: string };
      }>;
    }>(failedTranslation.stdout);
    expect(failedBody.artifacts?.[0]?.index).toBe(2);
    expect(failedBody.artifacts?.[0]?.status).toBe("failed");
    expect(failedBody.artifacts?.[0]?.error?.message).toBe("biz translation failed");
    expect(failedBody.artifacts?.[0]?.error?.api_code).toBe("500");
    expect(failedBody.artifacts?.[0]?.error?.request_id).toBe("req-mixed-fail");
    expect(hits).toEqual([]);
  });

  test("task download --index of a failed translation does not pick the next URL", async () => {
    const extraBytes = Buffer.from("keep-extra");
    const hits: string[] = [];
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-translate-fail") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-translate-fail",
              task_status: "SUCCEEDED",
              Success: false,
              Message: "biz translation failed",
              Data: { TranslatedFileUrl: `${origin}/translated.pdf` },
              results: [{ url: `${origin}/extra.png` }],
            },
            request_id: "req-translate-fail",
          }),
        );
        return;
      }
      hits.push(url.pathname);
      if (url.pathname === "/extra.png") {
        response.writeHead(200, { "content-type": "image/png" });
        response.end(extraBytes);
        return;
      }
      if (url.pathname === "/translated.pdf") {
        response.writeHead(200, { "content-type": "application/pdf" });
        response.end(Buffer.from("should-not-download"));
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const outDir = makeE2eOutputDir("task-download-index-failed-translation");
    tempDirs.push(outDir);
    const failedTranslation = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-translate-fail",
      "--index",
      "0",
      "--out-dir",
      outDir,
      "--output",
      "json",
    ]);
    expect(failedTranslation.exitCode).toBe(1);
    const failedBody = parseStdoutJson<{
      artifacts?: Array<{ index?: number; status?: string; error?: { message?: string } }>;
    }>(failedTranslation.stdout);
    expect(failedBody.artifacts?.[0]?.index).toBe(0);
    expect(failedBody.artifacts?.[0]?.status).toBe("failed");
    expect(failedBody.artifacts?.[0]?.error?.message).toBe("biz translation failed");
    expect(hits).toEqual([]);

    const selected = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-translate-fail",
      "--index",
      "1",
      "--out-dir",
      outDir,
      "--output",
      "json",
    ]);
    expect(selected.exitCode, selected.stderr).toBe(0);
    const selectedBody = parseStdoutJson<{
      artifacts?: Array<{ index?: number; url?: string; status?: string }>;
    }>(selected.stdout);
    expect(selectedBody.artifacts).toEqual([
      expect.objectContaining({
        index: 1,
        url: `${origin}/extra.png`,
        status: "saved",
      }),
    ]);
    expect(hits).toEqual(["/extra.png"]);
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

    const defaultSpeech = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--url",
      `${origin}/direct.wav`,
      "--output",
      "json",
    ]);
    expect(defaultSpeech.exitCode, defaultSpeech.stderr).toBe(0);
    const defaultSpeechBody = parseStdoutJson<{ saved?: string }>(defaultSpeech.stdout);
    expect(defaultSpeechBody.saved).toMatch(/[/\\]speech[/\\]artifact\.wav$/);
  });

  test("task download keeps queried URLs when destination planning fails", async () => {
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-plan") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-plan",
              task_status: "SUCCEEDED",
              video_url: `${origin}/clip.mp4`,
            },
            request_id: "req-plan",
          }),
        );
        return;
      }
      response.writeHead(404);
      response.end();
    });
    const allocate = vi.spyOn(delivery, "allocateDestPaths").mockImplementation(() => {
      throw new Error("ENOTDIR: not a directory");
    });
    try {
      const { stdout, exitCode } = await runCommandInProcess(TASK_ROUTES, [
        "task",
        "download",
        "--base-url",
        origin,
        "--api-key",
        "sk-test",
        "--task-id",
        "task-plan",
        "--output",
        "json",
      ]);
      expect(exitCode).toBe(1);
      const body = parseStdoutJson<{
        artifacts?: Array<{
          status?: string;
          url?: string;
          task_id?: string;
          recovery?: { kind?: string };
          error?: { message?: string };
        }>;
      }>(stdout);
      expect(body.artifacts).toEqual([
        expect.objectContaining({
          status: "failed",
          url: `${origin}/clip.mp4`,
          task_id: "task-plan",
          recovery: expect.objectContaining({ kind: "task_get" }),
          error: expect.objectContaining({ message: "ENOTDIR: not a directory" }),
        }),
      ]);
    } finally {
      allocate.mockRestore();
    }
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

    const { stdout, stderr, exitCode } = await runCommandInProcess(TASK_ROUTES, [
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
    expect(stderr).not.toContain("A final result has already been written");
    expect(JSON.parse(stderr.trim()).error.message).toMatch(/failed to save|保存失败/);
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

    const { stdout, stderr, exitCode } = await runCommandInProcess(TASK_ROUTES, [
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
    expect(stderr).not.toContain("A final result has already been written");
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

  test.each([
    { label: "false", success: false },
    { label: "missing", success: undefined },
  ])("task download rejects omni SUCCEEDED tasks when Success is $label", async ({ success }) => {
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
              ...(success === undefined ? {} : { Success: success }),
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

    const { stdout, stderr, exitCode } = await runCommandInProcess(TASK_ROUTES, [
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
    expect(stderr).not.toContain("A final result has already been written");
    const body = parseStdoutJson<{
      artifacts?: Array<{
        status?: string;
        task_id?: string;
        error?: {
          message?: string;
          code?: string | number;
          api_code?: string;
          request_id?: string;
        };
        recovery?: { kind?: string };
      }>;
    }>(stdout);
    expect(body.artifacts?.[0]?.status).toBe("failed");
    expect(body.artifacts?.[0]?.task_id).toBe("task-omni-fail");
    expect(body.artifacts?.[0]?.error?.message).toBe("biz translation failed");
    expect(body.artifacts?.[0]?.error?.code).toBe(1);
    expect(body.artifacts?.[0]?.error?.api_code).toBe("500");
    expect(body.artifacts?.[0]?.error?.request_id).toBe("req-omni-fail");
    expect(body.artifacts?.[0]?.recovery?.kind).toBe("none");
  });

  test("omni business Code 3 does not collide with AUTH exit priority", async () => {
    const { origin } = await startServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          output: {
            task_id: "task-omni-code-3",
            task_status: "SUCCEEDED",
            Success: false,
            Code: 3,
            Message: "biz auth-looking code",
          },
          request_id: "req-omni-code-3",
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
      "task-omni-code-3",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(1);
    const body = parseStdoutJson<{
      artifacts?: Array<{ error?: { code?: string | number; api_code?: string } }>;
    }>(stdout);
    expect(body.artifacts?.[0]?.error?.code).toBe(1);
    expect(body.artifacts?.[0]?.error?.api_code).toBe("3");
  });

  test("mixed task without Success downloads video and image but not translation", async () => {
    const videoBytes = Buffer.from("mixed-video");
    const imageBytes = Buffer.from("mixed-image");
    const downloadedPaths: string[] = [];
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-mixed") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-mixed",
              task_status: "SUCCEEDED",
              video_url: `${origin}/clip.mp4`,
              image_url: `${origin}/poster.jpg`,
              Data: { TranslatedFileUrl: `${origin}/translated.pdf` },
            },
            request_id: "req-mixed",
          }),
        );
        return;
      }
      downloadedPaths.push(url.pathname);
      if (url.pathname === "/clip.mp4") {
        response.writeHead(200, { "content-type": "video/mp4" });
        response.end(videoBytes);
        return;
      }
      if (url.pathname === "/poster.jpg") {
        response.writeHead(200, { "content-type": "image/jpeg" });
        response.end(imageBytes);
        return;
      }
      if (url.pathname === "/translated.pdf") {
        response.writeHead(200, { "content-type": "application/pdf" });
        response.end(Buffer.from("translated"));
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const outDir = makeE2eOutputDir("task-download-mixed");
    tempDirs.push(outDir);
    const { stdout, stderr, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-mixed",
      "--out-dir",
      outDir,
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const body = parseStdoutJson<{
      artifacts?: Array<{ status?: string; url?: string }>;
    }>(stdout);
    expect(body.artifacts?.map((artifact) => artifact.status)).toEqual(["saved", "saved"]);
    expect(body.artifacts?.map((artifact) => artifact.url)).toEqual([
      `${origin}/clip.mp4`,
      `${origin}/poster.jpg`,
    ]);
    expect(downloadedPaths.sort()).toEqual(["/clip.mp4", "/poster.jpg"]);
  });

  test("task download --index uses the same mixed-task URL as task get", async () => {
    const imageBytes = Buffer.from("poster");
    const videoBytes = Buffer.from("clip");
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-mixed-index") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-mixed-index",
              task_status: "SUCCEEDED",
              image_url: `${origin}/poster.jpg`,
              results: [{ url: `${origin}/clip.mp4` }],
            },
            request_id: "req-mixed-index",
          }),
        );
        return;
      }
      if (url.pathname === "/poster.jpg") {
        response.writeHead(200, { "content-type": "image/jpeg" });
        response.end(imageBytes);
        return;
      }
      if (url.pathname === "/clip.mp4") {
        response.writeHead(200, { "content-type": "video/mp4" });
        response.end(videoBytes);
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const listed = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "get",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-mixed-index",
      "--output",
      "json",
    ]);
    expect(listed.exitCode, listed.stderr).toBe(0);
    const listedBody = parseStdoutJson<{ artifacts?: Array<{ url?: string }> }>(listed.stdout);
    expect(listedBody.artifacts?.[1]?.url).toBe(`${origin}/clip.mp4`);

    const outDir = makeE2eOutputDir("task-download-mixed-index");
    tempDirs.push(outDir);
    const dest = join(outDir, "picked.mp4");
    const downloaded = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-mixed-index",
      "--index",
      "1",
      "--out",
      dest,
      "--output",
      "json",
    ]);
    expect(downloaded.exitCode, downloaded.stderr).toBe(0);
    const downloadedBody = parseStdoutJson<{
      url?: string;
      artifacts?: Array<{ index?: number; url?: string }>;
    }>(downloaded.stdout);
    expect(downloadedBody.url).toBe(listedBody.artifacts?.[1]?.url);
    expect(downloadedBody.artifacts?.[0]?.index).toBe(1);
    expect(readFileSync(dest).equals(videoBytes)).toBe(true);
  });

  test("task download saves an extensionless translation with FileType pdf", async () => {
    const pdfBytes = Buffer.from("%PDF");
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-filetype") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-filetype",
              task_status: "SUCCEEDED",
              Success: true,
              Data: { TranslatedFileUrl: `${origin}/translated`, FileType: "pdf" },
            },
            request_id: "req-filetype",
          }),
        );
        return;
      }
      if (url.pathname === "/translated") {
        response.writeHead(200, { "content-type": "application/pdf" });
        response.end(pdfBytes);
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const outDir = makeE2eOutputDir("task-download-filetype");
    tempDirs.push(outDir);
    const { stdout, stderr, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-filetype",
      "--out-dir",
      outDir,
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const body = parseStdoutJson<{
      saved?: string;
      artifacts?: Array<{ path?: string; format?: string }>;
    }>(stdout);
    expect(body.artifacts?.[0]?.format).toBe("pdf");
    expect(body.saved).toMatch(/\.pdf$/);
    expect(readFileSync(body.saved!).equals(pdfBytes)).toBe(true);
  });

  test("task download writes mixed artifacts into per-format default directories", async () => {
    const videoBytes = Buffer.from("clip");
    const imageBytes = Buffer.from("poster");
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-mixed-dirs") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-mixed-dirs",
              task_status: "SUCCEEDED",
              video_url: `${origin}/clip.mp4`,
              image_url: `${origin}/poster.jpg`,
            },
            request_id: "req-mixed-dirs",
          }),
        );
        return;
      }
      if (url.pathname === "/clip.mp4") {
        response.writeHead(200, { "content-type": "video/mp4" });
        response.end(videoBytes);
        return;
      }
      if (url.pathname === "/poster.jpg") {
        response.writeHead(200, { "content-type": "image/jpeg" });
        response.end(imageBytes);
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const { stdout, stderr, exitCode } = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-mixed-dirs",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const body = parseStdoutJson<{
      saved?: string[];
      artifacts?: Array<{ path?: string; format?: string }>;
    }>(stdout);
    const artifacts = body.artifacts ?? [];
    expect(
      artifacts.some(
        (artifact) =>
          artifact.path &&
          basename(dirname(artifact.path)) === "videos" &&
          artifact.format === "mp4",
      ),
    ).toBe(true);
    expect(
      artifacts.some(
        (artifact) =>
          artifact.path &&
          basename(dirname(artifact.path)) === "images" &&
          artifact.format === "jpg",
      ),
    ).toBe(true);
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

  test("task get and download keep music metadata when results repeat a suffix-less audio URL", async () => {
    const audioBytes = Buffer.from("music-fixture");
    const hits: string[] = [];
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-music-dup") {
        response.writeHead(200, { "content-type": "application/json" });
        const shared = `${origin}/audio`;
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-music-dup",
              task_status: "SUCCEEDED",
              results: [{ url: shared }],
              audio_url: shared,
            },
            request_id: "req-music-dup",
          }),
        );
        return;
      }
      hits.push(`${request.method} ${url.pathname}${url.search}`);
      if (url.pathname === "/audio") {
        response.writeHead(200, { "content-type": "audio/mpeg" });
        response.end(audioBytes);
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const home = mkdtempSync(join(tmpdir(), "bl-task-music-dup-"));
    tempDirs.push(home);
    const listed = await runCommandInProcess(
      TASK_ROUTES,
      [
        "task",
        "get",
        "--base-url",
        origin,
        "--api-key",
        "sk-test",
        "--task-id",
        "task-music-dup",
        "--output",
        "json",
      ],
      { HOME: home },
    );
    expect(listed.exitCode, listed.stderr).toBe(0);
    const listedBody = parseStdoutJson<{
      artifacts?: Array<{ url?: string; format?: string; source?: string }>;
    }>(listed.stdout);
    expect(listedBody.artifacts).toEqual([{ url: `${origin}/audio`, format: "mp3" }]);

    const downloaded = await runCommandInProcess(
      TASK_ROUTES,
      [
        "task",
        "download",
        "--base-url",
        origin,
        "--api-key",
        "sk-test",
        "--task-id",
        "task-music-dup",
        "--output",
        "json",
      ],
      { HOME: home },
    );
    expect(downloaded.exitCode, downloaded.stderr).toBe(0);
    const downloadedBody = parseStdoutJson<{
      saved?: string;
      artifacts?: Array<{ path?: string; format?: string }>;
    }>(downloaded.stdout);
    expect(downloadedBody.artifacts?.[0]?.format).toBe("mp3");
    expect(downloadedBody.saved).toMatch(/[/\\]music[/\\]task-music-dup\.mp3$/);
    expect(readFileSync(downloadedBody.saved!).equals(audioBytes)).toBe(true);
    expect(hits).toEqual(["GET /audio"]);
  });

  test("task download saves a suffix-less results video beside a cover", async () => {
    const coverBytes = Buffer.from("cover-bytes");
    const videoBytes = Buffer.from("video-bytes");
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-cover-video") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-cover-video",
              task_status: "SUCCEEDED",
              image_url: `${origin}/cover.jpg`,
              results: [{ url: `${origin}/video?id=1` }],
            },
            request_id: "req-cover-video",
          }),
        );
        return;
      }
      if (url.pathname === "/cover.jpg") {
        response.writeHead(200, { "content-type": "image/jpeg" });
        response.end(coverBytes);
        return;
      }
      if (url.pathname === "/video") {
        response.writeHead(200, { "content-type": "video/mp4" });
        response.end(videoBytes);
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const home = mkdtempSync(join(tmpdir(), "bl-task-cover-video-"));
    tempDirs.push(home);
    const all = await runCommandInProcess(
      TASK_ROUTES,
      [
        "task",
        "download",
        "--base-url",
        origin,
        "--api-key",
        "sk-test",
        "--task-id",
        "task-cover-video",
        "--output",
        "json",
      ],
      { HOME: home },
    );
    expect(all.exitCode, all.stderr).toBe(0);
    const allBody = parseStdoutJson<{
      artifacts?: Array<{ index?: number; path?: string; format?: string }>;
    }>(all.stdout);
    const cover = allBody.artifacts?.find((item) => item.index === 0);
    const video = allBody.artifacts?.find((item) => item.index === 1);
    expect(cover?.path && basename(dirname(cover.path))).toBe("images");
    expect(video?.format).toBe("mp4");
    expect(video?.path && basename(dirname(video.path))).toBe("videos");
    expect(video?.path?.endsWith(".mp4")).toBe(true);
    expect(readFileSync(cover!.path!).equals(coverBytes)).toBe(true);
    expect(readFileSync(video!.path!).equals(videoBytes)).toBe(true);

    const indexed = await runCommandInProcess(
      TASK_ROUTES,
      [
        "task",
        "download",
        "--base-url",
        origin,
        "--api-key",
        "sk-test",
        "--task-id",
        "task-cover-video",
        "--index",
        "1",
        "--output",
        "json",
      ],
      { HOME: home },
    );
    expect(indexed.exitCode, indexed.stderr).toBe(0);
    const indexedBody = parseStdoutJson<{
      artifacts?: Array<{ index?: number; path?: string; format?: string }>;
    }>(indexed.stdout);
    expect(indexedBody.artifacts?.[0]?.index).toBe(1);
    expect(indexedBody.artifacts?.[0]?.format).toBe("mp4");
    expect(
      indexedBody.artifacts?.[0]?.path && basename(dirname(indexedBody.artifacts[0].path!)),
    ).toBe("videos");
  });

  test("task download keeps explicit paths while reporting the resolved format", async () => {
    const videoBytes = Buffer.from("explicit-video");
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-explicit-video") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-explicit-video",
              task_status: "SUCCEEDED",
              image_url: `${origin}/cover.jpg`,
              results: [{ url: `${origin}/video?id=1` }],
            },
            request_id: "req-explicit-video",
          }),
        );
        return;
      }
      if (url.pathname === "/cover.jpg") {
        response.writeHead(200, { "content-type": "image/jpeg" });
        response.end(Buffer.from("cover"));
        return;
      }
      if (url.pathname === "/video") {
        response.writeHead(200, { "content-type": "video/mp4" });
        response.end(videoBytes);
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const outDir = makeE2eOutputDir("task-download-explicit-video");
    tempDirs.push(outDir);
    const explicitOut = join(outDir, "custom.bin");
    const explicit = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-explicit-video",
      "--index",
      "1",
      "--out",
      explicitOut,
      "--output",
      "json",
    ]);
    expect(explicit.exitCode, explicit.stderr).toBe(0);
    const explicitBody = parseStdoutJson<{
      saved?: string;
      artifacts?: Array<{ path?: string; format?: string }>;
    }>(explicit.stdout);
    expect(explicitBody.saved).toBe(explicitOut);
    expect(explicitBody.artifacts?.[0]?.format).toBe("mp4");
    expect(readFileSync(explicitOut).equals(videoBytes)).toBe(true);

    const dirDownload = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-explicit-video",
      "--index",
      "1",
      "--out-dir",
      outDir,
      "--output",
      "json",
    ]);
    expect(dirDownload.exitCode, dirDownload.stderr).toBe(0);
    const dirBody = parseStdoutJson<{
      saved?: string;
      artifacts?: Array<{ path?: string; format?: string }>;
    }>(dirDownload.stdout);
    expect(dirBody.artifacts?.[0]?.format).toBe("mp4");
    expect(dirBody.saved?.startsWith(outDir)).toBe(true);
    expect(dirBody.saved?.endsWith(".mp4")).toBe(true);
  });

  test("task download does not overwrite an existing file and auto-renames the next save", async () => {
    const videoBytes = Buffer.from("rename-video");
    const { origin } = await startServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/v1/tasks/task-rename-video") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            output: {
              task_id: "task-rename-video",
              task_status: "SUCCEEDED",
              results: [{ url: `${origin}/video?id=1` }],
            },
            request_id: "req-rename-video",
          }),
        );
        return;
      }
      if (url.pathname === "/video") {
        response.writeHead(200, { "content-type": "video/mp4" });
        response.end(videoBytes);
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const outDir = makeE2eOutputDir("task-download-rename-video");
    tempDirs.push(outDir);
    const first = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-rename-video",
      "--out-dir",
      outDir,
      "--output",
      "json",
    ]);
    expect(first.exitCode, first.stderr).toBe(0);
    const firstBody = parseStdoutJson<{ saved?: string }>(first.stdout);
    expect(firstBody.saved).toBe(join(outDir, "task-rename-video.mp4"));

    const second = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-rename-video",
      "--out-dir",
      outDir,
      "--output",
      "json",
    ]);
    expect(second.exitCode, second.stderr).toBe(0);
    const secondBody = parseStdoutJson<{ saved?: string }>(second.stdout);
    expect(secondBody.saved).toBe(join(outDir, "task-rename-video_1.mp4"));
    expect(readFileSync(join(outDir, "task-rename-video.mp4")).equals(videoBytes)).toBe(true);

    const explicit = join(outDir, "keep.mp4");
    writeFileSync(explicit, "keep-me");
    const refused = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-rename-video",
      "--out",
      explicit,
      "--output",
      "json",
    ]);
    expect(refused.exitCode).not.toBe(0);
    expect(readFileSync(explicit, "utf8")).toBe("keep-me");

    const forced = await runCommandInProcess(TASK_ROUTES, [
      "task",
      "download",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--task-id",
      "task-rename-video",
      "--out",
      explicit,
      "--force",
      "--output",
      "json",
    ]);
    expect(forced.exitCode, forced.stderr).toBe(0);
    expect(readFileSync(explicit).equals(videoBytes)).toBe(true);
  });
});
