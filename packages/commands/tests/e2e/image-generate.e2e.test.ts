import { describe, expect, test } from "vite-plus/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  e2eLabelFromMetaUrl,
  isBailianE2EMediaEnabled,
  isDashScopeE2EReady,
  makeE2eOutputDir,
  parseStdoutJson,
  runCommandHelp,
  runCommandInProcess,
  runCommandE2e,
} from "./helpers.ts";
import { IMAGE_ROUTES } from "./topic-routes.ts";

/**
 * Image generate：先做 help / 分组等常规检测（不依赖密钥、不调生成接口）。
 * 需 DashScope + 媒体 E2E 的缺参、dry-run 与真实生成放在 skip 块内；
 * 真实生成用例保持原逻辑与顺序，放在块内最后。
 */

describe("e2e: image generate", () => {
  test("image generate --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(IMAGE_ROUTES, [
      "image",
      "generate",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/generate|--prompt|--model/i);
    expect(stderr).toContain("--force-rgba");
    expect(stderr).toContain("--no-download");
  });

  test("qwen-image-3.5 --async dry-run 走异步图片生成接口", async () => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      "image",
      "generate",
      "--prompt",
      "一只猫",
      "--async",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson(result.stdout)).toMatchObject({
      mode: "async",
      path: "/api/v1/services/aigc/image-generation/generation",
      request: { model: "qwen-image-3.5" },
    });
  });

  test("qwen-image-3.0 拒绝 --async", async () => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      "image",
      "generate",
      "--model",
      "qwen-image-3.0",
      "--prompt",
      "一只猫",
      "--async",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/--async/);
  });

  test("3.5 透明背景、改写模式、思考开关和 Base64 输出", async () => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      "image",
      "generate",
      "--prompt",
      "logo",
      "--force-rgba",
      "--prompt-extend-mode",
      "direct",
      "--enable-thinking",
      "false",
      "--response-format",
      "b64_json",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson(result.stdout)).toMatchObject({
      mode: "sync",
      request: {
        parameters: {
          force_rgba: true,
          prompt_extend_mode: "direct",
          enable_thinking: false,
          response_format: "b64_json",
        },
      },
    });
  });

  test.each([
    ["--size", "4096*4096"],
    ["--size", "3:7"],
    ["--seed", "2147483648"],
    ["--seed", "0.5"],
    ["--response-format", "b64_json", "--async"],
    ["--response-format", "b64_json", "--n", "2"],
    ["--prompt-extend-mode", "agent", "--prompt-extend", "false"],
    ["--enable-thinking", "false", "--prompt-extend", "false"],
    ["--prompt-extend-mode", "unknown"],
    ["--force-rgba", "true", "--model", "auto"],
  ])("3.5 参数校验 %s %s", async (...args) => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      "image",
      "generate",
      "--prompt",
      "cat",
      "--dry-run",
      "--output",
      "json",
      ...args,
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stderr).toContain(args[0]);
  });

  test("qwen-image-3.5 文生图默认使用 2K 方图和提示词改写", async () => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      "image",
      "generate",
      "--prompt",
      "一只猫",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson(result.stdout)).toMatchObject({
      mode: "sync",
      path: "/api/v1/services/aigc/multimodal-generation/generation",
      request: {
        model: "qwen-image-3.5",
        input: { messages: [{ role: "user", content: [{ text: "一只猫" }] }] },
        parameters: { size: "2048*2048", prompt_extend: true, n: 1 },
      },
    });
  });

  test("3.5 拒绝负向提示词，显式 3.0 仍可使用", async () => {
    const args = [
      "image",
      "generate",
      "--prompt",
      "cat",
      "--negative-prompt",
      "text",
      "--dry-run",
      "--output",
      "json",
    ];
    const rejected = await runCommandInProcess(IMAGE_ROUTES, args);
    expect(rejected.exitCode).toBe(2);
    expect(rejected.stderr).toContain("--model qwen-image-3.0");
    const legacy = await runCommandInProcess(IMAGE_ROUTES, [...args, "--model", "qwen-image-3.0"]);
    expect(legacy.exitCode, legacy.stderr).toBe(0);
    expect(parseStdoutJson(legacy.stdout)).toMatchObject({
      mode: "sync",
      request: { model: "qwen-image-3.0", parameters: { negative_prompt: "text" } },
    });
  });

  test("已有 Token Plan Profile 继续使用配置的 wan2.7-image", async () => {
    const configDir = makeE2eOutputDir("image-generate-token-plan-default");
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({
        "token-plan": {
          api_key: "sk-sp-e2e-placeholder",
          base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com",
          default_image_model: "wan2.7-image",
        },
      }),
    );

    const { stdout, stderr, exitCode } = await runCommandE2e(
      IMAGE_ROUTES,
      [
        "image",
        "generate",
        "--config",
        "token-plan",
        "--prompt",
        "一只猫",
        "--dry-run",
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: "",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ mode?: string; request?: { model?: string } }>(stdout);
    expect(data.mode).toBe("sync");
    expect(data.request?.model).toBe("wan2.7-image");
  });

  test("z-image-turbo dry-run 走 sync multimodal", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
      "image",
      "generate",
      "--model",
      "z-image-turbo",
      "--prompt",
      "一只猫",
      "--size",
      "1024*1024",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ mode?: string; request?: { model?: string } }>(stdout);
    expect(data.mode).toBe("sync");
    expect(data.request?.model).toBe("z-image-turbo");
  });

  test("qwen-image-plus dry-run 走 sync multimodal", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
      "image",
      "generate",
      "--model",
      "qwen-image-plus",
      "--prompt",
      "一只猫",
      "--size",
      "1328*1328",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      mode?: string;
      path?: string;
      request?: { model?: string };
    }>(stdout);
    expect(data.mode).toBe("sync");
    expect(data.path).toBe("/api/v1/services/aigc/multimodal-generation/generation");
    expect(data.request?.model).toBe("qwen-image-plus");
  });

  test("qwen-image-plus 默认 1:1 映射为 1328*1328", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
      "image",
      "generate",
      "--model",
      "qwen-image-plus",
      "--prompt",
      "一只猫",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { parameters?: { size?: string; prompt_extend?: boolean } };
    }>(stdout);
    expect(data.request?.parameters?.size).toBe("1328*1328");
  });

  test("z-image-turbo 默认 prompt_extend 为 false", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
      "image",
      "generate",
      "--model",
      "z-image-turbo",
      "--prompt",
      "一只猫",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { parameters?: { size?: string; prompt_extend?: boolean } };
    }>(stdout);
    expect(data.request?.parameters?.prompt_extend).toBe(false);
    expect(data.request?.parameters?.size).toBe("1024*1024");
  });

  test("wanx-v1 默认 1:1 映射为 1024*1024", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
      "image",
      "generate",
      "--model",
      "wanx-v1",
      "--prompt",
      "一只猫",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { parameters?: { size?: string }; input?: { prompt?: string } };
    }>(stdout);
    expect(data.request?.parameters?.size).toBe("1024*1024");
    expect(data.request?.input?.prompt).toBe("一只猫");
  });

  test("wanx2.0-t2i-turbo dry-run 走 text2image prompt 路径", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
      "image",
      "generate",
      "--model",
      "wanx2.0-t2i-turbo",
      "--prompt",
      "一只猫",
      "--size",
      "1024*1024",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      mode?: string;
      path?: string;
      request?: { model?: string; input?: { prompt?: string; messages?: unknown } };
    }>(stdout);
    expect(data.mode).toBe("async");
    expect(data.path).toBe("/api/v1/services/aigc/text2image/image-synthesis");
    expect(data.request?.model).toBe("wanx2.0-t2i-turbo");
    expect(data.request?.input?.prompt).toBe("一只猫");
    expect(data.request?.input?.messages).toBeUndefined();
  });
});

describe.skipIf(!isBailianE2EMediaEnabled() || !isDashScopeE2EReady())(
  "e2e: image generate",
  () => {
    test("image generate 缺少 --prompt 时报用法错误并退出 (2)", async () => {
      const { stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
        "image",
        "generate",
        "--model",
        "qwen-image-3.0",
      ]);
      expect(exitCode).toBe(2);
      expect(stderr).toMatch(/--prompt|Usage:/i);
    });

    test("【qwen-image-3.0】图片生成", async () => {
      const outDir = makeE2eOutputDir(e2eLabelFromMetaUrl(import.meta.url));
      const { stdout, stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
        "image",
        "generate",
        "--model",
        "qwen-image-3.0",
        "--prompt",
        "一只简笔画小猫，白底",
        "--out-dir",
        outDir,
        "--out-prefix",
        "e2e-gen",
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{ saved?: string[] }>(stdout);
      expect(data.saved?.length ?? 0).toBeGreaterThan(0);
      expect(data.saved?.[0]).toContain("e2e-gen");
    }, 300_000);
  },
);
