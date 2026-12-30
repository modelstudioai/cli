import { createOutputReporter } from "../src/output/reporter.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  Client,
  buildSettings,
  buildSources,
  defineCommand,
  makeAuthStore,
  makeConfigStore,
  httpTransport,
  readConfigFile,
  resolveModelBaseUrl,
  writeConfigFile,
  type AnyCommand,
  type CommandPackManager,
  type LocalizedText,
  type SourceFlags,
} from "bailian-cli-core";
import { consoleTokenSignerBinding } from "../../core/src/config/telemetry-account.ts";
import { authStage, type RunContext } from "../src/middleware.ts";

const tempDirs: string[] = [];
const originalConfigDir = process.env.BAILIAN_CONFIG_DIR;

afterEach(() => {
  vi.restoreAllMocks();
  for (const tempDir of tempDirs.splice(0)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
  if (originalConfigDir === undefined) delete process.env.BAILIAN_CONFIG_DIR;
  else process.env.BAILIAN_CONFIG_DIR = originalConfigDir;
});

function useTempConfigDir(): void {
  const configDir = mkdtempSync(join(tmpdir(), "bl-auth-fallback-"));
  tempDirs.push(configDir);
  process.env.BAILIAN_CONFIG_DIR = configDir;
}

function makeContext(
  path: string[],
  flags?: Partial<SourceFlags>,
  env: NodeJS.ProcessEnv = {},
  command: AnyCommand = defineCommand({
    description: "test command",
    auth: "apiKey",
    async run() {},
  }),
): RunContext {
  // Without --config, simulate an active company-plan Profile.
  const sources = buildSources(flags ?? { config: "company-plan" });
  if (!flags) sources.flags = {};
  sources.env = env;
  const settings = { ...buildSettings(sources), quiet: true };
  return {
    identity: {
      binName: "bl",
      version: "test",
      npmPackage: "bailian-cli",
      clientName: "bailian-cli-test",
    },
    output: createOutputReporter({ settings }).output,
    path,
    command,
    flags: {},
    confirmed: false,
    localize: (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]),
    settings,
    sources,
    configStore: makeConfigStore(sources.configName),
    authStore: makeAuthStore(sources),
    commandPacks: {} as CommandPackManager,
    client: new Client({
      identity: {
        binName: "bl",
        version: "test",
        npmPackage: "bailian-cli",
        clientName: "bailian-cli-test",
      },
      settings,
      baseUrl: resolveModelBaseUrl(sources),
    }),
  };
}

async function runAuth(context: RunContext): Promise<void> {
  Object.assign(context, {
    output: createOutputReporter({
      settings: context.settings,
      localize: (text) =>
        typeof text === "string" ? text : text[context.sources.file.language ?? "en-US"],
    }).output,
  });
  await authStage(context, async () => {});
}

test.each([undefined, "https://dashscope.aliyuncs.com"])(
  "a rejected request never switches gateway (saved URL %s)",
  async (base_url) => {
    useTempConfigDir();
    await writeConfigFile({ api_key: "sk-stored", base_url }, "company-plan");
    const requests = vi
      .spyOn(httpTransport, "fetch")
      .mockImplementation(async () =>
        Response.json({ code: "Unsupported", message: "fixture refused" }, { status: 400 }),
      );
    const ctx = makeContext(["text", "chat"]);
    ctx.provisionModelKey = true;
    await runAuth(ctx);
    await expect(
      ctx.client.requestJson({
        path: "/compatible-mode/v1/chat/completions",
        method: "POST",
        body: {},
      }),
    ).rejects.toThrow(/fixture refused/);
    expect(requests).toHaveBeenCalledTimes(1);
    const input = requests.mock.calls[0]![0];
    expect(new URL(input instanceof Request ? input.url : input).href).toBe(
      (base_url ?? "https://trial.cn-beijing.maas.aliyuncs.com") +
        "/compatible-mode/v1/chat/completions",
    );
  },
);

test.each([undefined, "https://default.example.com", "https://dashscope.aliyuncs.com"])(
  "service defaults follow the effective profile base URL after capability fallback: %s",
  async (defaultBaseUrl) => {
    useTempConfigDir();
    await writeConfigFile({ api_key: "sk-default", base_url: defaultBaseUrl });
    await writeConfigFile(
      {
        api_key: "sk-plan",
        base_url: "https://plan.example.com",
        api_key_capabilities: ["text.chat"],
      },
      "company-plan",
    );
    const context = makeContext(["sandbox", "list"]);
    await runAuth(context);
    expect(context.client.url("/service", () => "https://workspace.example.test")).toBe(
      `${defaultBaseUrl ?? "https://workspace.example.test"}/service`,
    );
    expect(context.client.exportApiCredential()?.token).toBe("sk-default");
  },
);

async function captureStderr(operation: () => Promise<void>): Promise<{
  output: string;
  error?: unknown;
}> {
  const chunks: string[] = [];
  const originalWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    await operation();
    return { output: chunks.join("") };
  } catch (error) {
    return { output: chunks.join(""), error };
  } finally {
    process.stderr.write = originalWrite;
  }
}

test("explicit --config never borrows another Profile or provisions its Key", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-other", base_url: "https://other.example.com" });
  await writeConfigFile(
    {
      api_key: "sk-pinned",
      base_url: "https://trial.cn-beijing.maas.aliyuncs.com",
      api_key_capabilities: ["text.chat"],
    },
    "company-plan",
  );
  const ctx = makeContext(["mcp", "list"], { config: "company-plan" });
  ctx.provisionModelKey = true;
  const calls = mockWorkspaceCreation();
  await runAuth(ctx);
  expect(calls).toEqual([]);
  expect(ctx.client.exportApiCredential()).toMatchObject({
    token: "sk-pinned",
    baseUrl: "https://trial.cn-beijing.maas.aliyuncs.com",
  });
});

test("authStage 为不支持的 capability 注入 default API Key，同时保留所选 Profile settings", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-default", base_url: "https://default.example.com" });
  await writeConfigFile(
    {
      api_key: "sk-plan",
      base_url: "https://plan.example.com",
      default_text_model: "plan-text-model",
      api_key_capabilities: ["image.generate"],
    },
    "company-plan",
  );
  const context = makeContext(["text", "chat"]);
  const recoveryPins: Array<string | undefined> = [];
  context.setRecoveryConfigName = (name) => {
    recoveryPins.push(name);
  };

  await runAuth(context);

  expect(recoveryPins).toEqual(["default"]);
  expect(context.client.exportApiCredential()).toMatchObject({
    token: "sk-default",
    baseUrl: "https://default.example.com",
    source: "config",
  });
  expect(context.settings).toMatchObject({
    configName: "company-plan",
    recoveryConfigName: "company-plan",
    defaultTextModel: "plan-text-model",
  });
});

test("authStage 为支持的 capability 保留所选 Profile API Key", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-default" });
  await writeConfigFile(
    { api_key: "sk-plan", api_key_capabilities: ["image.generate"] },
    "company-plan",
  );
  const context = makeContext(["image", "generate"]);

  await runAuth(context);

  expect(context.client.exportApiCredential()?.token).toBe("sk-plan");
});

test("authStage 不为缺少 capability 字段的旧 token-plan 注入内置 preset", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-default", base_url: "https://default.example.com" });
  await writeConfigFile(
    { api_key: "sk-token-plan", base_url: "https://token-plan.example.com" },
    "token-plan",
  );

  const context = makeContext(["search", "web"], { config: "token-plan" });
  await runAuth(context);
  expect(context.client.exportApiCredential()).toMatchObject({
    token: "sk-token-plan",
    baseUrl: "https://token-plan.example.com",
  });
});

test("authStage 按命令 authCapability 选 capability:model 模式保留 token-plan,mcp 模式回退 default", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-default", base_url: "https://default.example.com" });
  await writeConfigFile(
    {
      api_key: "sk-token-plan",
      base_url: "https://token-plan.example.com",
      api_key_capabilities: ["text.chat"],
    },
    "token-plan",
  );
  const command = defineCommand({
    description: "test search",
    auth: "apiKey",
    flags: {
      mode: { type: "string", valueHint: "<mcp|model>", description: "search mode" },
    },
    authCapability: (flags) => (flags.mode === "mcp" ? "search.web" : "text.chat"),
    async run() {},
  });

  const modelContext = makeContext(["search", "web"], { config: "token-plan" }, {}, command);
  await runAuth(modelContext);
  expect(modelContext.client.exportApiCredential()).toMatchObject({
    token: "sk-token-plan",
    baseUrl: "https://token-plan.example.com",
  });

  const mcpContext = makeContext(["search", "web"], { config: "token-plan" }, {}, command);
  mcpContext.sources.flags = {}; // active_config, no explicit --config
  mcpContext.flags = { mode: "mcp" };
  await runAuth(mcpContext);
  expect(mcpContext.client.exportApiCredential()).toMatchObject({
    token: "sk-default",
    baseUrl: "https://default.example.com",
  });
});

test("authStage 在 --api-key 覆盖 Profile API Key 时跳过 capability fallback", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-default", base_url: "https://default.example.com" });
  await writeConfigFile(
    {
      api_key: "sk-plan",
      base_url: "https://plan.example.com",
      api_key_capabilities: ["image.generate"],
    },
    "company-plan",
  );
  const context = makeContext(["text", "chat"], {
    config: "company-plan",
    apiKey: "sk-flag",
    baseUrl: "https://flag.example.com",
  });
  context.settings.quiet = false;

  const captured = await captureStderr(() => runAuth(context));

  expect(captured.error).toBeUndefined();
  expect(captured.output).not.toContain("different sources");
  expect(captured.output).not.toContain("PROFILE_API_KEY_FALLBACK");
  expect(captured.output).not.toContain("does not support command");
  expect(context.client.exportApiCredential()).toMatchObject({
    token: "sk-flag",
    baseUrl: "https://flag.example.com",
    source: "flag",
  });
});

test("authStage fallback 准确描述 Profile 文件层降级，--quiet 保留警告", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-default" });
  await writeConfigFile(
    {
      language: "zh-CN",
      api_key: "sk-plan",
      api_key_capabilities: ["image.generate"],
    },
    "company-plan",
  );
  const visibleContext = makeContext(["text", "chat"]);
  visibleContext.settings.quiet = false;
  const visible = await captureStderr(() => runAuth(visibleContext));
  expect(visible.error).toBeUndefined();
  expect(visible.output).toContain(
    'Profile "company-plan" 不支持命令 "text chat"，本次将从 Profile "default" 读取 API Key 配置。',
  );
  expect(visible.output).not.toContain("正在使用");

  const quietContext = makeContext(["text", "chat"]);
  const quiet = await captureStderr(() => runAuth(quietContext));
  expect(quiet.error).toBeUndefined();
  expect(quiet.output).toContain("company-plan");
});

test("authStage 在 JSON 模式输出单行结构化 fallback warning", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-default" });
  await writeConfigFile(
    {
      language: "zh-CN",
      api_key: "sk-plan",
      api_key_capabilities: ["image.generate"],
    },
    "company-plan",
  );
  const context = makeContext(["text", "chat"]);
  context.settings.output = "json";
  context.settings.quiet = false;

  const captured = await captureStderr(() => runAuth(context));

  expect(captured.error).toBeUndefined();
  expect(captured.output.trim().split("\n")).toHaveLength(1);
  expect(JSON.parse(captured.output.trim())).toEqual({
    warning: {
      code: "PROFILE_API_KEY_FALLBACK",
      message:
        'Profile "company-plan" 不支持命令 "text chat"，本次将从 Profile "default" 读取 API Key 配置。',
      details: {
        profile: "company-plan",
        command_path: ["text", "chat"],
        fallback_profile: "default",
        credential_fields: ["api_key", "base_url"],
      },
    },
  });
});

test("authStage 拒绝单独用 DASHSCOPE_API_KEY 搭配 Profile 地址，不回退也不提示继续使用", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-default", base_url: "https://default.example.com" });
  await writeConfigFile(
    {
      api_key: "sk-plan",
      base_url: "https://plan.example.com",
      api_key_capabilities: ["image.generate"],
    },
    "company-plan",
  );
  const context = makeContext(
    ["text", "chat"],
    { config: "company-plan" },
    { DASHSCOPE_API_KEY: "sk-env" },
  );
  context.settings.quiet = false;

  const captured = await captureStderr(() => runAuth(context));

  expect(captured.error).toMatchObject({ reason: "missing-model-url" });
  expect(captured.output).toBe("");
});

test.each([
  {
    name: "--base-url",
    flags: { config: "company-plan", baseUrl: "https://flag.example.com" },
    env: {},
    expectedBaseUrl: "https://flag.example.com",
  },
  {
    name: "DASHSCOPE_BASE_URL",
    flags: { config: "company-plan" },
    env: { DASHSCOPE_BASE_URL: "https://env.example.com" },
    expectedBaseUrl: "https://env.example.com",
  },
])("authStage 在只有 $name 时不降级，但跨源会告警", async ({ flags, env, expectedBaseUrl }) => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-default", base_url: "https://default.example.com" });
  await writeConfigFile(
    {
      api_key: "sk-plan",
      base_url: "https://plan.example.com",
      api_key_capabilities: ["image.generate"],
    },
    "company-plan",
  );
  const context = makeContext(["text", "chat"], flags, env);
  context.settings.quiet = false;

  const captured = await captureStderr(() => runAuth(context));

  expect(captured.error).toBeUndefined();
  expect(captured.output).toContain("api_key and base_url are resolved from different sources");
  expect(captured.output).not.toContain("PROFILE_API_KEY_FALLBACK");
  expect(captured.output).not.toContain("does not support command");
  expect(context.client.exportApiCredential()).toMatchObject({
    token: "sk-plan",
    source: "config",
    baseUrl: expectedBaseUrl,
  });
});

test("authStage 在 api_key 与 base_url 跨源时输出告警，quiet 保留警告", async () => {
  useTempConfigDir();
  await writeConfigFile({
    language: "zh-CN",
    api_key: "sk-file",
    base_url: "https://file.example.com",
  });
  const visibleContext = makeContext(
    [],
    {},
    { DASHSCOPE_BASE_URL: "https://override.example.com" },
  );
  visibleContext.settings.quiet = false;
  const visible = await captureStderr(() => runAuth(visibleContext));
  expect(visible.error).toBeUndefined();
  expect(visible.output).toContain("警告:");
  expect(visible.output).toContain("api_key 和 base_url 来自不同配置源。");
  expect(visible.output).toContain("api_key ← 配置文件 (");
  expect(visible.output).toContain("base_url ← 环境变量 (DASHSCOPE_BASE_URL)");
  expect(visible.output).toContain("bl config show");

  const quietContext = makeContext([], {}, { DASHSCOPE_BASE_URL: "https://override.example.com" });
  const quiet = await captureStderr(() => runAuth(quietContext));
  expect(quiet.error).toBeUndefined();
  expect(quiet.output).toContain("api_key 和 base_url 来自不同配置源。");
});

test.each([false, true])("authStage 在 JSON 模式输出跨源结构化 warning quiet=%s", async (quiet) => {
  useTempConfigDir();
  await writeConfigFile({
    language: "en-US",
    api_key: "sk-file",
    base_url: "https://file.example.com",
  });
  const context = makeContext([], {}, { DASHSCOPE_BASE_URL: "https://override.example.com" });
  context.settings.output = "json";
  context.settings.quiet = quiet;

  const captured = await captureStderr(() => runAuth(context));

  expect(captured.error).toBeUndefined();
  expect(captured.output.trim().split("\n")).toHaveLength(1);
  const parsed = JSON.parse(captured.output.trim()) as {
    warning: {
      code: string;
      details: { api_key_source: string; base_url_source: string };
      message: string;
    };
  };
  expect(parsed.warning.code).toBe("API_KEY_BASE_URL_SOURCE_MISMATCH");
  expect(parsed.warning.details.api_key_source).toBe("config");
  expect(parsed.warning.details.base_url_source).toBe("env");
  expect(parsed.warning.message).toContain("different sources");
  expect(parsed.warning.message).toContain("bl config show");
});

test("authStage 同源或仅 key 时不发出跨源告警", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-file", base_url: "https://file.example.com" });

  const sameSource = makeContext([], {});
  sameSource.settings.quiet = false;
  const same = await captureStderr(() => runAuth(sameSource));
  expect(same.error).toBeUndefined();
  expect(same.output).toBe("");

  await writeConfigFile({ api_key: "sk-file" });
  const keyOnlyFresh = makeContext([], {}, { DASHSCOPE_API_KEY: "sk-env-only" });
  keyOnlyFresh.settings.quiet = false;
  const onlyKey = await captureStderr(() => runAuth(keyOnlyFresh));
  expect(onlyKey.error).toMatchObject({ reason: "missing-model-url" });
  expect(onlyKey.output).not.toContain("different sources");
  expect(onlyKey.output).not.toContain("不同配置源");
});

test("authStage fallback 展示空格分隔的叶子命令路径", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-default" });
  await writeConfigFile(
    { api_key: "sk-plan", api_key_capabilities: ["image.generate"] },
    "company-plan",
  );
  const context = makeContext(["speech", "synthesize"]);
  context.settings.quiet = false;

  const captured = await captureStderr(() => runAuth(context));

  expect(captured.error).toBeUndefined();
  expect(captured.output).toContain(
    'Profile "company-plan" does not support command "speech synthesize"; API Key settings will be read from Profile "default" for this run.',
  );
});

test("authStage fallback 后鉴权失败或 dry-run 时仍提供降级反馈", async () => {
  useTempConfigDir();
  await writeConfigFile({ base_url: "https://default.example.com" });
  await writeConfigFile(
    { api_key: "sk-plan", api_key_capabilities: ["image.generate"] },
    "company-plan",
  );

  const failedContext = makeContext(["text", "chat"]);
  failedContext.settings.quiet = false;
  const failed = await captureStderr(() => runAuth(failedContext));
  expect(String(failed.error)).toMatch(/No API key found/);
  expect(failed.output).toContain('command "text chat"');

  const dryRunContext = makeContext(["text", "chat"]);
  dryRunContext.settings.quiet = false;
  dryRunContext.settings.dryRun = true;
  const dryRun = await captureStderr(() => runAuth(dryRunContext));
  expect(dryRun.error).toBeUndefined();
  expect(dryRun.output).toContain('command "text chat"');
});

function defaultWorkspaceResponse() {
  const list = [
    { workspaceId: "ws-other", tenantId: 98, defaultAgent: false },
    { workspaceId: "ws-default", tenantId: 12345, defaultAgent: true, endpoint: workspaceHost },
  ];
  return Response.json({ data: { success: true, data: { list, total: list.length } } });
}

test.each([false, true])(
  "no uniquely marked default prevents creation (duplicates=%s)",
  async (duplicate) => {
    useTempConfigDir();
    await writeConfigFile({ access_token: "saved-console-token" }, "company-plan");
    const calls = mockWorkspaceCreation({ duplicate, marked: duplicate });
    const ctx = makeContext(["text", "chat"], undefined, { DO_NOT_TRACK: "1" });
    ctx.provisionModelKey = true;
    await expect(runAuth(ctx)).rejects.toThrow(/default workspace/);
    expect(calls).toEqual(["listMyWorkSpaces"]);
    expect(readConfigFile("company-plan").api_key).toBeUndefined();
  },
);

test("missing ordinary key is created through Zelda once for concurrent model calls", async () => {
  useTempConfigDir();
  await writeConfigFile({ access_token: "saved-console-token" }, "company-plan");
  const create = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const request = new URL(input instanceof Request ? input.url : input);
    if (request.searchParams.get("api")?.endsWith(".listMyWorkSpaces"))
      return defaultWorkspaceResponse();
    if (request.searchParams.get("api")?.endsWith(".loginInfo")) {
      return Response.json({ data: { success: true } });
    }
    expect(
      JSON.parse(new URLSearchParams(init?.body as string).get("params")!).Data.cornerstoneParam
        .switchAgent,
    ).toBe(12345);
    expect(request.searchParams.get("api")).toBe(
      "zeldaEasy.bailian-dash-workspace.api-key.createApiKey4AgentV4",
    );
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer saved-console-token");
    return Response.json({
      data: {
        success: true,
        DataV2: {
          data: {
            success: true,
            data: { key: "sk-fixture-model-key", workspace_id: "ws-default" },
          },
        },
      },
    });
  });
  const first = makeContext(["text", "chat"]);
  first.provisionModelKey = true;
  const second = makeContext(["text", "chat"]);
  second.provisionModelKey = true;
  await Promise.all([runAuth(first), runAuth(second)]);
  expect(
    create.mock.calls.filter(([input]) =>
      (input instanceof Request ? input.url : input.toString()).includes("createApiKey4AgentV4"),
    ),
  ).toHaveLength(1);
  expect(first.client.exportApiCredential()?.token).toBe("sk-fixture-model-key");
  expect(second.client.exportApiCredential()?.token).toBe("sk-fixture-model-key");
  expect(first.client.baseUrl).toBe("https://" + workspaceHost);
  expect(second.client.baseUrl).toBe(first.client.baseUrl);
  expect(readConfigFile("company-plan")).toMatchObject({
    api_key: "sk-fixture-model-key",
    base_url: "https://" + workspaceHost,
    access_token: "saved-console-token",
    _model_key_origin: { origin: "https://dashscope.aliyuncs.com" },
  });
});

const workspaceHost = "server-assigned-02.cn-beijing.maas.aliyuncs.com";
test.each(["", "trial.cn-beijing.maas.aliyuncs.com", workspaceHost])(
  "built-in services require a valid endpoint before creating a Key (%s)",
  async (endpoint) => {
    useTempConfigDir();
    await writeConfigFile(
      { access_token: "saved-console-token", workspace_id: "ws_wfixture" },
      "company-plan",
    );
    const calls = mockWorkspaceCreation({ endpoint });
    for (let run = 0; run < 2; run++) {
      const ctx = makeContext(["mcp", "call"], { config: "company-plan" }, { DO_NOT_TRACK: "1" });
      ctx.provisionModelKey = true;
      if (endpoint !== workspaceHost) {
        await expect(runAuth(ctx)).rejects.toThrow(/Invalid workspace endpoint/);
        expect(calls).toEqual(["listMyWorkSpaces"]);
        const saved = readConfigFile("company-plan");
        expect(saved.api_key).toBeUndefined();
        expect(saved.base_url).toBeUndefined();
        return;
      }
      await runAuth(ctx);
      expect(ctx.client.exportApiCredential()?.token).toBe("sk-test.part-2.fixture");
      expect(ctx.client.url("/api", () => "https://service.example.test")).toBe(
        "https://" + endpoint + "/api",
      );
    }
    expect(calls).toEqual(["listMyWorkSpaces", "createApiKey4AgentV4"]);
  },
);

test("capability fallback provisions only the effective default Profile", async () => {
  useTempConfigDir();
  await writeConfigFile({ access_token: "saved-console-token", workspace_id: "ws_wfixture" });
  await writeConfigFile(
    { api_key: "sk-other-key", api_key_capabilities: ["text.chat"] },
    "company-plan",
  );
  const calls = mockWorkspaceCreation();
  const ctx = makeContext(["text", "translate"], undefined, { DO_NOT_TRACK: "1" });
  ctx.provisionModelKey = true;
  await runAuth(ctx);
  expect(ctx.client.exportApiCredential()).toMatchObject({
    token: "sk-test.part-2.fixture",
    baseUrl: "https://" + workspaceHost,
  });
  expect(calls).toEqual(["listMyWorkSpaces", "createApiKey4AgentV4"]);
  expect(readConfigFile("company-plan").api_key).toBe("sk-other-key");
  expect(readConfigFile().api_key).toBe("sk-test.part-2.fixture");
});

test.each([false, "optional"] as const)(
  "local or optional operations never create a Key (%s)",
  async (requirement) => {
    useTempConfigDir();
    await writeConfigFile(
      { access_token: "saved-console-token", workspace_id: "ws_wfixture" },
      "company-plan",
    );
    const calls = mockWorkspaceCreation();
    const ctx = makeContext(
      ["skill", "add"],
      { config: "company-plan" },
      { DO_NOT_TRACK: "1" },
      defineCommand({
        auth: "apiKey",
        description: "local",
        requiresApiKey: () => requirement,
        async run() {},
      }),
    );
    ctx.provisionModelKey = true;
    await runAuth(ctx);
    expect(calls).toEqual([]);
    expect(readConfigFile("company-plan").api_key).toBeUndefined();
  },
);

test("service routing runs before provisioning and shares the selected flags with auth", async () => {
  useTempConfigDir();
  await writeConfigFile({ access_token: "saved-console-token" }, "company-plan");
  const requests = vi
    .spyOn(httpTransport, "fetch")
    .mockRejectedValue(new Error("Unexpected request"));
  const command = defineCommand({
    auth: "apiKey",
    description: "regional service",
    flags: { anonymous: { type: "switch", description: "public catalog" } },
    requiresApiKey: (flags) => !flags.anonymous,
    resolveApiTarget({ flags, workspaceId }) {
      if (workspaceId === "public") return { flags: { ...flags, anonymous: true } };
      return undefined;
    },
    async run() {},
  });
  const anonymous = makeContext(
    ["catalog"],
    { config: "company-plan" },
    {
      DASHSCOPE_BASE_URL: "https://public.cn-beijing.maas.aliyuncs.com",
      BAILIAN_WORKSPACE_ID: "ws-console",
    },
    command,
  );
  anonymous.provisionModelKey = true;
  await runAuth(anonymous);
  expect(anonymous.flags.anonymous).toBe(true);
  expect(anonymous.client.exportApiCredential()).toBeUndefined();
  expect(requests).not.toHaveBeenCalled();
  expect(readConfigFile("company-plan").api_key).toBeUndefined();
});

const independentEndpointCommand = defineCommand({
  description: "fixture",
  auth: "apiKey",
  flags: { url: { type: "string", valueHint: "<url>", description: "MCP address" } },
  apiKeyEndpoint: (flags) => flags.url,
  async run() {},
});

test("an explicit MCP destination never receives an automatically issued Key", async () => {
  useTempConfigDir();
  await writeConfigFile(
    { access_token: "saved-console-token", workspace_id: "ws_wfixture" },
    "company-plan",
  );
  const calls = mockWorkspaceCreation();
  const ctx = makeContext(
    ["mcp", "call"],
    { config: "company-plan" },
    { DO_NOT_TRACK: "1" },
    independentEndpointCommand,
  );
  ctx.flags.url = "https://external.example.test/mcp";
  ctx.provisionModelKey = true;
  await expect(runAuth(ctx)).rejects.toThrow("No API key found");
  expect(calls).toEqual([]);
});

test("a host without provisioning enabled cannot implicitly provision a model key", async () => {
  useTempConfigDir();
  await writeConfigFile({ access_token: "saved-console-token" }, "company-plan");
  const create = vi.spyOn(httpTransport, "fetch");
  await expect(runAuth(makeContext(["mcp", "call"]))).rejects.toThrow("No API key found");
  expect(create).not.toHaveBeenCalled();
});

test("Zelda key creation retries one transient failure and shares its cooldown with later invocations", async () => {
  useTempConfigDir();
  await writeConfigFile({ access_token: "saved-console-token" }, "company-plan");
  const create = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    if ((input instanceof Request ? input.url : input.toString()).includes("listMyWorkSpaces"))
      return defaultWorkspaceResponse();
    throw new TypeError("connection lost");
  });
  const invoke = () => {
    const ctx = makeContext(["text", "chat"], { config: "company-plan" }, { DO_NOT_TRACK: "1" });
    ctx.provisionModelKey = true;
    return runAuth(ctx);
  };
  await expect(invoke()).rejects.toThrow("connection lost");
  await expect(invoke()).rejects.toThrow(/cooldown|retry in/i);
  expect(
    create.mock.calls.filter(([input]) =>
      (input instanceof Request ? input.url : input.toString()).includes("createApiKey4AgentV4"),
    ),
  ).toHaveLength(2);
  expect(readConfigFile("company-plan").api_key).toBeUndefined();
});

test.each(["https://trial.cn-beijing.maas.aliyuncs.com", "https://dashscope.aliyuncs.com"])(
  "an existing key on %s does not require Console provisioning",
  async (base_url) => {
    useTempConfigDir();
    await writeConfigFile(
      { api_key: "sk-existing", access_token: "saved-console-token", base_url },
      "company-plan",
    );
    const fetch = vi
      .spyOn(httpTransport, "fetch")
      .mockRejectedValue(new Error("unexpected request"));
    const ctx = makeContext(["speech", "generate"], { config: "company-plan" }, {});
    ctx.provisionModelKey = true;
    await runAuth(ctx);
    expect(ctx.client.baseUrl).toBe(base_url);
    expect(fetch).not.toHaveBeenCalled();
  },
);

function mockWorkspaceCreation(
  options: {
    endpoint?: string;
    returnedId?: string;
    key?: string;
    marked?: boolean;
    duplicate?: boolean;
    renewTarget?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const workspace = {
    workspaceId: "ws_wfixture",
    tenantId: "12345",
    defaultAgent: options.marked ?? false,
    endpoint: options.endpoint ?? workspaceHost,
  };
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (options.renewTarget && url.pathname.endsWith("/generateAccessToken")) {
      calls.push("exchange");
      return Response.json({ cliAccessToken: "renewed-target-token" });
    }
    const authorization = new Headers(init?.headers).get("authorization");
    const api = url.searchParams.get("api")?.split(".").at(-1);
    const data = JSON.parse(new URLSearchParams(init?.body as string).get("params")!).Data;
    calls.push(String(api));
    if (api === "listMyWorkSpaces") {
      if (options.renewTarget) expect(authorization).toBe("Bearer old-console-token");
      expect(data.reqDTO).toEqual({ pageNo: 1, pageSize: 100 });
      const list = options.duplicate ? [workspace, workspace] : [workspace];
      return Response.json({ data: { success: true, data: { list, total: list.length } } });
    }
    expect(api).toBe("createApiKey4AgentV4");
    expect(data.cornerstoneParam.switchAgent).toBe(12345);
    expect(data.reqDTO).toEqual({ description: "bl CLI", authSetModel: { authSetMode: "All" } });
    expect(data.description).toBeUndefined();
    if (options.renewTarget) {
      if (authorization === "Bearer old-console-token")
        return Response.json({
          data: { success: false, errorCode: "BailianGateway.Login.NotLogined" },
        });
      expect(authorization).toBe("Bearer renewed-target-token");
    }
    return Response.json({
      data: {
        success: true,
        data: {
          key: options.key ?? "sk-test.part-2.fixture",
          workspace_id: options.returnedId ?? workspace.workspaceId,
        },
      },
    });
  });
  return calls;
}

test.each([
  ["domestic", "cn-beijing", "https://dashscope.aliyuncs.com", true],
  ["international", "ap-southeast-1", "https://dashscope-intl.aliyuncs.com", true],
  ["international", "ap-southeast-1", "https://dashscope-intl.aliyuncs.com", false],
] as const)(
  "create a key only after clearing the saved %s URL (expected %s, URL %s, explicit region %s)",
  async (site, region, baseUrl, explicitRegion) => {
    useTempConfigDir();
    const profile = "company-plan";
    await writeConfigFile(
      {
        access_token: "saved-console-token",
        workspace_id: "ws_wfixture",
        console_site: site,
        ...(explicitRegion ? { console_region: region } : {}),
      },
      profile,
    );
    const config = makeConfigStore(profile);
    await config.write({ base_url: baseUrl });
    const endpoint = "server-assigned-02." + region + ".maas.aliyuncs.com";
    const calls = mockWorkspaceCreation({ endpoint });
    const invoke = async (flags: Partial<SourceFlags> = {}) => {
      const ctx = makeContext(
        ["text", "chat"],
        { config: profile, ...flags },
        { DO_NOT_TRACK: "1" },
      );
      ctx.provisionModelKey = true;
      await runAuth(ctx);
      expect(ctx.client.exportApiCredential()?.token).toBe("sk-test.part-2.fixture");
      return ctx.client.url("/api/v1/test");
    };
    await expect(invoke()).rejects.toMatchObject({ reason: "missing-api-key" });
    expect(readConfigFile(profile).base_url).toBe(baseUrl);
    expect(calls).toEqual([]);
    await config.unset(["base_url"]);
    const createdUrl = "https://" + endpoint;
    expect(await invoke()).toBe(createdUrl + "/api/v1/test");
    expect(readConfigFile(profile)).toMatchObject({
      base_url: createdUrl,
      api_key: "sk-test.part-2.fixture",
    });
    expect(await invoke()).toBe(createdUrl + "/api/v1/test");
    expect(calls).toEqual(["listMyWorkSpaces", "createApiKey4AgentV4"]);
  },
);

test.each(["login", "set", "unset", "manual-url"])(
  "changing an automatic pair via %s only drops a generated address",
  async (action) => {
    useTempConfigDir();
    const config = "company-plan";
    await writeConfigFile(
      { access_token: "saved-console-token", workspace_id: "ws_wfixture" },
      config,
    );
    mockWorkspaceCreation();
    const context = makeContext(["text", "chat"], { config }, { DO_NOT_TRACK: "1" });
    context.provisionModelKey = true;
    await runAuth(context);
    expect(readConfigFile(config).base_url).toBe("https://" + workspaceHost);
    const store = makeConfigStore(config);
    const proxy = "https://proxy.example.test";
    if (action === "manual-url") await store.write({ base_url: proxy });
    if (action === "login") await context.authStore.login({ api_key: "sk-replacement" });
    else if (action === "unset") await store.unset(["api_key"]);
    else await store.write({ api_key: "sk-replacement" });
    const saved = readConfigFile(config);
    expect(saved.api_key).toBe(action === "unset" ? undefined : "sk-replacement");
    expect(saved.base_url).toBe(action === "manual-url" ? proxy : undefined);
    expect(saved._model_key_origin).toBeUndefined();
  },
);

test.each(["flag", "env", "profile"])(
  "workspace from %s scopes creation and reuses the V4 key and official endpoint",
  async (source) => {
    useTempConfigDir();
    const workspace_id = source === "profile" ? "ws_wfixture" : "ws-other";
    await writeConfigFile(
      { access_token: "saved-console-token", workspace_id, console_switch_agent: 998 },
      "company-plan",
    );
    const calls = mockWorkspaceCreation();
    for (let run = 0; run < 2; run++) {
      const ctx = makeContext(
        ["text", "chat"],
        { config: "company-plan" },
        {
          DO_NOT_TRACK: "1",
          BAILIAN_WORKSPACE_ID:
            source === "profile" ? undefined : source === "env" ? "ws_wfixture" : "ws-env",
        },
      );
      ctx.provisionModelKey = true;
      if (source === "flag") ctx.flags.workspaceId = "ws_wfixture";
      await runAuth(ctx);
      expect(ctx.client.exportApiCredential()).toMatchObject({
        token: "sk-test.part-2.fixture",
        baseUrl: "https://" + workspaceHost,
      });
      expect(
        ctx.client.url("/api/v1/test", () => "https://ws_wfixture.cn-beijing.maas.aliyuncs.com"),
      ).toBe("https://" + workspaceHost + "/api/v1/test");
    }
    expect(calls).toEqual(["listMyWorkSpaces", "createApiKey4AgentV4"]);
    expect(readConfigFile("company-plan")).toMatchObject({
      api_key: "sk-test.part-2.fixture",
      workspace_id,
      console_switch_agent: 998,
    });
  },
);

test.each([
  { options: { duplicate: true }, creates: 0 },
  { options: { endpoint: "https://" + workspaceHost + ".invalid" }, creates: 0 },
  { options: { endpoint: "other.ap-southeast-1.maas.aliyuncs.com" }, creates: 0 },
  { options: { endpoint: "http://" + workspaceHost }, creates: 0 },
  { options: { endpoint: "token-plan.cn-beijing.maas.aliyuncs.com" }, creates: 0 },
  { options: { endpoint: workspaceHost + "/path" }, creates: 0 },
  { options: { endpoint: "other@" + workspaceHost }, creates: 0 },
  { options: { endpoint: "" }, creates: 0 },
  { options: { returnedId: "ws-other" }, creates: 1 },
  { options: { key: "sk-masked.****" }, creates: 1 },
  { options: { key: "sk-sp-tokenplan.part" }, creates: 1 },
])("workspace creation fails closed for $options", async ({ options, creates }) => {
  useTempConfigDir();
  await writeConfigFile({ access_token: "saved-console-token" }, "company-plan");
  const calls = mockWorkspaceCreation(options);
  const ctx = makeContext(["text", "chat"], { config: "company-plan" }, { DO_NOT_TRACK: "1" });
  ctx.provisionModelKey = true;
  ctx.flags.workspaceId = "ws_wfixture";
  await expect(runAuth(ctx)).rejects.toThrow(/workspace|ordinary model API key/i);
  expect(calls).toEqual(["listMyWorkSpaces", ...(creates ? ["createApiKey4AgentV4"] : [])]);
  expect(readConfigFile("company-plan").api_key).toBeUndefined();
});

test("a bound workspace stays with its endpoint until --base-url selects a different workspace", async () => {
  useTempConfigDir();
  const config = "company-plan";
  await writeConfigFile(
    { access_token: "saved-console-token", workspace_id: "ws_wfixture" },
    config,
  );
  const calls = mockWorkspaceCreation();
  const invoke = async (baseUrl?: string, workspace?: string) => {
    const context = makeContext(
      ["text", "chat"],
      { config, baseUrl },
      { DO_NOT_TRACK: "1", BAILIAN_WORKSPACE_ID: workspace },
    );
    context.provisionModelKey = true;
    await runAuth(context);
    return { origin: context.client.baseUrl, workspace: context.client.modelWorkspaceId };
  };
  const expected = { origin: "https://" + workspaceHost, workspace: "ws_wfixture" };
  expect(await invoke()).toEqual(expected);
  expect(await invoke(undefined, "ws-other")).toEqual(expected);
  const override = "https://ws-next.us-east-1.maas.aliyuncs.com";
  expect(await invoke(override, "ws-other")).toEqual({ origin: override, workspace: "ws-next" });
  expect(await invoke()).toEqual(expected);
  expect(calls).toEqual(["listMyWorkSpaces", "createApiKey4AgentV4"]);
});

test("the saved workspace endpoint does not override another Key, workspace or custom URL", async () => {
  useTempConfigDir();
  await writeConfigFile(
    { access_token: "saved-console-token", workspace_id: "ws_wfixture" },
    "company-plan",
  );
  const calls = mockWorkspaceCreation();
  const invoke = async (flags: Partial<SourceFlags>) => {
    const ctx = makeContext(
      ["text", "chat"],
      { config: "company-plan", ...flags },
      { DO_NOT_TRACK: "1" },
    );
    ctx.provisionModelKey = true;
    await runAuth(ctx);
    return ctx.client.exportApiCredential();
  };
  expect((await invoke({}))?.baseUrl).toBe("https://" + workspaceHost);
  await expect(invoke({ apiKey: "sk-replacement" })).rejects.toMatchObject({
    reason: "missing-model-url",
  });
  await expect(invoke({ workspaceId: "ws-other" })).rejects.toThrow(/conflicts/);
  expect((await invoke({ baseUrl: "https://proxy.example.test" }))?.baseUrl).toBe(
    "https://proxy.example.test",
  );
  expect(calls).toEqual(["listMyWorkSpaces", "createApiKey4AgentV4"]);
});

test.each(["custom-url", "dry-run", "pre-release"])(
  "workspace selection does not enable provisioning in %s",
  async (mode) => {
    useTempConfigDir();
    await writeConfigFile(
      { access_token: "saved-console-token", workspace_id: "ws_wfixture" },
      "company-plan",
    );
    const calls = mockWorkspaceCreation();
    const ctx = makeContext(["text", "chat"], {
      config: "company-plan",
      baseUrl: mode === "custom-url" ? "https://proxy.example.test" : undefined,
    });
    ctx.provisionModelKey = true;
    if (mode === "dry-run") ctx.settings.dryRun = true;
    if (mode === "pre-release") ctx.settings.preControlPlane = {};
    if (mode === "dry-run") await runAuth(ctx);
    else await expect(runAuth(ctx)).rejects.toThrow("No API key found");
    expect(calls).toEqual([]);
    expect(readConfigFile("company-plan").api_key).toBeUndefined();
  },
);

test.each([undefined, "https://dashscope.aliyuncs.com"])(
  "manual Key resolves locally without accessing Console (saved default=%s)",
  async (base_url) => {
    useTempConfigDir();
    await writeConfigFile(
      {
        access_token: "saved-console-token",
        workspace_id: "ws_wfixture",
      },
      "company-plan",
    );
    const login = makeContext(["text", "chat"], { config: "company-plan" });
    await login.authStore.login({
      api_key: "sk-existing",
      base_url,
    });
    const calls = mockWorkspaceCreation({ endpoint: "https://" + workspaceHost + "/" });
    for (let i = 0; i < 2; i++) {
      const ctx = makeContext(["text", "chat"], { config: "company-plan" }, { DO_NOT_TRACK: "1" });
      ctx.provisionModelKey = true;
      await runAuth(ctx);
      expect(ctx.client.exportApiCredential()).toMatchObject({
        token: "sk-existing",
        baseUrl: base_url ?? "https://trial.cn-beijing.maas.aliyuncs.com",
      });
    }
    expect(calls).toEqual([]);
  },
);

test("Key with a workspace ID resolves locally without probing Console", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-existing", workspace_id: "ws_wfixture" }, "company-plan");
  const calls = mockWorkspaceCreation();
  const ctx = makeContext(
    ["text", "chat"],
    { config: "company-plan" },
    {},
    defineCommand({
      description: "fixture",
      auth: "apiKey",
      async run() {},
    }),
  );
  ctx.provisionModelKey = true;
  await runAuth(ctx);
  expect(ctx.client.exportApiCredential()?.baseUrl).toBe(
    "https://trial.cn-beijing.maas.aliyuncs.com",
  );
  expect(ctx.client.modelWorkspaceId).toBeUndefined();
  expect(ctx.settings.workspaceId).toBe("ws_wfixture");
  expect(calls).toEqual([]);
});

test.each([true, false])(
  "a saved public URL takes precedence over a workspace ID (preview %s)",
  async (preview) => {
    useTempConfigDir();
    await writeConfigFile(
      {
        api_key: "sk-existing",
        workspace_id: "ws_wfixture",
        base_url: "https://dashscope.aliyuncs.com",
      },
      "company-plan",
    );
    const ctx = makeContext(
      ["text", "chat"],
      { config: "company-plan" },
      {},
      defineCommand({
        description: "fixture",
        auth: "apiKey",
        async run() {},
      }),
    );
    ctx.provisionModelKey = true;
    ctx.settings.dryRun = preview;
    await runAuth(ctx);
    expect(ctx.client.baseUrl).toBe("https://dashscope.aliyuncs.com");
  },
);

function nestedZeldaFailure(failure: Record<string, unknown>, retryAfter?: string) {
  return Response.json(
    {
      requestId: "fixture-request",
      data: {
        success: true,
        DataV2: { ret: ["SUCCESS::ok"], data: { success: false, ...failure } },
      },
    },
    { headers: retryAfter ? { "Retry-After": retryAfter } : undefined },
  );
}

test.each([
  { errorCode: "Throttling", retryAfter: undefined, attempts: 2 },
  { errorCode: "TooManyRequests.User", retryAfter: "3600", attempts: 1 },
])(
  "nested $errorCode respects Retry-After and cross-command cooldown",
  async ({ errorCode, retryAfter, attempts }) => {
    useTempConfigDir();
    await writeConfigFile({ access_token: "saved-console-token" }, "company-plan");
    const create = vi
      .spyOn(httpTransport, "fetch")
      .mockImplementation(async (input) =>
        (input instanceof Request ? input.url : input.toString()).includes("listMyWorkSpaces")
          ? defaultWorkspaceResponse()
          : nestedZeldaFailure({ errorCode, errorMsg: "limit reached" }, retryAfter),
      );
    const invoke = () => {
      const ctx = makeContext(["text", "chat"], { config: "company-plan" }, { DO_NOT_TRACK: "1" });
      ctx.provisionModelKey = true;
      return runAuth(ctx);
    };
    await expect(invoke()).rejects.toMatchObject({
      message: expect.stringContaining("limit reached"),
      api: { apiCode: errorCode, requestId: "fixture-request" },
    });
    expect(
      create.mock.calls.filter(([input]) =>
        (input instanceof Request ? input.url : input.toString()).includes("createApiKey4AgentV4"),
      ),
    ).toHaveLength(attempts);
    await expect(invoke()).rejects.toThrow(/cooldown|retry in/i);
    expect(
      create.mock.calls.filter(([input]) =>
        (input instanceof Request ? input.url : input.toString()).includes("createApiKey4AgentV4"),
      ),
    ).toHaveLength(attempts);
    expect(readConfigFile("company-plan").api_key).toBeUndefined();
  },
);

test("nested throttling can recover on the single allowed retry", async () => {
  useTempConfigDir();
  await writeConfigFile({ access_token: "saved-console-token" }, "company-plan");
  const create = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValueOnce(defaultWorkspaceResponse())
    .mockResolvedValueOnce(nestedZeldaFailure({ code: "Throttling.User" }))
    .mockResolvedValueOnce(
      Response.json({
        data: { success: true, data: { key: "sk-fixture-retry", workspace_id: "ws-default" } },
      }),
    );
  const ctx = makeContext(["text", "chat"], { config: "company-plan" }, { DO_NOT_TRACK: "1" });
  ctx.provisionModelKey = true;
  await runAuth(ctx);
  expect(
    create.mock.calls.filter(([input]) =>
      (input instanceof Request ? input.url : input.toString()).includes("createApiKey4AgentV4"),
    ),
  ).toHaveLength(2);
  expect(readConfigFile("company-plan").api_key).toBe("sk-fixture-retry");
});

test("Zelda rate limiting retries within the same invocation and saves the ordinary key", async () => {
  useTempConfigDir();
  await writeConfigFile({ access_token: "saved-console-token" }, "company-plan");
  const create = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValueOnce(defaultWorkspaceResponse())
    .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
    .mockResolvedValueOnce(
      Response.json({
        data: {
          success: true,
          DataV2: {
            data: {
              success: true,
              data: { key: "sk-fixture-retry", workspace_id: "ws-default" },
            },
          },
        },
      }),
    );
  const invoke = () => {
    const ctx = makeContext(["text", "chat"], { config: "company-plan" }, { DO_NOT_TRACK: "1" });
    ctx.provisionModelKey = true;
    return runAuth(ctx);
  };
  await invoke();
  expect(
    create.mock.calls.filter(([input]) =>
      (input instanceof Request ? input.url : input.toString()).includes("createApiKey4AgentV4"),
    ),
  ).toHaveLength(2);
  expect(readConfigFile("company-plan").api_key).toBe("sk-fixture-retry");
});

test.each(["outer", "nested"])(
  "%s NotLogined stops key creation until the next invocation renews the token",
  async (layer) => {
    useTempConfigDir();
    await writeConfigFile(
      {
        access_token: "old-console-token",
        console_switch_agent: 12345,
        access_key_id: "fixture-ak",
        access_key_secret: "fixture-sk",
      },
      "company-plan",
    );
    const calls: string[] = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
      const request = new URL(input instanceof Request ? input.url : input);
      if (request.pathname.endsWith("/generateAccessToken")) {
        calls.push("exchange");
        return Response.json({ cliAccessToken: "fresh-console-token" });
      }
      if (request.searchParams.get("api")?.endsWith(".listMyWorkSpaces"))
        return defaultWorkspaceResponse();
      expect(request.searchParams.get("api")).toContain("createApiKey4AgentV4");
      const authorization = new Headers(init?.headers).get("authorization");
      calls.push(authorization ?? "");
      if (authorization === "Bearer old-console-token")
        return layer === "nested"
          ? nestedZeldaFailure({ errorCode: "BailianGateway.Login.NotLogined" })
          : Response.json({
              data: { success: false, errorCode: "BailianGateway.Login.NotLogined" },
            });
      expect(readConfigFile("company-plan").access_token).toBe("fresh-console-token");
      return Response.json({
        data: {
          success: true,
          DataV2: {
            data: {
              success: true,
              data: { key: "sk-fixture-renewed", workspace_id: "ws-default" },
            },
          },
        },
      });
    });
    const invoke = () => {
      const ctx = makeContext(["text", "chat"], { config: "company-plan" }, { DO_NOT_TRACK: "1" });
      ctx.provisionModelKey = true;
      return runAuth(ctx);
    };
    await expect(invoke()).rejects.toMatchObject({ reason: "expired-console-session" });
    expect(calls).toEqual(["Bearer old-console-token"]);
    await invoke();
    expect(calls).toEqual(["Bearer old-console-token", "exchange", "Bearer fresh-console-token"]);
    expect(readConfigFile("company-plan")).toMatchObject({
      access_token: "fresh-console-token",
      api_key: "sk-fixture-renewed",
    });
  },
);

test("workspace discovery and key creation may use different Console Tokens after renewal", async () => {
  useTempConfigDir();
  await writeConfigFile(
    {
      access_token: "old-console-token",
      access_key_id: "fixture-ak",
      access_key_secret: "fixture-sk",
      workspace_id: "ws_wfixture",
    },
    "company-plan",
  );
  const calls = mockWorkspaceCreation({ renewTarget: true });
  const invoke = async () => {
    const ctx = makeContext(["text", "chat"], { config: "company-plan" }, { DO_NOT_TRACK: "1" });
    ctx.provisionModelKey = true;
    await runAuth(ctx);
    return ctx.client.exportApiCredential()?.token;
  };
  await expect(invoke()).rejects.toMatchObject({ reason: "expired-console-session" });
  expect(calls).toEqual(["listMyWorkSpaces", "createApiKey4AgentV4"]);
  expect(await invoke()).toBe("sk-test.part-2.fixture");
  expect(readConfigFile("company-plan")).toMatchObject({
    access_token: "old-console-token",
    workspace_id: "ws_wfixture",
    api_key: "sk-test.part-2.fixture",
  });
  expect(await invoke()).toBe("sk-test.part-2.fixture");
  expect(calls).toEqual([
    "listMyWorkSpaces",
    "createApiKey4AgentV4",
    "listMyWorkSpaces",
    "exchange",
    "createApiKey4AgentV4",
  ]);
});

test.each(["manual", "automatic"])(
  "key persistence respects a concurrent %s Console Token change",
  async (change) => {
    useTempConfigDir();
    const file = {
      access_token: "original-token",
      access_key_id: "fixture-ak",
      access_key_secret: "fixture-sk",
    };
    await writeConfigFile(file, "company-plan");
    const ctx = makeContext(["text", "chat"], { config: "company-plan" }, { DO_NOT_TRACK: "1" });
    ctx.provisionModelKey = true;
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.searchParams.get("api")?.endsWith(".listMyWorkSpaces"))
        return defaultWorkspaceResponse();
      expect(url.searchParams.get("api")).toContain("createApiKey4AgentV4");
      await writeConfigFile(
        {
          ...file,
          access_token: "replacement-token",
          _console_token_signer:
            change === "automatic"
              ? consoleTokenSignerBinding("replacement-token", {
                  accessKeyId: file.access_key_id,
                  accessKeySecret: file.access_key_secret,
                })
              : undefined,
        },
        "company-plan",
      );
      return Response.json({
        data: { success: true, data: { key: "sk-fixture-created", workspace_id: "ws-default" } },
      });
    });
    if (change === "manual") {
      await expect(runAuth(ctx)).rejects.toMatchObject({ reason: "changed-openapi-identity" });
      expect(readConfigFile("company-plan").api_key).toBeUndefined();
    } else {
      await runAuth(ctx);
      expect(readConfigFile("company-plan").api_key).toBe("sk-fixture-created");
    }
    expect(readConfigFile("company-plan").access_token).toBe("replacement-token");
  },
);

test.each(
  (["waiting", "before-send", "saving"] as const).flatMap((phase) => [
    { phase, change: "console and key" },
    { phase, change: "key only" },
  ]),
)(
  "automatic key creation cannot adopt a manual change ($change) while $phase",
  async ({ phase, change }) => {
    useTempConfigDir();
    const base_url = "https://dashscope.aliyuncs.com";
    await writeConfigFile({ access_token: "account-a" }, "company-plan");
    const ctx = makeContext(
      ["text", "chat"],
      { config: "company-plan" },
      { DO_NOT_TRACK: phase === "before-send" ? "0" : "1" },
    );
    ctx.provisionModelKey = true;
    const expectedToken = change === "key only" ? "account-a" : "account-b";
    const replaceProfile = () =>
      change === "key only"
        ? makeAuthStore(ctx.sources).login({ api_key: "sk-other-account", base_url })
        : writeConfigFile(
            { access_token: expectedToken, api_key: "sk-other-account", base_url },
            "company-plan",
          );
    if (phase === "waiting") await replaceProfile();
    const requests = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
      const request = new URL(input instanceof Request ? input.url : input);
      if (request.searchParams.get("api")?.endsWith(".listMyWorkSpaces"))
        return defaultWorkspaceResponse();
      await replaceProfile();
      if (request.searchParams.get("api")?.endsWith(".loginInfo"))
        return Response.json({ data: { success: true } });
      return Response.json({
        data: {
          success: true,
          DataV2: {
            data: { success: true, data: { key: "sk-created", workspace_id: "ws-default" } },
          },
        },
      });
    });
    await expect(runAuth(ctx)).rejects.toMatchObject({ reason: "changed-openapi-identity" });
    expect(requests).toHaveBeenCalledTimes(phase === "waiting" ? 0 : 2);
    expect(readConfigFile("company-plan")).toMatchObject({
      access_token: expectedToken,
      api_key: "sk-other-account",
    });
  },
);

test.each([true, false])(
  "model flags fail closed on empty values, even with saved credentials (preview %s)",
  async (dryRun) => {
    useTempConfigDir();
    await writeConfigFile({ api_key: "sk-stored", base_url: "https://saved.example" });
    for (const flags of [
      { apiKey: "" },
      { apiKey: "  " },
      { baseUrl: "" },
      { baseUrl: "   " },
      { apiKey: "sk-explicit" },
    ]) {
      const ctx = makeContext(["text", "chat"], { ...flags, dryRun });
      await expect(runAuth(ctx)).rejects.toThrow(/--api-key|--base-url/i);
    }
    const injected = makeContext(
      ["text", "chat"],
      { dryRun },
      { DASHSCOPE_API_KEY: "sk-from-env" },
    );
    await expect(runAuth(injected)).rejects.toThrow(/DASHSCOPE_BASE_URL/);
  },
);

test("a static preview accepts a URL alone and never provisions a Key", async () => {
  useTempConfigDir();
  const ctx = makeContext(["text", "chat"], {
    dryRun: true,
    baseUrl: "https://configured.example",
  });
  ctx.provisionModelKey = true;
  const request = vi.spyOn(httpTransport, "fetch");
  await runAuth(ctx);
  expect(ctx.client.baseUrl).toBe("https://configured.example");
  expect(request).not.toHaveBeenCalled();
});

test.each(["tools", "call"])(
  "explicit MCP %s ignores irrelevant URL overrides before Profile choice",
  async (name) => {
    useTempConfigDir();
    await writeConfigFile({ api_key: "sk-default" });
    await writeConfigFile(
      { api_key: "sk-plan", api_key_capabilities: ["text.chat"] },
      "company-plan",
    );
    const ctx = makeContext(
      ["mcp", name],
      undefined,
      {
        DASHSCOPE_BASE_URL: "https://irrelevant.example",
      },
      independentEndpointCommand,
    );
    ctx.sources.flags.baseUrl = "bad-url";
    ctx.flags.url = "https://external.example.test/path?secret=never";
    await runAuth(ctx);
    expect(ctx.client.exportApiCredential()).toMatchObject({
      token: "sk-default",
      baseUrl: "https://external.example.test",
    });
  },
);

test("whitespace in environment URL does not disable a Profile fallback", async () => {
  useTempConfigDir();
  await writeConfigFile({ api_key: "sk-default" });
  await writeConfigFile(
    { api_key: "sk-plan", api_key_capabilities: ["text.chat"] },
    "company-plan",
  );
  const ctx = makeContext(["video", "generate"], undefined, { DASHSCOPE_BASE_URL: "   " });
  await runAuth(ctx);
  expect(ctx.client.exportApiCredential()?.token).toBe("sk-default");
});
