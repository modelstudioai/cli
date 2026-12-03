import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { runCommandE2e, runCommandInProcess } from "../e2e/helpers.ts";

/**
 * Output contract for the two response shapes `bl vision describe` can now
 * return: the OpenAI-compatible chat envelope (top-level `choices`) and the
 * native OCR envelope (`output.choices`). Scripts switch on the presence of
 * `--ocr-task`, so both shapes are pinned here instead of only in E2E.
 */
const routes = { "vision describe": "visionDescribe" };
const NATIVE_OCR_PATH = "/api/v1/services/aigc/multimodal-generation/generation";
const CHAT_PATH = "/compatible-mode/v1/chat/completions";

const chatEnvelope = {
  id: "chat-fixture",
  object: "chat.completion",
  model: "qwen3-vl-plus",
  choices: [
    { index: 0, message: { role: "assistant", content: "一张图片" }, finish_reason: "stop" },
  ],
  usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
};

const textEnvelope = {
  output: {
    choices: [
      { finish_reason: "stop", message: { role: "assistant", content: [{ text: "发票抬头" }] } },
    ],
  },
  usage: { input_tokens: 10, output_tokens: 2 },
  request_id: "ocr-text-request",
};

const structuredEnvelope = {
  output: {
    choices: [
      {
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: [{ ocr_result: { kv_result: { 金额: "100.00" } } }],
        },
      },
    ],
  },
  request_id: "ocr-kv-request",
};

const truncatedEnvelope = {
  output: {
    choices: [
      {
        finish_reason: "length",
        message: { role: "assistant", content: [{ text: "<table><tr><td>half" }] },
      },
    ],
  },
  request_id: "ocr-length-request",
};

interface CapturedRequest {
  path: string;
  method: string;
  body: Record<string, unknown>;
}

let server: Server;
let origin = "";
let directory = "";
let requests: CapturedRequest[] = [];
let responseBody: unknown = textEnvelope;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "vision-ocr-output-"));
  requests = [];
  server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      requests.push({
        path: incoming.url ?? "",
        method: incoming.method ?? "GET",
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
      });
      outgoing.writeHead(200, { "Content-Type": "application/json" });
      outgoing.end(JSON.stringify(responseBody));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected loopback address");
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  rmSync(directory, { recursive: true, force: true });
});

function invoke(
  flags: string[],
  display: { format: "text" | "json"; quiet?: boolean },
  subprocess = false,
) {
  const args = ["vision", "describe", ...flags, "--output", display.format];
  if (display.quiet) args.push("--quiet");
  // One subprocess case keeps the process-boundary stdout/stderr channel pinned
  // without paying CLI startup for every display combination.
  const run = subprocess ? runCommandE2e : runCommandInProcess;
  return run(
    routes,
    args,
    {
      HOME: directory,
      BAILIAN_CONFIG_DIR: directory,
      DASHSCOPE_API_KEY: "sk-vision-ocr-placeholder",
      DASHSCOPE_BASE_URL: origin,
      DASHSCOPE_QUIET: "0",
      DASHSCOPE_VERBOSE: "0",
      BAILIAN_INSTALL_METHOD: "brew",
      NODE_OPTIONS: "",
      NODE_USE_ENV_PROXY: "0",
      HTTP_PROXY: "",
      http_proxy: "",
      HTTPS_PROXY: "",
      https_proxy: "",
      ALL_PROXY: "",
      all_proxy: "",
      NO_PROXY: "",
      no_proxy: "",
    },
    {},
  );
}

const image = "https://example.com/invoice.png";

test("OCR mode returns the native envelope and posts one synchronous native request", async () => {
  responseBody = textEnvelope;
  const result = await invoke(["--image", image, "--ocr-task", "text_recognition"], {
    format: "json",
    quiet: true,
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const data = JSON.parse(result.stdout) as Record<string, unknown>;
  // Contract: native mode nests choices under output and never emits the chat
  // envelope's top-level choices, so parsers must branch on --ocr-task.
  expect(data).toEqual(textEnvelope);
  expect(data.choices).toBeUndefined();
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request!.path).toBe(NATIVE_OCR_PATH);
  expect(request!.method).toBe("POST");
  expect(request!.body).toEqual({
    model: "qwen-vl-ocr",
    input: {
      messages: [
        {
          role: "user",
          content: [{ image }],
        },
      ],
    },
    parameters: { ocr_options: { task: "text_recognition" } },
  });
});

test("OCR mode subprocess preserves the JSON result and diagnostics channel", async () => {
  responseBody = truncatedEnvelope;
  // Real subprocess: this is the case that pins the process-boundary split of
  // result on stdout versus JSON diagnostics on stderr.
  const result = await invoke(
    ["--image", image, "--ocr-task", "table_parsing"],
    { format: "json" },
    true,
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(truncatedEnvelope);
  // Warnings stay on stderr as one JSON object per line, never in the result.
  const diagnostics = result.stderr.trim().split("\n").filter(Boolean);
  expect(diagnostics.length).toBeGreaterThan(0);
  for (const line of diagnostics) expect(() => JSON.parse(line)).not.toThrow();
  const warning = JSON.parse(diagnostics[0]!) as {
    warning?: { code?: string; message?: string };
  };
  expect(warning.warning?.code).toBe("OCR_OUTPUT_TRUNCATED");
  // The result itself looks complete, so the message must name the remedy.
  expect(warning.warning?.message).toContain("truncated");
});

test("text mode merges content text", async () => {
  responseBody = textEnvelope;
  const result = await invoke(["--image", image, "--ocr-task", "text_recognition"], {
    format: "text",
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe("发票抬头\n");
});

test("text mode renders structured ocr_result readably instead of [object Object]", async () => {
  responseBody = structuredEnvelope;
  const result = await invoke(["--image", image, "--ocr-task", "key_information_extraction"], {
    format: "text",
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).not.toContain("[object Object]");
  expect(result.stdout).toContain("kv_result");
  expect(result.stdout).toContain("100.00");
});

test("without --ocr-task the chat envelope and body shape are unchanged", async () => {
  responseBody = chatEnvelope;
  const result = await invoke(["--image", image, "--min-pixels", "65536"], {
    format: "json",
    quiet: true,
  });
  expect(result.exitCode, result.stderr).toBe(0);
  const data = JSON.parse(result.stdout) as { choices?: unknown; output?: unknown };
  expect(data.choices).toBeDefined();
  expect(data.output).toBeUndefined();
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request!.path).toBe(CHAT_PATH);
  const messages = request!.body.messages as Array<{ content: Array<Record<string, unknown>> }>;
  const imageItem = messages[0]!.content.find((item) => item.type === "image_url")!;
  expect(imageItem).toEqual({
    type: "image_url",
    image_url: { url: image },
    min_pixels: 65536,
  });
});
