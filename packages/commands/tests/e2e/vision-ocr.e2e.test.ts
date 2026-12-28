import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import {
  isBailianE2EMediaEnabled,
  isDashScopeE2EReady,
  makeE2eOutputDir,
  parseStdoutJson,
  runCommandE2e,
  runCommandHelp,
  runCommandInProcess,
} from "./helpers.ts";
import { VISION_ROUTES } from "./topic-routes.ts";

const NATIVE_OCR_PATH = "/api/v1/services/aigc/multimodal-generation/generation";
const CHAT_PATH = "/compatible-mode/v1/chat/completions";

interface CapturedRequest {
  path: string;
  method: string;
  body: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
}

type Responder = (request: CapturedRequest) => { status: number; payload: unknown };

interface MockServer {
  baseUrl: string;
  requests: CapturedRequest[];
  close(): Promise<void>;
}

/** Local HTTP stand-in so the offline matrix never reaches the network. */
async function startMockServer(respond: Responder): Promise<MockServer> {
  const requests: CapturedRequest[] = [];
  const server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const captured: CapturedRequest = {
        path: incoming.url ?? "",
        method: incoming.method ?? "GET",
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
        headers: incoming.headers as Record<string, string | string[] | undefined>,
      };
      requests.push(captured);
      const { status, payload } = respond(captured);
      outgoing.writeHead(status, { "Content-Type": "application/json" });
      outgoing.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const nativeTextResponse = {
  output: {
    choices: [
      {
        finish_reason: "stop",
        message: { role: "assistant", content: [{ text: "发票抬头\n金额 100.00" }] },
      },
    ],
  },
  usage: { input_tokens: 812, output_tokens: 12 },
  request_id: "req-ocr-text",
};

const nativeStructuredResponse = {
  output: {
    choices: [
      {
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: [{ ocr_result: { kv_result: { 姓名: "示例", 证件号: "123456789" } } }],
        },
      },
    ],
  },
  request_id: "req-ocr-kv",
};

const truncatedResponse = {
  output: {
    choices: [
      {
        finish_reason: "length",
        message: { role: "assistant", content: [{ text: "<table><tr><td>half" }] },
      },
    ],
  },
  request_id: "req-ocr-truncated",
};

function imageContentItem(body: Record<string, unknown>): Record<string, unknown> {
  const input = body.input as { messages: Array<{ content: Array<Record<string, unknown>> }> };
  return input.messages[0]!.content[0]!;
}

/** Native envelope: choices live under output, unlike the chat envelope. */
interface NativeEnvelope {
  output?: {
    choices?: NativeChoice[];
  };
  usage?: Record<string, unknown>;
  request_id?: string;
  /** Must stay absent in OCR mode: this is not a chat completion. */
  choices?: unknown;
}

interface NativeChoice {
  message?: { content?: NativeContentPart[] };
}

interface NativeContentPart {
  text?: string;
  ocr_result?: { kv_result?: Record<string, unknown> };
}

function promptTextItems(body: Record<string, unknown>): Array<Record<string, unknown>> {
  const input = body.input as { messages: Array<{ content: Array<Record<string, unknown>> }> };
  return input.messages[0]!.content.filter((item) => item.text !== undefined);
}

describe("e2e: vision ocr task routing", () => {
  test("help 暴露三个新参数与七个内置任务", async () => {
    // runCommandHelp renders in-worker and returns the rendered page on stderr.
    const { stderr: help } = await runCommandHelp(VISION_ROUTES, ["vision", "describe", "--help"]);
    expect(help).toContain("--ocr-task");
    expect(help).toContain("--min-pixels");
    expect(help).toContain("--max-pixels");
    // choices replace the value hint in help output, so the union must be visible.
    expect(help).toContain("advanced_recognition");
    expect(help).toContain("key_information_extraction");
    expect(help).toContain("multi_lan");
    expect(help).toContain("native API");
  });

  test("未知任务由解析层拒绝（退出码 2）", async () => {
    const { stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      "https://example.com/a.png",
      "--ocr-task",
      "invoice_parser",
      "--api-key",
      "sk-e2e",
      "--dry-run",
    ]);
    expect(exitCode, stderr).toBe(2);
    expect(stderr).toContain("--ocr-task");
  });

  test("像素参数要求正整数且 min<=max", async () => {
    const invalid = [
      ["--min-pixels", "0"],
      ["--min-pixels", "-5"],
      ["--min-pixels", "1.5"],
      ["--min-pixels", "8388608", "--max-pixels", "3072"],
    ];
    for (const args of invalid) {
      const { stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        "https://example.com/a.png",
        ...args,
        "--api-key",
        "sk-e2e",
        "--dry-run",
      ]);
      expect(exitCode, `${args.join(" ")} → ${stderr}`).toBe(2);
    }
  });

  test("只有视频输入时不接受像素参数", async () => {
    const { stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--video",
      "https://example.com/clip.mp4",
      "--min-pixels",
      "3072",
      "--api-key",
      "sk-e2e",
      "--dry-run",
    ]);
    expect(exitCode, stderr).toBe(2);
    expect(stderr).toContain("--min-pixels");
  });

  test("内置任务拒绝视频输入而不是静默忽略任务", async () => {
    const viaVideo = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      "https://example.com/a.png",
      "--video",
      "https://example.com/clip.mp4",
      "--ocr-task",
      "text_recognition",
      "--api-key",
      "sk-e2e",
      "--dry-run",
    ]);
    expect(viaVideo.exitCode, viaVideo.stderr).toBe(2);
    expect(viaVideo.stderr).toContain("image");

    // An image argument holding a video file is reclassified, which would drop
    // the image item the task needs.
    const imageIsVideo = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      "https://example.com/clip.mp4",
      "--ocr-task",
      "text_recognition",
      "--api-key",
      "sk-e2e",
      "--dry-run",
    ]);
    expect(imageIsVideo.exitCode, imageIsVideo.stderr).toBe(2);
  });

  test("型号允许表：表外型号在任何请求之前拒绝", async () => {
    for (const model of ["qwen-vl-ocr-2024-10-28", "qwen3-vl-plus", "qwen-vl-ocr-latest"]) {
      const { stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        "https://example.com/a.png",
        "--ocr-task",
        "table_parsing",
        "--model",
        model,
        "--api-key",
        "sk-e2e",
        "--dry-run",
      ]);
      expect(exitCode, `${model} → ${stderr}`).toBe(2);
      expect(stderr, model).toContain("--ocr-task");
    }
  });

  test("OCR dry-run 产出原生 body 且不触网、不读文件、不上传", async () => {
    const server = await startMockServer(() => ({ status: 200, payload: {} }));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        "https://example.com/receipt.png",
        "--ocr-task",
        "key_information_extraction",
        "--min-pixels",
        "3136",
        "--max-pixels",
        "6422528",
        "--api-key",
        "sk-e2e",
        "--base-url",
        server.baseUrl,
        "--dry-run",
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      expect(server.requests).toHaveLength(0);
      const preview = parseStdoutJson<{
        endpoint?: string;
        request?: Record<string, unknown>;
      }>(stdout);
      expect(preview.endpoint).toBe(`${server.baseUrl}${NATIVE_OCR_PATH}`);
      expect(preview.request?.model).toBe("qwen-vl-ocr");
      expect(preview.request?.parameters).toEqual({
        ocr_options: { task: "key_information_extraction" },
      });
      expect(imageContentItem(preview.request!)).toEqual({
        image: "https://example.com/receipt.png",
        min_pixels: 3136,
        max_pixels: 6422528,
      });
      // Built-in tasks bring their own prompt; never inject the Describe default.
      expect(promptTextItems(preview.request!)).toEqual([]);
    } finally {
      await server.close();
    }
  });

  test("本地图片在 dry-run 里只留来源标记，Data URI 不外泄", async () => {
    const dir = makeE2eOutputDir("vision-ocr-dry-local");
    const imagePath = join(dir, "receipt.png");
    writeFileSync(imagePath, Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
    const { stdout, stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      imagePath,
      "--ocr-task",
      "text_recognition",
      "--api-key",
      "sk-e2e",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain("<local-file:");
    expect(stdout).not.toContain("base64,");
  });

  // Encoding-versus-uploading is the key difference between the OCR branch and
  // plain describe: a small local file must be inlined as a data URI and must
  // not consume an upload round trip.
  test("小本地图在线上 body 里变成 data URI 且不触发上传", async () => {
    const dir = makeE2eOutputDir("vision-ocr-small-local");
    const imagePath = join(dir, "receipt.png");
    writeFileSync(imagePath, Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
    const server = await startMockServer(() => ({ status: 200, payload: nativeTextResponse }));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        imagePath,
        "--ocr-task",
        "text_recognition",
        "--api-key",
        "sk-e2e",
        "--base-url",
        server.baseUrl,
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      // A single request proves the upload endpoint was never called.
      expect(server.requests).toHaveLength(1);
      const [request] = server.requests;
      expect(request!.path).toBe(NATIVE_OCR_PATH);
      expect(String(imageContentItem(request!.body).image)).toMatch(/^data:image\/png;base64,/);
      expect(stdout).toContain("req-ocr-text");
    } finally {
      await server.close();
    }
  });

  // The allowlist has three entries; the middle snapshot must pass too, not only
  // the default and the prompt-aware model.
  test("允许表内的快照型号正向通过", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      "https://example.com/page.png",
      "--ocr-task",
      "table_parsing",
      "--model",
      "qwen-vl-ocr-2025-11-20",
      "--api-key",
      "sk-e2e",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const preview = parseStdoutJson<{ request?: Record<string, unknown> }>(stdout);
    expect(preview.request?.model).toBe("qwen-vl-ocr-2025-11-20");
    expect(preview.request?.parameters).toEqual({ ocr_options: { task: "table_parsing" } });
  });

  test("不存在的图片路径报 USAGE，且不发送裸路径", async () => {
    const server = await startMockServer(() => ({ status: 200, payload: nativeTextResponse }));
    try {
      const { stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        join(makeE2eOutputDir("vision-ocr-missing"), "absent.png"),
        "--ocr-task",
        "text_recognition",
        "--api-key",
        "sk-e2e",
        "--base-url",
        server.baseUrl,
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(2);
      expect(server.requests).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  // existsSync alone would accept a directory named like an image; dry-run and
  // the real encode path must share the regular-file gate.
  test("目录伪装成图片时 dry-run 也报 USAGE", async () => {
    const dirAsImage = join(makeE2eOutputDir("vision-ocr-dir-as-image"), "invoice.png");
    mkdirSync(dirAsImage);
    const { stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      dirAsImage,
      "--ocr-task",
      "text_recognition",
      "--api-key",
      "sk-e2e",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(2);
    expect(stderr).toMatch(/Not a file|不是普通文件/);
  });

  test("固定 prompt 型号剥离 --prompt，qwen3.5-ocr 保留组合", async () => {
    const stripped = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      "https://example.com/a.png",
      "--ocr-task",
      "table_parsing",
      "--prompt",
      "把表格转成 HTML",
      "--api-key",
      "sk-e2e",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(stripped.exitCode, stripped.stderr).toBe(0);
    const strippedBody = parseStdoutJson<{ request?: Record<string, unknown> }>(stripped.stdout);
    expect(promptTextItems(strippedBody.request!)).toEqual([]);
    expect(stripped.stderr).toContain("OCR_TASK_PROMPT_IGNORED");

    const combined = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      "https://example.com/a.png",
      "--ocr-task",
      "table_parsing",
      "--model",
      "qwen3.5-ocr",
      "--prompt",
      "把表格转成 HTML",
      "--api-key",
      "sk-e2e",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(combined.exitCode, combined.stderr).toBe(0);
    const combinedBody = parseStdoutJson<{ request?: Record<string, unknown> }>(combined.stdout);
    expect(combinedBody.request?.model).toBe("qwen3.5-ocr");
    expect(promptTextItems(combinedBody.request!)).toEqual([{ text: "把表格转成 HTML" }]);
    expect(combined.stderr).not.toContain("OCR_TASK_PROMPT_IGNORED");
  });

  // An empty --prompt means "unset" (a shell variable that expanded to ""), so it
  // must not add an empty text item nor claim a prompt was dropped.
  test("空 --prompt 等同未传", async () => {
    const combined = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      "https://example.com/a.png",
      "--ocr-task",
      "table_parsing",
      "--model",
      "qwen3.5-ocr",
      "--prompt",
      "",
      "--api-key",
      "sk-e2e",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(combined.exitCode, combined.stderr).toBe(0);
    const body = parseStdoutJson<{ request?: Record<string, unknown> }>(combined.stdout);
    expect(promptTextItems(body.request!)).toEqual([]);

    const fixed = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      "https://example.com/a.png",
      "--ocr-task",
      "text_recognition",
      "--prompt",
      "",
      "--api-key",
      "sk-e2e",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(fixed.exitCode, fixed.stderr).toBe(0);
    expect(fixed.stderr).not.toContain("OCR_TASK_PROMPT_IGNORED");
  });

  // Reachable in-process (and by any programmatic caller) even though the OS
  // argument limit blocks such a long argv; the payload must not be echoed back.
  test("超过编码上限的内联 data URI 本地拒绝且不回显载荷", async () => {
    const oversized = `data:image/png;base64,${"A".repeat(11 * 1024 * 1024)}`;
    const { stdout, stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      oversized,
      "--ocr-task",
      "text_recognition",
      "--api-key",
      "sk-e2e",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(2);
    expect(stderr).toContain("data URI");
    expect(stdout).not.toContain("AAAA");
    expect(stderr).not.toContain("AAAA");
  });

  test("Token Plan 连接下 OCR 模式即使命令 dry-run 也拒绝", async () => {
    const ocr = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      "https://example.com/a.png",
      "--ocr-task",
      "text_recognition",
      "--api-key",
      "sk-sp-e2e-placeholder",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(ocr.exitCode, ocr.stderr).toBe(2);
    // A preview of an impossible request would advertise the capability.
    expect(ocr.stdout).toBe("");
    expect(ocr.stderr).toContain("Token Plan");

    const plain = await runCommandInProcess(VISION_ROUTES, [
      "vision",
      "describe",
      "--image",
      "https://example.com/a.png",
      "--api-key",
      "sk-sp-e2e-placeholder",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(plain.exitCode, plain.stderr).toBe(0);
  });

  test("OCR 模式命中原生端点、同步、无 Async 头", async () => {
    const server = await startMockServer(() => ({ status: 200, payload: nativeTextResponse }));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        "https://example.com/receipt.png",
        "--ocr-task",
        "text_recognition",
        "--api-key",
        "sk-e2e",
        "--base-url",
        server.baseUrl,
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      expect(server.requests).toHaveLength(1);
      const [request] = server.requests;
      expect(request!.path).toBe(NATIVE_OCR_PATH);
      expect(request!.method).toBe("POST");
      expect(request!.headers["x-dashscope-async"]).toBeUndefined();
      expect(request!.body.parameters).toEqual({ ocr_options: { task: "text_recognition" } });
      // The service envelope is returned verbatim: callers must branch on mode.
      const data = parseStdoutJson<NativeEnvelope>(stdout);
      expect(data.request_id).toBe("req-ocr-text");
      expect(data.output?.choices?.[0]?.message?.content?.[0]?.text).toContain("金额 100.00");
      expect(data.choices).toBeUndefined();
    } finally {
      await server.close();
    }
  });

  test("text 模式渲染 ocr_result 且不出现 [object Object]", async () => {
    const server = await startMockServer(() => ({
      status: 200,
      payload: nativeStructuredResponse,
    }));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        "https://example.com/card.png",
        "--ocr-task",
        "key_information_extraction",
        "--api-key",
        "sk-e2e",
        "--base-url",
        server.baseUrl,
        "--output",
        "text",
      ]);
      expect(exitCode, stderr).toBe(0);
      expect(stdout).not.toContain("[object Object]");
      expect(stdout).toContain("kv_result");
      expect(stdout).toContain("证件号");
    } finally {
      await server.close();
    }
  });

  test("输出被型号上限截断时告警", async () => {
    const server = await startMockServer(() => ({ status: 200, payload: truncatedResponse }));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        "https://example.com/long-table.png",
        "--ocr-task",
        "table_parsing",
        "--api-key",
        "sk-e2e",
        "--base-url",
        server.baseUrl,
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      expect(stderr).toContain("OCR_OUTPUT_TRUNCATED");
      const data = parseStdoutJson<{ request_id?: string }>(stdout);
      expect(data.request_id).toBe("req-ocr-truncated");
    } finally {
      await server.close();
    }
  });

  test("服务端错误原文透传，不被本地翻译", async () => {
    const server = await startMockServer(() => ({
      status: 400,
      payload: { code: "InvalidParameter", message: "min_pixels is out of range", request_id: "r" },
    }));
    try {
      const { stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        "https://example.com/a.png",
        "--ocr-task",
        "text_recognition",
        "--min-pixels",
        "3072",
        "--api-key",
        "sk-e2e",
        "--base-url",
        server.baseUrl,
        "--output",
        "json",
      ]);
      expect(exitCode).toBe(1);
      expect(stderr).toContain("min_pixels is out of range");
    } finally {
      await server.close();
    }
  });

  test("大图改走临时上传，不把超限 Data URI 内联", async () => {
    const dir = makeE2eOutputDir("vision-ocr-large");
    const imagePath = join(dir, "scan.png");
    // Just over the encoded 10MB data-URI budget once Base64 inflates it.
    writeFileSync(imagePath, Buffer.alloc(8 * 1024 * 1024 + 1024, 7));
    const server = await startMockServer((request) =>
      request.path.startsWith("/api/v1/uploads")
        ? { status: 500, payload: { code: "MockUploadClosed", message: "upload closed in test" } }
        : { status: 200, payload: nativeTextResponse },
    );
    try {
      const { stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        imagePath,
        "--ocr-task",
        "document_parsing",
        "--api-key",
        "sk-e2e",
        "--base-url",
        server.baseUrl,
        "--output",
        "json",
      ]);
      expect(exitCode).not.toBe(0);
      // Chose the upload route instead of inlining a payload over the ceiling.
      expect(server.requests.some((request) => request.path.startsWith("/api/v1/uploads"))).toBe(
        true,
      );
      expect(server.requests.some((request) => request.path === NATIVE_OCR_PATH)).toBe(false);
      expect(stderr).toContain("upload");
    } finally {
      await server.close();
    }
  });

  test("只给像素参数时仍走 Chat 兼容路径且像素挂在图片项上", async () => {
    const server = await startMockServer(() => ({
      status: 200,
      payload: {
        id: "chat-1",
        object: "chat.completion",
        created: 1,
        model: "qwen3-vl-plus",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "一张图" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      },
    }));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        "https://example.com/photo.png",
        "--min-pixels",
        "65536",
        "--max-pixels",
        "2621440",
        "--api-key",
        "sk-e2e",
        "--base-url",
        server.baseUrl,
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      expect(server.requests).toHaveLength(1);
      const [request] = server.requests;
      expect(request!.path).toBe(CHAT_PATH);
      const messages = request!.body.messages as Array<{ content: Array<Record<string, unknown>> }>;
      const imageItem = messages[0]!.content.find((item) => item.type === "image_url")!;
      // Siblings of type/image_url, never nested inside image_url.
      expect(imageItem.min_pixels).toBe(65536);
      expect(imageItem.max_pixels).toBe(2621440);
      expect(imageItem.image_url).toEqual({ url: "https://example.com/photo.png" });
      expect(request!.body.model).toBe("qwen3-vl-plus");
      // Legacy chat envelope keeps top-level choices for scripts.
      expect(parseStdoutJson<{ choices?: unknown }>(stdout).choices).toBeDefined();
    } finally {
      await server.close();
    }
  });
});

describe.skipIf(!isBailianE2EMediaEnabled() || !isDashScopeE2EReady())(
  "e2e: vision ocr（DashScope 媒体）",
  () => {
    test("原生结构化 OCR 真实调用成功", async () => {
      // Sample document image used by the official Qwen-OCR API reference.
      const docImage =
        "https://help-static-aliyun-doc.aliyuncs.com/file-manage-files/zh-CN/20241108/ctdzex/biaozhun.jpg";
      const { stdout, stderr, exitCode } = await runCommandE2e(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        docImage,
        "--ocr-task",
        "text_recognition",
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<NativeEnvelope>(stdout);
      expect(data.request_id).toBeTruthy();
      const text = data.output?.choices?.[0]?.message?.content?.[0]?.text ?? "";
      // Recognized content must exist, but exact wording is not a hard contract.
      expect(text.trim().length).toBeGreaterThan(0);
    });

    test("信息抽取任务返回 ocr_result 结构", async () => {
      const docImage =
        "https://help-static-aliyun-doc.aliyuncs.com/file-manage-files/zh-CN/20241108/ctdzex/biaozhun.jpg";
      const { stdout, stderr, exitCode } = await runCommandE2e(VISION_ROUTES, [
        "vision",
        "describe",
        "--image",
        docImage,
        "--ocr-task",
        "key_information_extraction",
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<NativeEnvelope>(stdout);
      const result = data.output?.choices?.[0]?.message?.content?.[0]?.ocr_result;
      expect(result).toBeDefined();
      expect(typeof result?.kv_result).toBe("object");
    });
  },
);
