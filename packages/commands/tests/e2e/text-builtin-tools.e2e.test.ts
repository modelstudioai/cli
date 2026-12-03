import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import {
  isDashScopeE2EReady,
  parseStdoutJson,
  runCommandHelp,
  runCommandE2e,
  runCommandInProcess,
} from "./helpers.ts";
import { TEXT_CHAT_ROUTES } from "./topic-routes.ts";

let isolatedDirectory: string;

beforeEach(() => {
  isolatedDirectory = mkdtempSync(join(tmpdir(), "bl-text-builtin-e2e-"));
  writeFileSync(join(isolatedDirectory, "config.json"), "{}");
});

afterEach(() => {
  rmSync(isolatedDirectory, { recursive: true, force: true });
});

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index++) {
    crc ^= buffer[index]!;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, crcBuffer]);
}

function makePng(width: number, height: number): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let rowIndex = 0; rowIndex < height; rowIndex++) {
    const rowOffset = rowIndex * stride;
    raw[rowOffset] = 0;
    for (let columnIndex = 0; columnIndex < width; columnIndex++) {
      const pixelOffset = rowOffset + 1 + columnIndex * 3;
      raw[pixelOffset] = 30;
      raw[pixelOffset + 1] = 144;
      raw[pixelOffset + 2] = 255;
    }
  }
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("e2e: text chat builtin tools", () => {
  test("help lists builtin-tool choices and image flag", async () => {
    const { stderr, exitCode } = await runCommandHelp(TEXT_CHAT_ROUTES, ["text", "chat", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--builtin-tool/);
    expect(stderr).toMatch(/web_extractor/);
    expect(stderr).toMatch(/image_search/);
    expect(stderr).toMatch(/--image/);
    expect(stderr).toMatch(/--no-stream/);
    expect(stderr).toMatch(/does not auto-add|不会自动补齐/);
    expect(stderr).toMatch(/does not require streaming|不要求流式/);
    expect(stderr).toMatch(/--no-stream --output json/);
    expect(stderr).not.toMatch(/prefer --stream|建议 --stream/);
  });

  test("dry-run without new flags keeps qwen3.8-max enable_search default", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--model",
        "qwen3.8-max",
        "--message",
        "hello",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ request?: Record<string, unknown> }>(stdout);
    expect(data.request).toMatchObject({
      model: "qwen3.8-max",
      enable_search: true,
    });
    expect(data.request).not.toHaveProperty("enable_code_interpreter");
    expect(data.request).not.toHaveProperty("tools");
  });

  test("responses dry-run merges web_extractor with auto web_search", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--builtin-tool",
        "web_extractor",
        "--message",
        "summarize",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { tools?: Array<{ type?: string }>; enable_thinking?: boolean };
    }>(stdout);
    expect(data.request?.tools).toEqual([{ type: "web_search" }, { type: "web_extractor" }]);
    expect(data.request?.enable_thinking).toBe(true);
  });

  test("responses rejects bare --tool web_extractor without web_search", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--tool",
        '{"type":"web_extractor"}',
        "--message",
        "summarize",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/web_search|自动补|auto-add/i);
  });

  test("chat dry-run maps code_interpreter and forces stream", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--builtin-tool",
        "code_interpreter",
        "--model",
        "qwen3.5-plus",
        "--message",
        "2+2",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: {
        enable_code_interpreter?: boolean;
        enable_thinking?: boolean;
        stream?: boolean;
      };
    }>(stdout);
    expect(data.request?.enable_code_interpreter).toBe(true);
    expect(data.request?.enable_thinking).toBe(true);
    expect(data.request?.stream).toBe(true);
  });

  test("chat dry-run keeps thinking_budget with builtin code_interpreter", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--builtin-tool",
        "code_interpreter",
        "--thinking-budget",
        "128",
        "--model",
        "qwen3.5-plus",
        "--message",
        "2+2",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: {
        enable_thinking?: boolean;
        thinking_budget?: number;
      };
    }>(stdout);
    expect(data.request?.enable_thinking).toBe(true);
    expect(data.request?.thinking_budget).toBe(128);
  });

  test("rejects --stream with --no-stream", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--no-stream",
        "--stream",
        "--message",
        "hi",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--stream|--no-stream/);
  });

  test("responses dry-run --no-stream sets stream false", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--no-stream",
        "--message",
        "hi",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ request?: { stream?: boolean } }>(stdout);
    expect(data.request?.stream).toBe(false);
  });

  test("responses dry-run preserves function_call items from messages-file", async () => {
    const messagesPath = join(isolatedDirectory, "with-tool-calls.json");
    writeFileSync(
      messagesPath,
      JSON.stringify([
        {
          type: "function_call",
          call_id: "call_1",
          name: "lookup",
          arguments: "{}",
        },
        {
          type: "function_call_output",
          call_id: "call_1",
          output: "ok",
        },
        { role: "user", content: "continue" },
      ]),
    );
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--messages-file",
        messagesPath,
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ request?: { input?: unknown[] } }>(stdout);
    expect(data.request?.input).toEqual([
      {
        type: "function_call",
        call_id: "call_1",
        name: "lookup",
        arguments: "{}",
      },
      {
        type: "function_call_output",
        call_id: "call_1",
        output: "ok",
      },
      { role: "user", content: "continue" },
    ]);
  });

  test("responses dry-run --image keeps prompt_cache_breakpoint on last user", async () => {
    const messagesPath = join(isolatedDirectory, "with-breakpoint.json");
    writeFileSync(
      messagesPath,
      JSON.stringify([
        {
          role: "user",
          content: "attach",
          prompt_cache_breakpoint: true,
        },
      ]),
    );
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--messages-file",
        messagesPath,
        "--image",
        "https://example.com/b.png",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { input?: Array<Record<string, unknown>> };
    }>(stdout);
    expect(data.request?.input?.[0]).toMatchObject({
      role: "user",
      prompt_cache_breakpoint: true,
      content: [
        { type: "input_text", text: "attach" },
        { type: "input_image", image_url: "https://example.com/b.png" },
      ],
    });
  });

  test("responses dry-run --image keeps prompt_cache_breakpoint on input_text content items", async () => {
    const messagesPath = join(isolatedDirectory, "with-content-breakpoint.json");
    writeFileSync(
      messagesPath,
      JSON.stringify([
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: "attach",
              prompt_cache_breakpoint: true,
            },
          ],
        },
      ]),
    );
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--messages-file",
        messagesPath,
        "--image",
        "https://example.com/b.png",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { input?: Array<{ content?: unknown }> };
    }>(stdout);
    expect(data.request?.input?.[0]?.content).toEqual([
      { type: "input_text", text: "attach", prompt_cache_breakpoint: true },
      { type: "input_image", image_url: "https://example.com/b.png" },
    ]);
  });

  test("chat rejects code_interpreter with --no-stream", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--builtin-tool",
        "code_interpreter",
        "--no-stream",
        "--message",
        "x",
        "--dry-run",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/no-stream|streaming|流式/i);
  });

  test("chat rejects responses-only builtin tools", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      ["text", "chat", "--builtin-tool", "web_extractor", "--message", "x", "--dry-run"],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/responses/i);
  });

  test("image_search without image exits with usage", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--api",
        "responses",
        "--builtin-tool",
        "image_search",
        "--message",
        "find similar",
        "--dry-run",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/image_search|--image/i);
  });

  test("responses dry-run attaches image url to last user message", async () => {
    const imageUrl =
      "https://img.alicdn.com/imgextra/i4/O1CN01YbrnSS1qtmsAkw0Ud_!!6000000005554-2-tps-788-450.png";
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--builtin-tool",
        "image_search",
        "--image",
        imageUrl,
        "--message",
        "find similar",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: {
        tools?: Array<{ type?: string }>;
        input?: Array<{ role?: string; content?: unknown }>;
      };
    }>(stdout);
    expect(data.request?.tools).toEqual([{ type: "image_search" }]);
    const userMessage = data.request?.input?.find((item) => item.role === "user");
    expect(userMessage?.content).toEqual([
      { type: "input_text", text: "find similar" },
      { type: "input_image", image_url: imageUrl },
    ]);
  });

  test("responses dry-run redacts local data-uri images", async () => {
    const pngPath = join(isolatedDirectory, "probe.png");
    writeFileSync(pngPath, makePng(32, 32));
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--image",
        pngPath,
        "--message",
        "describe",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    expect(stdout).not.toMatch(/base64,[A-Za-z0-9+/=]{20,}/);
    const data = parseStdoutJson<{
      request?: { input?: Array<{ content?: Array<{ type?: string; image_url?: string }> }> };
    }>(stdout);
    const imagePart = data.request?.input
      ?.flatMap((message) => (Array.isArray(message.content) ? message.content : []))
      .find((part) => part.type === "input_image");
    expect(imagePart?.image_url).toMatch(/^data:image\/png;base64,<omitted>$/);
  });

  test("responses dry-run keeps pending-upload placeholder for >5MB local images", async () => {
    const largePath = join(isolatedDirectory, "large.png");
    writeFileSync(largePath, Buffer.alloc(5 * 1024 * 1024 + 1, 1));
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--image",
        largePath,
        "--message",
        "describe",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { input?: Array<{ content?: Array<{ type?: string; image_url?: string }> }> };
    }>(stdout);
    const imagePart = data.request?.input
      ?.flatMap((message) => (Array.isArray(message.content) ? message.content : []))
      .find((part) => part.type === "input_image");
    expect(imagePart?.image_url).toBe("<local-file:large.png;pending-upload>");
  });

  test("rejects --image with messages-file that already has image_url", async () => {
    const messagesPath = join(isolatedDirectory, "with-image.json");
    writeFileSync(
      messagesPath,
      JSON.stringify([
        {
          role: "user",
          content: [
            { type: "text", text: "look" },
            { type: "image_url", image_url: { url: "https://example.com/a.png" } },
          ],
        },
      ]),
    );
    const { stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--api",
        "responses",
        "--messages-file",
        messagesPath,
        "--image",
        "https://example.com/b.png",
        "--dry-run",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/image content|图片内容|image_url|input_image/i);
  });

  test("allows --image when only an earlier messages-file turn has image_url", async () => {
    const messagesPath = join(isolatedDirectory, "earlier-image.json");
    writeFileSync(
      messagesPath,
      JSON.stringify([
        {
          role: "user",
          content: [
            { type: "text", text: "earlier" },
            { type: "image_url", image_url: { url: "https://example.com/a.png" } },
          ],
        },
        { role: "assistant", content: "ok" },
        {
          role: "user",
          content: [
            { type: "text", text: "attach another" },
            { type: "input_audio", input_audio: { data: "AAA", format: "wav" } },
          ],
        },
      ]),
    );
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--messages-file",
        messagesPath,
        "--image",
        "https://example.com/b.png",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { input?: Array<{ role?: string; content?: unknown }> };
    }>(stdout);
    const lastUser = [...(data.request?.input ?? [])]
      .reverse()
      .find((item) => item.role === "user");
    expect(lastUser?.content).toEqual([
      { type: "input_text", text: "attach another" },
      { type: "input_audio", input_audio: { data: "AAA", format: "wav" } },
      { type: "input_image", image_url: "https://example.com/b.png" },
    ]);
  });

  test("responses dry-run keeps multiple custom function tools", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--tool",
        '{"type":"function","name":"lookup"}',
        "--tool",
        '{"type":"function","name":"get_weather"}',
        "--message",
        "hi",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ request?: { tools?: Array<{ type?: string; name?: string }> } }>(
      stdout,
    );
    expect(data.request?.tools).toEqual([
      { type: "function", name: "lookup" },
      { type: "function", name: "get_weather" },
    ]);
  });

  test("chat rejects --image", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      TEXT_CHAT_ROUTES,
      ["text", "chat", "--image", "https://example.com/a.png", "--message", "x", "--dry-run"],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/responses|vision describe/i);
  });

  test("representative subprocess dry-run for builtin-tool", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--dry-run",
        "--api",
        "responses",
        "--builtin-tool",
        "web_search",
        "--message",
        "news",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
        DASHSCOPE_API_KEY: "sk-test",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ request?: { tools?: Array<{ type?: string }> } }>(stdout);
    expect(data.request?.tools).toEqual([{ type: "web_search" }]);
  });
});

describe.skipIf(!isDashScopeE2EReady())("e2e: text chat builtin tools (live)", () => {
  test("responses web_extractor returns text", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--api",
        "responses",
        "--builtin-tool",
        "web_extractor",
        "--model",
        "qwen3.8-max",
        "--message",
        "访问 https://www.aliyun.com ，用一句话总结首页主题",
        "--max-tokens",
        "128",
        "--output",
        "json",
        "--timeout",
        "180",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ output?: unknown[]; output_text?: string }>(stdout);
    expect(Array.isArray(data.output) || typeof data.output_text === "string").toBe(true);
  }, 240_000);

  test("chat code_interpreter streams a numeric answer", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--builtin-tool",
        "code_interpreter",
        "--model",
        "qwen3.5-plus",
        "--message",
        "计算 12 的 3 次方，只输出数字",
        "--max-tokens",
        "64",
        "--output",
        "json",
        "--timeout",
        "120",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ content?: string }>(stdout);
    expect(String(data.content ?? stdout)).toMatch(/1728/);
  }, 180_000);

  test("responses image_search with public url", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(
      TEXT_CHAT_ROUTES,
      [
        "text",
        "chat",
        "--api",
        "responses",
        "--builtin-tool",
        "image_search",
        "--image",
        "https://img.alicdn.com/imgextra/i4/O1CN01YbrnSS1qtmsAkw0Ud_!!6000000005554-2-tps-788-450.png",
        "--model",
        "qwen3.8-max",
        "--message",
        "找与这张图相似风格的风景图，一句话即可",
        "--max-tokens",
        "512",
        "--no-stream",
        "--output",
        "json",
        "--timeout",
        "180",
      ],
      {
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        HOME: isolatedDirectory,
        USERPROFILE: isolatedDirectory,
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      status?: string;
      output?: Array<{ type?: string }>;
    }>(stdout);
    const types = (data.output ?? []).map((item) => item.type);
    expect(data.status).toBe("completed");
    expect(types).toContain("image_search_call");
  }, 240_000);
});
