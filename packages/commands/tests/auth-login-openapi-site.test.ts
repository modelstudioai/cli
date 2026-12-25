import { buildSettings, type AuthStore, type Identity, type LocalizedText } from "bailian-cli-core";
import { expect, test, vi } from "vite-plus/test";

type ConsoleSite = "domestic" | "international";
const identify = vi.hoisted(() =>
  vi.fn(
    async (
      _deps: { settings: { consoleSite?: string } },
      _signer: unknown,
      _site: ConsoleSite,
    ) => ({ AccountId: "12345678" }),
  ),
);
vi.mock("bailian-cli-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("bailian-cli-core")>()),
  getOpenApiCallerIdentity: identify,
  generateCLIAccessToken: vi.fn(() => {
    throw new Error("unexpected Console exchange");
  }),
}));
import login from "../src/commands/auth/login.ts";

const identity: Identity = {
  binName: "bl",
  version: "test",
  npmPackage: "bailian-cli",
  clientName: "bailian-cli-test",
};

interface Harness {
  savedPatch: Record<string, unknown>;
  identitySite: ConsoleSite | undefined;
}

/**
 * `--console-site` 是命令自有 flag：create-cli 只把全局 flag 与凭证域 flag 放进
 * sources，所以它永远进不了 `settings`。落盘链路必须自己尊重 `ctx.flags`，
 * 否则会出现「新 Profile 传 international 存成 domestic」这类静默忽略。
 */
async function runPersist(
  flagSite: ConsoleSite | undefined,
  settingsSite: ConsoleSite | undefined,
): Promise<Harness> {
  identify.mockClear();
  const savedPatch: Record<string, unknown> = {};

  const store = {
    path: "/tmp/unused/config.json",
    stored: () => ({}),
    async login(patch: Record<string, unknown>) {
      Object.assign(savedPatch, patch);
    },
  } as unknown as AuthStore;

  const settings = {
    ...buildSettings({ flags: {}, file: {}, env: {} }),
    consoleSite: settingsSite,
  };
  const flags = {
    openApi: true,
    accessKeyId: "LTAI-fake",
    accessKeySecret: "secret-fake",
    ...(flagSite === undefined ? {} : { consoleSite: flagSite }),
  };

  await login.run({
    identity,
    settings,
    flags,
    authStore: store,
    client: { baseUrl: "https://ws-model.ap-southeast-1.maas.aliyuncs.com" },
    localize: (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]),
    output: {
      info: () => undefined,
      warning: () => undefined,
      progress: () => undefined,
      result: () => undefined,
      debug: () => undefined,
    },
  } as never);

  return { savedPatch, identitySite: identify.mock.calls[0]?.[2] };
}

test("显式 --console-site international 落到新 Profile（settings 里什么都没有）", async () => {
  const { savedPatch, identitySite } = await runPersist("international", undefined);
  expect(savedPatch.console_site).toBe("international");
  expect(identitySite).toBe("international");
});

test("显式 --console-site domestic 覆盖 Profile 里已存的 international", async () => {
  const { savedPatch, identitySite } = await runPersist("domestic", "international");
  expect(savedPatch.console_site).toBe("domestic");
  expect(identitySite).toBe("domestic");
});

test("不传 --console-site 时仍沿用 Profile 默认", async () => {
  const { savedPatch, identitySite } = await runPersist(undefined, "international");
  expect(savedPatch.console_site).toBe("international");
  expect(identitySite).toBe("international");
});

test("身份校验使用显式站点，不预先兑换 Console Token", async () => {
  await runPersist("domestic", "international");
  const request = identify.mock.calls[0]?.[0];
  expect(request?.settings.consoleSite).toBe("domestic");
});
