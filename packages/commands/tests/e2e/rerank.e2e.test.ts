import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import {
  isBailianE2EMediaEnabled,
  isDashScopeE2EReady,
  parseStdoutJson,
  runCommandE2e,
  runCommandHelp,
  runCommandInProcess,
} from "./helpers.ts";
import { RERANK_ROUTES } from "./topic-routes.ts";

let isolatedDirectory: string;
const servers: Server[] = [];

beforeEach(() => {
  isolatedDirectory = mkdtempSync(join(tmpdir(), "bl-rerank-e2e-"));
  writeFileSync(join(isolatedDirectory, "config.json"), "{}");
});

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
  rmSync(isolatedDirectory, { recursive: true, force: true });
});

async function startServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{
  origin: string;
  requests: Array<{ method?: string; path: string; auth?: string; body: unknown }>;
}> {
  const requests: Array<{ method?: string; path: string; auth?: string; body: unknown }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: unknown = raw;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = raw;
      }
      requests.push({
        method: request.method,
        path: request.url ?? "",
        auth: request.headers.authorization,
        body,
      });
      handler(request, response);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  return { origin: `http://127.0.0.1:${address.port}`, requests };
}

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function isolatedEnv(extra: NodeJS.ProcessEnv = {}) {
  return {
    BAILIAN_CONFIG_DIR: isolatedDirectory,
    HOME: isolatedDirectory,
    USERPROFILE: isolatedDirectory,
    DASHSCOPE_API_KEY: "",
    DASHSCOPE_BASE_URL: "",
    ...extra,
  };
}

describe("e2e: rerank", () => {
  test("help lists flags and default model bilingually", async () => {
    const { stderr, exitCode } = await runCommandHelp(RERANK_ROUTES, ["rerank", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--query/);
    expect(stderr).toMatch(/--documents-file/);
    expect(stderr).toMatch(/JSON file containing candidate documents|候选文档 JSON 文件/);
    expect(stderr).toMatch(/qwen3-rerank/);
    expect(stderr).toMatch(/--top-n/);
    expect(stderr).toMatch(/--return-documents/);
    expect(stderr).toMatch(/unavailable on the current endpoint|当前端点未提供 qwen3-vl-rerank/);
  });

  test("missing query / documents / conflicts → 2", async () => {
    const noQuery = await runCommandInProcess(
      RERANK_ROUTES,
      ["rerank", "--document", "a", "--dry-run", "--quiet"],
      isolatedEnv(),
    );
    expect(noQuery.exitCode).toBe(2);
    expect(noQuery.stderr).toMatch(/--query|--query-image/);

    const noDocs = await runCommandInProcess(
      RERANK_ROUTES,
      ["rerank", "--query", "q", "--dry-run", "--quiet"],
      isolatedEnv(),
    );
    expect(noDocs.exitCode).toBe(2);
    expect(noDocs.stderr).toMatch(/--document|--documents-file/);

    const conflict = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--query",
        "q",
        "--query-image",
        "https://example.com/a.png",
        "--document",
        "a",
        "--dry-run",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(conflict.exitCode).toBe(2);
    expect(conflict.stderr).toMatch(/--query|--query-image/);
  });

  test("blank query / empty array / illegal JSON → 2", async () => {
    const blank = await runCommandInProcess(
      RERANK_ROUTES,
      ["rerank", "--query", "  ", "--document", "a", "--dry-run", "--quiet"],
      isolatedEnv(),
    );
    expect(blank.exitCode).toBe(2);
    expect(blank.stderr).toMatch(/non-empty|非空/);

    const blankImage = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--model",
        "qwen3-vl-rerank",
        "--query-image",
        "  ",
        "--document",
        "a",
        "--dry-run",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(blankImage.exitCode).toBe(2);
    expect(blankImage.stderr).toMatch(/--query-image must be a non-empty|必须为非空/);

    const emptyFile = join(isolatedDirectory, "empty.json");
    writeFileSync(emptyFile, "[]");
    const empty = await runCommandInProcess(
      RERANK_ROUTES,
      ["rerank", "--query", "q", "--documents-file", emptyFile, "--dry-run", "--quiet"],
      isolatedEnv(),
    );
    expect(empty.exitCode).toBe(2);
    expect(empty.stderr).toMatch(/non-empty JSON array|非空 JSON 数组/);

    const badFile = join(isolatedDirectory, "bad.json");
    writeFileSync(badFile, "{");
    const bad = await runCommandInProcess(
      RERANK_ROUTES,
      ["rerank", "--query", "q", "--documents-file", badFile, "--dry-run", "--quiet"],
      isolatedEnv(),
    );
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toMatch(/valid JSON|合法 JSON/);
  });

  test("top-n 0/fraction rejected; larger than candidates allowed", async () => {
    for (const value of ["0", "1.5"]) {
      const result = await runCommandInProcess(
        RERANK_ROUTES,
        ["rerank", "--query", "q", "--document", "a", "--top-n", value, "--dry-run", "--quiet"],
        isolatedEnv(),
      );
      expect(result.exitCode, value).toBe(2);
      expect(result.stderr).toMatch(/positive integer|正整数/);
    }

    const ok = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--query",
        "q",
        "--document",
        "a",
        "--top-n",
        "9",
        "--dry-run",
        "--output",
        "json",
      ],
      isolatedEnv({ DASHSCOPE_API_KEY: "sk-e2e" }),
    );
    expect(ok.exitCode, ok.stderr).toBe(0);
    expect(
      parseStdoutJson<{ request?: { parameters?: { top_n?: number } } }>(ok.stdout).request
        ?.parameters?.top_n,
    ).toBe(9);
  });

  test("return-documents=false preserved; instruct rejected on gte", async () => {
    const keepFalse = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--query",
        "q",
        "--document",
        "a",
        "--return-documents",
        "false",
        "--dry-run",
        "--output",
        "json",
      ],
      isolatedEnv({ DASHSCOPE_API_KEY: "sk-e2e" }),
    );
    expect(keepFalse.exitCode, keepFalse.stderr).toBe(0);
    expect(
      parseStdoutJson<{ request?: { parameters?: { return_documents?: boolean } } }>(
        keepFalse.stdout,
      ).request?.parameters?.return_documents,
    ).toBe(false);

    const gte = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--model",
        "gte-rerank-v2",
        "--query",
        "q",
        "--document",
        "a",
        "--instruct",
        "prefer night scenes",
        "--dry-run",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(gte.exitCode).toBe(2);
    expect(gte.stderr).toMatch(/does not support --instruct|不支持 --instruct/);
  });

  test("media body + relative path from documents-file directory", async () => {
    const mediaDir = join(isolatedDirectory, "media");
    mkdirSync(mediaDir);
    const imagePath = join(mediaDir, "city.png");
    writeFileSync(imagePath, TINY_PNG);
    const docsFile = join(mediaDir, "candidates.json");
    writeFileSync(
      docsFile,
      JSON.stringify([
        { text: "夜景描述" },
        { image: "./city.png" },
        { video: "https://example.com/clip.mp4" },
        { image: "data:image/png;base64,QUJDRA==" },
      ]),
    );

    const dryRun = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--model",
        "qwen3-vl-rerank",
        "--query",
        "城市夜景",
        "--documents-file",
        docsFile,
        "--fps",
        "2",
        "--dry-run",
        "--output",
        "json",
      ],
      isolatedEnv({ DASHSCOPE_API_KEY: "sk-e2e" }),
    );
    expect(dryRun.exitCode, dryRun.stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: {
        input?: { documents?: unknown[] };
        parameters?: { fps?: number };
      };
    }>(dryRun.stdout);
    expect(data.request?.parameters?.fps).toBe(2);
    expect(data.request?.input?.documents).toEqual([
      { text: "夜景描述" },
      { image: "<local-image:pending-encode>" },
      { video: "https://example.com/clip.mp4" },
      { image: "data:image/png;base64,<omitted>" },
    ]);
    expect(JSON.stringify(data)).not.toMatch(/QUJDRA/);

    writeFileSync(
      join(isolatedDirectory, "bad-video.json"),
      JSON.stringify([{ video: "./local.mp4" }]),
    );
    const localVideo = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--model",
        "qwen3-vl-rerank",
        "--query",
        "q",
        "--documents-file",
        join(isolatedDirectory, "bad-video.json"),
        "--dry-run",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(localVideo.exitCode).toBe(2);
    expect(localVideo.stderr).toMatch(/HTTP\(S\)|本地视频/);

    writeFileSync(
      join(isolatedDirectory, "missing-image.json"),
      JSON.stringify([{ image: "./missing.png" }]),
    );
    const missingImage = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--model",
        "qwen3-vl-rerank",
        "--query",
        "q",
        "--documents-file",
        join(isolatedDirectory, "missing-image.json"),
        "--dry-run",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(missingImage.exitCode).toBe(2);
    expect(missingImage.stderr).toMatch(/not found|找不到/);
  });

  test("qwen3-vl-rerank rejects mixed total over 100 locally", async () => {
    const docs = [
      ...Array.from({ length: 61 }, (_, index) => ({ text: `t${index}` })),
      ...Array.from({ length: 40 }, () => ({ image: "https://example.com/a.png" })),
    ];
    const docsFile = join(isolatedDirectory, "over-total.json");
    writeFileSync(docsFile, JSON.stringify(docs));
    const overTotal = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--model",
        "qwen3-vl-rerank",
        "--query",
        "q",
        "--documents-file",
        docsFile,
        "--dry-run",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(overTotal.exitCode).toBe(2);
    expect(overTotal.stderr).toMatch(/at most 100 documents|最多接受 100/);

    const okDocs = [
      ...Array.from({ length: 60 }, (_, index) => ({ text: `t${index}` })),
      ...Array.from({ length: 40 }, () => ({ image: "https://example.com/a.png" })),
    ];
    const okFile = join(isolatedDirectory, "total-100.json");
    writeFileSync(okFile, JSON.stringify(okDocs));
    const ok = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--model",
        "qwen3-vl-rerank",
        "--query",
        "q",
        "--documents-file",
        okFile,
        "--dry-run",
        "--output",
        "json",
      ],
      isolatedEnv({ DASHSCOPE_API_KEY: "sk-e2e" }),
    );
    expect(ok.exitCode, ok.stderr).toBe(0);
    expect(
      parseStdoutJson<{ request?: { input?: { documents?: unknown[] } } }>(ok.stdout).request?.input
        ?.documents,
    ).toHaveLength(100);
  });

  test("fps bounds and text-model media rejection", async () => {
    const fpsBad = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--model",
        "qwen3-vl-rerank",
        "--query",
        "q",
        "--document",
        "a",
        "--fps",
        "0",
        "--dry-run",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(fpsBad.exitCode).toBe(2);
    expect(fpsBad.stderr).toMatch(/\(0, 5\]/);

    const fpsOnText = await runCommandInProcess(
      RERANK_ROUTES,
      ["rerank", "--query", "q", "--document", "a", "--fps", "1", "--dry-run", "--quiet"],
      isolatedEnv(),
    );
    expect(fpsOnText.exitCode).toBe(2);
    expect(fpsOnText.stderr).toMatch(/only supported by qwen3-vl-rerank|仅 qwen3-vl-rerank/);

    writeFileSync(
      join(isolatedDirectory, "mm.json"),
      JSON.stringify([{ image: "https://x/a.png" }]),
    );
    const mediaOnText = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--query",
        "q",
        "--documents-file",
        join(isolatedDirectory, "mm.json"),
        "--dry-run",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(mediaOnText.exitCode).toBe(2);
    expect(mediaOnText.stderr).toMatch(/only accepts text|仅接受文本/);
  });

  test("loopback keeps server order/index and full response", async () => {
    const { origin, requests } = await startServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          output: {
            results: [
              { index: 1, relevance_score: 0.9, document: { text: "霓虹街道与夜空" } },
              { index: 0, relevance_score: 0.9, document: { weird: true, image: "x" } },
            ],
          },
          usage: { total_tokens: 12 },
          request_id: "rerank-1",
        }),
      );
    });

    const result = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--query",
        "城市夜景",
        "--document",
        "白天的田野",
        "--document",
        "霓虹街道与夜空",
        "--top-n",
        "2",
        "--return-documents",
        "true",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--output",
        "json",
      ],
      isolatedEnv(),
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      output?: { results?: Array<{ index: number; relevance_score: number; document?: unknown }> };
      usage?: unknown;
      request_id?: string;
    }>(result.stdout);
    expect(data.request_id).toBe("rerank-1");
    expect(data.usage).toEqual({ total_tokens: 12 });
    expect(data.output?.results?.map((item) => item.index)).toEqual([1, 0]);
    expect(data.output?.results?.[1]?.document).toEqual({ weird: true, image: "x" });
    expect(requests[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/services/rerank/text-rerank/text-rerank",
      auth: "Bearer sk-e2e",
      body: {
        model: "qwen3-rerank",
        input: {
          query: "城市夜景",
          documents: ["白天的田野", "霓虹街道与夜空"],
        },
        parameters: {
          top_n: 2,
          return_documents: true,
        },
      },
    });

    const textMode = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--query",
        "城市夜景",
        "--document",
        "白天的田野",
        "--document",
        "霓虹街道与夜空",
        "--return-documents",
        "true",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--output",
        "text",
      ],
      isolatedEnv(),
    );
    expect(textMode.exitCode, textMode.stderr).toBe(0);
    expect(textMode.stdout).toMatch(/#1/);
    expect(textMode.stdout).toMatch(/#0/);
    expect(textMode.stdout).toMatch(/霓虹街道与夜空/);
  });

  test("text mode backfills local document preview; qwen3.7 return-documents warns", async () => {
    const { origin, requests } = await startServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          output: {
            results: [
              { index: 1, relevance_score: 0.9 },
              { index: 0, relevance_score: 0.1 },
            ],
          },
          usage: { total_tokens: 3 },
          request_id: "rerank-local-preview",
        }),
      );
    });

    const preview = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--query",
        "  city  ",
        "--document",
        "白天的田野",
        "--document",
        "霓虹街道与夜空",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--output",
        "text",
      ],
      isolatedEnv(),
    );
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(preview.stdout).toMatch(/#1\s+score=0\.9\s+霓虹街道与夜空/);
    expect(preview.stdout).toMatch(/#0\s+score=0\.1\s+白天的田野/);
    expect(requests[0]?.body).toMatchObject({
      input: { query: "  city  " },
    });

    const warned = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--model",
        "qwen3.7-text-rerank",
        "--query",
        "q",
        "--document",
        "a",
        "--return-documents",
        "true",
        "--dry-run",
        "--output",
        "json",
      ],
      isolatedEnv({ DASHSCOPE_API_KEY: "sk-e2e" }),
    );
    expect(warned.exitCode, warned.stderr).toBe(0);
    expect(warned.stderr).toMatch(/return_documents|本地输入做预览/);
  });

  test("server error passed through; missing file subprocess", async () => {
    const { origin } = await startServer((_request, response) => {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ code: "InvalidParameter", message: "boom-rerank" }));
    });
    const err = await runCommandInProcess(
      RERANK_ROUTES,
      [
        "rerank",
        "--query",
        "q",
        "--document",
        "a",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(err.exitCode).not.toBe(0);
    expect(err.stderr).toMatch(/boom-rerank/);

    const missing = await runCommandE2e(
      RERANK_ROUTES,
      [
        "rerank",
        "--query",
        "q",
        "--documents-file",
        join(isolatedDirectory, "missing.json"),
        "--api-key",
        "sk-e2e",
        "--base-url",
        "https://ws-test.cn-beijing.maas.aliyuncs.com",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toMatch(/not found|找不到/);
  });

  test("live text and multimodal when gated", async () => {
    if (!isDashScopeE2EReady()) return;
    const text = await runCommandE2e(
      RERANK_ROUTES,
      [
        "rerank",
        "--query",
        "城市夜景",
        "--document",
        "白天的田野",
        "--document",
        "霓虹街道与夜空",
        "--document",
        "江边灯火",
        "--top-n",
        "2",
        "--return-documents",
        "true",
        "--output",
        "json",
        "--quiet",
      ],
      isolatedEnv({
        DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
      }),
    );
    expect(text.exitCode, text.stderr).toBe(0);
    const textData = parseStdoutJson<{
      output?: { results?: Array<{ index: number; relevance_score: number }> };
    }>(text.stdout);
    expect((textData.output?.results ?? []).length).toBeGreaterThan(0);
    for (const item of textData.output?.results ?? []) {
      expect(Number.isInteger(item.index)).toBe(true);
      expect(item.index).toBeGreaterThanOrEqual(0);
      expect(item.index).toBeLessThan(3);
      expect(Number.isFinite(item.relevance_score)).toBe(true);
    }

    if (!isBailianE2EMediaEnabled()) return;
    const imagePath = join(isolatedDirectory, "live.png");
    writeFileSync(imagePath, TINY_PNG);
    const docsFile = join(isolatedDirectory, "live-docs.json");
    writeFileSync(docsFile, JSON.stringify([{ text: "夜景描述" }, { image: imagePath }]));
    const multimodal = await runCommandE2e(
      RERANK_ROUTES,
      [
        "rerank",
        "--model",
        "qwen3-vl-rerank",
        "--query",
        "城市夜景",
        "--documents-file",
        docsFile,
        "--output",
        "json",
        "--quiet",
      ],
      isolatedEnv({
        DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
      }),
    );
    expect(multimodal.exitCode, multimodal.stderr).toBe(0);
    const mmData = parseStdoutJson<{
      output?: { results?: Array<{ index: number }> };
    }>(multimodal.stdout);
    expect((mmData.output?.results ?? []).length).toBeGreaterThan(0);
  });
});
