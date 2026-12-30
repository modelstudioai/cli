import { expect, test } from "vite-plus/test";
import { parseConfigFile, type ConfigFile, type Settings } from "../src/config/schema.ts";
import { buildSettings, type ResolutionSources } from "../src/config/loader.ts";
import {
  isModelConnectionSourceMismatch,
  resolveApiKey,
  resolveConsole,
  resolveModelBaseUrl,
  resolveModelBaseUrlSource,
  resolveModelBaseUrlState,
  optionalModelBaseUrlState,
  resolveModelConnectionProvenance,
  resolveOpenApi,
} from "../src/auth/resolver.ts";
import { getModelProfilePreset } from "../src/config/profile-presets.ts";

// Settings 与模型凭证保持 flag>env>selected file>默认；OpenAPI 的专属来源顺序见下方用例。
// `--config` 只选择 file block。Profile 预设只在登录写入阶段使用。
// buildSettings 与 resolver 都是纯函数,sources 直接构造,无需环境隔离。

function src(s: {
  flags?: ResolutionSources["flags"];
  env?: Record<string, string>;
  file?: ConfigFile;
  configName?: string;
}): ResolutionSources {
  return {
    flags: s.flags ?? {},
    file: s.file ?? {},
    env: s.env ?? {},
    configName: s.configName,
  };
}

const resolve = (s: Parameters<typeof src>[0]): Settings => buildSettings(src(s));

test("maps --biz-from flag into settings.bizFrom (not persisted)", () => {
  expect(resolve({ flags: { bizFrom: "coze" } }).bizFrom).toBe("coze");
  expect(resolve({ flags: {} }).bizFrom).toBeUndefined();
  // Explicit empty string is preserved (declared-but-empty), not folded to undefined.
  expect(resolve({ flags: { bizFrom: "" } }).bizFrom).toBe("");
});

test("token-plan Profile 预设保持固定", () => {
  expect(getModelProfilePreset("token-plan")).toEqual({
    baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com",
    defaultTextModel: "qwen4-max",
    defaultVideoModel: "happywan",
    defaultImageToVideoModel: "happywan",
    defaultReferenceToVideoModel: "happywan",
    defaultImageModel: "wan2.7-image",
    defaultSpeechModel: "qwen-audio-3.0-tts-plus",
    defaultSpeechRecognitionModel: "qwen-audio-3.0-asr-flash",
    apiKeyCapabilities: [
      "text.chat",
      "vision.describe",
      "image.generate",
      "image.edit",
      "speech.recognize",
      "speech.synthesize",
      "video.generate",
      "video.ref",
      "video.task.get",
      "video.download",
    ],
  });
});

test("api_key_capabilities 解析并去重叶子能力，保留显式空白名单", () => {
  expect(
    parseConfigFile({
      api_key_capabilities: [" text.chat ", "image.generate", "text.chat", "video.task.get"],
    }).api_key_capabilities,
  ).toEqual(["text.chat", "image.generate", "video.task.get"]);
  expect(parseConfigFile({ api_key_capabilities: [] }).api_key_capabilities).toEqual([]);
  expect(parseConfigFile({}).api_key_capabilities).toBeUndefined();
});

test("api_key_capabilities 手工配置格式错误时 fail closed", () => {
  expect(parseConfigFile({ api_key_capabilities: "text.chat" }).api_key_capabilities).toEqual([]);
  expect(
    parseConfigFile({ api_key_capabilities: ["text.chat", "Video Generate"] }).api_key_capabilities,
  ).toEqual([]);
});

test("default_speech_recognition_model 从配置文件进入运行时 Settings", () => {
  const file = parseConfigFile({
    default_speech_recognition_model: "qwen-audio-3.0-asr-flash",
  });
  expect(file.default_speech_recognition_model).toBe("qwen-audio-3.0-asr-flash");
  expect(resolve({ file }).defaultSpeechRecognitionModel).toBe("qwen-audio-3.0-asr-flash");
});

test("watermark 从配置文件进入 Settings，缺省时保持合规默认值 true", () => {
  expect(parseConfigFile({ watermark: false }).watermark).toBe(false);
  expect(parseConfigFile({ watermark: true }).watermark).toBe(true);
  expect(parseConfigFile({ watermark: "false" }).watermark).toBeUndefined();
  expect(resolve({ file: { watermark: false } }).watermark).toBe(false);
  expect(resolve({}).watermark).toBe(true);
});

test("skill_fanout 从配置文件进入 Settings，缺省时保持默认开启，非布尔值忽略", () => {
  expect(parseConfigFile({ skill_fanout: false }).skill_fanout).toBe(false);
  expect(parseConfigFile({ skill_fanout: true }).skill_fanout).toBe(true);
  expect(parseConfigFile({ skill_fanout: "false" }).skill_fanout).toBeUndefined();
  expect(resolve({ file: { skill_fanout: false } }).skillFanout).toBe(false);
  expect(resolve({}).skillFanout).toBe(true);
});

test("baseUrl:flag > env > file > 默认，所有来源统一归一化", () => {
  const flags = { baseUrl: "https://flag.example.com/compatible-mode/v1?source=flag" };
  const env = { DASHSCOPE_BASE_URL: "https://env.example.com/apps/anthropic#env" };
  const file: ConfigFile = { base_url: "https://file.example.com/gateway/" };
  expect(resolveModelBaseUrl(src({ flags, env, file }))).toBe("https://flag.example.com");
  expect(resolveModelBaseUrl(src({ env, file }))).toBe("https://env.example.com");
  expect(resolveModelBaseUrl(src({ file }))).toBe("https://file.example.com");
  expect(resolveModelBaseUrl(src({}))).toBe("https://trial.cn-beijing.maas.aliyuncs.com");
});

test("base_url 来源:flag > env > file；均无则为 undefined（内置默认）", () => {
  const flags = { baseUrl: "https://flag.example.com" };
  const env = { DASHSCOPE_BASE_URL: "https://env.example.com" };
  const file: ConfigFile = { base_url: "https://file.example.com" };
  expect(resolveModelBaseUrlSource(src({ flags, env, file }))).toBe("flag");
  expect(resolveModelBaseUrlSource(src({ env, file }))).toBe("env");
  expect(resolveModelBaseUrlSource(src({ file }))).toBe("config");
  expect(resolveModelBaseUrlSource(src({}))).toBeUndefined();
});

test("跨源判定:两端都有显式来源且不同才 mismatch", () => {
  expect(
    isModelConnectionSourceMismatch(
      resolveModelConnectionProvenance(
        src({
          env: { DASHSCOPE_API_KEY: "sk-env" },
          file: { base_url: "https://file.example.com" },
        }),
      ),
    ),
  ).toBe(true);
  expect(
    isModelConnectionSourceMismatch(
      resolveModelConnectionProvenance(
        src({
          flags: { apiKey: "sk-flag", baseUrl: "https://flag.example.com" },
        }),
      ),
    ),
  ).toBe(false);
  expect(
    isModelConnectionSourceMismatch(
      resolveModelConnectionProvenance(
        src({
          env: { DASHSCOPE_API_KEY: "sk-env", DASHSCOPE_BASE_URL: "https://env.example.com" },
        }),
      ),
    ),
  ).toBe(false);
  expect(
    isModelConnectionSourceMismatch(
      resolveModelConnectionProvenance(
        src({
          file: { api_key: "sk-file", base_url: "https://file.example.com" },
        }),
      ),
    ),
  ).toBe(false);
  // Key only (default base_url) — not a mismatch.
  expect(
    isModelConnectionSourceMismatch(
      resolveModelConnectionProvenance(src({ env: { DASHSCOPE_API_KEY: "sk-env" } })),
    ),
  ).toBe(false);
  // Explicit base_url only — not a mismatch (missing key is AUTH elsewhere).
  expect(
    isModelConnectionSourceMismatch(
      resolveModelConnectionProvenance(src({ file: { base_url: "https://file.example.com" } })),
    ),
  ).toBe(false);
});

test("baseUrl:非法 flag/env 在 resolver 边界报 usage error", () => {
  expect(() => resolveModelBaseUrl(src({ flags: { baseUrl: "not-a-url" } }))).toThrow(
    /Invalid model base URL/,
  );
  expect(() =>
    resolveModelBaseUrl(src({ env: { DASHSCOPE_BASE_URL: "file:///tmp/model" } })),
  ).toThrow(/Invalid model base URL/);
});

test("baseUrl state distinguishes an implicit default from an explicitly configured default origin", () => {
  const defaultOrigin = "https://trial.cn-beijing.maas.aliyuncs.com";
  expect(resolveModelBaseUrlState(src({}))).toEqual({
    baseUrl: defaultOrigin,
    baseUrlIsDefault: true,
  });
  for (const sources of [
    src({ flags: { baseUrl: defaultOrigin } }),
    src({ env: { DASHSCOPE_BASE_URL: defaultOrigin } }),
    src({ file: { base_url: defaultOrigin } }),
  ]) {
    expect(resolveModelBaseUrlState(sources)).toEqual({
      baseUrl: defaultOrigin,
      baseUrlIsDefault: false,
    });
  }
});

test("命名 config 仍保持 flag > env > selected file", () => {
  const env = {
    DASHSCOPE_BASE_URL: "https://env.example.com",
    DASHSCOPE_API_KEY: "sk-env",
  };
  const sources = src({
    configName: "token-plan",
    env,
    file: {
      api_key: "sk-token-plan",
      base_url: "https://profile.example.com",
      default_text_model: "custom-text",
      default_image_model: "custom-image",
    },
  });
  expect(resolveModelBaseUrl(sources)).toBe("https://env.example.com");
  expect(resolveApiKey(sources)).toMatchObject({
    token: "sk-env",
    baseUrl: "https://env.example.com",
    source: "env",
  });
  expect(buildSettings(sources)).toMatchObject({
    defaultTextModel: "custom-text",
    defaultImageModel: "custom-image",
    recoveryConfigName: "token-plan",
  });
  expect(
    buildSettings(src({ flags: { config: "default" }, configName: undefined, file: {} })),
  ).toMatchObject({ recoveryConfigName: "default" });
  expect(
    buildSettings(src({ flags: {}, configName: undefined, file: {} })).recoveryConfigName,
  ).toBe(undefined);
  expect(
    resolveApiKey(
      src({
        configName: "token-plan",
        flags: { apiKey: "sk-flag", baseUrl: "https://flag.example.com" },
        env,
        file: sources.file,
      }),
    ),
  ).toMatchObject({
    token: "sk-flag",
    baseUrl: "https://flag.example.com",
    source: "flag",
  });
});

test("output:flag > env > file > text", () => {
  const env = { DASHSCOPE_OUTPUT: "json" };
  const file: ConfigFile = { output: "json" };
  expect(resolve({ flags: { output: "text" }, env, file })).toMatchObject({
    output: "text",
    outputSource: "flag",
    outputExplicit: true,
  });
  expect(resolve({ env, file: { output: "text" } })).toMatchObject({
    output: "json",
    outputSource: "env",
    outputExplicit: true,
  });
  expect(resolve({ file })).toMatchObject({
    output: "json",
    outputSource: "file",
    outputExplicit: true,
  });
  expect(resolve({})).toMatchObject({
    output: "text",
    outputSource: "default",
    outputExplicit: false,
  });
});

test("timeout:flag > 合法 env > file > 300;非法 env 被跳过;非法 flag 抛错", () => {
  const file: ConfigFile = { timeout: 30 };
  expect(resolve({ flags: { timeout: 10 }, env: { DASHSCOPE_TIMEOUT: "20" }, file }).timeout).toBe(
    10,
  );
  expect(resolve({ env: { DASHSCOPE_TIMEOUT: "20" }, file }).timeout).toBe(20);
  expect(resolve({ env: { DASHSCOPE_TIMEOUT: "abc" }, file }).timeout).toBe(30);
  expect(resolve({ env: { DASHSCOPE_TIMEOUT: "-5" }, file }).timeout).toBe(30);
  expect(resolve({}).timeout).toBe(300);
  expect(() => resolve({ flags: { timeout: -1 } })).toThrow(/Timeout/);
});

test.each([0, -1, NaN, Infinity, -Infinity])(
  "invalid explicit timeout %s is rejected instead of falling back to env or config",
  (timeout) => {
    expect(() =>
      resolve({
        flags: { timeout },
        env: { DASHSCOPE_TIMEOUT: "20" },
        file: { timeout: 30 },
      }),
    ).toThrow(expect.objectContaining({ exitCode: 2 }));
  },
);

test.each(["0", "-1", "NaN", "Infinity", "-Infinity"])(
  "invalid environment timeout %s falls back to the selected config",
  (environmentTimeout) => {
    expect(
      resolve({ env: { DASHSCOPE_TIMEOUT: environmentTimeout }, file: { timeout: 30 } }).timeout,
    ).toBe(30);
  },
);

test("positive fractional timeouts remain valid", () => {
  expect(resolve({ flags: { timeout: 0.1 } }).timeout).toBe(0.1);
});

test("workspaceId:flag > env > file(console 域 flag)", () => {
  const file: ConfigFile = { workspace_id: "ws-file" };
  const env = { BAILIAN_WORKSPACE_ID: "ws-env" };
  expect(resolve({ flags: { workspaceId: "ws-flag" }, env, file }).workspaceId).toBe("ws-flag");
  expect(resolve({ env, file }).workspaceId).toBe("ws-env");
  expect(resolve({ file }).workspaceId).toBe("ws-file");
  expect(resolve({}).workspaceId).toBeUndefined();
});

test("console 三元组:flag > file,无兜底(默认值由 gateway 层兜)", () => {
  const file: ConfigFile = {
    console_region: "cn-shanghai",
    console_site: "international",
    console_switch_agent: 111,
  };
  const fromFlags = resolve({
    flags: { consoleRegion: "ap-southeast-1", consoleSite: "domestic", consoleSwitchAgent: 222 },
    file,
  });
  expect(fromFlags.consoleRegion).toBe("ap-southeast-1");
  expect(fromFlags.consoleSite).toBe("domestic");
  expect(fromFlags.consoleSwitchAgent).toBe(222);
  const fromFile = resolve({ file });
  expect(fromFile.consoleRegion).toBe("cn-shanghai");
  expect(fromFile.consoleSite).toBe("international");
  expect(fromFile.consoleSwitchAgent).toBe(111);
  expect(resolve({}).consoleRegion).toBeUndefined();
  expect(resolve({}).consoleSite).toBeUndefined();
});

test("verbose:flag 或 DASHSCOPE_VERBOSE=1(无 file 源;env 非 1 不生效)", () => {
  expect(resolve({ flags: { verbose: true } }).verbose).toBe(true);
  expect(resolve({ env: { DASHSCOPE_VERBOSE: "1" } }).verbose).toBe(true);
  expect(resolve({ env: { DASHSCOPE_VERBOSE: "0" } }).verbose).toBe(false);
  expect(resolve({}).verbose).toBe(false);
});

test("telemetry:DO_NOT_TRACK=1 一票否决 > file > 默认 true", () => {
  expect(resolve({ env: { DO_NOT_TRACK: "1" }, file: { telemetry: true } }).telemetry).toBe(false);
  expect(resolve({ file: { telemetry: false } }).telemetry).toBe(false);
  expect(resolve({}).telemetry).toBe(true);
});

test("apiKey 凭证:flag > env > file,source 字段随之;无 key 抛 AUTH", () => {
  const all = src({
    flags: { apiKey: "sk-flag", baseUrl: "https://ws-test.cn-beijing.maas.aliyuncs.com" },
    env: {
      DASHSCOPE_API_KEY: "sk-env",
      DASHSCOPE_BASE_URL: "https://ws-test.cn-beijing.maas.aliyuncs.com",
    },
    file: { api_key: "sk-file" },
  });
  expect(resolveApiKey(all)).toMatchObject({ token: "sk-flag", source: "flag" });
  const envFile = src({
    env: {
      DASHSCOPE_API_KEY: "sk-env",
      DASHSCOPE_BASE_URL: "https://ws-test.cn-beijing.maas.aliyuncs.com",
    },
    file: { api_key: "sk-file" },
  });
  expect(resolveApiKey(envFile)).toMatchObject({ token: "sk-env", source: "env" });
  const fileOnly = src({ file: { api_key: "sk-file" } });
  expect(resolveApiKey(fileOnly)).toMatchObject({ token: "sk-file", source: "config" });
  expect(() => resolveApiKey(src({}))).toThrow(/No API key/);
});

test.each([
  "cn-beijing",
  "ap-southeast-1",
  "cn-hongkong",
  "us-east-1",
  "eu-central-1",
  "ap-northeast-1",
])("legacy keys only use trial in their own region (%s)", (region) => {
  const sources = src({ file: { api_key: "sk-saved", console_region: region } });
  expect(resolveApiKey(sources).baseUrl).toBe("https://trial." + region + ".maas.aliyuncs.com");
});

test("trial keeps the region but ignores Console workspace settings", () => {
  const sources = src({
    file: { api_key: "sk-saved", access_token: "console-token", console_region: "us-east-1" },
  });
  expect(optionalModelBaseUrlState(sources).baseUrl).toBe(
    "https://trial.us-east-1.maas.aliyuncs.com",
  );
  expect(resolveConsole(sources).region).toBe("us-east-1");
  sources.file.workspace_id = "ws-us";
  sources.env = { BAILIAN_WORKSPACE_ID: "ws-env" };
  expect(resolveApiKey(sources).baseUrl).toBe("https://trial.us-east-1.maas.aliyuncs.com");
  expect(resolveModelBaseUrlState(sources).modelWorkspaceId).toBeUndefined();
  expect(buildSettings(sources).workspaceId).toBe("ws-env");
});

test("a model key and URL remain independent of the Console workspace", () => {
  const sources = src({
    file: {
      api_key: "sk-saved",
      base_url: "https://ws-model.ap-southeast-1.maas.aliyuncs.com",
      workspace_id: "ws-console",
      console_region: "cn-beijing",
      access_token: "console-token",
    },
  });
  expect(resolveApiKey(sources).baseUrl).toBe(sources.file.base_url);
  expect(resolveConsole(sources).region).toBe("cn-beijing");
  expect(buildSettings(sources).workspaceId).toBe("ws-console");
});

test("ordinary injected keys cannot borrow an address or workspace from another source", () => {
  const file = {
    api_key: "sk-old",
    base_url: "https://proxy.example.com",
    workspace_id: "ws-file",
  };
  const env = { DASHSCOPE_API_KEY: "sk-new" };
  const flags = { apiKey: "sk-new" };
  expect(() => resolveApiKey(src({ flags, file }))).toThrow(/--base-url/);
  expect(() => resolveApiKey(src({ flags, env: { DASHSCOPE_BASE_URL: file.base_url } }))).toThrow(
    /--base-url/,
  );
  expect(() => resolveApiKey(src({ env, file }))).toThrow(/DASHSCOPE_BASE_URL/);
  expect(() => resolveApiKey(src({ env, flags: { baseUrl: file.base_url } }))).toThrow(
    /DASHSCOPE_BASE_URL/,
  );
  expect(() => resolveApiKey(src({ flags: { ...flags, workspaceId: "ws-test" } }))).toThrow(
    /--base-url/,
  );
  const fixedOrigin = "https://mcp.example.test";
  expect(resolveApiKey(src({ flags, env, file }), fixedOrigin)).toEqual({
    token: "sk-new",
    source: "flag",
    baseUrl: fixedOrigin,
  });
  expect(resolveApiKey(src({ flags: { apiKey: "sk-sp-test" } })).baseUrl).toContain("token-plan");
});

test("an injected Token Plan key keeps its own endpoint when an ordinary Key was saved", () => {
  const file = { api_key: "sk-auto", base_url: "https://ws-auto.cn-beijing.maas.aliyuncs.com" };
  const token = "sk-sp-example";
  const env = { DASHSCOPE_API_KEY: token };
  const profile = src({ env, file });
  const flag = src({ flags: { apiKey: token }, env: { DASHSCOPE_BASE_URL: file.base_url }, file });
  for (const sources of [profile, flag]) {
    expect(resolveApiKey(sources).baseUrl).toBe(getModelProfilePreset("token-plan")?.baseUrl);
    expect(resolveModelBaseUrlSource(sources)).toBeUndefined();
  }
  const proxy = "https://proxy.example.com";
  expect(resolveApiKey(src({ env: { ...env, DASHSCOPE_BASE_URL: proxy }, file })).baseUrl).toBe(
    proxy,
  );
  expect(resolveApiKey(src({ flags: { apiKey: token, baseUrl: proxy }, file })).baseUrl).toBe(
    proxy,
  );
});

test("an injected key alone never sends a request to trial", () => {
  expect(() => resolveApiKey(src({ flags: { apiKey: "sk-xxx" } }))).toThrow(/--base-url/);
  expect(() => resolveApiKey(src({ env: { DASHSCOPE_API_KEY: "sk-xxx" } }))).toThrow(
    /DASHSCOPE_BASE_URL/,
  );
});
test("console 凭证:token 仅 file 源;目标 flag > file > 默认;无 token 抛 AUTH", () => {
  const cred = resolveConsole(
    src({
      flags: { consoleRegion: "ap-southeast-1" },
      file: { access_token: "tok", console_site: "international", console_switch_agent: 7 },
    }),
  );
  expect(cred).toMatchObject({
    token: "tok",
    region: "ap-southeast-1",
    site: "international",
    switchAgent: 7,
  });
  expect(resolveConsole(src({ file: { access_token: "tok" } }))).toMatchObject({
    region: "cn-beijing",
    site: "domestic",
  });
  expect(() => resolveConsole(src({}))).toThrow(/console access token/);
});

test("OpenAPI credentials resolve complete pairs; partial sources fail", () => {
  const all = src({
    flags: { accessKeyId: "ak-flag", accessKeySecret: "secret-flag" },
    env: {
      ALIBABA_CLOUD_ACCESS_KEY_ID: "ak-env",
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: "secret-env",
    },
  });
  expect(resolveOpenApi(all)).toMatchObject({
    accessKeyId: "ak-flag",
    accessKeySecret: "secret-flag",
    source: "flag",
  });

  const envOnly = src({
    env: {
      ALIBABA_CLOUD_ACCESS_KEY_ID: "ak-env",
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: "secret-env",
    },
  });
  expect(resolveOpenApi(envOnly)).toMatchObject({
    accessKeyId: "ak-env",
    accessKeySecret: "secret-env",
    source: "env",
  });

  const fileOnly = src({
    file: {
      access_key_id: "ak-file",
      access_key_secret: "secret-file",
    },
  });
  expect(resolveOpenApi(fileOnly)).toMatchObject({
    accessKeyId: "ak-file",
    accessKeySecret: "secret-file",
    source: "config",
  });

  const legacyFileOnly = src({
    file: parseConfigFile({
      openapi_access_key_id: "ak-legacy-file",
      openapi_access_key_secret: "secret-legacy-file",
    }),
  });
  expect(resolveOpenApi(legacyFileOnly)).toMatchObject({
    accessKeyId: "ak-legacy-file",
    accessKeySecret: "secret-legacy-file",
    source: "config",
  });

  expect(() =>
    resolveOpenApi(
      src({
        flags: { accessKeyId: "ak-flag" },
        env: {
          ALIBABA_CLOUD_ACCESS_KEY_ID: "ak-env",
          ALIBABA_CLOUD_ACCESS_KEY_SECRET: "secret-env",
        },
        file: {
          access_key_id: "ak-file",
          access_key_secret: "secret-file",
        },
      }),
    ),
  ).toThrow(/Incomplete OpenAPI AK\/SK/);

  expect(() =>
    resolveOpenApi(
      src({
        env: { BAILIAN_ACCESS_KEY_SECRET: "secret-env" },
        file: {
          access_key_id: "ak-file",
          access_key_secret: "secret-file",
        },
      }),
    ),
  ).toThrow(/Incomplete OpenAPI AK\/SK/);

  expect(() =>
    resolveOpenApi(
      src({
        file: {
          access_key_id: "ak-file",
        },
      }),
    ),
  ).toThrow(/Incomplete OpenAPI AK\/SK/);

  expect(() => resolveOpenApi(src({}))).toThrow(/No OpenAPI AK\/SK/);
  expect(() => resolveOpenApi(src({ env: { ALIBABA_CLOUD_ACCESS_KEY_ID: "ak-env" } }))).toThrow(
    /Incomplete OpenAPI AK\/SK/,
  );
});

test("openapi 凭证:低优先级来源缺字段时不影响更高优先级成对凭证", () => {
  const completeFlagCred = src({
    flags: { accessKeyId: "ak-flag", accessKeySecret: "secret-flag" },
    env: { ALIBABA_CLOUD_ACCESS_KEY_SECRET: "secret-env" },
  });
  expect(resolveOpenApi(completeFlagCred)).toMatchObject({
    accessKeyId: "ak-flag",
    accessKeySecret: "secret-flag",
    source: "flag",
  });

  const completeEnvCred = src({
    env: {
      BAILIAN_ACCESS_KEY_ID: "ak-env",
      BAILIAN_ACCESS_KEY_SECRET: "secret-env",
    },
    file: { access_key_id: "ak-file" },
  });
  expect(resolveOpenApi(completeEnvCred)).toMatchObject({
    accessKeyId: "ak-env",
    accessKeySecret: "secret-env",
    source: "env",
  });
});

test.each(["flag", "bailian-env", "config", "aliyun-env"] as const)(
  "OpenAPI priority is flags > Bailian env > config > Aliyun env: %s",
  (winner) => {
    const sources = src({
      flags:
        winner === "flag"
          ? { accessKeyId: "flag-ak", accessKeySecret: "flag-sk", securityToken: "flag-sts" }
          : {},
      env: {
        ...(["flag", "bailian-env"].includes(winner)
          ? {
              BAILIAN_ACCESS_KEY_ID: "bailian-ak",
              BAILIAN_ACCESS_KEY_SECRET: "bailian-sk",
              BAILIAN_SECURITY_TOKEN: "bailian-sts",
            }
          : {}),
        ALIBABA_CLOUD_ACCESS_KEY_ID: "aliyun-ak",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: "aliyun-sk",
        ALIBABA_CLOUD_SECURITY_TOKEN: "aliyun-sts",
      },
      file:
        winner === "aliyun-env"
          ? {}
          : {
              access_key_id: "config-ak",
              access_key_secret: "config-sk",
              security_token: "config-sts",
            },
    });
    const prefix =
      winner === "bailian-env" ? "bailian" : winner === "aliyun-env" ? "aliyun" : winner;
    expect(resolveOpenApi(sources)).toEqual({
      accessKeyId: `${prefix}-ak`,
      accessKeySecret: `${prefix}-sk`,
      securityToken: `${prefix}-sts`,
      source: winner.endsWith("env") ? "env" : winner,
    });
  },
);

test("OpenAPI skips blank Bailian env and never borrows a lower-priority STS token", () => {
  expect(
    resolveOpenApi(
      src({
        env: {
          BAILIAN_ACCESS_KEY_ID: " ",
          BAILIAN_ACCESS_KEY_SECRET: "",
          BAILIAN_SECURITY_TOKEN: "unused",
          ALIBABA_CLOUD_ACCESS_KEY_ID: "host-ak",
          ALIBABA_CLOUD_ACCESS_KEY_SECRET: "host-sk",
          ALIBABA_CLOUD_SECURITY_TOKEN: "host-sts",
        },
        file: { access_key_id: "local-ak", access_key_secret: "local-sk" },
      }),
    ),
  ).toEqual({
    accessKeyId: "local-ak",
    accessKeySecret: "local-sk",
    securityToken: undefined,
    source: "config",
  });
});

test("partial Bailian env reports its own variable names without falling back", () => {
  let failure: unknown;
  try {
    resolveOpenApi(
      src({
        env: { BAILIAN_ACCESS_KEY_ID: "partial" },
        file: { access_key_id: "local-ak", access_key_secret: "local-sk" },
      }),
    );
  } catch (error) {
    failure = error;
  }
  expect(failure).toMatchObject({
    exitCode: 3,
    hint: "Set both BAILIAN_ACCESS_KEY_ID and BAILIAN_ACCESS_KEY_SECRET, or unset the partial env vars.",
  });
});

test("default*Model / outputDir:仅 file 源", () => {
  const c = resolve({
    file: parseConfigFile({
      default_text_model: "qwen-max",
      default_video_model: "wan-t2v",
      default_image_to_video_model: "wan-i2v",
      default_reference_to_video_model: "wan-r2v",
      output_dir: "/tmp/out",
    }),
  });
  expect(c.defaultTextModel).toBe("qwen-max");
  expect(c.defaultVideoModel).toBe("wan-t2v");
  expect(c.defaultImageToVideoModel).toBe("wan-i2v");
  expect(c.defaultReferenceToVideoModel).toBe("wan-r2v");
  expect(c.outputDir).toBe("/tmp/out");
  expect(resolve({}).defaultTextModel).toBeUndefined();
});

test("quiet/dryRun:flag 开启、缺省关闭", () => {
  const on = resolve({
    flags: { quiet: true, dryRun: true },
  });
  expect(on).toMatchObject({
    quiet: true,
    dryRun: true,
  });
  const off = resolve({});
  expect(off).toMatchObject({
    quiet: false,
    dryRun: false,
  });
});

test.each([
  { envValue: undefined, expected: false },
  { envValue: "0", expected: false },
  { envValue: "1", expected: true },
  { envValue: "true", expected: false },
  { envValue: "", expected: false },
])("DASHSCOPE_QUIET=$envValue resolves to $expected", ({ envValue, expected }) => {
  const env: Record<string, string> = envValue === undefined ? {} : { DASHSCOPE_QUIET: envValue };
  expect(resolve({ env }).quiet).toBe(expected);
  // Switches absent from argv are materialized as false by parseFlags.
  expect(resolve({ flags: { quiet: false }, env }).quiet).toBe(expected);
});

test("explicit --quiet overrides DASHSCOPE_QUIET=0", () => {
  expect(resolve({ flags: { quiet: true }, env: { DASHSCOPE_QUIET: "0" } }).quiet).toBe(true);
});

test("workspace routing respects the selected region, binding, and saved explicit host", () => {
  const file: ConfigFile = {
    api_key: "sk-test",
    workspace_id: "ws-one",
    console_region: "ap-southeast-1",
  };
  expect(resolveModelBaseUrl(src({ file }))).toBe("https://trial.ap-southeast-1.maas.aliyuncs.com");
  file._model_key_origin = {
    binding: "fixture",
    origin: "https://dashscope-intl.aliyuncs.com",
    workspaceId: "ws-one",
    workspaceOrigin: "https://registered.ap-southeast-1.maas.aliyuncs.com",
  };
  expect(resolveModelBaseUrl(src({ file }))).toBe(file._model_key_origin.workspaceOrigin);
  expect(
    resolveModelBaseUrlState(src({ file, env: { BAILIAN_WORKSPACE_ID: "ws-two" } })),
  ).toMatchObject({
    baseUrl: file._model_key_origin.workspaceOrigin,
    modelWorkspaceId: "ws-one",
  });
  const baseUrl = "https://ws-two.ap-southeast-1.maas.aliyuncs.com";
  expect(resolveModelBaseUrlState(src({ file, flags: { baseUrl } }))).toMatchObject({
    baseUrl,
    modelWorkspaceId: "ws-two",
  });
  file.base_url = "https://dashscope.aliyuncs.com";
  expect(resolveModelBaseUrl(src({ file }))).toBe(file.base_url);
});

test.each(["https://trial.cn-beijing.maas.aliyuncs.com", "https://dashscope.aliyuncs.com"])(
  "public endpoint keeps only a confirmed binding for the selected key (%s)",
  (baseUrl) => {
    const file: ConfigFile = {
      api_key: "sk-test",
      workspace_id: "ws-console",
      _model_key_origin: {
        binding: "fixture",
        origin: "https://dashscope.aliyuncs.com",
        workspaceId: "ws-bound",
        workspaceOrigin: "https://alias.cn-beijing.maas.aliyuncs.com",
      },
    };
    const env = { BAILIAN_WORKSPACE_ID: "ws-other" };
    expect(resolveModelBaseUrlState(src({ flags: { baseUrl }, env, file }))).toMatchObject({
      baseUrl,
      modelWorkspaceId: "ws-bound",
    });
    expect(
      resolveModelBaseUrlState(src({ flags: { baseUrl, apiKey: "sk-temp" }, env, file }))
        .modelWorkspaceId,
    ).toBeUndefined();
    expect(
      resolveModelBaseUrlState(
        src({ env: { ...env, DASHSCOPE_API_KEY: "sk-temp", DASHSCOPE_BASE_URL: baseUrl }, file }),
      ).modelWorkspaceId,
    ).toBeUndefined();
  },
);

test.each(["https://proxy.example.org", "https://token-plan.cn-beijing.maas.aliyuncs.com"])(
  "does not treat Console scope as model metadata on %s",
  (baseUrl) => {
    expect(
      resolveModelBaseUrlState(
        src({
          env: { BAILIAN_WORKSPACE_ID: "ws-other" },
          file: { workspace_id: "ws-c", api_key: "sk-test", base_url: baseUrl },
        }),
      ).modelWorkspaceId,
    ).toBeUndefined();
  },
);

test("an explicit resource ID alone does not choose a model domain", () => {
  const sources = src({ file: { api_key: "sk-saved" }, flags: { workspaceId: "ws-resource" } });
  expect(resolveApiKey(sources).baseUrl).toBe("https://trial.cn-beijing.maas.aliyuncs.com");
  expect(buildSettings(sources).explicitWorkspaceId).toBe("ws-resource");
});

test.each(["broken-url", "ftp://invalid.example", null, 123, ""])(
  "a malformed saved URL %j cannot send a Profile key to trial",
  (baseUrl) => {
    const file = parseConfigFile({ api_key: "sk-legacy", base_url: baseUrl });
    const sources = src({ file });
    expect(() => resolveApiKey(sources)).toThrow(/Invalid model base URL/);
    expect(optionalModelBaseUrlState(sources).baseUrl).toBe("");
    expect(resolveModelBaseUrl(src({ file, flags: { baseUrl: "https://proxy.example" } }))).toBe(
      "https://proxy.example",
    );
  },
);

test("optional clients tolerate malformed model env without weakening model URL validation", () => {
  const sources = src({ env: { DASHSCOPE_BASE_URL: "broken-url" } });
  expect(optionalModelBaseUrlState(sources).baseUrl).toBe("");
  expect(() => resolveModelBaseUrl(sources)).toThrow(/Invalid model base URL/);
  expect(resolveApiKey(src({ file: parseConfigFile({ api_key: "sk-legacy" }) })).baseUrl).toBe(
    "https://trial.cn-beijing.maas.aliyuncs.com",
  );
});
