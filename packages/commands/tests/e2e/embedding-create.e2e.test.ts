import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import {
  isBailianE2EMediaEnabled,
  isDashScopeE2EReady,
  makeE2eOutputDir,
  parseStdoutJson,
  runCommandE2e,
  runCommandHelp,
  runCommandInProcess,
} from "./helpers.ts";
import { EMBEDDING_ROUTES } from "./topic-routes.ts";

let isolatedDirectory: string;
const servers: Server[] = [];

beforeEach(() => {
  isolatedDirectory = mkdtempSync(join(tmpdir(), "bl-embedding-e2e-"));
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
  handler: (request: IncomingMessage, response: ServerResponse, body: string) => void,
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
      handler(request, response, raw);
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

describe("e2e: embedding create", () => {
  test("help lists flags bilingually", async () => {
    const { stderr, exitCode } = await runCommandHelp(EMBEDDING_ROUTES, [
      "embedding",
      "create",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--text/);
    expect(stderr).toMatch(/--image/);
    expect(stderr).toMatch(/--video/);
    expect(stderr).toMatch(/--dimensions/);
    expect(stderr).toMatch(/Embedding dimensions|向量维度/);
    expect(stderr).toMatch(/text-embedding-v4/);
    expect(stderr).toMatch(/qwen3-vl-embedding/);
    expect(stderr).toMatch(/tongyi-embedding-vision-plus/);
    expect(stderr).toMatch(/Beijing-only|仅北京/);
    expect(stderr).toMatch(/summary only|仅输出摘要/);
    expect(stderr).toMatch(/write fails|写盘失败/);
  });

  test("missing inputs → 2", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      EMBEDDING_ROUTES,
      ["embedding", "create", "--dry-run", "--quiet"],
      isolatedEnv(),
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--text|--image|--video/);
  });

  test("blank --text → 2", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      EMBEDDING_ROUTES,
      ["embedding", "create", "--text", "   ", "--dry-run", "--quiet"],
      isolatedEnv(),
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/non-empty|非空/);
  });

  test("text model + media → 2", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--model",
        "text-embedding-v4",
        "--text",
        "a",
        "--image",
        "https://example.com/a.png",
        "--dry-run",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/does not accept|--image/);
  });

  test("unknown model → 2 and lists supported IDs", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      EMBEDDING_ROUTES,
      ["embedding", "create", "--model", "no-such-embed", "--text", "a", "--dry-run", "--quiet"],
      isolatedEnv(),
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Unknown embedding model|未知向量模型/);
    expect(stderr).toMatch(/text-embedding-v4/);
    expect(stderr).toMatch(/qwen3-vl-embedding/);
  });

  test("fuse on text model → 2; fuse=false preserved for qwen3; always models omit enable_fusion", async () => {
    const rejected = await runCommandInProcess(
      EMBEDDING_ROUTES,
      ["embedding", "create", "--text", "a", "--fuse", "true", "--dry-run", "--quiet"],
      isolatedEnv(),
    );
    expect(rejected.exitCode).toBe(2);
    expect(rejected.stderr).toMatch(/does not support --fuse|不支持 --fuse/);

    const ok = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--model",
        "qwen3-vl-embedding",
        "--text",
        "a",
        "--fuse",
        "false",
        "--dry-run",
        "--output",
        "json",
      ],
      isolatedEnv({ DASHSCOPE_API_KEY: "sk-e2e-placeholder" }),
    );
    expect(ok.exitCode, ok.stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { parameters?: { enable_fusion?: boolean } };
    }>(ok.stdout);
    expect(data.request?.parameters?.enable_fusion).toBe(false);

    const alwaysFuse = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--model",
        "qwen2.5-vl-embedding",
        "--text",
        "a",
        "--fuse",
        "true",
        "--dry-run",
        "--output",
        "json",
      ],
      isolatedEnv({ DASHSCOPE_API_KEY: "sk-e2e-placeholder" }),
    );
    expect(alwaysFuse.exitCode, alwaysFuse.stderr).toBe(0);
    const alwaysData = parseStdoutJson<{
      request?: { parameters?: { enable_fusion?: boolean } };
    }>(alwaysFuse.stdout);
    expect(alwaysData.request?.parameters?.enable_fusion).toBeUndefined();
  });

  test("preserves --text whitespace; dry-run validates missing local images", async () => {
    const spaced = await runCommandInProcess(
      EMBEDDING_ROUTES,
      ["embedding", "create", "--text", "  hello  ", "--dry-run", "--output", "json"],
      isolatedEnv({ DASHSCOPE_API_KEY: "sk-e2e-placeholder" }),
    );
    expect(spaced.exitCode, spaced.stderr).toBe(0);
    expect(
      parseStdoutJson<{ request?: { input?: string[] } }>(spaced.stdout).request?.input,
    ).toEqual(["  hello  "]);

    const missing = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--model",
        "qwen3-vl-embedding",
        "--image",
        join(isolatedDirectory, "nope.png"),
        "--dry-run",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toMatch(/not found|找不到/);
  });

  test("tongyi snapshot input caps reject oversized batches", async () => {
    const args = ["embedding", "create", "--model", "tongyi-embedding-vision-plus-2026-03-06"];
    for (let index = 0; index < 21; index += 1) {
      args.push("--text", `t${index}`);
    }
    args.push("--dry-run", "--quiet");
    const { stderr, exitCode } = await runCommandInProcess(EMBEDDING_ROUTES, args, isolatedEnv());
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/at most 20|最多接受 20/);
  });

  test("dry-run text uses dimensions; multimodal uses dimension", async () => {
    const text = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "城市夜景",
        "--text",
        "繁忙街道",
        "--dimensions",
        "1024",
        "--dry-run",
        "--output",
        "json",
      ],
      isolatedEnv({ DASHSCOPE_API_KEY: "sk-e2e-placeholder" }),
    );
    expect(text.exitCode, text.stderr).toBe(0);
    const textData = parseStdoutJson<{
      endpoint?: string;
      request?: Record<string, unknown>;
    }>(text.stdout);
    expect(textData.endpoint).toMatch(/\/compatible-mode\/v1\/embeddings$/);
    expect(textData.request).toMatchObject({
      model: "text-embedding-v4",
      input: ["城市夜景", "繁忙街道"],
      dimensions: 1024,
      encoding_format: "float",
    });
    expect(textData.request).not.toHaveProperty("parameters");

    const imagePath = join(isolatedDirectory, "city.png");
    writeFileSync(imagePath, TINY_PNG);
    const multimodal = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "城市夜景",
        "--image",
        imagePath,
        "--image",
        "data:image/png;base64,QUJDRA==",
        "--video",
        "https://example.com/clip.mp4",
        "--model",
        "qwen3-vl-embedding",
        "--dimensions",
        "1024",
        "--fuse",
        "true",
        "--dry-run",
        "--output",
        "json",
      ],
      isolatedEnv({ DASHSCOPE_API_KEY: "sk-e2e-placeholder" }),
    );
    expect(multimodal.exitCode, multimodal.stderr).toBe(0);
    const multiData = parseStdoutJson<{
      endpoint?: string;
      request?: {
        model?: string;
        input?: { contents?: Array<Record<string, string>> };
        parameters?: { dimension?: number; enable_fusion?: boolean; dimensions?: number };
      };
    }>(multimodal.stdout);
    expect(multiData.endpoint).toMatch(/multimodal-embedding\/multimodal-embedding$/);
    expect(multiData.request?.model).toBe("qwen3-vl-embedding");
    expect(multiData.request?.parameters?.dimension).toBe(1024);
    expect(multiData.request?.parameters?.enable_fusion).toBe(true);
    expect(multiData.request?.parameters).not.toHaveProperty("dimensions");
    expect(multiData.request?.input?.contents).toEqual([
      { text: "城市夜景" },
      { image: "<local-image:pending-encode>" },
      { image: "data:image/png;base64,<omitted>" },
      { video: "https://example.com/clip.mp4" },
    ]);
    expect(JSON.stringify(multiData)).not.toMatch(/QUJDRA/);
  });

  test("local video path rejected", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--model",
        "qwen3-vl-embedding",
        "--video",
        "./local.mp4",
        "--dry-run",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/HTTP\(S\)|本地视频/);
  });

  test("loopback HTTP text + multimodal contracts", async () => {
    const { origin, requests } = await startServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      if ((_request.url ?? "").includes("compatible-mode")) {
        response.end(
          JSON.stringify({
            data: [
              { embedding: [0.1, 0.2, 0.3], index: 0 },
              { embedding: [0.4, 0.5, 0.6], index: 1 },
            ],
            usage: { prompt_tokens: 4, total_tokens: 4 },
            request_id: "emb-text",
          }),
        );
        return;
      }
      response.end(
        JSON.stringify({
          output: {
            embeddings: [
              { embedding: [1, 2], index: 0, type: "text" },
              { embedding: [3, 4], index: 1, type: "image" },
            ],
          },
          usage: { image_tokens: 1 },
          request_id: "emb-mm",
        }),
      );
    });

    const text = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "a",
        "--text",
        "b",
        "--dimensions",
        "1024",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--output",
        "json",
      ],
      isolatedEnv(),
    );
    expect(text.exitCode, text.stderr).toBe(0);
    const textBody = parseStdoutJson<{
      data?: unknown[];
      usage?: unknown;
      request_id?: string;
    }>(text.stdout);
    expect(textBody.data).toHaveLength(2);
    expect(textBody.request_id).toBe("emb-text");
    expect(requests[0]).toMatchObject({
      method: "POST",
      path: "/compatible-mode/v1/embeddings",
      auth: "Bearer sk-e2e",
      body: {
        model: "text-embedding-v4",
        input: ["a", "b"],
        dimensions: 1024,
        encoding_format: "float",
      },
    });

    const imagePath = join(isolatedDirectory, "dot.png");
    writeFileSync(imagePath, TINY_PNG);
    const multimodal = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "city",
        "--image",
        imagePath,
        "--model",
        "qwen3-vl-embedding",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--output",
        "json",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(multimodal.exitCode, multimodal.stderr).toBe(0);
    const mmBody = parseStdoutJson<{
      output?: { embeddings?: unknown[] };
      usage?: unknown;
      request_id?: string;
    }>(multimodal.stdout);
    expect(mmBody.output?.embeddings).toHaveLength(2);
    expect(mmBody.request_id).toBe("emb-mm");
    expect(JSON.stringify(mmBody)).not.toMatch(/0\.1,0\.2,0\.3/);
    const mmRequest = requests[1];
    expect(mmRequest.path).toBe(
      "/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding",
    );
    expect(mmRequest.auth).toBe("Bearer sk-e2e");
    const mmPayload = mmRequest.body as {
      input?: { contents?: Array<{ text?: string; image?: string }> };
    };
    expect(mmPayload.input?.contents?.[0]).toEqual({ text: "city" });
    expect(mmPayload.input?.contents?.[1]?.image?.startsWith("data:image/png;base64,")).toBe(true);
  });

  test("server business error is passed through", async () => {
    const { origin } = await startServer((_request, response) => {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ code: "InvalidParameter", message: "boom-embedding" }));
    });
    const { stderr, exitCode } = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "a",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(exitCode).not.toBe(0);
    expect(stderr).toMatch(/boom-embedding/);
  });

  test("--out writes full response; JSON stdout is summary-only", async () => {
    let callCount = 0;
    const { origin, requests } = await startServer((_request, response) => {
      callCount += 1;
      response.writeHead(200, { "Content-Type": "application/json" });
      // Compatible text APIs often return `id` instead of `request_id`.
      const identity =
        callCount === 1
          ? { id: "emb-id-1" }
          : callCount === 2
            ? { id: "emb-id-2" }
            : { request_id: "save-1" };
      response.end(
        JSON.stringify({
          data: [{ embedding: Array.from({ length: 8 }, (_, index) => index), index: 0 }],
          usage: { total_tokens: 1 },
          ...identity,
        }),
      );
    });
    const outDir = makeE2eOutputDir("embedding-create-out");
    const outPath = join(outDir, "vectors.json");
    const textMode = await runCommandE2e(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "hello",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--out",
        outPath,
        "--output",
        "text",
      ],
      isolatedEnv(),
    );
    expect(textMode.exitCode, textMode.stderr).toBe(0);
    expect(textMode.stdout).toMatch(/model: text-embedding-v4/);
    expect(textMode.stdout).toMatch(/count: 1/);
    expect(textMode.stdout).toMatch(/dimensions: 8/);
    expect(textMode.stdout).toMatch(/saved:/);
    expect(textMode.stdout).not.toMatch(/0,1,2,3,4,5,6,7/);
    const saved = JSON.parse(readFileSync(outPath, "utf8")) as {
      request_id?: string;
      data?: Array<{ embedding?: number[] }>;
      saved?: unknown;
    };
    expect(saved).not.toHaveProperty("saved");
    expect(saved).toMatchObject({ id: "emb-id-1" });
    expect(saved.data?.[0]?.embedding).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);

    const jsonMode = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "hello",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--out",
        join(outDir, "vectors-json.json"),
        "--output",
        "json",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(jsonMode.exitCode, jsonMode.stderr).toBe(0);
    const summary = parseStdoutJson<{
      model?: string;
      count?: number;
      dimensions?: number;
      usage?: unknown;
      request_id?: string;
      saved?: string;
      data?: unknown;
      embedding?: unknown;
    }>(jsonMode.stdout);
    expect(summary).toMatchObject({
      model: "text-embedding-v4",
      count: 1,
      dimensions: 8,
      request_id: "emb-id-2",
    });
    expect(summary.saved).toMatch(/vectors-json\.json$/);
    expect(summary).not.toHaveProperty("data");
    expect(JSON.stringify(summary)).not.toMatch(/"embedding"/);

    const blocker = join(isolatedDirectory, "afile");
    writeFileSync(blocker, "not-a-dir");
    const badOut = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "hello",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--out",
        join(blocker, "x.json"),
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(badOut.exitCode).toBe(2);
    expect(badOut.stderr).toMatch(/parent path is not a directory|父路径不是目录/);
    expect(requests).toHaveLength(2);

    const readonlyPath = join(outDir, "readonly.json");
    writeFileSync(readonlyPath, "x");
    chmodSync(readonlyPath, 0o444);
    const writeFail = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "hello",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--out",
        readonlyPath,
        "--output",
        "json",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(writeFail.exitCode, writeFail.stderr).toBe(0);
    expect(writeFail.stderr).toMatch(/Failed to write --out|写入 --out 失败/);
    const fallback = parseStdoutJson<{ data?: unknown[]; request_id?: string; id?: string }>(
      writeFail.stdout,
    );
    expect(fallback.request_id ?? fallback.id).toBe("save-1");
    expect(fallback.data).toHaveLength(1);
    expect(requests).toHaveLength(3);

    const writeFailText = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "hello",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--out",
        readonlyPath,
        "--output",
        "text",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(writeFailText.exitCode, writeFailText.stderr).toBe(0);
    expect(writeFailText.stderr).toMatch(/Failed to write --out|写入 --out 失败/);
    expect(writeFailText.stderr).toMatch(/full response JSON|完整响应 JSON/);
    const textFallback = parseStdoutJson<{
      data?: Array<{ embedding?: number[] }>;
      request_id?: string;
      id?: string;
    }>(writeFailText.stdout);
    expect(textFallback.request_id ?? textFallback.id).toBe("save-1");
    expect(textFallback.data?.[0]?.embedding).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(requests).toHaveLength(4);
  });

  test("without --out, default text stdout stays summary-only", async () => {
    const { origin } = await startServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          data: [{ embedding: Array.from({ length: 8 }, (_, index) => index), index: 0 }],
          usage: { total_tokens: 1 },
          request_id: "summary-only",
        }),
      );
    });
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "hello",
        "--api-key",
        "sk-e2e",
        "--base-url",
        origin,
        "--output",
        "text",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toMatch(/model: text-embedding-v4/);
    expect(stdout).toMatch(/count: 1/);
    expect(stdout).toMatch(/dimensions: 8/);
    expect(stdout).not.toMatch(/0,\s*1,\s*2,\s*3,\s*4,\s*5,\s*6,\s*7/);
    expect(stdout).not.toMatch(/"embedding"/);
  });

  test("missing image file → 2 via subprocess", async () => {
    const missing = join(isolatedDirectory, "nope.png");
    const { stderr, exitCode } = await runCommandE2e(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--model",
        "qwen3-vl-embedding",
        "--image",
        missing,
        "--api-key",
        "sk-e2e",
        "--base-url",
        "https://ws-test.cn-beijing.maas.aliyuncs.com",
        "--quiet",
      ],
      isolatedEnv(),
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/not found|找不到/);
  });

  test("live text + multimodal when gated", async () => {
    if (!isDashScopeE2EReady()) return;
    const text = await runCommandE2e(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--text",
        "城市夜景",
        "--text",
        "繁忙街道",
        "--dimensions",
        "1024",
        "--output",
        "json",
        "--quiet",
      ],
      isolatedEnv({
        DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
      }),
    );
    expect(text.exitCode, text.stderr).toBe(0);
    const textData = parseStdoutJson<{ data?: Array<{ embedding?: number[] }> }>(text.stdout);
    expect(textData.data).toHaveLength(2);
    expect(textData.data?.[0]?.embedding).toHaveLength(1024);
    expect(textData.data?.[0]?.embedding?.every((value) => Number.isFinite(value))).toBe(true);

    if (!isBailianE2EMediaEnabled()) return;
    const imagePath = join(isolatedDirectory, "live.png");
    writeFileSync(imagePath, TINY_PNG);
    const independent = await runCommandE2e(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--model",
        "qwen3-vl-embedding",
        "--text",
        "城市夜景",
        "--image",
        imagePath,
        "--output",
        "json",
        "--quiet",
      ],
      isolatedEnv({
        DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
      }),
    );
    expect(independent.exitCode, independent.stderr).toBe(0);
    const independentData = parseStdoutJson<{
      output?: { embeddings?: unknown[] };
    }>(independent.stdout);
    expect((independentData.output?.embeddings ?? []).length).toBeGreaterThanOrEqual(2);

    const fused = await runCommandE2e(
      EMBEDDING_ROUTES,
      [
        "embedding",
        "create",
        "--model",
        "qwen3-vl-embedding",
        "--text",
        "城市夜景",
        "--image",
        imagePath,
        "--fuse",
        "true",
        "--output",
        "json",
        "--quiet",
      ],
      isolatedEnv({
        DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
      }),
    );
    expect(fused.exitCode, fused.stderr).toBe(0);
    const fusedData = parseStdoutJson<{
      output?: { embeddings?: unknown[] };
    }>(fused.stdout);
    expect(fusedData.output?.embeddings).toHaveLength(1);
  });
});
