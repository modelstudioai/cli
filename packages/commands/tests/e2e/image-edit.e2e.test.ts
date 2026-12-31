import { afterEach, describe, expect, test } from "vite-plus/test";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  e2eFixturesDir,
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

/**
 * Image edit E2E
 */

describe("e2e: image edit", () => {
  test("image edit --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(IMAGE_ROUTES, ["image", "edit", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--consistent-edit");
    expect(stderr).toContain("qwen-image-3.5");
    expect(stderr).toContain("--no-download");
  });

  test("qwen-image-3.5 --async dry-run 走异步图片生成接口", async () => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      "image",
      "edit",
      "--image",
      "https://example.com/source.png",
      "--prompt",
      "Change the cup",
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

  test("qwen-image-3.5 同步编辑预演保留图片顺序、比例和显式关闭改写", async () => {
    const localImage = join(e2eFixturesDir, ".smoke-32.png");
    const remoteImage = "https://example.com/source.png";
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      "image",
      "edit",
      "--consistent-edit",
      "--image",
      localImage,
      "--image",
      remoteImage,
      "--prompt",
      "合成一张图",
      "--size",
      "16:9",
      "--prompt-extend",
      "false",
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
        input: {
          messages: [
            {
              role: "user",
              content: [
                { image: `<local-file:${localImage};pending-upload>` },
                { image: remoteImage },
                { text: "合成一张图" },
              ],
            },
          ],
        },
        parameters: { size: "2688*1536", prompt_extend: false, consistent_edit: true },
      },
    });
  });

  const editArgs = ["image", "edit", "--prompt", "Change the cup", "--dry-run", "--output", "json"];
  const image = ["--image", "https://example.com/base.png"];

  test("持续编辑默认省略，显式 false 保留布尔值", async () => {
    for (const value of [undefined, false, true]) {
      const option = value === undefined ? [] : ["--consistent-edit", String(value)];
      const result = await runCommandInProcess(IMAGE_ROUTES, [
        ...editArgs,
        ...image,
        "--model",
        "qwen-image-3.5",
        ...option,
      ]);
      expect(result.exitCode, result.stderr).toBe(0);
      const { request } = parseStdoutJson<{
        request: { parameters: { consistent_edit?: boolean } };
      }>(result.stdout);
      expect(request.parameters.consistent_edit).toBe(value);
    }
  });

  test.each([
    ["--model", "qwen-image-3.0"],
    ["--model", "auto"],
    ["--model", "wan2.7-image"],
    ["--negative-prompt", "blur"],
    ["--n", "7"],
    ["--force-rgba", "true"],
    ["--function", "stylization_all"],
  ])("持续编辑拒绝不兼容参数 %s %s", async (flag, value) => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      ...editArgs,
      ...image,
      "--consistent-edit",
      flag,
      value,
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(flag === "--model" ? "--consistent-edit" : flag);
  });

  test.each([
    { args: ["--consistent-edit"], missing: "--image" },
    { args: [...image, "--consistent-edit", "yes"], missing: "--consistent-edit" },
  ])("持续编辑校验 $missing", async ({ args, missing }) => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [...editArgs, ...args]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(missing);
  });

  test("本地图片不存在时预演失败，不能把路径当作上传占位符", async () => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      ...editArgs,
      "--image",
      join(e2eFixturesDir, "missing-35.png"),
      "--consistent-edit",
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("missing-35.png");
  });

  test("3.5 Token Plan 持续编辑使用脱敏的 Data URL", async () => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      ...editArgs,
      "--image",
      join(e2eFixturesDir, ".smoke-32.png"),
      "--base-url",
      "https://token-plan.cn-beijing.maas.aliyuncs.com",
      "--consistent-edit",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson(result.stdout)).toMatchObject({
      request: { model: "qwen-image-3.5", parameters: { consistent_edit: true } },
    });
    expect(result.stdout).toContain("data:image/png;base64,<omitted>");
  });

  test("image task --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(IMAGE_ROUTES, ["image", "task", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/task|get|--task-id/i);
    expect(stderr).not.toContain("--out-dir");
  });

  test("image task 预演仅回显 task_id 且不访问任务", async () => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      "image",
      "task",
      "--task-id",
      "example",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson(result.stdout)).toEqual({ task_id: "example" });
  });

  test("image task 不再接受 --out-dir", async () => {
    const result = await runCommandInProcess(IMAGE_ROUTES, [
      "image",
      "task",
      "--task-id",
      "example",
      "--out-dir",
      "./images",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/--out-dir|unknown|未知/i);
  });

  test("image edit --dry-run 接受 async 模型的 --async 与 --concurrent", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
      "image",
      "edit",
      "--dry-run",
      "--model",
      "wan2.6-t2i",
      "--image",
      "https://example.com/source.png",
      "--prompt",
      "Change the background to blue",
      "--async",
      "--concurrent",
      "2",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ mode?: string; request?: { input?: { messages?: unknown[] } } }>(
      stdout,
    );
    expect(data.mode).toBe("async");
    expect(data.request?.input?.messages?.length).toBeGreaterThan(0);
  });

  test("Token Plan 使用 Base64 传入 wan2.7-image 本地图片", async () => {
    const configDir = makeE2eOutputDir("image-edit-token-plan-local-image");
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
        "edit",
        "--config",
        "token-plan",
        "--image",
        join(e2eFixturesDir, ".smoke-32.png"),
        "--prompt",
        "改成蓝色",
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
    const data = parseStdoutJson<{
      mode?: string;
      request?: {
        model?: string;
        input?: { messages?: Array<{ content?: Array<{ image?: string }> }> };
      };
    }>(stdout);
    expect(data.mode).toBe("sync");
    expect(data.request?.model).toBe("wan2.7-image");
    expect(data.request?.input?.messages?.[0]?.content?.[0]?.image).toBe(
      "data:image/png;base64,<omitted>",
    );
  });

  test("wan2.5-i2i-preview dry-run 走 prompt+images", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
      "image",
      "edit",
      "--model",
      "wan2.5-i2i-preview",
      "--image",
      "https://example.com/source.png",
      "--prompt",
      "Place on a table",
      "--size",
      "1:1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      mode?: string;
      path?: string;
      request?: {
        input?: { prompt?: string; images?: string[]; messages?: unknown };
        parameters?: { size?: string };
      };
    }>(stdout);
    expect(data.mode).toBe("async");
    expect(data.path).toBe("/api/v1/services/aigc/image2image/image-synthesis");
    expect(data.request?.input?.prompt).toBe("Place on a table");
    expect(data.request?.input?.images).toEqual(["https://example.com/source.png"]);
    expect(data.request?.input?.messages).toBeUndefined();
    expect(data.request?.parameters?.size).toBe("1280*1280");
  });

  test("wanx2.1-imageedit dry-run 走 function + base_image_url", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
      "image",
      "edit",
      "--model",
      "wanx2.1-imageedit",
      "--image",
      "https://example.com/source.png",
      "--prompt",
      "转换成绘本风格",
      "--function",
      "stylization_all",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      mode?: string;
      path?: string;
      request?: {
        input?: {
          function?: string;
          prompt?: string;
          base_image_url?: string;
          images?: unknown;
          messages?: unknown;
        };
      };
    }>(stdout);
    expect(data.mode).toBe("async");
    expect(data.path).toBe("/api/v1/services/aigc/image2image/image-synthesis");
    expect(data.request?.input?.function).toBe("stylization_all");
    expect(data.request?.input?.prompt).toBe("转换成绘本风格");
    expect(data.request?.input?.base_image_url).toBe("https://example.com/source.png");
    expect(data.request?.input?.images).toBeUndefined();
    expect(data.request?.input?.messages).toBeUndefined();
  });

  test("hung local upload is cancelled by --timeout before submit", async () => {
    const directory = mkdtempSync(join(tmpdir(), "bl-image-edit-upload-"));
    tempDirs.push(directory);
    const imagePath = join(directory, "source.png");
    writeFileSync(imagePath, "png");
    const requests: string[] = [];
    const server = createServer((request) => {
      requests.push(request.url ?? "");
      request.resume();
      // Leave the upload-policy request hanging until the client aborts.
    });
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP address");
    const origin = `http://127.0.0.1:${address.port}`;

    const started = Date.now();
    const { stderr, exitCode } = await runCommandInProcess(IMAGE_ROUTES, [
      "image",
      "edit",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--model",
      "qwen-image-3.0",
      "--image",
      imagePath,
      "--prompt",
      "Change the background to blue",
      "--timeout",
      "0.4",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(5);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(requests.every((path) => path.startsWith("/api/v1/uploads"))).toBe(true);
    expect(requests.length).toBeGreaterThan(0);
    expect(stderr).toMatch(/timed out|超时|aborted|AbortError|Delivery timed out/i);
  });
});

describe.skipIf(!isBailianE2EMediaEnabled() || !isDashScopeE2EReady())("e2e: image edit", () => {
  test("image edit 缺少 --image 时报用法错误并退出 (2)", async () => {
    const { stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
      "image",
      "edit",
      "--prompt",
      "仅提示词",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--image|Usage:/i);
  });

  test("image edit 缺少 --prompt 时报用法错误并退出 (2)", async () => {
    const testPng = join(e2eFixturesDir, ".smoke-32.png");
    const { stderr, exitCode } = await runCommandE2e(IMAGE_ROUTES, [
      "image",
      "edit",
      "--image",
      testPng,
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--prompt|Usage:/i);
  });

  // Live CLI calls cross the process boundary to verify generation, editing and file output.
  test.each(["qwen-image-3.0", "qwen-image-3.5"])(
    "【%s】图片编辑",
    async (model) => {
      const outDir = makeE2eOutputDir(`${e2eLabelFromMetaUrl(import.meta.url)}-${model}`);
      const gen = await runCommandE2e(IMAGE_ROUTES, [
        "image",
        "generate",
        "--model",
        model,
        "--prompt",
        "一只简笔画小猫，白底",
        "--out-dir",
        outDir,
        "--out-prefix",
        "e2e-gen",
        "--output",
        "json",
      ]);
      expect(gen.exitCode, gen.stderr).toBe(0);
      const genData = parseStdoutJson<{ urls?: string[] }>(gen.stdout);
      const imagePath = genData.urls?.[0];

      expect(imagePath).toBeTruthy();

      const ed = await runCommandE2e(IMAGE_ROUTES, [
        "image",
        "edit",
        ...(model === "qwen-image-3.5" ? ["--consistent-edit"] : []),
        "--model",
        model,
        "--image",
        imagePath!,
        "--prompt",
        "把背景改成浅蓝色",
        "--out-dir",
        outDir,
        "--out-prefix",
        "e2e-edit",
        "--output",
        "json",
      ]);
      expect(ed.exitCode, ed.stderr).toBe(0);
      const edData = parseStdoutJson<{ saved?: string[] }>(ed.stdout);
      expect(edData.saved?.length ?? 0).toBeGreaterThan(0);
    },
    600_000,
  );
});
