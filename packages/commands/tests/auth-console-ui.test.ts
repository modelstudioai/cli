import { expect, test } from "vite-plus/test";
import { createOutputReporter } from "bailian-cli-runtime";
import { makeAuthUiBridge } from "../src/commands/auth/console-ui.ts";
import {
  buildSettings,
  type AuthState,
  type AuthStore,
  type Identity,
  type PreControlPlane,
  type Settings,
} from "bailian-cli-core";

/** Build a bridge over a fake AuthStore. Start methods are covered by dedicated
 * preflight tests; successful browser login is not exercised here. */
function bridgeWith(
  state: AuthState,
  onLogout?: (scope: string) => Promise<boolean>,
  options?: { preControlPlane?: PreControlPlane; warnings?: string[] },
) {
  const settings: Settings = buildSettings({
    flags: { output: "text" },
    file: {},
    env: {},
    ...(options?.preControlPlane ? { preControlPlane: options.preControlPlane } : {}),
  });
  const authStore = {
    describe: () => state,
    stored: () => ({ apiKey: false, console: false, openapi: false }),
    resolveBaseUrl: () => "https://dashscope.aliyuncs.com",
    login: async () => {},
    loginAliyun: async () => {},
    logout: onLogout ?? (async () => false),
    path: "/tmp/config.json",
  } as unknown as AuthStore;
  const baseOutput = createOutputReporter({ settings }).output;
  return makeAuthUiBridge({
    identity: { binName: "bl", packageName: "bailian-cli" } as unknown as Identity,
    settings,
    output: {
      ...baseOutput,
      warning: (warning) => {
        const message =
          typeof warning === "string"
            ? warning
            : "message" in warning
              ? typeof warning.message === "string"
                ? warning.message
                : warning.message["en-US"]
              : warning["en-US"];
        options?.warnings?.push(message);
        baseOutput.warning(warning);
      },
    },
    authStore,
  });
}

test("status: console 凭证 -> primary=console，带 region/site 与掩码 token", () => {
  const st = bridgeWith({
    console: {
      token: "abcd1234efgh5678",
      region: "cn-beijing",
      site: "domestic",
      source: "config",
    },
  }).status();
  expect(st.authenticated).toBe(true);
  expect(st.primary).toBe("console");
  expect(st.methods).toEqual({ apiKey: false, console: true, openapi: false });
  expect(st.modelApiKey).toEqual({ configured: false });
  expect(st.region).toBe("cn-beijing");
  expect(st.site).toBe("domestic");
  expect(st.masked).toContain("...");
  // Masked, never the raw token.
  expect(st.masked).not.toBe("abcd1234efgh5678");
});

test("status: 无任何凭证 -> 未认证，无 masked", () => {
  const st = bridgeWith({}).status();
  expect(st.authenticated).toBe(false);
  expect(st.primary).toBe(null);
  expect(st.masked).toBeUndefined();
  expect(st.methods).toEqual({ apiKey: false, console: false, openapi: false });
  expect(st.modelApiKey).toEqual({ configured: false });
});

test("status: 仅 apiKey -> primary=apiKey，单独暴露模型 Key 状态", () => {
  const st = bridgeWith({
    apiKey: { token: "sk-1234567890", baseUrl: "https://dashscope.aliyuncs.com", source: "env" },
  }).status();
  expect(st.primary).toBe("apiKey");
  expect(st.methods.apiKey).toBe(true);
  expect(st.modelApiKey.configured).toBe(true);
  expect(st.modelApiKey.masked).toContain("...");
  expect(st.modelApiKey.masked).not.toBe("sk-1234567890");
  expect(st.region).toBeUndefined();
});

test("logout 委托给 authStore.logout('all')", async () => {
  let scope = "";
  const bridge = bridgeWith(
    { apiKey: { token: "sk-x", baseUrl: "https://x", source: "config" } },
    async (s) => {
      scope = s;
      return true;
    },
  );
  expect(await bridge.logout()).toBe(true);
  expect(scope).toBe("all");
});

test("startOAuthLogin: 预发缺 gateway 时拒绝启动并 warning，不假装已开始", async () => {
  const warnings: string[] = [];
  const bridge = bridgeWith({}, undefined, { preControlPlane: {}, warnings });
  await expect(bridge.startOAuthLogin()).rejects.toThrow(/BAILIAN_PRE_CONSOLE_GATEWAY/);
  expect(warnings.some((message) => /BAILIAN_PRE_CONSOLE_GATEWAY/.test(message))).toBe(true);
});

test("startConsoleLogin: 预发缺 origin/gateway 时同步拒绝启动", async () => {
  const warnings: string[] = [];
  const bridge = bridgeWith({}, undefined, { preControlPlane: {}, warnings });
  await expect(bridge.startConsoleLogin()).rejects.toThrow(/BAILIAN_PRE_CONSOLE_/);
  expect(warnings.some((message) => /BAILIAN_PRE_CONSOLE_/.test(message))).toBe(true);
});
