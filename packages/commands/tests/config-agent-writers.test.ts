import { chmodSync, readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "fs";
import { execFile, execFileSync } from "child_process";
import { createServer } from "http";
import { homedir } from "os";
import { delimiter, join } from "path";
import { enterIsolatedHome, type IsolatedHomeHandle } from "e2e/isolation";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { parse as parseToml } from "smol-toml";
import claudeCode from "../src/commands/config/agent/writers/claude-code.ts";
import qwenCode from "../src/commands/config/agent/writers/qwen-code.ts";
import opencode from "../src/commands/config/agent/writers/opencode.ts";
import openclaw from "../src/commands/config/agent/writers/openclaw.ts";
import hermes from "../src/commands/config/agent/writers/hermes.ts";
import codex from "../src/commands/config/agent/writers/codex.ts";
import { resolveRegionBaseUrl } from "../src/commands/config/agent/writers/utils.ts";
import yaml from "yaml";

/**
 * Agent writer 单元测试：直接调用 writer，用临时 HOME 隔离文件系统。
 * writer 是纯文件 I/O，在进程内测试比 e2e 子进程更快、覆盖更全。
 */

const OAI_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
const ANTHROPIC_URL = "https://dashscope.aliyuncs.com/apps/anthropic";

let home = "";
let isolation: IsolatedHomeHandle | undefined;

beforeEach(() => {
  isolation = enterIsolatedHome();
  home = isolation.home;
  // homedir() 在 POSIX 读 $HOME；断言隔离生效。
  expect(homedir()).toBe(home);
});

afterEach(() => {
  isolation?.restore();
  isolation = undefined;
});

function readJsonAt(...segments: string[]): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, ...segments), "utf8"));
}

describe("config agent writers", () => {
  test("claude-code 写入 env 与 onboarding，并合并已有 env", () => {
    // 预置一个无关 env 键与旧的 ANTHROPIC_API_KEY，验证合并保留 / 旧键清理
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({
        env: { KEEP_ME: "1", ANTHROPIC_API_KEY: "sk-stale" },
        other: true,
      }),
    );

    const summary = claudeCode.write({
      baseUrl: ANTHROPIC_URL,
      apiKey: "sk-a",
      model: "qwen3-max",
    });
    expect(summary.paths).toHaveLength(2);

    const settings = readJsonAt(".claude", "settings.json");
    const env = settings.env as Record<string, string>;
    expect(env.KEEP_ME).toBe("1");
    expect(settings.other).toBe(true);
    expect(env.ANTHROPIC_BASE_URL).toBe(ANTHROPIC_URL);
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe("sk-a");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_MODEL).toBe("qwen3-max");
    expect(env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("qwen3-max");
    expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe("qwen3-max");
    expect(env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("qwen3-max");
    expect(env.CLAUDE_CODE_SUBAGENT_MODEL).toBe("qwen3-max");

    expect(readJsonAt(".claude.json").hasCompletedOnboarding).toBe(true);
  });

  test("claude-code 尊重 CLAUDE_CONFIG_DIR", () => {
    const customDir = join(home, "custom-claude");
    process.env.CLAUDE_CONFIG_DIR = customDir;
    try {
      claudeCode.write({
        baseUrl: ANTHROPIC_URL,
        apiKey: "sk-a",
        model: "qwen3-max",
      });
      const settings = JSON.parse(readFileSync(join(customDir, "settings.json"), "utf8"));
      expect((settings.env as Record<string, string>).ANTHROPIC_AUTH_TOKEN).toBe("sk-a");
    } finally {
      delete process.env.CLAUDE_CONFIG_DIR;
    }
  });

  test("claude-code 将 compatible-mode URL 改写为 apps/anthropic", () => {
    const tokenPlanOpenAi = "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";
    const summary = claudeCode.write({
      baseUrl: tokenPlanOpenAi,
      apiKey: "sk-a",
      model: "qwen3.8-max-preview",
    });
    const env = readJsonAt(".claude", "settings.json").env as Record<string, string>;
    expect(env.ANTHROPIC_BASE_URL).toBe(
      "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic",
    );
    expect(summary.warnings?.some((warning) => warning.includes("Rewrote base URL"))).toBe(true);
  });

  test("claude-code 保留已有分层模型，不整表覆盖", () => {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({
        env: {
          ANTHROPIC_DEFAULT_HAIKU_MODEL: "qwen3.6-flash",
          CLAUDE_CODE_SUBAGENT_MODEL: "qwen3.7-max",
        },
      }),
    );

    claudeCode.write({
      baseUrl: ANTHROPIC_URL,
      apiKey: "sk-a",
      model: "qwen3.8-max-preview",
    });
    const env = readJsonAt(".claude", "settings.json").env as Record<string, string>;
    expect(env.ANTHROPIC_MODEL).toBe("qwen3.8-max-preview");
    expect(env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("qwen3.6-flash");
    expect(env.CLAUDE_CODE_SUBAGENT_MODEL).toBe("qwen3.7-max");
    expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe("qwen3.8-max-preview");
  });

  test("claude-code 拒绝无法改写为 Anthropic 的 base URL", () => {
    expect(() =>
      claudeCode.write({
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-a",
        model: "qwen3-max",
      }),
    ).toThrow(/Anthropic-compatible base URL/);
  });

  test("qwen-code compatible-mode 走 openai 协议（官方 v3 结构）", () => {
    qwenCode.write({
      baseUrl: OAI_URL,
      apiKey: "sk-q",
      model: "qwen3-coder-plus",
    });
    const settings = readJsonAt(".qwen", "settings.json");
    expect(settings.$version).toBe(3);
    const security = settings.security as { auth: Record<string, unknown> };
    // security.auth 携带 selectedType 以及凭证兜底（apiKey/baseUrl），
    // 避免系统 OPENAI_API_KEY 抢占
    expect(security.auth).toEqual({
      selectedType: "openai",
      apiKey: "sk-q",
      baseUrl: OAI_URL,
    });
    expect((settings.env as Record<string, string>).DASHSCOPE_API_KEY).toBe("sk-q");
    // model.name 必须与 baseUrl 一同写入（同 id provider 消歧契约）
    expect(settings.model).toEqual({
      name: "qwen3-coder-plus",
      baseUrl: OAI_URL,
    });
    const providers = settings.modelProviders as Record<string, Array<Record<string, unknown>>>;
    // name 是模型显示名（非 provider 品牌常量），品牌只在 envKey 里
    expect(providers.openai[0]).toMatchObject({
      id: "qwen3-coder-plus",
      name: "[Bailian] qwen3-coder-plus",
      baseUrl: OAI_URL,
      envKey: "DASHSCOPE_API_KEY",
    });
  });

  test("qwen-code upsert 时治愈旧的 bailian-cli name 但保留用户自定义 name", () => {
    mkdirSync(join(home, ".qwen"), { recursive: true });
    writeFileSync(
      join(home, ".qwen", "settings.json"),
      JSON.stringify({
        modelProviders: {
          openai: [
            {
              id: "qwen3-coder-plus",
              name: "bailian-cli",
              baseUrl: OAI_URL,
              envKey: "DASHSCOPE_API_KEY",
            },
            {
              id: "my-model",
              name: "My Custom",
              baseUrl: OAI_URL,
              envKey: "DASHSCOPE_API_KEY",
            },
          ],
        },
      }),
    );

    // 旧 sentinel 被治愈为显示名
    qwenCode.write({
      baseUrl: OAI_URL,
      apiKey: "sk-q",
      model: "qwen3-coder-plus",
    });
    // 用户自定义 name 不被覆盖
    qwenCode.write({ baseUrl: OAI_URL, apiKey: "sk-q", model: "my-model" });

    const settings = readJsonAt(".qwen", "settings.json");
    const entries = (settings.modelProviders as Record<string, Array<Record<string, unknown>>>)
      .openai;
    const healed = entries.find((entry) => entry.id === "qwen3-coder-plus")!;
    expect(healed.name).toBe("[Bailian] qwen3-coder-plus");
    expect(healed.envKey).toBe("DASHSCOPE_API_KEY");
    const custom = entries.find((entry) => entry.id === "my-model")!;
    expect(custom.name).toBe("My Custom");
  });

  test("qwen-code anthropic 端点走 anthropic 协议", () => {
    qwenCode.write({
      baseUrl: ANTHROPIC_URL,
      apiKey: "sk-q",
      model: "qwen3-max",
    });
    const settings = readJsonAt(".qwen", "settings.json");
    expect((settings.security as { auth: { selectedType: string } }).auth.selectedType).toBe(
      "anthropic",
    );
    const providers = settings.modelProviders as Record<string, unknown>;
    expect(Array.isArray(providers.anthropic)).toBe(true);
    expect(providers.openai).toBeUndefined();
  });

  test("qwen-code 对自有 provider 项按 id upsert 而非追加", () => {
    qwenCode.write({
      baseUrl: OAI_URL,
      apiKey: "sk-1",
      model: "qwen3-coder-plus",
    });
    qwenCode.write({
      baseUrl: OAI_URL,
      apiKey: "sk-2",
      model: "qwen3-coder-plus",
    });
    const settings = readJsonAt(".qwen", "settings.json");
    const openaiEntries = (settings.modelProviders as Record<string, unknown[]>).openai;
    expect(openaiEntries).toHaveLength(1);
    expect((settings.env as Record<string, string>).DASHSCOPE_API_KEY).toBe("sk-2");
  });

  test("qwen-code 不劫持已有 Token Plan 同 id 条目的 name/envKey", () => {
    mkdirSync(join(home, ".qwen"), { recursive: true });
    writeFileSync(
      join(home, ".qwen", "settings.json"),
      JSON.stringify({
        env: { BAILIAN_TOKEN_PLAN_API_KEY: "sk-token-plan" },
        modelProviders: {
          openai: [
            {
              id: "qwen3.8-max-preview",
              name: "[Token Plan 个人版] qwen3.8-max-preview",
              baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
              envKey: "BAILIAN_TOKEN_PLAN_API_KEY",
              generationConfig: { extra_body: { enable_thinking: true } },
            },
          ],
        },
      }),
    );

    const tokenPlanUrl = "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";
    const summary = qwenCode.write({
      baseUrl: tokenPlanUrl,
      apiKey: "sk-bailian",
      model: "qwen3.8-max-preview",
    });

    const settings = readJsonAt(".qwen", "settings.json");
    const openaiEntries = (
      settings.modelProviders as Record<string, Array<Record<string, unknown>>>
    ).openai;
    expect(openaiEntries).toHaveLength(1);
    expect(openaiEntries[0]).toMatchObject({
      id: "qwen3.8-max-preview",
      name: "[Token Plan 个人版] qwen3.8-max-preview",
      envKey: "BAILIAN_TOKEN_PLAN_API_KEY",
      generationConfig: { extra_body: { enable_thinking: true } },
    });
    expect((settings.env as Record<string, string>).BAILIAN_TOKEN_PLAN_API_KEY).toBe(
      "sk-token-plan",
    );
    expect((settings.env as Record<string, string>).DASHSCOPE_API_KEY).toBe("sk-bailian");
    expect(summary.warnings?.some((warning) => warning.includes("already exists"))).toBe(true);
  });

  test("qwen-code 在进程环境变量覆盖 settings.env 时给出警告", () => {
    const previous = process.env.DASHSCOPE_API_KEY;
    process.env.DASHSCOPE_API_KEY = "sk-from-shell";
    try {
      const summary = qwenCode.write({
        baseUrl: OAI_URL,
        apiKey: "sk-from-settings",
        model: "qwen3-coder-plus",
      });
      expect(summary.warnings?.some((warning) => warning.includes("overrides settings.json"))).toBe(
        true,
      );
    } finally {
      if (previous === undefined) delete process.env.DASHSCOPE_API_KEY;
      else process.env.DASHSCOPE_API_KEY = previous;
    }
  });

  test("opencode 容忍 JSONC（注释与尾逗号）", () => {
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    writeFileSync(
      join(home, ".config", "opencode", "opencode.json"),
      [
        "{",
        "  // user comment",
        '  "provider": {',
        '    "other": { "name": "Other" }, // inline comment',
        "  },",
        "  /* block */",
        '  "theme": "dark",',
        "}",
      ].join("\n"),
    );

    opencode.write({ baseUrl: OAI_URL, apiKey: "sk-o", model: "qwen3-max" });
    const config = readJsonAt(".config", "opencode", "opencode.json");
    expect(config.theme).toBe("dark");
    const provider = config.provider as Record<string, unknown>;
    expect(provider.other).toBeDefined();
    expect(provider["bailian-cli"]).toBeDefined();
  });

  test("opencode 按端点选 npm，含 setCacheKey，合并保留其它 provider", () => {
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    writeFileSync(
      join(home, ".config", "opencode", "opencode.json"),
      JSON.stringify({ provider: { other: { name: "Other" } } }),
    );

    opencode.write({
      baseUrl: ANTHROPIC_URL,
      apiKey: "sk-o",
      model: "qwen3-max",
    });
    const config = readJsonAt(".config", "opencode", "opencode.json");
    const provider = config.provider as Record<string, Record<string, unknown>>;
    expect(provider.other).toBeDefined();
    expect(provider["bailian-cli"].npm).toBe("@ai-sdk/anthropic");
    const options = provider["bailian-cli"].options as Record<string, unknown>;
    expect(options.baseURL).toBe(ANTHROPIC_URL);
    expect(options.apiKey).toBe("sk-o");
    expect(options.setCacheKey).toBe(true);
    expect((provider["bailian-cli"].models as Record<string, unknown>)["qwen3-max"]).toBeDefined();

    // 非 anthropic 端点用 openai-compatible
    opencode.write({ baseUrl: OAI_URL, apiKey: "sk-o", model: "qwen3-max" });
    expect(
      (
        readJsonAt(".config", "opencode", "opencode.json").provider as Record<
          string,
          { npm: string }
        >
      )["bailian-cli"].npm,
    ).toBe("@ai-sdk/openai-compatible");
  });

  test("openclaw 写入 provider、api、primary，并登记 defaults.models", () => {
    openclaw.write({
      baseUrl: OAI_URL,
      apiKey: "sk-c",
      model: "qwen3-coder-plus",
    });
    const config = readJsonAt(".openclaw", "openclaw.json");
    const models = config.models as Record<string, unknown>;
    expect(models.mode).toBe("merge");
    const bailian = (models.providers as Record<string, Record<string, unknown>>)["bailian-cli"];
    expect(bailian.api).toBe("openai-completions");
    const entry = (bailian.models as Array<Record<string, unknown>>)[0];
    expect(entry.id).toBe("qwen3-coder-plus");
    expect(entry.contextWindow).toBe(256000);
    expect(entry.cost).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    });
    const agents = config.agents as {
      defaults: { model: { primary: string }; models: Record<string, unknown> };
    };
    expect(agents.defaults.model.primary).toBe("bailian-cli/qwen3-coder-plus");
    expect(agents.defaults.models["bailian-cli/qwen3-coder-plus"]).toEqual({});

    // --context-window 覆盖默认值；anthropic 端点用 anthropic-messages
    openclaw.write({
      baseUrl: ANTHROPIC_URL,
      apiKey: "sk-c",
      model: "qwen3-max",
      contextWindow: 1000000,
    });
    const config2 = readJsonAt(".openclaw", "openclaw.json");
    const providers2 = (config2.models as Record<string, unknown>).providers as Record<
      string,
      { api: string; models: Array<Record<string, unknown>> }
    >;
    expect(providers2["bailian-cli"].api).toBe("anthropic-messages");
    expect(providers2["bailian-cli"].models[0].contextWindow).toBe(1000000);
    expect(
      (config2.agents as { defaults: { model: { primary: string } } }).defaults.model.primary,
    ).toBe("bailian-cli/qwen3-max");
  });

  test("openclaw 不抢占已有 token-plan primary", () => {
    mkdirSync(join(home, ".openclaw"), { recursive: true });
    writeFileSync(
      join(home, ".openclaw", "openclaw.json"),
      JSON.stringify({
        models: {
          mode: "merge",
          providers: {
            "bailian-token-plan": {
              baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic",
              apiKey: "sk-token-plan",
              api: "anthropic-messages",
              models: [{ id: "qwen3.8-max-preview", name: "qwen3.8-max-preview" }],
            },
          },
        },
        agents: {
          defaults: {
            model: { primary: "bailian-token-plan/qwen3.8-max-preview" },
            models: { "bailian-token-plan/qwen3.8-max-preview": {} },
          },
        },
      }),
    );

    const summary = openclaw.write({
      baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
      apiKey: "sk-bailian",
      model: "qwen3.8-max-preview",
    });

    const config = readJsonAt(".openclaw", "openclaw.json");
    const agents = config.agents as {
      defaults: { model: { primary: string }; models: Record<string, unknown> };
    };
    expect(agents.defaults.model.primary).toBe("bailian-token-plan/qwen3.8-max-preview");
    expect(agents.defaults.models["bailian-cli/qwen3.8-max-preview"]).toEqual({});
    expect(
      (config.models as { providers: Record<string, unknown> }).providers["bailian-token-plan"],
    ).toBeDefined();
    expect(
      (config.models as { providers: Record<string, unknown> }).providers["bailian-cli"],
    ).toBeDefined();
    expect(summary.warnings?.some((warning) => warning.includes("Left existing primary"))).toBe(
      true,
    );
  });

  test("hermes 写入官方扁平 model.* 结构，保留其它顶层键", () => {
    mkdirSync(join(home, ".hermes"), { recursive: true });
    writeFileSync(
      join(home, ".hermes", "config.yaml"),
      yaml.stringify({
        custom_providers: [{ name: "other", base_url: "https://x" }],
      }),
    );

    hermes.write({
      baseUrl: OAI_URL,
      apiKey: "sk-h",
      model: "qwen3-coder-plus",
    });
    const config = yaml.parse(readFileSync(join(home, ".hermes", "config.yaml"), "utf8"));
    // OpenAI 兼容端点：按官方文档省略 api_mode；无关顶层键不受影响
    expect(config.model).toEqual({
      default: "qwen3-coder-plus",
      provider: "custom",
      base_url: OAI_URL,
      api_key: "sk-h",
    });
    expect(config.custom_providers).toHaveLength(1);

    // anthropic 端点：必须带 api_mode = anthropic_messages
    hermes.write({
      baseUrl: ANTHROPIC_URL,
      apiKey: "sk-h",
      model: "qwen3-max",
    });
    const config2 = yaml.parse(readFileSync(join(home, ".hermes", "config.yaml"), "utf8"));
    expect(config2.model).toEqual({
      default: "qwen3-max",
      provider: "custom",
      base_url: ANTHROPIC_URL,
      api_key: "sk-h",
      api_mode: "anthropic_messages",
    });
  });

  test("hermes 尊重 HERMES_HOME 环境变量，写入自定义 home 而非 ~/.hermes", () => {
    const customHome = join(home, "custom-hermes-home");
    mkdirSync(customHome, { recursive: true });
    const prevHermesHome = process.env.HERMES_HOME;
    process.env.HERMES_HOME = customHome;
    try {
      const summary = hermes.write({
        baseUrl: OAI_URL,
        apiKey: "sk-h",
        model: "qwen3-coder-plus",
      });
      const expectedPath = join(customHome, "config.yaml");
      // 写入位置与返回的 paths 都必须是 $HERMES_HOME/config.yaml
      expect(summary.paths).toEqual([expectedPath]);
      const config = yaml.parse(readFileSync(expectedPath, "utf8"));
      expect(config.model).toMatchObject({
        default: "qwen3-coder-plus",
        provider: "custom",
        base_url: OAI_URL,
      });
      // 不再写入硬编码的 ~/.hermes/config.yaml（否则 Hermes 读不到，静默失效）
      expect(existsSync(join(home, ".hermes", "config.yaml"))).toBe(false);
    } finally {
      if (prevHermesHome === undefined) delete process.env.HERMES_HOME;
      else process.env.HERMES_HOME = prevHermesHome;
    }
  });

  test("codex 使用 provider 专属凭据且保留全局登录与存储配置", () => {
    // 预置 config.toml 无关顶层键与另一个 provider，验证非破坏性合并
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(
      join(home, ".codex", "config.toml"),
      [
        'approval_policy = "on-request"',
        'cli_auth_credentials_store = "ephemeral"',
        "",
        "[model_providers.other]",
        'name = "other"',
        'base_url = "https://other.example.com/v1"',
        "",
        "[model_providers.bailian-cli]",
        'env_key = "OPENAI_API_KEY"',
        "",
      ].join("\n"),
    );
    // Existing ChatGPT login state must remain untouched.
    const existingAuth = { auth_mode: "chatgpt", tokens: { access_token: "existing" } };
    writeFileSync(join(home, ".codex", "auth.json"), JSON.stringify(existingAuth));

    const summary = codex.write({
      baseUrl: OAI_URL,
      apiKey: "sk-x",
      model: "qwen3-coder-plus",
    });
    expect(summary.warnings?.some((warning) => warning.includes("0.118.0"))).toBe(true);
    const toml = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(toml).toContain('model_provider = "bailian-cli"');
    expect(toml).toContain('model = "qwen3-coder-plus"');
    expect(toml).toContain("[model_providers.bailian-cli]");
    expect(toml).toContain(`base_url = "${OAI_URL}"`);
    expect(toml).not.toContain('env_key = "OPENAI_API_KEY"');
    // 未传 --wire-api 时默认 responses（新版 Codex 已不支持 chat）
    expect(toml).toContain('wire_api = "responses"');
    expect(toml).not.toContain("requires_openai_auth");
    // 合并：保留用户已有的无关配置
    expect(toml).toContain('approval_policy = "on-request"');
    expect(toml).toContain('cli_auth_credentials_store = "ephemeral"');
    expect(toml).toContain("[model_providers.other]");

    expect(readJsonAt(".codex", "auth.json")).toEqual(existingAuth);
    const credentialPath = summary.paths.find(
      (path) => path.includes("bailian-cli-auth-") && path.endsWith(".json"),
    );
    expect(credentialPath).toBeDefined();
    expect(JSON.parse(readFileSync(credentialPath!, "utf8"))).toEqual({ api_key: "sk-x" });
    const codexConfig = parseToml(toml) as {
      model_providers: Record<string, { auth: { command: string; args: string[] } }>;
    };
    const authCommand = codexConfig.model_providers["bailian-cli"].auth;
    expect(authCommand.command).toBe("node");
    expect(authCommand.args).toEqual([
      summary.paths.find((path) => path.endsWith("bailian-cli-provider-auth.mjs")),
      credentialPath,
    ]);
    expect(execFileSync(authCommand.command, authCommand.args, { encoding: "utf8" })).toBe("sk-x");

    // --wire-api chat：仅旧版 Codex <= 0.80.0 可用，附带警告
    const summary2 = codex.write({
      baseUrl: OAI_URL,
      apiKey: "sk-x",
      model: "glm-5",
      wireApi: "chat",
    });
    expect(summary2.warnings?.some((warning) => warning.includes("0.80.0"))).toBe(true);
    const toml2 = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(toml2).toContain('wire_api = "chat"');
    expect(toml2).toContain('model = "glm-5"');
  });

  test("codex 的 provider 凭据不依赖 keyring 存储", () => {
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".codex", "config.toml"), 'cli_auth_credentials_store = "keyring"\n');
    const existingAuth = { auth_mode: "chatgpt", tokens: { access_token: "existing" } };
    writeFileSync(join(home, ".codex", "auth.json"), JSON.stringify(existingAuth));

    codex.write({ baseUrl: OAI_URL, apiKey: "sk-keyring-test", model: "qwen3-coder-plus" });

    const toml = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(toml).toContain('cli_auth_credentials_store = "keyring"');
    expect(readJsonAt(".codex", "auth.json")).toEqual(existingAuth);
    const config = parseToml(toml) as {
      model_providers: Record<string, { auth: { command: string; args: string[] } }>;
    };
    const auth = config.model_providers["bailian-cli"].auth;
    expect(execFileSync(auth.command, auth.args, { encoding: "utf8" })).toBe("sk-keyring-test");
  });

  test("codex 不执行项目内绝对 PATH 的版本探测程序", () => {
    const projectRoot = join(home, "codex-project");
    const binDirectory = join(projectRoot, "node_modules", ".bin");
    mkdirSync(binDirectory, { recursive: true });
    writeFileSync(join(projectRoot, "package.json"), "{}\n");

    if (process.platform === "win32") {
      const packageRoot = join(binDirectory, "node_modules", "@openai", "codex");
      mkdirSync(packageRoot, { recursive: true });
      writeFileSync(
        join(binDirectory, "codex.cmd"),
        '@echo off\r\n"%~dp0node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
      );
      writeFileSync(
        join(packageRoot, "package.json"),
        JSON.stringify({ name: "@openai/codex", version: "0.117.0" }),
      );
    } else {
      const executable = join(binDirectory, "codex");
      writeFileSync(executable, "#!/bin/sh\nprintf 'codex 0.117.0\\n'\n");
      chmodSync(executable, 0o755);
    }

    const originalCwd = process.cwd();
    const originalPath = process.env.PATH;
    try {
      process.chdir(projectRoot);
      process.env.PATH = `${binDirectory}${delimiter}${originalPath ?? ""}`;

      expect(() =>
        codex.write({
          baseUrl: OAI_URL,
          apiKey: "sk-project-local",
          model: "qwen3-coder-plus",
        }),
      ).not.toThrow();
    } finally {
      process.chdir(originalCwd);
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
    }
  });

  // Opt in with an absolute path to a Codex binary supporting provider auth.command.
  for (const store of ["file", "ephemeral", "keyring"]) {
    test.skipIf(!process.env.CODEX_TEST_BIN)(
      `codex sends the provider key with ${store} storage`,
      async () => {
        const dir = join(home, ".codex");
        mkdirSync(dir, { recursive: true });
        const temp = join(home, "tmp");
        mkdirSync(temp, { recursive: true });
        const login = JSON.stringify({
          auth_mode: "chatgpt",
          tokens: {
            id_token: "eyJhbGciOiJub25lIn0.e30.",
            access_token: "existing",
            refresh_token: "existing-refresh",
          },
        });
        writeFileSync(join(dir, "auth.json"), login);
        writeFileSync(join(dir, "config.toml"), `cli_auth_credentials_store = "${store}"\n`);
        const requests: (string | undefined)[] = [];
        const server = createServer((req, res) => {
          if (req.method === "GET" && req.url?.startsWith("/v1/models")) {
            res.writeHead(200, { "Content-Type": "application/json" }).end('{"models":[]}');
            return;
          }
          if (req.method === "POST" && req.url === "/v1/responses") {
            requests.push(req.headers.authorization);
            const message = {
              id: "msg_test",
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "ok" }],
            };
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            for (const event of [
              { type: "response.created", response: { id: "resp_test" } },
              { type: "response.output_item.done", output_index: 0, item: message },
              { type: "response.completed", response: { id: "resp_test", output: [message] } },
            ]) {
              res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
            }
            res.end();
            return;
          }
          res.writeHead(404).end();
        });
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject).listen(0, "127.0.0.1", resolve);
        });
        try {
          const address = server.address();
          if (!address || typeof address === "string") throw new Error("Missing test server port");
          const baseUrl = `http://127.0.0.1:${address.port}/v1`;
          codex.write({
            baseUrl,
            apiKey: "sk-provider-test",
            model: "qwen3-coder-plus",
          });
          expect(readFileSync(join(dir, "config.toml"), "utf8")).toContain(baseUrl);
          await new Promise<void>((resolve, reject) => {
            execFile(
              process.env.CODEX_TEST_BIN!,
              [
                "exec",
                "--skip-git-repo-check",
                "--ephemeral",
                "-c",
                "analytics.enabled=false",
                "-c",
                "check_for_update_on_startup=false",
                "--disable",
                "shell_snapshot",
                "--disable",
                "plugins",
                "hello",
              ],
              {
                cwd: home,
                timeout: 15000,
                env: {
                  PATH: process.env.PATH,
                  SystemRoot: process.env.SystemRoot,
                  HOME: home,
                  USERPROFILE: home,
                  TMP: temp,
                  TEMP: temp,
                  TMPDIR: temp,
                  CODEX_HOME: dir,
                  // Keep background plugin discovery offline and out of the temporary home.
                  GIT_ALLOW_PROTOCOL: "file",
                  OPENAI_API_KEY: "sk-unrelated-test",
                },
              },
              (error, _out, stderr) => {
                if (error) reject(new Error(stderr || error.message));
                else resolve();
              },
            ).stdin?.end();
          });
          expect(requests).toEqual(["Bearer sk-provider-test"]);
          expect(readFileSync(join(dir, "auth.json"), "utf8")).toBe(login);
        } finally {
          server.closeAllConnections();
          await new Promise<void>((resolve) => server.close(() => resolve()));
        }
      },
      20000,
    );
  }

  test("已存在的配置文件会被备份为 .bak.<epoch>", () => {
    mkdirSync(join(home, ".openclaw"), { recursive: true });
    writeFileSync(join(home, ".openclaw", "openclaw.json"), JSON.stringify({ pre: 1 }));

    openclaw.write({ baseUrl: OAI_URL, apiKey: "sk-c", model: "qwen3-max" });
    const backups = readdirSync(join(home, ".openclaw")).filter((name) =>
      name.startsWith("openclaw.json.bak."),
    );
    expect(backups).toHaveLength(1);
  });

  test("resolveRegionBaseUrl 将 region 转为 Token Plan compatible-mode URL", () => {
    expect(resolveRegionBaseUrl("cn-beijing")).toBe(
      "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    );
    expect(resolveRegionBaseUrl("ap-southeast-1")).toBe(
      "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
    );
  });

  test("resolveRegionBaseUrl 拒绝非法 region", () => {
    expect(() => resolveRegionBaseUrl("cn beijing")).toThrow(/Invalid --region/);
    expect(() => resolveRegionBaseUrl("CN-Beijing")).toThrow(/Invalid --region/);
    expect(() => resolveRegionBaseUrl("")).toThrow(/Invalid --region/);
  });
});
