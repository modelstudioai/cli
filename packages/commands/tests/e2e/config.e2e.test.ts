import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { parse as parseToml } from "smol-toml";
import { describe, expect, test } from "vite-plus/test";
import { parseStdoutJson, runCommandHelp, runCommandE2e, runCommandInProcess } from "./helpers.ts";
import { AUTH_ROUTES, CONFIG_ROUTES, TEXT_CHAT_ROUTES, USAGE_ROUTES } from "./topic-routes.ts";

/**
 * Config 相关 E2E
 */

describe("e2e: config", () => {
  test("存量地域没有默认地址时 auth status 和 config show 都提示补 Base URL", async () => {
    const directory = mkdtempSync(join(tmpdir(), "bl-legacy-region-"));
    const path = join(directory, "config.json");
    const file = JSON.stringify({
      language: "zh-CN",
      api_key: "sk-legacy-example",
      console_region: "cn-shanghai",
    });
    const env = { BAILIAN_CONFIG_DIR: directory, DASHSCOPE_API_KEY: "", DASHSCOPE_BASE_URL: "" };
    try {
      writeFileSync(path, file);
      const status = await runCommandInProcess(
        AUTH_ROUTES,
        ["auth", "status", "--output", "json"],
        env,
      );
      const show = await runCommandInProcess(
        CONFIG_ROUTES,
        ["config", "show", "--output", "json"],
        env,
      );
      expect(status.exitCode, status.stderr).toBe(0);
      expect(show.exitCode, show.stderr).toBe(0);
      expect(JSON.parse(status.stdout).hint).toContain("无法推导");
      expect(JSON.parse(show.stdout)).toMatchObject({
        effective_base_url: null,
        model_connection_error: expect.stringContaining("无法推导"),
      });
      expect(status.stdout + show.stdout).not.toMatch(
        /尚未配置模型 API Key|sk-legacy-example|trial\./,
      );
      expect(readFileSync(path, "utf8")).toBe(file);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("config show --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(CONFIG_ROUTES, ["config", "show", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/show|config/i);
  });

  test("config set --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(CONFIG_ROUTES, ["config", "set", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--base-url");
  });

  test("config set pairs a new API key with its own URL in a single Profile write", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bl-config-pair-"));
    try {
      const path = join(dir, "config.json");
      const old = { api_key: "sk-previous", base_url: "https://old.example.com" };
      writeFileSync(path, JSON.stringify({ stage: old }));
      const secret = "sk-fixture-9876";
      const set = (...args: string[]) =>
        runCommandInProcess(
          CONFIG_ROUTES,
          ["config", "set", "--config", "stage", "--output", "json", ...args],
          { BAILIAN_CONFIG_DIR: dir, DASHSCOPE_BASE_URL: "https://env.example.com" },
        );
      const pair = ["--key", "api-key", "--value", secret];
      for (const args of [
        pair,
        [...pair, "--dry-run"],
        [...pair, "--base-url", "bad"],
        ["--key", "timeout", "--value", "60", "--base-url", old.base_url],
      ]) {
        const result = await set(...args);
        expect(result.exitCode, result.stderr).toBe(2);
        expect(result.stderr + result.stdout).not.toContain(secret);
        expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ stage: old });
      }
      const url = "https://new.example.com";
      const complete = [...pair, "--base-url", url + "/api/v1"];
      const preview = await set(...complete, "--dry-run");
      expect(preview.exitCode, preview.stderr).toBe(0);
      expect(parseStdoutJson(preview.stdout)).toMatchObject({
        would_set: { api_key: "sk-f...9876", base_url: url },
      });
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ stage: old });
      const saved = await set(...complete);
      expect(saved.exitCode, saved.stderr).toBe(0);
      expect(saved.stdout + saved.stderr).not.toContain(secret);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
        stage: { api_key: secret, base_url: url },
      });
      const plan = await set("--key", "api_key", "--value", "sk-sp-fixture");
      expect(plan.exitCode, plan.stderr).toBe(0);
      expect(JSON.parse(readFileSync(path, "utf8")).stage.base_url).toBe(
        "https://token-plan.cn-beijing.maas.aliyuncs.com",
      );
      const singapore = "https://token-plan.ap-southeast-1.maas.aliyuncs.com";
      const rotate = ["--key", "api_key", "--value", "sk-sp-rotated"];
      const regional = await set(...rotate, "--base-url", singapore);
      expect(regional.exitCode, regional.stderr).toBe(0);
      const next = ["--key", "api-key", "--value", "sk-sp-next"];
      const previewPlan = await set(...next, "--dry-run");
      expect(parseStdoutJson(previewPlan.stdout)).toMatchObject({
        would_set: { base_url: singapore },
      });
      const rotated = await set(...next);
      expect(rotated.exitCode, rotated.stderr).toBe(0);
      expect(JSON.parse(readFileSync(path, "utf8")).stage).toMatchObject({
        api_key: "sk-sp-next",
        base_url: singapore,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("config list/use --help 正常退出", async () => {
    const listResult = await runCommandHelp(CONFIG_ROUTES, ["config", "list", "--help"]);
    expect(listResult.exitCode, listResult.stderr).toBe(0);
    expect(listResult.stderr).toMatch(/list|active|profile/i);

    const useResult = await runCommandHelp(CONFIG_ROUTES, ["config", "use", "--help"]);
    expect(useResult.exitCode, useResult.stderr).toBe(0);
    expect(useResult.stderr).toMatch(/use|--name|active/i);
  });

  test("config ui --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(CONFIG_ROUTES, ["config", "ui", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/ui|--port|--no-open|web/i);
  });

  test("config ui --dry-run 打印计划不起服务", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(CONFIG_ROUTES, [
      "config",
      "ui",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ host?: string; routes?: string[] }>(stdout);
    expect(data.host).toBe("127.0.0.1");
    expect(Array.isArray(data.routes)).toBe(true);
  });

  test("config show --output json", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "show",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      config_file?: string;
      base_url?: string;
      DASHSCOPE_BASE_URL?: string;
      timeout?: number;
      watermark?: boolean;
      skill_fanout?: boolean;
    }>(stdout);
    expect(data.config_file).toBeDefined();
    expect(data).toHaveProperty("effective_base_url");
    expect(data.timeout).toBeDefined();
    expect(data.watermark).toBe(true);
    expect(data.skill_fanout).toBe(true);
  });

  test("config set 将 skill_fanout 作为 boolean 写入并由 config show 读回", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-config-skill-fanout-"));
    try {
      const env = { BAILIAN_CONFIG_DIR: configDir };
      const setResult = await runCommandE2e(
        CONFIG_ROUTES,
        ["config", "set", "--key", "skill_fanout", "--value", "false", "--output", "json"],
        env,
      );
      expect(setResult.exitCode, setResult.stderr).toBe(0);
      expect(parseStdoutJson<{ skill_fanout?: boolean }>(setResult.stdout).skill_fanout).toBe(
        false,
      );

      const persisted = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
        string,
        unknown
      >;
      expect(persisted.skill_fanout).toBe(false);

      const showResult = await runCommandE2e(
        CONFIG_ROUTES,
        ["config", "show", "--output", "json"],
        env,
      );
      expect(showResult.exitCode, showResult.stderr).toBe(0);
      expect(parseStdoutJson<{ skill_fanout?: boolean }>(showResult.stdout).skill_fanout).toBe(
        false,
      );
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("config set 将 watermark 作为 boolean 写入并由 config show 读回", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-config-watermark-"));
    try {
      const env = { BAILIAN_CONFIG_DIR: configDir };
      const setResult = await runCommandE2e(
        CONFIG_ROUTES,
        [
          "config",
          "set",
          "--config",
          "media",
          "--key",
          "watermark",
          "--value",
          "false",
          "--output",
          "json",
        ],
        env,
      );
      expect(setResult.exitCode, setResult.stderr).toBe(0);
      expect(parseStdoutJson<{ watermark?: boolean }>(setResult.stdout).watermark).toBe(false);

      const persisted = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
        string,
        Record<string, unknown>
      >;
      expect(persisted.media?.watermark).toBe(false);

      const showResult = await runCommandE2e(
        CONFIG_ROUTES,
        ["config", "show", "--config", "media", "--output", "json"],
        env,
      );
      expect(showResult.exitCode, showResult.stderr).toBe(0);
      expect(parseStdoutJson<{ watermark?: boolean }>(showResult.stdout).watermark).toBe(false);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("config show --output text", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "show",
      "--output",
      "text",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toMatch(/config_file|timeout|base_url/i);
  });

  test("config show 脱敏 security_token", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-config-show-secret-"));
    try {
      const securityToken = "sts-sensitive-token";
      writeFileSync(
        join(configDir, "config.json"),
        JSON.stringify({ security_token: securityToken }, null, 2) + "\n",
      );

      const { stdout, stderr, exitCode } = await runCommandE2e(
        CONFIG_ROUTES,
        ["config", "show", "--output", "json"],
        { BAILIAN_CONFIG_DIR: configDir },
      );
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{ security_token?: string }>(stdout);
      expect(data.security_token).toBe("sts-...oken");
      expect(stdout).not.toContain(securityToken);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("config show 脱敏 DASHSCOPE_*，JSON 用 active 标出生效层且值保持干净", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-config-show-env-"));
    try {
      writeFileSync(
        join(configDir, "config.json"),
        JSON.stringify(
          {
            api_key: "sk-file-secret-key",
            base_url: "https://file.example.com",
          },
          null,
          2,
        ) + "\n",
      );

      const { stdout, stderr, exitCode } = await runCommandE2e(
        CONFIG_ROUTES,
        ["config", "show", "--output", "json"],
        {
          BAILIAN_CONFIG_DIR: configDir,
          DASHSCOPE_API_KEY: "sk-env-secret-key",
          DASHSCOPE_BASE_URL: "https://env.example.com",
        },
      );
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{
        api_key?: string;
        base_url?: string;
        DASHSCOPE_API_KEY?: string;
        DASHSCOPE_BASE_URL?: string;
        active?: { api_key?: string; base_url?: string };
      }>(stdout);
      expect(data.DASHSCOPE_API_KEY).toBeDefined();
      expect(data.DASHSCOPE_API_KEY).not.toContain("sk-env-secret-key");
      expect(data.DASHSCOPE_API_KEY).not.toMatch(/active/);
      expect(data.DASHSCOPE_BASE_URL).toBe("https://env.example.com");
      expect(data.api_key).toBeDefined();
      expect(data.api_key).not.toMatch(/active/);
      expect(data.api_key).not.toContain("sk-file-secret-key");
      expect(data.base_url).toBe("https://file.example.com");
      expect(data.active).toEqual({ api_key: "env", base_url: "env" });
      expect(stdout).not.toContain("sk-env-secret-key");
      expect(stdout).not.toContain("sk-file-secret-key");
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("config show 区分环境中生效的地址和未保存的地址", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-config-show-env-base-only-"));
    try {
      writeFileSync(
        join(configDir, "config.json"),
        JSON.stringify({ api_key: "sk-file" }, null, 2) + "\n",
      );

      const { stdout, stderr, exitCode } = await runCommandE2e(
        CONFIG_ROUTES,
        ["config", "show", "--output", "json"],
        {
          BAILIAN_CONFIG_DIR: configDir,
          DASHSCOPE_API_KEY: "",
          DASHSCOPE_BASE_URL: "https://env.example.com",
        },
      );
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{
        base_url?: string;
        DASHSCOPE_BASE_URL?: string;
        active?: { api_key?: string; base_url?: string };
      }>(stdout);
      expect(data.base_url).toBeUndefined();
      expect(data).toMatchObject({ effective_base_url: "https://env.example.com" });
      expect(data.DASHSCOPE_BASE_URL).toBe("https://env.example.com");
      expect(data.active).toEqual({ api_key: "config", base_url: "env" });
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test.each([
    ["sk-sp-example-key", "https://token-plan.cn-beijing.maas.aliyuncs.com"],
    ["sk-unpaired-example-key", null],
  ])(
    "config show never marks the saved URL active for an overriding Key %s",
    async (key, expected) => {
      const configDir = mkdtempSync(join(tmpdir(), "bl-show-effective-"));
      const saved = "https://ws-profile.cn-beijing.maas.aliyuncs.com";
      try {
        writeFileSync(
          join(configDir, "config.json"),
          JSON.stringify({ api_key: "sk-saved-example-key", base_url: saved, language: "en-US" }),
        );
        const env = {
          BAILIAN_CONFIG_DIR: configDir,
          DASHSCOPE_API_KEY: key,
          DASHSCOPE_BASE_URL: "",
        };
        const show = (format: string) =>
          runCommandInProcess(CONFIG_ROUTES, ["config", "show", "--output", format], env);
        const result = await show("json");
        expect(result.exitCode, result.stderr).toBe(0);
        const data = JSON.parse(result.stdout);
        expect(data.base_url).toBe(saved);
        expect(data.effective_base_url).toBe(expected);
        expect(data.active).toEqual(expected ? { api_key: "env" } : {});
        const text = await show("text");
        expect(text.stdout).not.toContain(saved + " (active)");
        expect(text.stdout).toContain(expected ? expected + " (active)" : "DASHSCOPE_BASE_URL");
        expect(result.stdout + text.stdout).not.toContain(key);
      } finally {
        rmSync(configDir, { recursive: true, force: true });
      }
    },
  );

  test("config show 对 DASHSCOPE_BASE_URL 只展示 origin，不泄露 userinfo/query", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-config-show-env-url-secret-"));
    const rawEnvBaseUrl = "https://user:pass@example.com/path?token=super-secret#frag";
    try {
      writeFileSync(join(configDir, "config.json"), "{}\n");

      const { stdout, stderr, exitCode } = await runCommandE2e(
        CONFIG_ROUTES,
        ["config", "show", "--output", "json"],
        {
          BAILIAN_CONFIG_DIR: configDir,
          DASHSCOPE_BASE_URL: rawEnvBaseUrl,
        },
      );
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{
        DASHSCOPE_BASE_URL?: string;
        active?: { base_url?: string };
      }>(stdout);
      expect(data.DASHSCOPE_BASE_URL).toBe("https://example.com");
      expect(data.active?.base_url).toBeUndefined();
      expect(data).toMatchObject({ effective_base_url: null });
      expect(stdout).not.toContain("user:pass");
      expect(stdout).not.toContain("super-secret");
      expect(stdout).not.toContain(rawEnvBaseUrl);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("config set 缺少 --key / --value 时报用法错误并退出 (2)", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, ["config", "set", "--quiet"]);
    expect(exitCode, stderr).toBe(2);
    expect(stderr).toMatch(/--key|--value|Usage:/i);
  });

  test("config use 缺少 --name 时报用法错误并退出 (2)", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, ["config", "use", "--quiet"]);
    expect(exitCode, stderr).toBe(2);
    expect(stderr).toMatch(/--name|Usage:/i);
  });

  test("config use 持久化激活项，config list 展示激活状态", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-config-use-"));
    try {
      const configPath = join(configDir, "config.json");
      writeFileSync(configPath, JSON.stringify({ dev: { output: "json" } }, null, 2) + "\n");
      const env = { BAILIAN_CONFIG_DIR: configDir };

      const useResult = await runCommandE2e(
        CONFIG_ROUTES,
        ["config", "use", "--name", "dev", "--output", "json"],
        env,
      );
      expect(useResult.exitCode, useResult.stderr).toBe(0);
      expect(parseStdoutJson<{ active_config?: string }>(useResult.stdout).active_config).toBe(
        "dev",
      );
      expect(JSON.parse(readFileSync(configPath, "utf8")).active_config).toBe("dev");

      const listResult = await runCommandE2e(
        CONFIG_ROUTES,
        ["config", "list", "--output", "json"],
        env,
      );
      expect(listResult.exitCode, listResult.stderr).toBe(0);
      const listData = parseStdoutJson<{
        active_config?: string;
        profiles?: string[];
      }>(listResult.stdout);
      expect(listData.active_config).toBe("dev");
      expect(listData.profiles).toEqual(["default", "dev"]);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("config use --dry-run 校验目标但不修改激活项", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-config-use-dry-run-"));
    try {
      const configPath = join(configDir, "config.json");
      writeFileSync(configPath, JSON.stringify({ dev: { output: "json" } }, null, 2) + "\n");
      const result = await runCommandInProcess(
        CONFIG_ROUTES,
        ["config", "use", "--name", "dev", "--dry-run", "--output", "json"],
        { BAILIAN_CONFIG_DIR: configDir },
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(parseStdoutJson<{ would_activate?: string }>(result.stdout).would_activate).toBe(
        "dev",
      );
      expect(JSON.parse(readFileSync(configPath, "utf8")).active_config).toBeUndefined();
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("config use 拒绝不存在的 Profile 且不写入状态", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-config-use-missing-"));
    try {
      const configPath = join(configDir, "config.json");
      writeFileSync(configPath, JSON.stringify({ output: "text" }, null, 2) + "\n");
      const result = await runCommandE2e(
        CONFIG_ROUTES,
        ["config", "use", "--name", "missing", "--output", "json"],
        { BAILIAN_CONFIG_DIR: configDir },
      );
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toMatch(/does not exist/);
      expect(JSON.parse(readFileSync(configPath, "utf8")).active_config).toBeUndefined();
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("config set language 拒绝不支持的值", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "set",
      "--key",
      "language",
      "--value",
      "fr-FR",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Invalid language|en-US, zh-CN/i);
  });

  test("config set 非法 key 时退出为用法错误", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "set",
      "--key",
      "not-a-real-key",
      "--value",
      "x",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Invalid config key|not-a-real-key/i);
  });

  test("config set 非法 output", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "set",
      "--key",
      "output",
      "--value",
      "yaml",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Invalid output|text, json/i);
  });

  test("config set 非法 timeout", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "set",
      "--key",
      "timeout",
      "--value",
      "0",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Invalid timeout|positive/i);
  });

  test("config set 归一化 Base URL 并拒绝非法协议", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-config-base-url-"));
    try {
      const setResult = await runCommandE2e(
        CONFIG_ROUTES,
        [
          "config",
          "set",
          "--key",
          "base_url",
          "--value",
          "https://proxy.example.com/bailian/compatible-mode/v1/?x=1#fragment",
          "--output",
          "json",
        ],
        { BAILIAN_CONFIG_DIR: configDir },
      );
      expect(setResult.exitCode, setResult.stderr).toBe(0);
      expect(parseStdoutJson<{ base_url?: string }>(setResult.stdout).base_url).toBe(
        "https://proxy.example.com",
      );
      expect(JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")).base_url).toBe(
        "https://proxy.example.com",
      );

      const invalidResult = await runCommandE2e(
        CONFIG_ROUTES,
        ["config", "set", "--key", "base_url", "--value", "ftp://example.com/models"],
        { BAILIAN_CONFIG_DIR: configDir },
      );
      expect(invalidResult.exitCode).toBe(2);
      expect(invalidResult.stderr).toMatch(/Invalid model base URL/);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("config set 将 API Key 能力列表写入命名 Profile 并保留显式空列表", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-config-api-key-capabilities-"));
    try {
      const configPath = join(configDir, "config.json");
      const env = { BAILIAN_CONFIG_DIR: configDir };
      const setResult = await runCommandE2e(
        CONFIG_ROUTES,
        [
          "config",
          "set",
          "--config",
          "company-plan",
          "--key",
          "api-key-capabilities",
          "--value",
          "text.chat,image.generate,text.chat",
          "--output",
          "json",
        ],
        env,
      );
      expect(setResult.exitCode, setResult.stderr).toBe(0);
      const setData = parseStdoutJson<{
        api_key_capabilities?: string[];
        config?: string;
      }>(setResult.stdout);
      expect(setData.api_key_capabilities).toEqual(["text.chat", "image.generate"]);
      expect(setData.config).toBe("company-plan");

      const persisted = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
      expect((persisted["company-plan"] as Record<string, unknown>).api_key_capabilities).toEqual([
        "text.chat",
        "image.generate",
      ]);

      const clearResult = await runCommandE2e(
        CONFIG_ROUTES,
        [
          "config",
          "set",
          "--config",
          "company-plan",
          "--key",
          "api-key-capabilities",
          "--value",
          "[]",
          "--output",
          "json",
        ],
        env,
      );
      expect(clearResult.exitCode, clearResult.stderr).toBe(0);
      expect(
        parseStdoutJson<{ api_key_capabilities?: string[] }>(clearResult.stdout)
          .api_key_capabilities,
      ).toEqual([]);

      const cleared = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
      expect((cleared["company-plan"] as Record<string, unknown>).api_key_capabilities).toEqual([]);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("config set --dry-run 不落盘（仅输出 would_set）", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(CONFIG_ROUTES, [
      "config",
      "set",
      "--dry-run",
      "--key",
      "output",
      "--value",
      "json",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ would_set?: { output?: string } }>(stdout);
    expect(data.would_set?.output).toBe("json");
  });

  test("config set --dry-run 支持连字符别名 key", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(CONFIG_ROUTES, [
      "config",
      "set",
      "--dry-run",
      "--key",
      "default-text-model",
      "--value",
      "qwen3.7-max",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      would_set?: { default_text_model?: string };
    }>(stdout);
    expect(data.would_set?.default_text_model).toBe("qwen3.7-max");
  });

  test("config set --dry-run 支持图生视频默认模型别名", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(CONFIG_ROUTES, [
      "config",
      "set",
      "--dry-run",
      "--key",
      "default-image-to-video-model",
      "--value",
      "happyhorse-1.1-i2v",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      would_set?: { default_image_to_video_model?: string };
    }>(stdout);
    expect(data.would_set?.default_image_to_video_model).toBe("happyhorse-1.1-i2v");
  });

  test("config set --dry-run 支持参考生视频默认模型别名", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(CONFIG_ROUTES, [
      "config",
      "set",
      "--dry-run",
      "--key",
      "default-reference-to-video-model",
      "--value",
      "happyhorse-1.1-r2v",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      would_set?: { default_reference_to_video_model?: string };
    }>(stdout);
    expect(data.would_set?.default_reference_to_video_model).toBe("happyhorse-1.1-r2v");
  });

  test("config set --dry-run 展示归一化后的 Base URL", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(CONFIG_ROUTES, [
      "config",
      "set",
      "--dry-run",
      "--key",
      "base-url",
      "--value",
      "https://proxy.example.com/apps/anthropic/?x=1#fragment",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ would_set?: { base_url?: string } }>(stdout);
    expect(data.would_set?.base_url).toBe("https://proxy.example.com");
  });

  test("config set --dry-run 支持 AccessKey 短字段别名", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(CONFIG_ROUTES, [
      "config",
      "set",
      "--dry-run",
      "--key",
      "access-key-id",
      "--value",
      "LTAI-config-placeholder",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ would_set?: { access_key_id?: string } }>(stdout);
    expect(data.would_set?.access_key_id).toBe("LTAI...lder");
  });

  test.each(["api-key", "access_key_secret", "access-token", "security_token"])(
    "config set --dry-run masks %s",
    async (key) => {
      const secret = "sk-sp-test-only-1234";
      const { stdout, stderr, exitCode } = await runCommandInProcess(CONFIG_ROUTES, [
        "config",
        "set",
        "--dry-run",
        "--key",
        key,
        "--value",
        secret,
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      expect(stdout + stderr).not.toContain(secret);
      expect(parseStdoutJson(stdout)).toMatchObject({
        would_set: { [key.replaceAll("-", "_")]: "sk-s...1234" },
      });
    },
  );

  test("config set 不接受旧 OpenAPI AccessKey 字段名", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "set",
      "--key",
      "openapi_access_key_id",
      "--value",
      "LTAI-config-placeholder",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Invalid config key|openapi_access_key_id/);
  });

  test("config agent --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(CONFIG_ROUTES, ["config", "agent", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/agent|--base-url|--model/i);
  });

  test("config agent 缺少 --api-key/--key 时报用法错误并退出 (2)", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "agent",
      "--agent",
      "claude-code",
      "--base-url",
      "https://dashscope.aliyuncs.com/apps/anthropic",
      "--model",
      "qwen3-max",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--api-key|--key|Usage:/i);
  });

  test("config agent --api-key 与 --key 同传时报用法错误 (2)", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "agent",
      "--agent",
      "claude-code",
      "--base-url",
      "https://dashscope.aliyuncs.com/apps/anthropic",
      "--api-key",
      "sk-placeholder",
      "--key",
      "o1_AbC123kaQ9JHCXF2GepMW4oJTD7ODPw_Hx",
      "--model",
      "qwen3-max",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/mutually exclusive|--api-key/i);
  });

  test("config agent --key 非法值时报用法错误 (2)", async () => {
    const { stderr, exitCode } = await runCommandInProcess(CONFIG_ROUTES, [
      "config",
      "agent",
      "--agent",
      "claude-code",
      "--base-url",
      "https://dashscope.aliyuncs.com/apps/anthropic",
      "--key",
      "not-an-encoded-key",
      "--model",
      "qwen3-max",
      "--dry-run",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Invalid obfuscated API key|o1_/i);
  });

  test("config agent --key 合法值 --dry-run 解码成功且输出脱敏", async () => {
    const home = mkdtempSync(join(tmpdir(), "bl-config-agent-key-"));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        CONFIG_ROUTES,
        [
          "config",
          "agent",
          "--agent",
          "claude-code",
          "--base-url",
          "https://dashscope.aliyuncs.com/apps/anthropic",
          "--key",
          // encode("sk-e2e-key-placeholder", salt "AbC123") 的固定产物
          "o1_AbC123kaQ9JHCXF2GepMW4oJTD7ODPw_Hx",
          "--model",
          "qwen3-max",
          "--dry-run",
          "--output",
          "json",
        ],
        { HOME: home },
      );
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{ agent?: string; api_key?: string }>(stdout);
      expect(data.agent).toBe("claude-code");
      // 解码后的真实 key 不得明文出现，且脱敏值非空
      expect(stdout).not.toContain("sk-e2e-key-placeholder");
      expect(data.api_key).toBeTruthy();
      expect(existsSync(join(home, ".claude", "settings.json"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("config agent --region 转为 base URL，--dry-run 成功", async () => {
    const home = mkdtempSync(join(tmpdir(), "bl-config-agent-region-"));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        CONFIG_ROUTES,
        [
          "config",
          "agent",
          "--agent",
          "qwen-code",
          "--region",
          "cn-beijing",
          "--api-key",
          "sk-region-placeholder",
          "--model",
          "qwen3.8-max-preview",
          "--dry-run",
          "--output",
          "json",
        ],
        { HOME: home },
      );
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{ agent?: string; base_url?: string }>(stdout);
      expect(data.agent).toBe("qwen-code");
      expect(data.base_url).toBe(
        "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("config agent --base-url 与 --region 同传时报用法错误 (2)", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "agent",
      "--agent",
      "qwen-code",
      "--base-url",
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
      "--region",
      "cn-beijing",
      "--api-key",
      "sk-placeholder",
      "--model",
      "qwen3-coder-plus",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/mutually exclusive|--base-url|--region/i);
  });

  test("config agent 既缺 --base-url 又缺 --region 时报用法错误 (2)", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "agent",
      "--agent",
      "qwen-code",
      "--api-key",
      "sk-placeholder",
      "--model",
      "qwen3-coder-plus",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--base-url|--region|Usage:/i);
  });

  test("config agent 非法 --agent 时退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runCommandE2e(CONFIG_ROUTES, [
      "config",
      "agent",
      "--agent",
      "not-an-agent",
      "--base-url",
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
      "--api-key",
      "sk-placeholder",
      "--model",
      "qwen3-max",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/not-an-agent|claude-code|agent/i);
  });

  test("config agent --dry-run 输出脱敏信息且不写盘", async () => {
    const home = mkdtempSync(join(tmpdir(), "bl-config-agent-dry-"));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        CONFIG_ROUTES,
        [
          "config",
          "agent",
          "--agent",
          "claude-code",
          "--base-url",
          "https://dashscope.aliyuncs.com/apps/anthropic",
          "--api-key",
          "sk-secret-placeholder",
          "--model",
          "qwen3-max",
          "--dry-run",
          "--output",
          "json",
        ],
        { HOME: home },
      );
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{
        agent?: string;
        base_url?: string;
        model?: string;
        api_key?: string;
      }>(stdout);
      expect(data.agent).toBe("claude-code");
      expect(data.base_url).toBe("https://dashscope.aliyuncs.com/apps/anthropic");
      expect(data.model).toBe("qwen3-max");
      expect(stdout).not.toContain("sk-secret-placeholder");
      expect(existsSync(join(home, ".claude", "settings.json"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("config agent codex 绑定 provider 凭据且保留 Codex 登录", async () => {
    const home = mkdtempSync(join(tmpdir(), "bl-config-agent-codex-"));
    try {
      mkdirSync(join(home, ".codex"), { recursive: true });
      const existingAuth = { auth_mode: "chatgpt", tokens: { access_token: "existing" } };
      writeFileSync(join(home, ".codex", "auth.json"), JSON.stringify(existingAuth));
      writeFileSync(
        join(home, ".codex", "config.toml"),
        'cli_auth_credentials_store = "ephemeral"\n',
      );
      const { stderr, exitCode } = await runCommandE2e(
        CONFIG_ROUTES,
        [
          "config",
          "agent",
          "--agent",
          "codex",
          "--base-url",
          "https://dashscope.aliyuncs.com/compatible-mode/v1",
          "--api-key",
          "sk-codex-placeholder",
          "--model",
          "qwen3-coder-plus",
        ],
        { HOME: home },
      );
      expect(exitCode, stderr).toBe(0);
      const toml = readFileSync(join(home, ".codex", "config.toml"), "utf8");
      expect(toml).toContain('model_provider = "bailian-cli"');
      expect(toml).not.toContain('env_key = "OPENAI_API_KEY"');
      expect(toml).not.toContain("requires_openai_auth");
      expect(toml).toContain('cli_auth_credentials_store = "ephemeral"');
      expect(toml).toContain("[model_providers.bailian-cli.auth]");
      // 默认即 responses（新版 Codex 已不支持 chat）
      expect(toml).toContain('wire_api = "responses"');
      expect(JSON.parse(readFileSync(join(home, ".codex", "auth.json"), "utf8"))).toEqual(
        existingAuth,
      );
      const config = parseToml(toml) as {
        model_providers: Record<string, { auth: { command: string; args: [string, string] } }>;
      };
      const { command, args } = config.model_providers["bailian-cli"].auth;
      const [helper, credential] = args;
      expect(command).toBe("node");
      expect(helper).toBe(join(home, ".codex", "bailian-cli-provider-auth.mjs"));
      expect(existsSync(helper)).toBe(true);
      expect(dirname(credential)).toBe(join(home, ".codex"));
      expect(JSON.parse(readFileSync(credential, "utf8")).api_key).toBe("sk-codex-placeholder");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("config agent hermes 写入官方扁平 model.* 结构", async () => {
    const home = mkdtempSync(join(tmpdir(), "bl-config-agent-hermes-"));
    try {
      const { stderr, exitCode } = await runCommandE2e(
        CONFIG_ROUTES,
        [
          "config",
          "agent",
          "--agent",
          "hermes",
          "--base-url",
          "https://dashscope.aliyuncs.com/compatible-mode/v1",
          "--api-key",
          "sk-hermes-placeholder",
          "--model",
          "qwen3-coder-plus",
        ],
        { HOME: home },
      );
      expect(exitCode, stderr).toBe(0);
      const yamlText = readFileSync(join(home, ".hermes", "config.yaml"), "utf8");
      expect(yamlText).toContain("default: qwen3-coder-plus");
      expect(yamlText).toContain("provider: custom");
      expect(yamlText).toContain("base_url: https://dashscope.aliyuncs.com/compatible-mode/v1");
      expect(yamlText).toContain("api_key: sk-hermes-placeholder");
      // OpenAI 兼容端点不写 api_mode
      expect(yamlText).not.toContain("api_mode");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

test("config UI JSON fails once before opening a browser or server", async () => {
  const result = await runCommandE2e(CONFIG_ROUTES, [
    "config",
    "ui",
    "--output",
    "json",
    "--quiet",
  ]);
  expect(result.exitCode, result.stderr).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr.trim().split("\n")).toHaveLength(1);
  expect(JSON.parse(result.stderr)).toMatchObject({
    error: { code: 2, message: expect.stringContaining("requires --output text") },
  });
});

test.each(["env", "profile"])(
  "invalid %s URL leaves diagnostics and repair available",
  async (source) => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-bad-base-url-"));
    try {
      const invalid = "ftp://username:hidden-marker@example.test/path";
      const file = join(configDir, "config.json");
      writeFileSync(
        file,
        JSON.stringify({
          api_key: "sk-test-only",
          ...(source === "profile" ? { base_url: invalid } : {}),
        }),
      );
      const env = {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: source === "env" ? invalid : "",
      };
      const routes = { ...CONFIG_ROUTES, ...AUTH_ROUTES, ...USAGE_ROUTES, ...TEXT_CHAT_ROUTES };
      const run = (...args: string[]) =>
        runCommandInProcess(routes, [...args, "--output", "json"], env);
      for (const args of [
        ["auth", "status"],
        ["usage", "overview", "--dry-run"],
        ["config", "set", "--key", "language", "--value", "zh-CN"],
      ]) {
        const result = await run(...args);
        expect(result.exitCode, result.stderr).toBe(0);
      }
      const shown = await run("config", "show");
      expect(shown.exitCode, shown.stderr).toBe(0);
      expect(JSON.parse(shown.stdout)).toMatchObject({
        effective_base_url: null,
        model_connection_error: expect.any(String),
      });
      expect(shown.stdout + shown.stderr).not.toContain("hidden-marker");
      if (source === "profile")
        expect(JSON.parse(readFileSync(file, "utf8")).base_url).toBe(invalid);
      const chat = ["text", "chat", "--message", "hello", "--dry-run"];
      const rejected = await run(...chat);
      expect(rejected.exitCode, rejected.stderr).toBe(2);
      expect(rejected.stderr).toMatch(/Invalid model base URL/);
      expect(rejected.stderr).not.toContain("hidden-marker");
      expect((await run(...chat, "--base-url", "https://proxy.example.test")).exitCode).toBe(0);
      if (source === "profile") {
        const repair = await run(
          "config",
          "set",
          "--key",
          "base_url",
          "--value",
          "https://proxy.example.test",
        );
        expect(repair.exitCode, repair.stderr).toBe(0);
        expect((await run(...chat)).exitCode).toBe(0);
      }
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  },
);
