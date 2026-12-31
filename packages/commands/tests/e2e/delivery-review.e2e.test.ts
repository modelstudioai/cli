import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { parseStdoutJson, runCommandE2e, runCommandInProcess } from "./helpers.ts";
import type { E2eRouteExports } from "./topic-routes.ts";

const ROUTES: E2eRouteExports = {
  "image generate": "imageGenerate",
  "image edit": "imageEdit",
  "image translate": "imageTranslate",
  "video generate": "videoGenerate",
  "video edit": "videoEdit",
  "video ref": "videoRef",
  "video retalk": "videoRetalk",
  "video style": "videoStyle",
  "video download": "videoDownload",
  "task get": "taskGet",
  "task download": "taskDownload",
  "speech synthesize": "speechSynthesize",
  "speech recognize": "speechRecognize",
  "speech generate": "speechGenerate",
  "speech voice design": "speechVoiceDesign",
  "speech voice preview": "speechVoicePreview",
  omni: "textOmni",
  "omni translate": "omniTranslate",
};

const servers: Server[] = [];
let directory = "";
let origin = "";
let requests: string[] = [];
let handler: (request: IncomingMessage, response: ServerResponse, body: string) => void;

const ENV = {
  DASHSCOPE_API_KEY: "",
  DASHSCOPE_BASE_URL: "",
  BAILIAN_API_KEY: "",
  BAILIAN_BASE_URL: "",
};

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "bl-delivery-review-"));
  requests = [];
  handler = (_request, response) => {
    response.writeHead(500).end();
  };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      requests.push(`${request.method} ${request.url}`);
      handler(request, response, Buffer.concat(chunks).toString("utf8"));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
  rmSync(directory, { recursive: true, force: true });
});

function json(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function bytes(response: ServerResponse, payload = "payload"): void {
  response.writeHead(200, { "content-length": String(Buffer.byteLength(payload)) });
  response.end(payload);
}

async function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  return runCommandInProcess(
    ROUTES,
    [...args, "--api-key", "sk-test", "--base-url", origin, "--output", "json", "--quiet"],
    { ...ENV, ...env },
    { cwd: directory },
  );
}

function artifactsOf(stdout: string): Array<Record<string, unknown>> {
  const body = parseStdoutJson<{ artifacts?: Array<Record<string, unknown>> }>(stdout);
  return body.artifacts ?? [];
}

/** Replace an existing destination file after the command has already preflighted it. */
function replaceFile(path: string): void {
  renameSync(path, `${path}.original`);
  writeFileSync(path, "replacement");
}

describe("delivery review contracts", () => {
  test("image generate --force keeps a destination replaced after preflight", async () => {
    const outDir = join(directory, "images");
    mkdirSync(outDir);
    const destination = join(outDir, "fixed.png");
    writeFileSync(destination, "original");
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response);
        return;
      }
      replaceFile(destination);
      json(response, {
        output: { choices: [{ message: { content: [{ image: `${origin}/files/a.png` }] } }] },
      });
    };
    const result = await run([
      "image",
      "generate",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "lake",
      "--out-dir",
      outDir,
      "--out-prefix",
      "fixed",
      "--force",
    ]);
    expect(result.exitCode, result.stderr).not.toBe(0);
    expect(readFileSync(destination, "utf8")).toBe("replacement");
    expect(artifactsOf(result.stdout)[0]?.status).toBe("failed");
  });

  const forceReplaceEntries = [
    {
      name: "image edit",
      args: [
        "image",
        "edit",
        "--model",
        "qwen-image-3.0",
        "--prompt",
        "lake",
        "--image",
        "https://example.com/source.png",
      ],
      file: "fixed.png",
      flags: (out: string) => ["--out-dir", out, "--out-prefix", "fixed", "--force"],
    },
    {
      name: "video generate",
      args: ["video", "generate", "--prompt", "lake"],
      file: "clip.mp4",
      flags: (out: string) => ["--out", join(out, "clip.mp4"), "--force", "--poll-interval", "0"],
    },
    {
      name: "video edit",
      args: ["video", "edit", "--prompt", "lake", "--video", "https://example.com/source.mp4"],
      file: "clip.mp4",
      flags: (out: string) => ["--out", join(out, "clip.mp4"), "--force", "--poll-interval", "0"],
    },
    {
      name: "video ref",
      args: ["video", "ref", "--prompt", "lake", "--image", "https://example.com/source.png"],
      file: "clip.mp4",
      flags: (out: string) => ["--out", join(out, "clip.mp4"), "--force", "--poll-interval", "0"],
    },
    {
      name: "video style",
      args: ["video", "style", "--video", "https://example.com/source.mp4"],
      file: "clip.mp4",
      flags: (out: string) => [
        "--out",
        join(out, "clip.mp4"),
        "--force",
        "--poll-interval",
        "0.01",
      ],
    },
    {
      name: "video retalk",
      args: [
        "video",
        "retalk",
        "--video",
        "https://example.com/source.mp4",
        "--audio",
        "https://example.com/source.wav",
      ],
      file: "clip.mp4",
      flags: (out: string) => [
        "--out",
        join(out, "clip.mp4"),
        "--force",
        "--poll-interval",
        "0.01",
      ],
    },
    {
      name: "video download",
      args: ["video", "download", "--task-id", "task-1"],
      file: "clip.mp4",
      flags: (out: string) => ["--out", join(out, "clip.mp4"), "--force"],
    },
    {
      name: "task download",
      args: ["task", "download", "--task-id", "task-1"],
      file: "clip.mp4",
      flags: (out: string) => ["--out", join(out, "clip.mp4"), "--force"],
    },
    {
      name: "speech synthesize",
      args: ["speech", "synthesize", "--text", "hello", "--voice", "longanlingxin"],
      file: "clip.mp3",
      flags: (out: string) => ["--out", join(out, "clip.mp3"), "--force"],
    },
    {
      name: "speech generate",
      args: ["speech", "generate", "--text-prompt", "hello"],
      file: "fixed.wav",
      flags: (out: string) => ["--out-dir", out, "--out-prefix", "fixed", "--force"],
    },
    {
      name: "speech voice preview",
      args: ["speech", "voice", "preview", "--id", "voice-1"],
      file: "clip.wav",
      flags: (out: string) => ["--out", join(out, "clip.wav"), "--force"],
    },
    {
      name: "speech recognize",
      args: [
        "speech",
        "recognize",
        "--model",
        "fun-asr-flash-2026-06-15",
        "--url",
        "https://example.com/sample.wav",
      ],
      file: "clip.json",
      flags: (out: string) => ["--out", join(out, "clip.json"), "--force"],
    },
    {
      name: "speech voice design",
      args: [
        "speech",
        "voice",
        "design",
        "--prompt",
        "warm narrator",
        "--preview-text",
        "Welcome to today's program.",
        "--prefix",
        "demo",
        "--target-model",
        "cosyvoice-v3.5-plus",
      ],
      file: "clip.wav",
      flags: (out: string) => ["--out", join(out, "clip.wav"), "--force"],
    },
    {
      name: "omni",
      args: ["omni", "--message", "hi"],
      file: "clip.wav",
      flags: (out: string) => ["--audio-out", join(out, "clip.wav"), "--force"],
    },
    {
      name: "omni translate",
      args: ["omni", "translate", "--file", "https://example.com/a.pdf", "--target-lang", "en"],
      file: "clip.pdf",
      flags: (out: string) => [
        "--out",
        join(out, "clip.pdf"),
        "--force",
        "--poll-interval",
        "0.01",
      ],
    },
    {
      name: "image translate",
      args: [
        "image",
        "translate",
        "--image",
        "https://example.com/poster.png",
        "--target-lang",
        "en",
      ],
      file: "clip.png",
      flags: (out: string) => [
        "--out",
        join(out, "clip.png"),
        "--force",
        "--poll-interval",
        "0.01",
      ],
    },
  ];
  test.each(forceReplaceEntries)(
    "$name --force does not overwrite a destination replaced after preflight",
    async (entry) => {
      const outDir = join(directory, "out");
      mkdirSync(outDir);
      const destination = join(outDir, entry.file);
      writeFileSync(destination, "original");
      let replaced = false;
      const swap = () => {
        if (replaced) return;
        replaced = true;
        replaceFile(destination);
      };
      handler = (request, response) => {
        const path = request.url ?? "/";
        if (path.startsWith("/files/")) {
          swap();
          bytes(response);
          return;
        }
        swap();
        if (path.includes("/chat/completions")) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.end(
            [
              `data: ${JSON.stringify({ choices: [{ delta: { content: "ok", audio: { data: "AQID" } }, finish_reason: "stop" }] })}`,
              "",
              "data: [DONE]",
              "",
            ].join("\n"),
          );
          return;
        }
        if (path.includes("/tasks/")) {
          json(response, {
            output:
              entry.name === "task download"
                ? {
                    task_id: "task-1",
                    task_status: "SUCCEEDED",
                    video_url: `${origin}/files/a.mp4`,
                  }
                : {
                    task_id: "task-1",
                    task_status: "SUCCEEDED",
                    video_url: `${origin}/files/a.mp4`,
                    image_url: `${origin}/files/a.png`,
                    Success: true,
                    Data: { TranslatedFileUrl: `${origin}/files/a.pdf` },
                    results: [
                      { url: `${origin}/files/a.mp4`, translation_url: `${origin}/files/a.json` },
                    ],
                  },
            request_id: "req-1",
          });
          return;
        }
        if (path.includes("customization")) {
          json(response, {
            output: {
              voice_id: "voice-1",
              status: "OK",
              resource_link: `${origin}/files/ref.wav`,
              preview_audio: { data: "AQID", response_format: "wav" },
            },
            request_id: "req-1",
          });
          return;
        }
        if (path.includes("tts") || path.includes("SpeechSynthesizer")) {
          json(response, {
            output: { audio: { url: `${origin}/files/a.mp3` }, text: "ok" },
            request_id: "req-1",
          });
          return;
        }
        if (path.includes("multimodal-generation") && entry.name === "speech recognize") {
          json(response, { output: { text: "hello" }, request_id: "req-1" });
          return;
        }
        if (request.method === "POST" && request.headers["x-dashscope-async"] === "enable") {
          json(response, {
            output: { task_id: "task-1", task_status: "PENDING" },
            request_id: "req-1",
          });
          return;
        }
        json(response, {
          output: {
            choices: [{ message: { content: [{ image: `${origin}/files/a.png` }] } }],
          },
          request_id: "req-1",
        });
      };
      const result = await run([...entry.args, ...entry.flags(outDir)]);
      expect(replaced, `${result.stdout}\n${result.stderr}\n${requests.join("\n")}`).toBe(true);
      expect(readFileSync(destination, "utf8"), `${result.stdout}\n${result.stderr}`).toBe(
        "replacement",
      );
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(1);
      expect(result.exitCode).not.toBe(2);
      const combined = `${result.stdout}\n${result.stderr}`;
      expect(combined).toMatch(
        /Download destination changed during transfer|传输期间目标路径发生变化/,
      );
      if (result.stdout.trim().startsWith("{")) {
        const artifact = artifactsOf(result.stdout)[0] as
          | { stage?: string; error?: { message?: string } }
          | undefined;
        if (artifact) {
          expect(artifact.stage).toBe("publish");
          expect(`${artifact.error?.message ?? ""}\n${result.stderr}`).toMatch(
            /Download destination changed during transfer|传输期间目标路径发生变化/,
          );
        }
      }
    },
  );

  test.each(forceReplaceEntries)(
    "$name --force succeeds when the destination is unchanged",
    async (entry) => {
      const outDir = join(directory, "out-ok");
      mkdirSync(outDir);
      const destination = join(outDir, entry.file);
      writeFileSync(destination, "original");
      handler = (request, response) => {
        const path = request.url ?? "/";
        if (path.startsWith("/files/")) {
          bytes(response);
          return;
        }
        if (path.includes("/chat/completions")) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.end(
            [
              `data: ${JSON.stringify({ choices: [{ delta: { content: "ok", audio: { data: "AQID" } }, finish_reason: "stop" }] })}`,
              "",
              "data: [DONE]",
              "",
            ].join("\n"),
          );
          return;
        }
        if (path.includes("/tasks/")) {
          json(response, {
            output:
              entry.name === "task download"
                ? {
                    task_id: "task-1",
                    task_status: "SUCCEEDED",
                    video_url: `${origin}/files/a.mp4`,
                  }
                : {
                    task_id: "task-1",
                    task_status: "SUCCEEDED",
                    video_url: `${origin}/files/a.mp4`,
                    image_url: `${origin}/files/a.png`,
                    Success: true,
                    Data: { TranslatedFileUrl: `${origin}/files/a.pdf` },
                    results: [
                      { url: `${origin}/files/a.mp4`, translation_url: `${origin}/files/a.json` },
                    ],
                  },
            request_id: "req-1",
          });
          return;
        }
        if (path.includes("customization")) {
          json(response, {
            output: {
              voice_id: "voice-1",
              status: "OK",
              resource_link: `${origin}/files/ref.wav`,
              preview_audio: { data: "AQID", response_format: "wav" },
            },
            request_id: "req-1",
          });
          return;
        }
        if (path.includes("tts") || path.includes("SpeechSynthesizer")) {
          json(response, {
            output: { audio: { url: `${origin}/files/a.mp3` }, text: "ok" },
            request_id: "req-1",
          });
          return;
        }
        if (path.includes("multimodal-generation") && entry.name === "speech recognize") {
          json(response, { output: { text: "hello" }, request_id: "req-1" });
          return;
        }
        if (request.method === "POST" && request.headers["x-dashscope-async"] === "enable") {
          json(response, {
            output: { task_id: "task-1", task_status: "PENDING" },
            request_id: "req-1",
          });
          return;
        }
        json(response, {
          output: {
            choices: [{ message: { content: [{ image: `${origin}/files/a.png` }] } }],
          },
          request_id: "req-1",
        });
      };
      const result = await run([...entry.args, ...entry.flags(outDir)]);
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
      expect(readFileSync(destination, "utf8")).not.toBe("original");
    },
  );

  test("an output directory replaced after preflight is not written", async () => {
    const outDir = join(directory, "images");
    mkdirSync(outDir);
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response);
        return;
      }
      renameSync(outDir, join(directory, "images-original"));
      mkdirSync(outDir);
      json(response, {
        output: { choices: [{ message: { content: [{ image: `${origin}/files/a.png` }] } }] },
      });
    };
    const result = await run([
      "image",
      "generate",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "lake",
      "--out-dir",
      outDir,
    ]);
    expect(result.exitCode, result.stderr).not.toBe(0);
    expect(readdirSync(outDir)).toEqual([]);
    expect(readdirSync(join(directory, "images-original"))).toEqual([]);
    expect(artifactsOf(result.stdout)[0]?.status).toBe("failed");
  });

  test("extra images do not overwrite an unreserved same-named file", async () => {
    const outDir = join(directory, "images");
    mkdirSync(outDir);
    const extra = join(outDir, "fixed_002.png");
    writeFileSync(extra, "keep-me");
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response, "new-image");
        return;
      }
      json(response, {
        output: {
          choices: [
            {
              message: {
                content: [{ image: `${origin}/files/a.png` }, { image: `${origin}/files/b.png` }],
              },
            },
          ],
        },
      });
    };
    const result = await run([
      "image",
      "generate",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "lake",
      "--out-dir",
      outDir,
      "--out-prefix",
      "fixed",
      "--force",
    ]);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(extra, "utf8")).toBe("keep-me");
    const saved = artifactsOf(result.stdout);
    expect(saved).toHaveLength(2);
    expect(saved.every((artifact) => artifact.status === "saved")).toBe(true);
    expect(saved[1]?.path).not.toBe(extra);
  });

  test.each([
    ["image generate", ["image", "generate", "--model", "qwen-image-3.0", "--prompt", "lake"]],
    [
      "image edit",
      ["image", "edit", "--model", "qwen-image-3.0", "--prompt", "lake", "--image", "local"],
    ],
  ])("%s rejects --async for a synchronous model before any request", async (_name, args) => {
    const local = join(directory, "source.png");
    writeFileSync(local, "png");
    const resolved = args.map((arg) => (arg === "local" ? local : arg));
    for (const extra of [[], ["--dry-run"]]) {
      requests = [];
      const result = await run([...resolved, "--async", ...extra]);
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(2);
      expect(`${result.stdout}\n${result.stderr}`).toMatch(/--async/);
      expect(requests).toEqual([]);
    }
  });

  test("a later response parse failure still reports the successful sibling", async () => {
    let submits = 0;
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response);
        return;
      }
      submits += 1;
      if (submits === 1) {
        json(response, { request_id: "broken" });
        return;
      }
      json(response, {
        output: { choices: [{ message: { content: [{ image: `${origin}/files/a.png` }] } }] },
      });
    };
    const outDir = join(directory, "images");
    const result = await run([
      "image",
      "generate",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "lake",
      "--concurrent",
      "2",
      "--out-dir",
      outDir,
    ]);
    const artifacts = artifactsOf(result.stdout);
    expect(artifacts, `${result.stdout}\n${result.stderr}`).toHaveLength(2);
    expect(artifacts.map((artifact) => artifact.status).sort()).toEqual(["failed", "saved"]);
    expect(result.exitCode).not.toBe(0);
  });

  test("a failed image upload cancels the remaining uploads", async () => {
    const first = join(directory, "one.png");
    const second = join(directory, "two.png");
    writeFileSync(first, "one");
    writeFileSync(second, "two");
    let uploads = 0;
    let siblingClosed = false;
    let firstResponse: ServerResponse | undefined;
    let secondResponse: ServerResponse | undefined;
    let releaseFirst: (() => void) | undefined;
    const secondReady = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    handler = (request, response) => {
      if (request.url?.startsWith("/api/v1/uploads")) {
        uploads += 1;
        if (uploads === 1) {
          firstResponse = response;
          void secondReady.then(() => {
            json(response, { code: "UploadDenied", message: "upload denied" }, 400);
          });
          return;
        }
        secondResponse = response;
        releaseFirst?.();
        response.on("close", () => {
          if (!response.writableFinished) siblingClosed = true;
        });
        return;
      }
      json(response, { output: {} });
    };
    const runPromise = run([
      "image",
      "edit",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "lake",
      "--image",
      first,
      "--image",
      second,
      "--out-dir",
      join(directory, "images"),
    ]);
    try {
      await Promise.race([
        secondReady,
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("second upload did not start")), 2000);
        }),
      ]);
      const result = await Promise.race([
        runPromise,
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("upload cancel did not finish")), 2000);
        }),
      ]);
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).not.toBe(0);
      expect(uploads).toBe(2);
      const deadline = Date.now() + 2000;
      while (!siblingClosed && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(siblingClosed).toBe(true);
      expect(`${result.stdout}\n${result.stderr}`).toMatch(/upload denied/);
    } finally {
      firstResponse?.destroy();
      secondResponse?.destroy();
    }
  });

  test("the second URL of one image task is requested while the first hangs", async () => {
    const outDir = join(directory, "images");
    let secondRequested = false;
    handler = (request, response) => {
      const path = request.url ?? "/";
      if (path === "/files/a.png") {
        response.writeHead(200);
        response.write("partial");
        return;
      }
      if (path === "/files/b.png") {
        secondRequested = true;
        bytes(response);
        return;
      }
      json(response, {
        output: {
          choices: [
            {
              message: {
                content: [{ image: `${origin}/files/a.png` }, { image: `${origin}/files/b.png` }],
              },
            },
          ],
        },
      });
    };
    const pending = run([
      "image",
      "generate",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "lake",
      "--n",
      "2",
      "--out-dir",
      outDir,
      "--timeout",
      "1",
    ]);
    const deadline = Date.now() + 800;
    while (!secondRequested && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(secondRequested, requests.join("\n")).toBe(true);
    await pending;
  });

  test("the second URL of one video task is requested while the first hangs", async () => {
    let secondRequested = false;
    handler = (request, response) => {
      const path = request.url ?? "/";
      if (path === "/files/a.mp4") {
        response.writeHead(200);
        response.write("partial");
        return;
      }
      if (path === "/files/b.mp4") {
        secondRequested = true;
        bytes(response);
        return;
      }
      if (path.includes("/tasks/")) {
        json(response, {
          output: {
            task_id: "task-1",
            task_status: "SUCCEEDED",
            output_video_url: `${origin}/files/a.mp4`,
            video_url: `${origin}/files/b.mp4`,
          },
        });
        return;
      }
      json(response, { output: { task_id: "task-1", task_status: "PENDING" } });
    };
    const pending = run([
      "video",
      "generate",
      "--prompt",
      "lake",
      "--out-dir",
      join(directory, "videos"),
      "--poll-interval",
      "0",
      "--timeout",
      "1",
    ]);
    const deadline = Date.now() + 800;
    while (!secondRequested && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(secondRequested, requests.join("\n")).toBe(true);
    await pending;
  });

  test("a publish failure after the output directory becomes a file is not saved", async () => {
    const outDir = join(directory, "images");
    mkdirSync(outDir);
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response);
        return;
      }
      rmSync(outDir, { recursive: true, force: true });
      writeFileSync(outDir, "not-a-directory");
      json(response, {
        output: { choices: [{ message: { content: [{ image: `${origin}/files/a.png` }] } }] },
      });
    };
    const result = await run([
      "image",
      "generate",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "lake",
      "--out-dir",
      outDir,
    ]);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    expect(artifactsOf(result.stdout)[0]?.status).toBe("failed");
    expect(readFileSync(outDir, "utf8")).toBe("not-a-directory");
  });

  test("a command process exits after a write failure while the download hangs", async () => {
    const preload = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../runtime/tests/harness/publish-cancel-preload.ts",
    );
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        response.writeHead(200);
        response.write("partial");
        return;
      }
      json(response, {
        output: { choices: [{ message: { content: [{ image: `${origin}/files/a.png` }] } }] },
      });
    };
    const started = Date.now();
    const result = await runCommandE2e(
      ROUTES,
      [
        "image",
        "generate",
        "--model",
        "qwen-image-3.0",
        "--prompt",
        "lake",
        "--out-dir",
        join(directory, "images"),
        "--api-key",
        "sk-test",
        "--base-url",
        origin,
        "--output",
        "json",
        "--quiet",
      ],
      { ...ENV, NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` },
      { cwd: directory },
    );
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toMatch(/ENOSPC|injected write/);
    expect(artifactsOf(result.stdout)[0]?.status).toBe("failed");
  }, 15_000);
});

function sse(events: unknown[], done = false): string {
  const lines = events.flatMap((event) => [`data: ${JSON.stringify(event)}`, ""]);
  if (done) lines.push("data: [DONE]", "");
  return lines.join("\n");
}

describe("omni audio integrity", () => {
  async function omni(respond: (response: ServerResponse) => void, extra: string[] = []) {
    const audioOut = join(directory, "voice.wav");
    writeFileSync(audioOut, "previous-audio");
    handler = (_request, response) => respond(response);
    const result = await run([
      "omni",
      "--message",
      "hi",
      "--audio-out",
      audioOut,
      "--force",
      ...extra,
    ]);
    return { result, audioOut };
  }

  test.each([
    {
      name: "only DONE",
      body: sse([{ choices: [{ delta: { content: "hello", audio: { data: "AQID" } } }] }], true),
      saved: true,
    },
    {
      name: "stop and normal end",
      body: sse([
        {
          choices: [
            { delta: { content: "hello", audio: { data: "AQID" } }, finish_reason: "stop" },
          ],
        },
      ]),
      saved: true,
    },
    {
      name: "neither marker",
      body: sse([{ choices: [{ delta: { content: "hello", audio: { data: "AQID" } } }] }]),
      saved: false,
    },
    {
      name: "length then DONE",
      body: sse(
        [
          {
            choices: [
              { delta: { content: "hello", audio: { data: "AQID" } }, finish_reason: "length" },
            ],
          },
        ],
        true,
      ),
      saved: false,
    },
    {
      name: "invalid base64",
      body: sse(
        [
          {
            choices: [
              { delta: { content: "hello", audio: { data: "AQ!D" } }, finish_reason: "stop" },
            ],
          },
        ],
        true,
      ),
      saved: false,
    },
    {
      name: "no audio",
      body: sse([{ choices: [{ delta: { content: "hello" }, finish_reason: "stop" }] }], true),
      saved: false,
    },
    {
      name: "malformed event",
      body: [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "hello", audio: { data: "AQID" } } }] })}`,
        "",
        "event: error",
        "data: stream exploded",
        "",
        "",
      ].join("\n"),
      saved: false,
    },
  ])("audio mode handles $name", async (scenario) => {
    const { result, audioOut } = await omni((response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(scenario.body);
    });
    const body = parseStdoutJson<{ content?: string; audio_saved?: string; artifacts?: unknown }>(
      result.stdout,
    );
    expect(body.content, `${result.stdout}\n${result.stderr}`).toBe("hello");
    expect(body.artifacts).toBeUndefined();
    if (scenario.saved) {
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
      expect(body.audio_saved).toBe(audioOut);
      expect(readFileSync(audioOut).subarray(44)).toEqual(Buffer.from([1, 2, 3]));
    } else {
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).not.toBe(0);
      expect(body.audio_saved).toBeUndefined();
      expect(readFileSync(audioOut, "utf8")).toBe("previous-audio");
      expect(`${result.stdout}\n${result.stderr}`).toMatch(/audio was not saved|音频未保存/);
    }
  });

  test("stop followed by an aborted connection does not save audio", async () => {
    const { result, audioOut } = await omni((response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        `${sse([
          {
            choices: [
              { delta: { content: "hello", audio: { data: "AQID" } }, finish_reason: "stop" },
            ],
          },
        ])}\n`,
      );
      setTimeout(() => response.socket?.destroy(), 300);
    });
    const body = parseStdoutJson<{ content?: string; audio_saved?: string }>(result.stdout);
    expect(body.content, `${result.stdout}\n${result.stderr}`).toBe("hello");
    expect(result.exitCode).not.toBe(0);
    expect(body.audio_saved).toBeUndefined();
    expect(readFileSync(audioOut, "utf8")).toBe("previous-audio");
  });

  test("omni --force identity change keeps text and does not hint --force", async () => {
    const audioOut = join(directory, "voice.wav");
    writeFileSync(audioOut, "previous-audio");
    handler = (_request, response) => {
      replaceFile(audioOut);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        sse([
          {
            choices: [
              { delta: { content: "hello", audio: { data: "AQID" } }, finish_reason: "stop" },
            ],
          },
        ]),
      );
    };
    const result = await run(["omni", "--message", "hi", "--audio-out", audioOut, "--force"]);
    const body = parseStdoutJson<{ content?: string; audio_saved?: string; artifacts?: unknown }>(
      result.stdout,
    );
    expect(body.content, `${result.stdout}\n${result.stderr}`).toBe("hello");
    expect(body.artifacts).toBeUndefined();
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    expect(readFileSync(audioOut, "utf8")).toBe("replacement");
    const error = parseStdoutJson<{ error?: { hint?: string; message?: string } }>(result.stderr);
    expect(`${error.error?.hint ?? ""}\n${error.error?.message ?? ""}`).not.toMatch(/--force/);
  });

  test("omni audio construction failure still returns text", async () => {
    const audioOut = join(directory, "voice.wav");
    writeFileSync(audioOut, "previous-audio");
    handler = (_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        sse([
          {
            choices: [
              { delta: { content: "hello", audio: { data: "AQID" } }, finish_reason: "stop" },
            ],
          },
        ]),
      );
    };
    const originalConcat = Buffer.concat.bind(Buffer);
    Buffer.concat = ((list: readonly Uint8Array[], totalLength?: number) => {
      const first = list[0];
      if (
        list.length === 2 &&
        first instanceof Buffer &&
        first.length === 44 &&
        first.toString("ascii", 0, 4) === "RIFF"
      ) {
        throw new Error("wav construct failed");
      }
      return originalConcat(list as Buffer[], totalLength);
    }) as typeof Buffer.concat;
    try {
      const result = await run(["omni", "--message", "hi", "--audio-out", audioOut, "--force"]);
      const body = parseStdoutJson<{ content?: string; audio_saved?: string; artifacts?: unknown }>(
        result.stdout,
      );
      expect(body.content, `${result.stdout}\n${result.stderr}`).toBe("hello");
      expect(body.artifacts).toBeUndefined();
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).not.toBe(0);
      expect(body.audio_saved).toBeUndefined();
      expect(readFileSync(audioOut, "utf8")).toBe("previous-audio");
      expect(`${result.stdout}\n${result.stderr}`).toMatch(/wav construct failed/);
    } finally {
      Buffer.concat = originalConcat;
    }
  });

  test("text-only omni accepts a normal EOF without a finish reason", async () => {
    const { result } = await omni(
      (response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(sse([{ choices: [{ delta: { content: "hello" } }] }]));
      },
      ["--text-only"],
    );
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(parseStdoutJson<{ content?: string }>(result.stdout).content).toBe("hello");
  });

  test("omni checks the audio destination before uploading local media", async () => {
    const audioOut = join(directory, "voice.wav");
    const image = join(directory, "source.png");
    writeFileSync(audioOut, "existing");
    writeFileSync(image, "png");
    handler = (_request, response) => {
      response.writeHead(500).end();
    };
    const conflict = await run([
      "omni",
      "--message",
      "hi",
      "--image",
      image,
      "--audio-out",
      audioOut,
    ]);
    expect(conflict.exitCode, `${conflict.stdout}\n${conflict.stderr}`).not.toBe(0);
    expect(requests).toEqual([]);

    requests = [];
    const preview = await run([
      "omni",
      "--message",
      "hi",
      "--image",
      image,
      "--audio-out",
      audioOut,
      "--dry-run",
    ]);
    expect(`${preview.stdout}\n${preview.stderr}`).not.toMatch(/already exists|已存在/);
    expect(requests).toEqual([]);
    const previewBody = parseStdoutJson<{
      request?: { messages?: Array<{ content?: Array<{ image_url?: { url?: string } }> }> };
    }>(preview.stdout);
    const previewImage = previewBody.request?.messages
      ?.flatMap((message) => (Array.isArray(message.content) ? message.content : []))
      .find((part) => part.image_url?.url);
    expect(previewImage?.image_url?.url).toBe(image);
  });

  test("image edit --dry-run with a local file makes no remote request", async () => {
    const local = join(directory, "source.png");
    writeFileSync(local, "png");
    handler = (_request, response) => {
      response.writeHead(500).end();
    };
    const result = await run([
      "image",
      "edit",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "lake",
      "--image",
      local,
      "--dry-run",
    ]);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(requests).toEqual([]);
    const body = parseStdoutJson<{
      request?: { input?: { messages?: Array<{ content?: Array<{ image?: string }> }> } };
    }>(result.stdout);
    expect(body.request?.input?.messages?.[0]?.content?.[0]?.image).toBe(
      `<local-file:${local};pending-upload>`,
    );
  });

  test("omni --dry-run with local image audio and video makes no remote request", async () => {
    const image = join(directory, "source.png");
    const audio = join(directory, "source.wav");
    const video = join(directory, "source.mp4");
    writeFileSync(image, "png");
    writeFileSync(audio, "wav");
    writeFileSync(video, "mp4");
    handler = (_request, response) => {
      response.writeHead(500).end();
    };
    const result = await run([
      "omni",
      "--message",
      "hi",
      "--image",
      image,
      "--audio",
      audio,
      "--video",
      video,
      "--dry-run",
      "--text-only",
    ]);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(requests).toEqual([]);
    const body = parseStdoutJson<{
      request?: {
        messages?: Array<{
          content?: Array<{
            image_url?: { url?: string };
            input_audio?: { data?: string };
            video_url?: { url?: string };
          }>;
        }>;
      };
    }>(result.stdout);
    const parts = body.request?.messages?.flatMap((message) =>
      Array.isArray(message.content) ? message.content : [],
    );
    expect(parts?.some((part) => part.image_url?.url === image)).toBe(true);
    expect(parts?.some((part) => part.input_audio?.data === audio)).toBe(true);
    expect(parts?.some((part) => part.video_url?.url === video)).toBe(true);
  });
});

describe("task recovery contracts", () => {
  function taskResponse(output: Record<string, unknown>) {
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response, request.url);
        return;
      }
      json(response, {
        output: { task_id: "task-1", task_status: "SUCCEEDED", ...output },
        request_id: "req-1",
      });
    };
  }

  test("task download keeps URLs when the default directory cannot be prepared", async () => {
    const home = join(directory, "home");
    mkdirSync(home);
    writeFileSync(join(home, "bailian-output"), "blocked");
    taskResponse({ video_url: `${origin}/files/a.mp4` });
    const result = await run(["task", "download", "--task-id", "task-1"], { HOME: home });
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    const artifact = artifactsOf(result.stdout)[0];
    expect(artifact?.url, `${result.stdout}\n${result.stderr}`).toBe(`${origin}/files/a.mp4`);
    expect(artifact?.status).toBe("failed");
    expect(artifact?.recovery).toBeDefined();
  });

  test("an out-of-range index is reported as out of range when only a failed translation exists", async () => {
    taskResponse({
      Success: false,
      Message: "translation failed",
      Data: { TranslatedFileUrl: `${origin}/files/translated.pdf` },
    });
    const result = await run([
      "task",
      "download",
      "--task-id",
      "task-1",
      "--index",
      "1",
      "--out-dir",
      join(directory, "out"),
    ]);
    expect(result.exitCode).toBe(2);
    expect(`${result.stdout}\n${result.stderr}`).toMatch(/out of range|超出范围/);
  });

  test.each([
    {
      name: "success with choices duplicate",
      success: true,
      duplicate: "choices",
    },
    {
      name: "success with results duplicate",
      success: true,
      duplicate: "results",
    },
    {
      name: "failure with choices duplicate",
      success: false,
      duplicate: "choices",
    },
    {
      name: "failure with results duplicate",
      success: false,
      duplicate: "results",
    },
  ])("task download merges a shared translation URL ($name)", async (scenario) => {
    const shared = `${origin}/files/shared.png`;
    const other = `${origin}/files/other.png`;
    taskResponse({
      Success: scenario.success,
      Message: scenario.success ? undefined : "translation failed",
      Data: { TranslatedFileUrl: shared },
      ...(scenario.duplicate === "choices"
        ? {
            choices: [{ message: { content: [{ image: shared }, { image: other }] } }],
          }
        : { results: [{ url: shared }, { url: other }] }),
    });
    const outDir = join(directory, "out");
    const all = await run(["task", "download", "--task-id", "task-1", "--out-dir", outDir]);
    expect(all.exitCode, `${all.stdout}\n${all.stderr}`).toBe(0);
    const artifacts = artifactsOf(all.stdout);
    expect(artifacts.map((artifact) => artifact.url)).toEqual([shared, other]);
    expect(artifacts.map((artifact) => artifact.index)).toEqual([0, 1]);
    expect(requests.filter((request) => request.includes("/files/shared.png"))).toHaveLength(1);

    requests = [];
    const indexed = await run([
      "task",
      "download",
      "--task-id",
      "task-1",
      "--index",
      "1",
      "--out-dir",
      join(directory, "indexed"),
    ]);
    expect(indexed.exitCode, `${indexed.stdout}\n${indexed.stderr}`).toBe(0);
    expect(artifactsOf(indexed.stdout).map((artifact) => artifact.url)).toEqual([other]);

    const got = await run(["task", "get", "--task-id", "task-1"]);
    const publicArtifacts = artifactsOf(got.stdout);
    expect(publicArtifacts.map((artifact) => artifact.url)).toEqual([shared, other]);
    expect(publicArtifacts.every((artifact) => !("source" in artifact))).toBe(true);
  });

  test("video fields keep output_video_url before video_url", async () => {
    const outputVideo = `${origin}/files/output.mp4`;
    const video = `${origin}/files/video.mp4`;
    const image = `${origin}/files/image.png`;
    taskResponse({
      video_url: video,
      output_video_url: outputVideo,
      image_url: image,
      Success: true,
      Data: { TranslatedFileUrl: `${origin}/files/translated.pdf` },
    });
    const got = await run(["task", "get", "--task-id", "task-1"]);
    expect(
      artifactsOf(got.stdout)
        .map((artifact) => artifact.url)
        .slice(0, 2),
    ).toEqual([outputVideo, video]);
    expect(artifactsOf(got.stdout).every((artifact) => !("source" in artifact))).toBe(true);

    for (const index of ["0", "1"]) {
      const out = join(directory, `task-${index}.mp4`);
      const downloaded = await run([
        "task",
        "download",
        "--task-id",
        "task-1",
        "--index",
        index,
        "--out",
        out,
      ]);
      expect(downloaded.exitCode, `${downloaded.stdout}\n${downloaded.stderr}`).toBe(0);
      expect(readFileSync(out, "utf8")).toBe(
        index === "0" ? "/files/output.mp4" : "/files/video.mp4",
      );
    }

    const videoResult = await run([
      "video",
      "download",
      "--task-id",
      "task-1",
      "--out",
      join(directory, "video.mp4"),
    ]);
    expect(
      artifactsOf(videoResult.stdout).map((artifact) => artifact.url),
      videoResult.stderr,
    ).toEqual([outputVideo, video]);

    const styleOut = join(directory, "style");
    handler = (request, response) => {
      const path = request.url ?? "/";
      if (path.startsWith("/files/")) {
        bytes(response, path);
        return;
      }
      if (path.includes("/tasks/")) {
        json(response, {
          output: {
            task_id: "task-1",
            task_status: "SUCCEEDED",
            video_url: video,
            output_video_url: outputVideo,
            image_url: image,
          },
        });
        return;
      }
      json(response, { output: { task_id: "task-1", task_status: "PENDING" } });
    };
    const style = await run([
      "video",
      "style",
      "--video",
      "https://example.com/source.mp4",
      "--out-dir",
      styleOut,
      "--poll-interval",
      "0.01",
    ]);
    expect(style.exitCode, `${style.stdout}\n${style.stderr}`).toBe(0);
    expect(artifactsOf(style.stdout).map((artifact) => artifact.url)).toEqual([outputVideo, video]);
  });

  test.each(["FAILED", "CANCELED", "UNKNOWN"])(
    "task download reports %s with the server message",
    async (status) => {
      handler = (_request, response) => {
        json(response, {
          output: {
            task_id: "task-1",
            task_status: status,
            code: "ServerCode",
            message: `server says ${status}`,
          },
          request_id: "req-terminal",
        });
      };
      const result = await run([
        "task",
        "download",
        "--task-id",
        "task-1",
        "--out-dir",
        join(directory, "out"),
      ]);
      expect(result.exitCode).not.toBe(0);
      const artifact = artifactsOf(result.stdout)[0] as {
        error?: { message?: string; api_code?: string; request_id?: string };
        recovery?: { kind?: string };
      };
      expect(artifact?.error?.message, `${result.stdout}\n${result.stderr}`).toBe(
        `server says ${status}`,
      );
      expect(artifact?.error?.api_code).toBe("ServerCode");
      expect(artifact?.error?.request_id).toBe("req-terminal");
      expect(artifact?.recovery?.kind).toBe("none");
    },
  );

  test("a failed task query is not converted into a terminal task status", async () => {
    handler = (_request, response) => {
      json(response, { code: "InternalError", message: "query failed" }, 500);
    };
    const result = await run([
      "task",
      "download",
      "--task-id",
      "task-1",
      "--out-dir",
      join(directory, "out"),
    ]);
    expect(result.exitCode).not.toBe(0);
    const artifact = artifactsOf(result.stdout)[0] as {
      status?: string;
      error?: { message?: string };
      recovery?: { kind?: string };
    };
    expect(artifact?.error?.message, `${result.stdout}\n${result.stderr}`).toMatch(/query failed/);
    expect(artifact?.recovery?.kind).not.toBe("none");
  });

  test.each(["FAILED", "CANCELED", "UNKNOWN"] as const)(
    "wait-mode terminal %s reports recovery none",
    async (status) => {
      const cases = [
        {
          name: "image generate",
          args: [
            "image",
            "generate",
            "--model",
            "wan2.6-t2i",
            "--prompt",
            "lake",
            "--poll-interval",
            "0.01",
            "--out-dir",
            join(directory, "images"),
          ],
        },
        {
          name: "video generate",
          args: [
            "video",
            "generate",
            "--prompt",
            "lake",
            "--poll-interval",
            "0.01",
            "--out-dir",
            join(directory, "videos"),
          ],
        },
        {
          name: "image translate",
          args: [
            "image",
            "translate",
            "--image",
            "https://example.com/poster.png",
            "--target-lang",
            "en",
            "--poll-interval",
            "0.01",
            "--out-dir",
            join(directory, "translated"),
          ],
        },
        {
          name: "omni translate",
          args: [
            "omni",
            "translate",
            "--file",
            "https://example.com/a.pdf",
            "--target-lang",
            "en",
            "--poll-interval",
            "0.01",
            "--out-dir",
            join(directory, "docs"),
          ],
        },
        {
          name: "video retalk",
          args: [
            "video",
            "retalk",
            "--video",
            "https://example.com/v.mp4",
            "--audio",
            "https://example.com/a.wav",
            "--poll-interval",
            "0.01",
            "--out-dir",
            join(directory, "retalk"),
          ],
        },
      ];
      for (const entry of cases) {
        handler = (request, response) => {
          if (request.method === "POST") {
            json(response, {
              output: { task_id: "task-1", task_status: "PENDING" },
              request_id: "req-submit",
            });
            return;
          }
          json(response, {
            output: {
              task_id: "task-1",
              task_status: status,
              code: "ServerCode",
              message: `server says ${status}`,
            },
            request_id: "req-terminal",
          });
        };
        const result = await run(entry.args);
        expect(result.exitCode, `${entry.name}\n${result.stdout}\n${result.stderr}`).not.toBe(0);
        const artifact = artifactsOf(result.stdout)[0] as {
          error?: { message?: string; api_code?: string; request_id?: string };
          recovery?: { kind?: string };
          task_id?: string;
        };
        expect(artifact?.error?.message, `${entry.name}\n${result.stdout}\n${result.stderr}`).toBe(
          `server says ${status}`,
        );
        expect(artifact?.error?.api_code, entry.name).toBe("ServerCode");
        expect(artifact?.error?.request_id, entry.name).toBe("req-terminal");
        expect(artifact?.task_id, entry.name).toBe("task-1");
        expect(artifact?.recovery?.kind, entry.name).toBe("none");
      }
    },
  );

  test("image generate accepts --out-dir .", async () => {
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response);
        return;
      }
      json(response, {
        output: { choices: [{ message: { content: [{ image: `${origin}/files/a.png` }] } }] },
      });
    };
    const result = await run([
      "image",
      "generate",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "lake",
      "--out-dir",
      ".",
    ]);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    const artifact = artifactsOf(result.stdout)[0] as { path?: string; status?: string };
    expect(artifact?.status).toBe("saved");
    expect(artifact?.path).toBeDefined();
    expect(readFileSync(artifact!.path!, "utf8")).toBe("payload");
  });

  test("image generate --force --out-prefix keeps unique names for a long prefix", async () => {
    const prefix = "x".repeat(180);
    const outDir = join(directory, "long-prefix");
    mkdirSync(outDir);
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response);
        return;
      }
      json(response, {
        output: {
          choices: [
            {
              message: {
                content: [{ image: `${origin}/files/a.png` }, { image: `${origin}/files/b.png` }],
              },
            },
          ],
        },
      });
    };
    const result = await run([
      "image",
      "generate",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "lake",
      "--n",
      "2",
      "--out-dir",
      outDir,
      "--out-prefix",
      prefix,
      "--force",
    ]);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    const paths = artifactsOf(result.stdout).map((artifact) => String(artifact.path));
    expect(new Set(paths).size).toBe(2);
    expect(paths[0]).toMatch(/_001\.png$/);
    expect(paths[1]).toMatch(/_002\.png$/);
    writeFileSync(paths[0]!, "old-a");
    writeFileSync(paths[1]!, "old-b");
    const replaced = await run([
      "image",
      "generate",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "lake",
      "--n",
      "2",
      "--out-dir",
      outDir,
      "--out-prefix",
      prefix,
      "--force",
    ]);
    expect(replaced.exitCode, `${replaced.stdout}\n${replaced.stderr}`).toBe(0);
    expect(readFileSync(paths[0]!, "utf8")).toBe("payload");
    expect(readFileSync(paths[1]!, "utf8")).toBe("payload");
  });

  test("video download reports the mixed-task original index and does not save images", async () => {
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response, "clip");
        return;
      }
      json(response, {
        output: {
          task_id: "task-1",
          task_status: "SUCCEEDED",
          image_url: `${origin}/files/poster.jpg`,
          results: [
            { url: `${origin}/files/clip.mp4?Signature=signed` },
            { url: `${origin}/files/poster-result.jpg` },
            { url: `${origin}/files/notes.pdf` },
          ],
        },
        request_id: "req-1",
      });
    };
    const destination = join(directory, "clip.mp4");
    const result = await run(["video", "download", "--task-id", "task-1", "--out", destination]);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    const artifact = artifactsOf(result.stdout)[0] as {
      index?: number;
      url?: string;
      path?: string;
    };
    expect(artifact?.index).toBe(1);
    expect(artifact?.url).toBe(`${origin}/files/clip.mp4?Signature=signed`);
    expect(readFileSync(destination, "utf8")).toBe("clip");
    expect(requests.some((entry) => entry.includes("poster.jpg"))).toBe(false);
    expect(requests.some((entry) => entry.includes("poster-result.jpg"))).toBe(false);
    expect(requests.some((entry) => entry.includes("notes.pdf"))).toBe(false);
  });

  test("video download ignores a suffix-less cover that matches image_url", async () => {
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response, "clip");
        return;
      }
      json(response, {
        output: {
          task_id: "task-1",
          task_status: "SUCCEEDED",
          image_url: `${origin}/files/cover`,
          results: [{ url: `${origin}/files/cover` }, { url: `${origin}/files/a.mp4` }],
        },
        request_id: "req-1",
      });
    };
    const destination = join(directory, "clip.mp4");
    const result = await run(["video", "download", "--task-id", "task-1", "--out", destination]);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(destination, "utf8")).toBe("clip");
    expect(requests.some((entry) => entry.includes("/files/cover"))).toBe(false);
  });

  test("speech voice preview text reports the failure stage without claiming saved", async () => {
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        response.writeHead(503).end("unavailable");
        return;
      }
      json(response, {
        output: {
          voice_id: "voice-1",
          status: "OK",
          resource_link: `${origin}/files/ref.wav`,
        },
        request_id: "req-1",
      });
    };
    const destination = join(directory, "preview.wav");
    const result = await runCommandInProcess(
      ROUTES,
      [
        "speech",
        "voice",
        "preview",
        "--id",
        "voice-1",
        "--out",
        destination,
        "--api-key",
        "sk-test",
        "--base-url",
        origin,
        "--output",
        "text",
      ],
      ENV,
      { cwd: directory },
    );
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("voice_id: voice-1");
    expect(result.stdout).toMatch(/stage: download|stage: publish/);
    expect(result.stdout).toMatch(/HTTP 503|unavailable|Download failed/);
    expect(result.stdout).toMatch(/task download --url|JSON/);
    expect(result.stdout).not.toContain("saved:");
    expect(result.stdout).not.toContain(`${origin}/files/ref.wav`);
    expect(existsSync(destination)).toBe(false);
  });

  test("speech voice preview text distinguishes a local write failure", async () => {
    const parent = join(directory, "preview-parent");
    mkdirSync(parent);
    const destination = join(parent, "preview.wav");
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        rmSync(parent, { recursive: true, force: true });
        writeFileSync(parent, "blocked");
        bytes(response, "wav");
        return;
      }
      json(response, {
        output: {
          voice_id: "voice-1",
          status: "OK",
          resource_link: `${origin}/files/ref.wav`,
        },
        request_id: "req-1",
      });
    };
    const result = await runCommandInProcess(
      ROUTES,
      [
        "speech",
        "voice",
        "preview",
        "--id",
        "voice-1",
        "--out",
        destination,
        "--api-key",
        "sk-test",
        "--base-url",
        origin,
        "--output",
        "text",
      ],
      ENV,
      { cwd: directory },
    );
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("voice_id: voice-1");
    expect(result.stdout).toMatch(/stage: publish|ENOTDIR|changed|不可/i);
    expect(result.stdout).not.toContain("saved:");
  });

  test.each([
    {
      name: "video generate",
      args: ["video", "generate", "--prompt", "lake", "--poll-interval", "0.01"],
    },
    {
      name: "video retalk",
      args: [
        "video",
        "retalk",
        "--video",
        "https://example.com/source.mp4",
        "--audio",
        "https://example.com/source.wav",
        "--poll-interval",
        "0.01",
      ],
    },
    {
      name: "video style",
      args: [
        "video",
        "style",
        "--video",
        "https://example.com/source.mp4",
        "--poll-interval",
        "0.01",
      ],
    },
  ])("$name wait delivery reports the mixed-task original index", async ({ args }) => {
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response, "clip");
        return;
      }
      if (request.method === "POST") {
        json(response, {
          output: { task_id: "task-1", task_status: "PENDING" },
          request_id: "req-submit",
        });
        return;
      }
      json(response, {
        output: {
          task_id: "task-1",
          task_status: "SUCCEEDED",
          image_url: `${origin}/files/poster.jpg`,
          results: [{ url: `${origin}/files/clip.mp4` }],
        },
        request_id: "req-1",
      });
    };
    const destination = join(directory, "clip.mp4");
    const result = await run([...args, "--out", destination]);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    const artifact = artifactsOf(result.stdout)[0] as { index?: number; url?: string };
    expect(artifact?.index).toBe(1);
    expect(artifact?.url).toBe(`${origin}/files/clip.mp4`);
    expect(readFileSync(destination, "utf8")).toBe("clip");
    expect(requests.some((entry) => entry.includes("poster.jpg"))).toBe(false);
  });

  test("single-task --out reports saved size when the mixed original index is not 0", async () => {
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response, "clip");
        return;
      }
      if (request.method === "POST") {
        json(response, {
          output: { task_id: "task-1", task_status: "PENDING" },
          request_id: "req-submit",
        });
        return;
      }
      json(response, {
        output: {
          task_id: "task-1",
          task_status: "SUCCEEDED",
          image_url: `${origin}/files/poster.jpg`,
          results: [{ url: `${origin}/files/clip.mp4` }],
        },
        request_id: "req-1",
      });
    };
    const destination = join(directory, "clip.mp4");
    const result = await runCommandInProcess(
      ROUTES,
      [
        "video",
        "generate",
        "--prompt",
        "lake",
        "--poll-interval",
        "0.01",
        "--out",
        destination,
        "--api-key",
        "sk-test",
        "--base-url",
        origin,
        "--quiet",
      ],
      ENV,
      { cwd: directory },
    );
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain("4 B");
    expect(result.stdout).not.toContain("0 B");
    expect(readFileSync(destination, "utf8")).toBe("clip");
  });

  test("wait-mode timeout while RUNNING stays recoverable by task_id", async () => {
    handler = (request, response) => {
      if (request.method === "POST") {
        json(response, {
          output: { task_id: "task-1", task_status: "PENDING" },
          request_id: "req-submit",
        });
        return;
      }
      json(response, {
        output: { task_id: "task-1", task_status: "RUNNING" },
        request_id: "req-running",
      });
    };
    const result = await run([
      "image",
      "generate",
      "--model",
      "wan2.6-t2i",
      "--prompt",
      "lake",
      "--poll-interval",
      "0.01",
      "--timeout",
      "0.3",
      "--out-dir",
      join(directory, "images"),
    ]);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    const artifact = artifactsOf(result.stdout)[0] as {
      recovery?: { kind?: string };
      task_id?: string;
    };
    expect(artifact?.task_id).toBe("task-1");
    expect(artifact?.recovery?.kind).toBe("task_get");
  });
});

describe("video submission and format contracts", () => {
  const videoCommands = [
    { name: "generate", args: ["video", "generate", "--prompt", "lake"] },
    {
      name: "edit",
      args: ["video", "edit", "--video", "https://example.com/source.mp4", "--prompt", "lake"],
    },
    {
      name: "ref",
      args: ["video", "ref", "--prompt", "lake", "--image", "https://example.com/person.png"],
    },
  ];

  test.each(videoCommands)(
    "video $name keeps valid task IDs when another submission returns no ID",
    async ({ args }) => {
      let posts = 0;
      let malformed: unknown = { request_id: "req-missing" };
      handler = (request, response) => {
        if (request.url?.startsWith("/files/")) {
          bytes(response, "clip");
          return;
        }
        if (request.method === "POST") {
          posts += 1;
          if (posts === 1) {
            json(response, { output: { task_id: "valid-task", task_status: "PENDING" } });
          } else {
            json(response, malformed);
          }
          return;
        }
        json(response, {
          output: {
            task_id: "valid-task",
            task_status: "SUCCEEDED",
            video_url: `${origin}/files/clip.mp4`,
          },
        });
      };

      const partial = await run([...args, "--async", "--concurrent", "2"]);
      expect(partial.exitCode, `${partial.stdout}\n${partial.stderr}`).not.toBe(0);
      expect(partial.stdout, `${partial.stdout}\n${partial.stderr}`).toContain("valid-task");
      expect(partial.stderr).toContain("output.task_id is missing");
      expect(partial.stderr).toContain("req-missing");
      expect(posts).toBe(2);

      posts = 0;
      malformed = { output: { task_id: "   " }, request_id: "req-missing" };
      const waited = await run([
        ...args,
        "--concurrent",
        "2",
        "--poll-interval",
        "0.01",
        "--out-dir",
        join(directory, "wait"),
      ]);
      expect(waited.exitCode, `${waited.stdout}\n${waited.stderr}`).not.toBe(0);
      expect(artifactsOf(waited.stdout).some((artifact) => artifact.status === "saved")).toBe(true);
      expect(posts).toBe(2);
      expect(
        requests.filter((entry) => entry.startsWith("GET") && entry.includes("/tasks/")),
      ).toEqual(["GET /api/v1/tasks/valid-task"]);

      posts = 0;
      handler = (_request, response) => {
        posts += 1;
        json(response, { output: { task_id: "" }, request_id: "req-missing" });
      };
      const missing = await run([...args, "--async", "--concurrent", "2"]);
      expect(missing.exitCode, `${missing.stdout}\n${missing.stderr}`).not.toBe(0);
      expect(missing.stdout).not.toContain("task_id");
      expect(missing.stderr).toContain("output.task_id is missing");
      expect(posts).toBe(2);
    },
  );

  test.each(["webm", "mkv"])("video delivery preserves the %s format", async (format) => {
    const home = join(directory, "home");
    mkdirSync(home);
    const videoUrl = `${origin}/files/clip.${format}?Signature=signed`;
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response, "clip");
        return;
      }
      if (request.method === "POST") {
        json(response, { output: { task_id: "task-1", task_status: "PENDING" } });
        return;
      }
      json(response, {
        output: { task_id: "task-1", task_status: "SUCCEEDED", video_url: videoUrl },
      });
    };
    const generate = ["video", "generate", "--prompt", "lake", "--poll-interval", "0.01"];
    const style = [
      "video",
      "style",
      "--video",
      "https://example.com/source.mp4",
      "--poll-interval",
      "0.01",
    ];

    for (const args of [generate, style]) {
      const urlOnly = await run([...args, "--no-download"], { HOME: home });
      expect(urlOnly.exitCode, `${urlOnly.stdout}\n${urlOnly.stderr}`).toBe(0);
      expect(artifactsOf(urlOnly.stdout)[0]).toMatchObject({ url: videoUrl, format });
    }

    for (const args of [generate, style, ["task", "download", "--task-id", "task-1"]]) {
      const result = await run(args, { HOME: home });
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
      const artifact = artifactsOf(result.stdout)[0] as { path?: string; format?: string };
      expect(artifact.format).toBe(format);
      expect(artifact.path).toBeDefined();
      expect(dirname(artifact.path!)).toMatch(/[\\/]videos$/);
      expect(artifact.path!.endsWith(`.${format}`)).toBe(true);
      expect(readFileSync(artifact.path!, "utf8")).toBe("clip");
    }

    const explicit = join(directory, "custom.bin");
    const downloaded = await run(["video", "download", "--task-id", "task-1", "--out", explicit]);
    expect(downloaded.exitCode, `${downloaded.stdout}\n${downloaded.stderr}`).toBe(0);
    expect(artifactsOf(downloaded.stdout)[0]).toMatchObject({ format });
    expect(readFileSync(explicit, "utf8")).toBe("clip");
  });

  test("video download keeps a suffix-less video beside a separate cover", async () => {
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response, "clip");
        return;
      }
      json(response, {
        output: {
          task_id: "task-1",
          task_status: "SUCCEEDED",
          image_url: `${origin}/files/cover`,
          results: [{ url: `${origin}/files/cover` }, { url: `${origin}/files/video?id=1` }],
        },
      });
    };
    const destination = join(directory, "clip.mp4");
    const result = await run(["video", "download", "--task-id", "task-1", "--out", destination]);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(artifactsOf(result.stdout)[0]).toMatchObject({
      index: 1,
      url: `${origin}/files/video?id=1`,
    });
    expect(requests.some((entry) => entry.includes("/files/cover"))).toBe(false);
  });

  test("video download and task download agree on suffix-less results video index and mp4", async () => {
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) {
        bytes(response, "clip");
        return;
      }
      json(response, {
        output: {
          task_id: "task-1",
          task_status: "SUCCEEDED",
          image_url: `${origin}/files/cover.jpg`,
          results: [{ url: `${origin}/files/video?id=1` }],
        },
      });
    };
    const listed = await run(["task", "get", "--task-id", "task-1"]);
    expect(listed.exitCode, `${listed.stdout}\n${listed.stderr}`).toBe(0);
    expect(
      parseStdoutJson<{ artifacts?: Array<{ url?: string; format?: string }> }>(listed.stdout)
        .artifacts,
    ).toEqual([
      { url: `${origin}/files/cover.jpg`, format: "jpg" },
      { url: `${origin}/files/video?id=1`, format: "mp4" },
    ]);

    const destination = join(directory, "clip.mp4");
    const video = await run(["video", "download", "--task-id", "task-1", "--out", destination]);
    expect(video.exitCode, `${video.stdout}\n${video.stderr}`).toBe(0);
    expect(artifactsOf(video.stdout)[0]).toMatchObject({
      index: 1,
      url: `${origin}/files/video?id=1`,
      format: "mp4",
    });
    expect(readFileSync(destination, "utf8")).toBe("clip");

    const task = await run(["task", "download", "--task-id", "task-1", "--index", "1"]);
    expect(task.exitCode, `${task.stdout}\n${task.stderr}`).toBe(0);
    expect(artifactsOf(task.stdout)[0]).toMatchObject({
      index: 1,
      url: `${origin}/files/video?id=1`,
      format: "mp4",
    });
    expect(String(artifactsOf(task.stdout)[0]?.path)).toMatch(/[\\/]videos[\\/].*\.mp4$/);
  });
});

describe("production interrupt hooks", () => {
  test("production sources do not read the harness interrupt hold switch", () => {
    const packagesRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
    const offenders: string[] = [];
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) visit(path);
        else if (readFileSync(path, "utf8").includes("BAILIAN_E2E_HOLD_INTERRUPT_MS")) {
          offenders.push(path);
        }
      }
    };
    for (const name of readdirSync(packagesRoot)) {
      const source = join(packagesRoot, name, "src");
      if (existsSync(source)) visit(source);
    }
    expect(offenders).toEqual([]);
  });
});

describe("minimal save-risk fixes", () => {
  test.each([
    { force: true, relative: false },
    { force: false, relative: false },
    { force: true, relative: true },
    { force: false, relative: true },
  ])(
    "image symlink plus dotdot follows preflight (force=$force relative=$relative)",
    async ({ force, relative }) => {
      mkdirSync(join(directory, "other", "deep"), { recursive: true });
      mkdirSync(join(directory, "other", "out"));
      mkdirSync(join(directory, "out"));
      symlinkSync(join(directory, "other", "deep"), join(directory, "link"));
      const intended = join(directory, "other", "out", "fixed.png");
      const unintended = join(directory, "out", "fixed.png");
      if (force) writeFileSync(intended, "intended-old");
      writeFileSync(unintended, "unintended-old");
      handler = (request, response) => {
        if (request.url?.startsWith("/files/")) return bytes(response, "replacement");
        json(response, {
          output: { choices: [{ message: { content: [{ image: `${origin}/files/image.png` }] } }] },
        });
      };
      const result = await run([
        "image",
        "generate",
        "--model",
        "qwen-image-3.0",
        "--prompt",
        "fixture",
        "--out-dir",
        relative ? "link/../out" : `${directory}/link/../out`,
        "--out-prefix",
        "fixed",
        ...(force ? ["--force"] : []),
      ]);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(readFileSync(intended, "utf8")).toBe("replacement");
      expect(readFileSync(unintended, "utf8")).toBe("unintended-old");
    },
  );

  test("image plain symlink retarget still fails closed", async () => {
    const original = join(directory, "original");
    const other = join(directory, "other");
    const alias = join(directory, "alias");
    mkdirSync(original);
    mkdirSync(other);
    symlinkSync(original, alias);
    writeFileSync(join(other, "fixed.png"), "other-old");
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) return bytes(response, "replacement");
      rmSync(alias);
      symlinkSync(other, alias);
      json(response, {
        output: { choices: [{ message: { content: [{ image: `${origin}/files/image.png` }] } }] },
      });
    };
    const result = await run([
      "image",
      "generate",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "fixture",
      "--out-dir",
      alias,
      "--out-prefix",
      "fixed",
    ]);
    expect(result.exitCode).not.toBe(0);
    expect(readFileSync(join(other, "fixed.png"), "utf8")).toBe("other-old");
    expect(existsSync(join(original, "fixed.png"))).toBe(false);
  });

  test.each(["wav", "mp3", "pcm"])(
    "speech rejects trailing-dot prefixes before POST (%s)",
    async (format) => {
      const fallback = join(directory, `artifact.${format}`);
      writeFileSync(fallback, "previous-audio");
      for (const prefix of ["alpha.", "beta.", "alpha.   "]) {
        for (const extra of [[], ["--force"], ["--dry-run"]]) {
          const result = await run([
            "speech",
            "generate",
            "--text-prompt",
            "fixture",
            "--out-dir",
            directory,
            "--out-prefix",
            prefix,
            "--format",
            format,
            ...extra,
          ]);
          expect(result.exitCode, result.stderr).toBe(2);
          expect(result.stderr).toMatch(/--out-prefix/);
          expect(readFileSync(fallback, "utf8")).toBe("previous-audio");
        }
      }
      expect(requests).toEqual([]);
    },
  );

  test("speech keeps valid inner dots and explicit force naming", async () => {
    const target = join(directory, "alpha.beta.wav");
    writeFileSync(target, "old");
    handler = (request, response) => {
      if (request.url?.startsWith("/files/")) return bytes(response, "replacement");
      json(response, { output: { audio: { url: `${origin}/files/audio.wav` } } });
    };
    const result = await run([
      "speech",
      "generate",
      "--text-prompt",
      "fixture",
      "--out-dir",
      directory,
      "--out-prefix",
      "alpha.beta",
      "--force",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(readFileSync(target, "utf8")).toBe("replacement");
  });

  test.each(["done", "stop"])("omni malformed JSON is sticky through %s", async (ending) => {
    const target = join(directory, "old.wav");
    writeFileSync(target, "previous-audio");
    const before = readdirSync(directory).sort();
    handler = (_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const first = { choices: [{ delta: { content: "before", audio: { data: "AQID" } } }] };
      const last = {
        choices: [{ delta: { content: "after", audio: { data: "BAUG" } }, finish_reason: "stop" }],
      };
      response.end(
        `data: ${JSON.stringify(first)}\n\ndata: {broken-json\n\n` +
          `data: ${JSON.stringify(last)}\n\n` +
          (ending === "done" ? "data: [DONE]\n\n" : ""),
      );
    };
    const result = await run(["omni", "--message", "fixture", "--audio-out", target, "--force"]);
    expect(result.exitCode, result.stderr).toBe(1);
    const body = parseStdoutJson<{ content: string; audio_saved?: string }>(result.stdout);
    expect(body.content).toBe("beforeafter");
    expect(body.audio_saved).toBeUndefined();
    expect(readFileSync(target, "utf8")).toBe("previous-audio");
    expect(readdirSync(directory).sort()).toEqual(before);
  });

  test("omni text-only keeps its permissive parser", async () => {
    handler = (_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        'data: {"choices":[{"delta":{"content":"before"}}]}\n\n' +
          "data: {broken-json\n\n" +
          'data: {"choices":[{"delta":{"content":"after"}}]}\n\n' +
          "data: [DONE]\n\n",
      );
    };
    const result = await run(["omni", "--message", "fixture", "--text-only"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson<{ content: string }>(result.stdout).content).toBe("beforeafter");
  });

  test("omni comments and JSON usage frames remain valid", async () => {
    const target = join(directory, "valid.wav");
    handler = (_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        ": keepalive\n\n" +
          'data: {"choices":[{"delta":{"content":"hello","audio":{"data":"AQID"}}}]}\n\n' +
          'data: {"choices":[],"usage":{"total_tokens":1}}\n\n' +
          "data: [DONE]\n\n",
      );
    };
    const result = await run(["omni", "--message", "fixture", "--audio-out", target]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(readFileSync(target).subarray(44)).toEqual(Buffer.from([1, 2, 3]));
  });
});
