import { httpTransport } from "bailian-cli-core";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withIsolatedHome } from "e2e/isolation";
import { expect, test, vi } from "vite-plus/test";
import { runCommandInProcess } from "./helpers.ts";
import { AUTH_ROUTES, CONFIG_ROUTES, TEXT_CHAT_ROUTES } from "./topic-routes.ts";

const origin = "https://ws-b.cn-beijing.maas.aliyuncs.com";
const preOrigin = "https://ws-b.cn-beijing.pre-maas.aliyuncs.com";
const routes = { ...AUTH_ROUTES, ...CONFIG_ROUTES, ...TEXT_CHAT_ROUTES };
const preKey = "sk-fixture-pre";
const online = JSON.stringify({
  api_key: "sk-fixture-online",
  base_url: "https://ws-a.cn-beijing.maas.aliyuncs.com",
  default_text_model: "online-only",
});

test("pre-release model login, status, invocation and logout use only the current environment", async () => {
  await withIsolatedHome(async (home, configDir) => {
    const env = { HOME: home, BAILIAN_CONFIG_DIR: configDir, BAILIAN_PRE: "1" };
    const run = async (...args: string[]) => {
      const result = await runCommandInProcess(routes, [...args, "--output", "json"], env);
      expect(result.exitCode, result.stderr).toBe(0);
      return JSON.parse(result.stdout);
    };
    const productionPath = join(configDir, "config.json");
    const prePath = join(configDir, "pre", "control-pre.json");
    writeFileSync(productionPath, online);
    const seen: string[][] = [];
    const transport = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      seen.push([url, new Headers(init?.headers).get("authorization") ?? ""]);
      return Response.json({
        data: [],
        choices: [{ message: { role: "assistant", content: "ok" } }],
      });
    });
    try {
      const missing = await runCommandInProcess(routes, ["text", "chat", "--message", "hi"], env);
      expect(missing.exitCode).not.toBe(0);
      expect(seen).toEqual([]);
      expect(existsSync(prePath)).toBe(false);
      const login = await run("auth", "login", "--api-key", preKey, "--base-url", origin);
      expect(login.config_file).toBe(prePath);
      expect(seen).toEqual([[preOrigin + "/compatible-mode/v1/models", "Bearer " + preKey]]);
      expect(await run("config", "show")).toMatchObject({
        base_url: origin,
        effective_base_url: preOrigin,
      });
      expect(await run("auth", "status")).toMatchObject({
        api_key: { base_url: preOrigin },
        environment: "pre",
      });
      await run("text", "chat", "--message", "hi", "--no-stream");
      expect(seen.at(-1)).toEqual([
        preOrigin + "/compatible-mode/v1/chat/completions",
        "Bearer " + preKey,
      ]);
      expect(await run("auth", "logout", "--dry-run")).toMatchObject({ would_clear: true });
      await run("auth", "logout");
      const stored = JSON.parse(readFileSync(prePath, "utf8"));
      expect(stored.api_key).toBeUndefined();
      expect(stored.base_url).toBeUndefined();
      expect(readFileSync(productionPath, "utf8")).toBe(online);
    } finally {
      transport.mockRestore();
    }
  });
});

test("pre-release overrides, named profiles and rejected logins never change production", async () => {
  await withIsolatedHome(async (home, configDir) => {
    const env = { HOME: home, BAILIAN_CONFIG_DIR: configDir, BAILIAN_PRE: "1" };
    const productionPath = join(configDir, "config.json");
    const prePath = join(configDir, "pre", "control-pre.json");
    writeFileSync(productionPath, online);
    const transport = vi
      .spyOn(httpTransport, "fetch")
      .mockResolvedValue(Response.json({ data: [] }));
    try {
      const login = await runCommandInProcess(
        routes,
        ["auth", "login", "--config", "team", "--api-key", preKey, "--base-url", origin],
        env,
      );
      expect(login.exitCode, login.stderr).toBe(0);
      const saved = readFileSync(prePath, "utf8");
      expect(JSON.parse(saved)).toMatchObject({
        active_config: "team",
        team: { api_key: preKey, base_url: origin },
      });
      const status = await runCommandInProcess(routes, ["auth", "status", "--output", "json"], {
        ...env,
        DASHSCOPE_API_KEY: "sk-fixture-env",
        DASHSCOPE_BASE_URL: "https://ws-env.cn-beijing.maas.aliyuncs.com",
      });
      expect(JSON.parse(status.stdout)).toMatchObject({
        config: "team",
        api_key: { source: "env", base_url: "https://ws-env.cn-beijing.pre-maas.aliyuncs.com" },
      });
      transport.mockResolvedValue(
        Response.json({ code: "AccessDenied", message: "denied" }, { status: 403 }),
      );
      const rejected = await runCommandInProcess(
        routes,
        ["auth", "login", "--api-key", "sk-rejected", "--base-url", preOrigin],
        env,
      );
      expect(rejected.exitCode).not.toBe(0);
      expect(transport.mock.calls.at(-1)?.[0]).toBe(preOrigin + "/compatible-mode/v1/models");
      expect(readFileSync(prePath, "utf8")).toBe(saved);
      expect(readFileSync(productionPath, "utf8")).toBe(online);
    } finally {
      transport.mockRestore();
    }
  });
});

test.each([
  ["--api-key", "  ", "--oauth"],
  ["--api-key", "sk-sp-fixture", "--base-url", ""],
])(
  "login rejects blank inputs instead of choosing another mode or gateway (%s %s %s)",
  async (...args) => {
    await withIsolatedHome(async (home, configDir) => {
      const result = await runCommandInProcess(routes, ["auth", "login", ...args, "--dry-run"], {
        HOME: home,
        BAILIAN_CONFIG_DIR: configDir,
        BAILIAN_PRE: "1",
      });
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stderr).toMatch(/cannot be empty|不能为空/);
      expect(existsSync(join(configDir, "pre", "control-pre.json"))).toBe(false);
    });
  },
);
