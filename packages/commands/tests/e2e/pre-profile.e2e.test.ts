import { httpTransport } from "bailian-cli-core";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withIsolatedHome } from "e2e/isolation";
import { expect, test, vi } from "vite-plus/test";
import { runCommandInProcess } from "./helpers.ts";
import {
  AUTH_ROUTES,
  CONFIG_ROUTES,
  DOCTOR_ROUTES,
  FINETUNE_ROUTES,
  TEXT_CHAT_ROUTES,
} from "./topic-routes.ts";

const origin = "https://ws-b.cn-beijing.maas.aliyuncs.com";
const preOrigin = "https://ws-b.cn-beijing.pre-maas.aliyuncs.com";
const routes = { ...AUTH_ROUTES, ...CONFIG_ROUTES, ...TEXT_CHAT_ROUTES };
const preKey = "sk-fixture-pre";
const online = JSON.stringify({
  api_key: "sk-fixture-online",
  base_url: "https://ws-a.cn-beijing.maas.aliyuncs.com",
  default_text_model: "online-only",
});

function requestUrl(input: Parameters<typeof httpTransport.fetch>[0]): URL {
  return new URL(input instanceof Request ? input.url : input);
}

test.each([
  [
    "dashscope-intl",
    "ap-southeast-1",
    "pre-bailian-singapore-cs.alibabacloud.com",
    "modelstudio-pre.ap-southeast-1.aliyuncs.com",
  ],
  ["dashscope", "cn-beijing", "pre-bailian-cs.console.aliyun.com", "modelstudio-pre.aliyuncs.com"],
])(
  "pre-release catalog and doctor keep the original region of %s",
  async (host, region, consoleHost, modelStudioHost) => {
    await withIsolatedHome(async (home, configDir) => {
      const env = {
        HOME: home,
        BAILIAN_CONFIG_DIR: configDir,
        BAILIAN_PRE: "1",
        BAILIAN_PRE_CONSOLE_GATEWAY: "https://" + consoleHost,
      };
      mkdirSync(join(configDir, "pre"), { recursive: true });
      writeFileSync(
        join(configDir, "pre", "control-pre.json"),
        JSON.stringify({
          control_environment: "pre",
          base_url: `https://${host}.aliyuncs.com`,
          api_key: preKey,
          access_key_id: "fixture-id",
          access_key_secret: "fixture-secret",
        }),
      );
      const transport = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
        if (requestUrl(input).pathname === "/cli/api.json") {
          return Response.json({
            data: { total: 1, list: [{ model: "qwen3-8b", supports: { sft: true } }] },
          });
        }
        return Response.json({ success: true, limits: [] });
      });
      try {
        const catalog = await runCommandInProcess(
          FINETUNE_ROUTES,
          ["finetune", "capability", "--base-model", "qwen3-8b"],
          env,
        );
        expect(catalog.exitCode, catalog.stderr).toBe(0);
        const [url, request] = transport.mock.calls[0]!;
        expect(requestUrl(url).hostname).toBe(consoleHost);
        const form = new URLSearchParams(typeof request?.body === "string" ? request.body : "");
        expect(form.get("region")).toBe(region);
        const doctor = await runCommandInProcess(
          DOCTOR_ROUTES,
          ["doctor", "account", "--model", "qwen3-8b", "--output", "json"],
          env,
        );
        expect(doctor.exitCode, doctor.stderr).toBe(0);
        const requests = transport.mock.calls.map(([input]) => requestUrl(input));
        const limits = requests.filter((url) => url.pathname === "/modelstudio/models/limits");
        expect(limits.map((url) => url.hostname)).toEqual([modelStudioHost]);
        // No control region was set. A Singapore model key must not move Token Plan.
        expect(
          requests.find((url) => url.pathname === "/tokenplan/subscription/seat-detail")?.hostname,
        ).toBe("modelstudio-pre.aliyuncs.com");
      } finally {
        transport.mockRestore();
      }
    });
  },
);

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
      const url = requestUrl(input).href;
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
