import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { httpTransport } from "bailian-cli-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  cliTimeoutPrefix,
  e2eLabelFromMetaUrl,
  isBailianE2EVideoEnabled,
  isDashScopeE2EReady,
  makeE2eOutputDir,
  parseStdoutJson,
  runCommandHelp,
  runCommandInProcess,
  runCommandE2e,
} from "./helpers.ts";
import { VIDEO_ROUTES } from "./topic-routes.ts";

let isolatedDirectory: string;

beforeEach(() => {
  isolatedDirectory = mkdtempSync(join(tmpdir(), "bl-video-prime-e2e-"));
  writeFileSync(join(isolatedDirectory, "config.json"), "{}");
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(isolatedDirectory, { recursive: true, force: true });
});

function runIsolatedVideoGenerate(args: string[], envOverrides: NodeJS.ProcessEnv = {}) {
  return runCommandE2e(VIDEO_ROUTES, args, {
    BAILIAN_CONFIG_DIR: isolatedDirectory,
    HOME: isolatedDirectory,
    USERPROFILE: isolatedDirectory,
    ...envOverrides,
  });
}

const EMPTY_MODEL_ENV = {
  DASHSCOPE_API_KEY: "",
  DASHSCOPE_BASE_URL: "",
  BAILIAN_WORKSPACE_ID: "",
};

/**
 * Video generate (t2v)：help / 分组不依赖密钥；长任务需视频 E2E + DashScope。
 */

describe("e2e: video generate (t2v)", () => {
  test("video generate --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(VIDEO_ROUTES, [
      "video",
      "generate",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--prime/i);
    expect(stderr).toMatch(/--workspace-id/i);
    expect(stderr).toMatch(/generate|--prompt|--model|download|image/i);
    expect(stderr).toMatch(/HappyWan smart duration|HappyWan 智能时长/i);
    expect(stderr).toMatch(/-1 or 2–45|整数 -1 或 2–45/);
  });

  test("Prime 模式要求显式 --model", async () => {
    const { stderr, exitCode } = await runIsolatedVideoGenerate(
      ["video", "generate", "--prime", "--prompt", "hello"],
      EMPTY_MODEL_ENV,
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--prime.*--model/i);
  });

  test("普通调用忽略旧 --workspace-id 并使用指定的专属地址", async () => {
    const endpoint = "https://ws-target.cn-beijing.maas.aliyuncs.com";
    const { stdout, stderr, exitCode } = await runIsolatedVideoGenerate(
      [
        "video",
        "generate",
        "--prompt",
        "hello",
        "--workspace-id",
        "ws-old",
        "--base-url",
        endpoint,
        "--dry-run",
        "--output",
        "json",
      ],
      EMPTY_MODEL_ENV,
    );
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("MODEL_WORKSPACE_ID_DEPRECATED");
    expect(parseStdoutJson<{ endpoint: string }>(stdout).endpoint).toContain(endpoint + "/");
    expect(stdout).not.toContain("ws-old");
  });

  test("Prime dry-run 输出生效的 workspace Endpoint 和请求体", async () => {
    const { stdout, stderr, exitCode } = await runIsolatedVideoGenerate(
      [
        "video",
        "generate",
        "--prime",
        "--base-url",
        "https://ws_test.cn-beijing.maas.aliyuncs.com",
        "--model",
        "wan3.0-video-prime",
        "--prompt",
        "hello",
        "--dry-run",
        "--output",
        "json",
      ],
      EMPTY_MODEL_ENV,
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ endpoint?: string; request?: { model?: string } }>(stdout);
    expect(data.endpoint).toBe(
      "https://ws_test.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis",
    );
    expect(data.request?.model).toBe("wan3.0-video-prime");
  });

  test("Prime dry-run 允许自定义 Base URL 覆盖 workspace Endpoint", async () => {
    const { stdout, stderr, exitCode } = await runIsolatedVideoGenerate(
      [
        "video",
        "generate",
        "--prime",
        "--model",
        "wan3.0-video-prime",
        "--prompt",
        "hello",
        "--base-url",
        "https://example.test",
        "--dry-run",
        "--output",
        "json",
      ],
      EMPTY_MODEL_ENV,
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ endpoint?: string }>(stdout);
    expect(data.endpoint).toBe(
      "https://example.test/api/v1/services/aigc/video-generation/video-synthesis",
    );
  });
});

describe.skipIf(!isBailianE2EVideoEnabled() || !isDashScopeE2EReady())(
  "e2e: video generate (t2v)（DashScope 视频）",
  () => {
    test("video generate 缺少 --prompt 时报用法错误并退出 (2)", async () => {
      const { stderr, exitCode } = await runCommandE2e(VIDEO_ROUTES, [
        "video",
        "generate",
        ...cliTimeoutPrefix(),
        "--model",
        "wan3.0-video",
      ]);
      expect(exitCode).toBe(2);
      expect(stderr).toMatch(/--prompt|Usage:/i);
    });

    test("video generate --dry-run（无 --image）仅输出 request 且不调生成接口", async () => {
      const { stdout, stderr, exitCode } = await runCommandE2e(VIDEO_ROUTES, [
        "video",
        "generate",
        "--dry-run",
        "--model",
        "wan3.0-video",
        ...cliTimeoutPrefix(),
        "--prompt",
        "干跑校验",
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{ request?: { model?: string; input?: { prompt?: string } } }>(
        stdout,
      );
      expect(data.request?.model).toBe("wan3.0-video");
      expect(data.request?.input?.prompt).toBe("干跑校验");
    });

    test("【wan3.0-video】文本生成视频", async () => {
      const outDir = makeE2eOutputDir(e2eLabelFromMetaUrl(import.meta.url));
      const { stdout, stderr, exitCode } = await runCommandE2e(VIDEO_ROUTES, [
        "video",
        "generate",
        ...cliTimeoutPrefix(),
        "--model",
        "wan3.0-video",
        "--prompt",
        "夕阳下海面波光，远景静态镜头",
        "--download",
        join(outDir, "e2e-video-t2v.mp4"),
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{ status?: string; video_url?: string }>(stdout);
      expect(data.status).toBe("SUCCEEDED");
      expect(data.video_url?.startsWith("https://")).toBe(true);
    }, 3_600_000);
  },
);

test.each([
  { flags: [], model: "happywan", mode: "auto", media: undefined },
  {
    flags: [
      "--image",
      "https://example.test/first.png",
      "--last-frame",
      "https://example.test/last.png",
    ],
    model: "happywan",
    mode: "auto",
    media: [
      { type: "first_frame", url: "https://example.test/first.png" },
      { type: "last_frame", url: "https://example.test/last.png" },
    ],
  },
  {
    flags: ["--last-frame", "https://example.test/last.png"],
    model: "happywan",
    mode: "auto",
    media: [{ type: "last_frame", url: "https://example.test/last.png" }],
  },
  { flags: ["--seed", "42"], model: "wan3.0-video", mode: undefined, media: undefined },
  { flags: ["--prompt-extend", "false"], model: "wan3.0-video", mode: undefined, media: undefined },
  {
    flags: ["--file", "https://example.test/fixture.pdf"],
    model: "wan3.0-video",
    mode: undefined,
    media: [{ type: "file", url: "https://example.test/fixture.pdf" }],
  },
  { flags: ["--model", "wan2.6-t2v"], model: "wan2.6-t2v", mode: undefined, media: undefined },
])(
  "video generate resolves the built-in model and request: $flags",
  async ({ flags, model, mode, media }) => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      VIDEO_ROUTES,
      [
        "video",
        "generate",
        "--prompt",
        "Synthetic fixture",
        "--dry-run",
        "--output",
        "json",
        ...flags,
      ],
      { ...EMPTY_MODEL_ENV, BAILIAN_WORKSPACE_ID: "ws_test" },
    );
    expect(exitCode, stderr).toBe(0);
    const request = parseStdoutJson<{
      request: {
        model: string;
        input: { media?: unknown };
        parameters: { reference_task_type?: string };
      };
    }>(stdout).request;
    expect(request.model).toBe(model);
    expect(request.input.media).toEqual(media);
    expect(request.parameters.reference_task_type).toBe(mode);
  },
);

test("an explicit HappyWan rejects a legacy option rather than dropping it", async () => {
  const { stderr, exitCode } = await runCommandInProcess(VIDEO_ROUTES, [
    "video",
    "generate",
    "--prompt",
    "Synthetic fixture",
    "--model",
    "happywan",
    "--seed",
    "42",
    "--dry-run",
  ]);
  expect(exitCode).toBe(2);
  expect(stderr).toMatch(/HappyWan.*--seed[\s\S]*--model wan3\.0-video/u);
});

test.each(["happywan", "happywan-prime-us"])(
  "%s rejects a non-integer --duration before submit",
  async (model) => {
    const { stderr, exitCode } = await runCommandInProcess(
      VIDEO_ROUTES,
      [
        "video",
        "generate",
        "--prompt",
        "Synthetic fixture",
        "--model",
        model,
        "--duration",
        "2.5",
        "--dry-run",
        "--output",
        "json",
      ],
      { ...EMPTY_MODEL_ENV, BAILIAN_WORKSPACE_ID: "ws_test" },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--duration for HappyWan must be an integer: -1 or 2–45/i);
  },
);

test("Token Plan accepts explicit standard HappyWan", async () => {
  const configDir = makeE2eOutputDir("video-t2v-token-plan-happywan");
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      "token-plan": {
        api_key: "sk-sp-e2e-placeholder",
        base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com",
      },
    }),
  );
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--config",
      "token-plan",
      "--model",
      "happywan",
      "--prompt",
      "Synthetic fixture",
      "--dry-run",
      "--output",
      "json",
    ],
    {
      ...EMPTY_MODEL_ENV,
      BAILIAN_CONFIG_DIR: configDir,
    },
  );
  expect(exitCode, stderr).toBe(0);
  expect(parseStdoutJson(stdout)).toMatchObject({
    request: { model: "happywan", parameters: { reference_task_type: "auto" } },
  });
});

test("Token Plan HappyWan Profile default with --seed keeps wan3.0-video without --model", async () => {
  const configDir = makeE2eOutputDir("video-t2v-token-plan-happywan-seed");
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      "token-plan": {
        api_key: "sk-sp-e2e-placeholder",
        base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com",
        default_video_model: "happywan",
        default_image_to_video_model: "happywan",
        default_reference_to_video_model: "happywan",
      },
    }),
  );
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--config",
      "token-plan",
      "--prompt",
      "Synthetic fixture",
      "--seed",
      "42",
      "--dry-run",
      "--output",
      "json",
    ],
    {
      ...EMPTY_MODEL_ENV,
      BAILIAN_CONFIG_DIR: configDir,
    },
  );
  expect(exitCode, stderr).toBe(0);
  const data = parseStdoutJson<{
    request?: { model?: string; parameters?: { seed?: number } };
  }>(stdout);
  expect(data.request?.model).toBe("wan3.0-video");
  expect(data.request?.parameters?.seed).toBe(42);
});

test("Token Plan HappyWan Profile default without legacy flags keeps happywan", async () => {
  const configDir = makeE2eOutputDir("video-t2v-token-plan-happywan-preset");
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      "token-plan": {
        api_key: "sk-sp-e2e-placeholder",
        base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com",
        default_video_model: "happywan",
      },
    }),
  );
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--config",
      "token-plan",
      "--prompt",
      "Synthetic fixture",
      "--dry-run",
      "--output",
      "json",
    ],
    {
      ...EMPTY_MODEL_ENV,
      BAILIAN_CONFIG_DIR: configDir,
    },
  );
  expect(exitCode, stderr).toBe(0);
  expect(parseStdoutJson(stdout)).toMatchObject({
    request: { model: "happywan" },
  });
});

test("Token Plan custom Profile default with --seed keeps the configured model", async () => {
  const configDir = makeE2eOutputDir("video-t2v-token-plan-custom-seed");
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      "token-plan": {
        api_key: "sk-sp-e2e-placeholder",
        base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com",
        default_video_model: "happyhorse-1.1-t2v",
      },
    }),
  );
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--config",
      "token-plan",
      "--prompt",
      "Synthetic fixture",
      "--seed",
      "42",
      "--dry-run",
      "--output",
      "json",
    ],
    {
      ...EMPTY_MODEL_ENV,
      BAILIAN_CONFIG_DIR: configDir,
    },
  );
  expect(exitCode, stderr).toBe(0);
  const data = parseStdoutJson<{
    request?: { model?: string; parameters?: { seed?: number } };
  }>(stdout);
  expect(data.request?.model).toBe("happyhorse-1.1-t2v");
  expect(data.request?.parameters?.seed).toBe(42);
});

test("Token Plan Profile auto with --seed falls back to wan3.0-video without MCP", async () => {
  const configDir = makeE2eOutputDir("video-t2v-token-plan-auto-seed");
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      "token-plan": {
        api_key: "sk-sp-e2e-placeholder",
        base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com",
        default_video_model: "auto",
      },
    }),
  );
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--config",
      "token-plan",
      "--prompt",
      "Synthetic fixture",
      "--seed",
      "42",
      "--dry-run",
      "--output",
      "json",
    ],
    {
      ...EMPTY_MODEL_ENV,
      BAILIAN_CONFIG_DIR: configDir,
    },
  );
  expect(exitCode, stderr).toBe(0);
  const data = parseStdoutJson<{
    request?: { model?: string; parameters?: { seed?: number }; mode?: string };
  }>(stdout);
  expect(data.request?.model).toBe("wan3.0-video");
  expect(data.request?.parameters?.seed).toBe(42);
  expect(data.request?.mode).not.toBe("mcp");
});

test("Token Plan forwards HappyWan Prime to its configured endpoint", async () => {
  const configDir = makeE2eOutputDir("video-t2v-token-plan-happywan-prime");
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      "token-plan": {
        api_key: "sk-sp-e2e-placeholder",
        base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com",
      },
    }),
  );
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--config",
      "token-plan",
      "--model",
      "happywan-prime",
      "--prompt",
      "Synthetic fixture",
      "--dry-run",
      "--output",
      "json",
    ],
    {
      ...EMPTY_MODEL_ENV,
      BAILIAN_CONFIG_DIR: configDir,
    },
  );
  expect(exitCode, stderr).toBe(0);
  expect(stdout).toContain("token-plan.cn-beijing.maas.aliyuncs.com");
});

test.each([
  {
    label: "lowercase data:",
    dataUri:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  },
  {
    label: "uppercase DATA:",
    dataUri:
      "DATA:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  },
])("dry-run redacts an inline data URI image ($label)", async ({ dataUri }) => {
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--prompt",
      "Synthetic fixture",
      "--image",
      dataUri,
      "--model",
      "wan3.0-video",
      "--dry-run",
      "--output",
      "json",
    ],
    EMPTY_MODEL_ENV,
  );
  expect(exitCode, stderr).toBe(0);
  const data = parseStdoutJson<{
    request?: { input?: { media?: Array<{ url?: string }> } };
  }>(stdout);
  expect(data.request?.input?.media?.[0]?.url).toBe("data:image/png;base64,<omitted>");
  expect(stdout).not.toContain("iVBORw0KGgo");
  expect(stdout).not.toMatch(/<local-file:DATA:/i);
});

test("HappyWan dry-run with a local image does not upload", async () => {
  const image = join(isolatedDirectory, "dry-run-local.png");
  writeFileSync(image, "synthetic image");
  const fetchMock = vi
    .spyOn(httpTransport, "fetch")
    .mockRejectedValue(new Error("Unexpected request"));
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--prompt",
      "Synthetic fixture",
      "--image",
      image,
      "--dry-run",
      "--output",
      "json",
      "--base-url",
      "https://workspace.example.test",
    ],
    { ...EMPTY_MODEL_ENV, DASHSCOPE_API_KEY: "test-key" },
  );
  expect(exitCode, stderr).toBe(0);
  expect(fetchMock).not.toHaveBeenCalled();
  const data = parseStdoutJson<{
    request?: { input?: { media?: Array<{ url?: string }> } };
  }>(stdout);
  expect(data.request?.input?.media?.[0]?.url).toBe(`<local-file:${image};pending-upload>`);
});

test("happywan-prime-us preserves the selected gateway", async () => {
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--model",
      "happywan-prime-us",
      "--prompt",
      "Synthetic fixture",
      "--dry-run",
      "--output",
      "json",
    ],
    { ...EMPTY_MODEL_ENV, BAILIAN_WORKSPACE_ID: "ws_test", DASHSCOPE_API_KEY: "test-key" },
  );
  expect(exitCode, stderr).toBe(0);
  expect(stdout).toContain("trial.cn-beijing.maas.aliyuncs.com");
});

test("happywan-prime-us accepts an explicit us-east-1 workspace base URL", async () => {
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--model",
      "happywan-prime-us",
      "--prompt",
      "Synthetic fixture",
      "--base-url",
      "https://ws_test.us-east-1.maas.aliyuncs.com",
      "--dry-run",
      "--output",
      "json",
    ],
    EMPTY_MODEL_ENV,
  );
  expect(exitCode, stderr).toBe(0);
  expect(parseStdoutJson(stdout)).toMatchObject({
    endpoint:
      "https://ws_test.us-east-1.maas.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis",
    request: { model: "happywan-prime-us" },
  });
});

test("us-east-1 previews local first-frame upload", async () => {
  const image = join(isolatedDirectory, "us-east-local.png");
  writeFileSync(image, "synthetic image");
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--model",
      "happywan-prime-us",
      "--prompt",
      "Synthetic fixture",
      "--image",
      image,
      "--base-url",
      "https://ws_test.us-east-1.maas.aliyuncs.com",
      "--dry-run",
      "--output",
      "json",
    ],
    { ...EMPTY_MODEL_ENV, DASHSCOPE_API_KEY: "test-key" },
  );
  expect(exitCode, stderr).toBe(0);
  expect(stdout).toContain("pending-upload");
});

test("Token Plan dry-run still accepts a local image via Data URI", async () => {
  const configDir = makeE2eOutputDir("video-t2v-token-plan-local-image");
  const image = join(configDir, "plan-local.png");
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      "token-plan": {
        api_key: "sk-sp-e2e-placeholder",
        base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com",
      },
    }),
  );
  writeFileSync(
    image,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const { stdout, stderr, exitCode } = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "generate",
      "--config",
      "token-plan",
      "--model",
      "happywan",
      "--prompt",
      "Synthetic fixture",
      "--image",
      image,
      "--dry-run",
      "--output",
      "json",
    ],
    {
      ...EMPTY_MODEL_ENV,
      BAILIAN_CONFIG_DIR: configDir,
    },
  );
  expect(exitCode, stderr).toBe(0);
  const data = parseStdoutJson<{
    request?: { input?: { media?: Array<{ url?: string }> } };
  }>(stdout);
  expect(data.request?.input?.media?.[0]?.url).toBe("data:image/png;base64,<omitted>");
});

test.each([
  {
    command: "generate",
    baseUrl: "https://dashscope.aliyuncs.com",
    flags: [],
    env: {},
    language: "en-US",
  },
  {
    command: "generate",
    baseUrl: undefined,
    flags: ["--base-url", "https://dashscope.aliyuncs.com", "--prime", "--model", "happywan-prime"],
    env: { BAILIAN_WORKSPACE_ID: "ws_test" },
    language: "en-US",
  },
  {
    command: "ref",
    baseUrl: undefined,
    flags: [],
    env: { DASHSCOPE_BASE_URL: "https://dashscope-intl.aliyuncs.com" },
    language: "zh-CN",
  },
  {
    command: "ref",
    baseUrl: "https://cn-hongkong.dashscope.aliyuncs.com",
    flags: [],
    env: { BAILIAN_WORKSPACE_ID: "ws_test" },
    language: "zh-CN",
  },
])(
  "$command returns upload errors from the selected gateway without retrying",
  async ({ command, baseUrl, flags, env, language }) => {
    writeFileSync(
      join(isolatedDirectory, "config.json"),
      JSON.stringify({ language, api_key: "test-key", base_url: baseUrl }),
    );
    const image = join(isolatedDirectory, "test.png");
    writeFileSync(image, "synthetic image");
    const fetchMock = vi
      .spyOn(httpTransport, "fetch")
      .mockResolvedValue(
        Response.json({ code: "Forbidden", message: "Policy refused" }, { status: 403 }),
      );
    const result = await runCommandInProcess(
      VIDEO_ROUTES,
      ["video", command, "--image", image, "--prompt", "test", "--output", "json", ...flags],
      {
        ...EMPTY_MODEL_ENV,
        BAILIAN_CONFIG_DIR: isolatedDirectory,
        DASHSCOPE_API_KEY: "",
        ...env,
      },
    );
    expect(result.exitCode, result.stderr).toBe(1);
    expect(result.stderr).toContain("Policy refused");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sent = fetchMock.mock.calls[0]![0];
    const expected = baseUrl ?? env.DASHSCOPE_BASE_URL ?? "https://dashscope.aliyuncs.com";
    expect(new URL(sent instanceof Request ? sent.url : String(sent)).origin).toBe(expected);
  },
);

test("a tail-only input uses the image-to-video Profile model and rejects models that need a first frame", async () => {
  writeFileSync(
    join(isolatedDirectory, "config.json"),
    JSON.stringify({
      default_image_to_video_model: "happywan",
      default_video_model: "wan3.0-video",
    }),
  );
  const env = { ...EMPTY_MODEL_ENV, BAILIAN_CONFIG_DIR: isolatedDirectory };
  const args = [
    "video",
    "generate",
    "--last-frame",
    "https://example.test/last.png",
    "--prompt",
    "test",
    "--dry-run",
    "--output",
    "json",
    "--base-url",
    "https://workspace.example.test",
  ];
  const result = await runCommandInProcess(VIDEO_ROUTES, args, env);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(parseStdoutJson(result.stdout)).toMatchObject({
    request: {
      model: "happywan",
      input: { media: [{ type: "last_frame", url: "https://example.test/last.png" }] },
    },
  });
  const legacy = await runCommandInProcess(VIDEO_ROUTES, [...args, "--model", "wan3.0-video"], env);
  expect(legacy.exitCode).toBe(2);
  expect(legacy.stderr).toMatch(/--last-frame.*--image.*HappyWan/);
});

test("the async handoff keeps the fallback Profile key and workspace through query and download", async () => {
  writeFileSync(
    join(isolatedDirectory, "config.json"),
    JSON.stringify({
      api_key: "synthetic-default-key",
      base_url: "https://ws_default.cn-beijing.maas.aliyuncs.com",
      workspace_id: "ws_console",
      active_config: "named",
      named: {
        api_key: "synthetic-named-key",
        base_url: "https://ws_named.cn-beijing.maas.aliyuncs.com",
        api_key_capabilities: ["video.task.get", "video.download"],
      },
    }),
  );
  const origin = "https://ws_default.cn-beijing.maas.aliyuncs.com";
  const submitUrl = `${origin}/api/v1/services/aigc/video-generation/video-synthesis`;
  const taskUrl = `${origin}/api/v1/tasks/task-1`;
  const videoUrl = "https://media.example.test/video.mp4";
  const fetchMock = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url === submitUrl) return Response.json({ output: { task_id: "task-1" } });
    if (url === taskUrl)
      return Response.json({
        output: { task_id: "task-1", task_status: "SUCCEEDED", video_url: videoUrl },
      });
    if (url === videoUrl) return new Response("synthetic video");
    throw new Error(`Unexpected request: ${url}`);
  });
  const env = { ...EMPTY_MODEL_ENV, BAILIAN_CONFIG_DIR: isolatedDirectory };
  const submit = await runCommandInProcess(
    VIDEO_ROUTES,
    [
      "video",
      "ref",
      "--prompt",
      "test",
      "--image",
      "https://example.test/frame.png",
      "--async",
      "--output",
      "json",
    ],
    env,
  );
  expect(submit.exitCode, submit.stderr).toBe(0);
  const result = parseStdoutJson<{ task_id: string; base_url: string; config: string }>(
    submit.stdout,
  );
  expect(result).toEqual({ task_id: "task-1", base_url: origin, config: "default" });
  const taskArgs = [
    "--task-id",
    result.task_id,
    "--base-url",
    result.base_url,
    "--config",
    result.config,
    "--output",
    "json",
  ];
  const query = await runCommandInProcess(VIDEO_ROUTES, ["video", "task", "get", ...taskArgs], env);
  expect(query.exitCode, query.stderr).toBe(0);
  expect(parseStdoutJson(query.stdout)).toMatchObject({
    task_status: "SUCCEEDED",
    video_url: videoUrl,
  });
  const destination = join(isolatedDirectory, "video.mp4");
  const download = await runCommandInProcess(
    VIDEO_ROUTES,
    ["video", "download", ...taskArgs, "--out", destination],
    env,
  );
  expect(download.exitCode, download.stderr).toBe(0);
  expect(readFileSync(destination, "utf8")).toBe("synthetic video");
  const requests = fetchMock.mock.calls;
  expect(requests.map(([url]) => url)).toEqual([submitUrl, taskUrl, taskUrl, videoUrl]);
  expect(requests.slice(0, 3).map(([, options]) => options?.method)).toEqual([
    "POST",
    "GET",
    "GET",
  ]);
  expect(new Headers(requests[0]?.[1]?.headers).get("X-DashScope-Async")).toBe("enable");
  expect(
    requests.slice(0, 3).map(([, opts]) => new Headers(opts?.headers).get("Authorization")),
  ).toEqual([
    "Bearer synthetic-default-key",
    "Bearer synthetic-default-key",
    "Bearer synthetic-default-key",
  ]);
  expect(new Headers(requests[3]?.[1]?.headers).has("Authorization")).toBe(false);
});
