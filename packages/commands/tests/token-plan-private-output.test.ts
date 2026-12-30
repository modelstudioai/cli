import { join } from "node:path";
import { REGIONS, type LocalizedText } from "bailian-cli-core";
import { enterIsolatedHome } from "e2e/isolation";
import { expect, test, vi } from "vite-plus/test";
import { personalKey } from "../src/commands/token-plan/key.ts";
import { inviteLink } from "../src/commands/token-plan/invite.ts";
import { formatDateTime } from "../src/commands/shared/format.ts";

function fixture(locale: "zh-CN" | "en-US") {
  const result = vi.fn();
  return {
    output: { result },
    settings: { output: "text" },
    localize: (message: LocalizedText) => (typeof message === "string" ? message : message[locale]),
    confirmed: true,
  };
}

test.each(["get", "create"] as const)(
  "personal key %s displays only public metadata and the correct site",
  async (operation) => {
    const home = enterIsolatedHome();
    try {
      const secretFile = join(home.home, "private.key");
      const context = fixture("zh-CN");
      const create = operation === "create";
      const request = vi.fn(async (api: string) =>
        api.endsWith("/list")
          ? {
              items: [
                { parentKeyId: 42, childKeyId: "9007199254740993", maskApikey: "sk-sp-****1234" },
              ],
            }
          : { keyId: 42, apikey: "sk-sp-fixture" },
      );
      await personalKey(operation).run({
        ...context,
        settings: { ...context.settings, consoleSite: create ? "international" : "domestic" },
        client: { console: request },
        flags: create ? { secretFile, name: "Dev" } : { includeDerived: true },
      } as never);
      const [data, view] = context.output.result.mock.calls[0]!;
      const region = create ? "ap-southeast-1" : "cn-beijing";
      expect(view.text).toContain(
        `https://token-plan.${region}.maas.aliyuncs.com/compatible-mode/v1`,
      );
      expect(view.text).toContain(`https://token-plan.${region}.maas.aliyuncs.com/apps/anthropic`);
      expect(view.text).toContain(create ? "创建成功" : "9007199254740993");
      if (create) {
        expect(view.text).toContain(secretFile);
        expect(view.text).toContain("Dev");
        expect(view.text).toContain("尚未验证模型调用");
      }
      expect(data.keyId).toBe(42);
      expect(JSON.stringify(data)).not.toMatch(/private\.key|maas\.aliyuncs/);
      expect(JSON.stringify(context.output.result.mock.calls)).not.toContain("sk-sp-");
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      home.restore();
    }
  },
);

test.each(["get", "create"] as const)(
  "invitation %s displays local expiry without exposing the URL",
  async (operation) => {
    const home = enterIsolatedHome();
    try {
      const secretFile = join(home.home, "invite.txt");
      const context = fixture("en-US");
      const expiry = 1900000000000;
      const create = operation === "create";
      let active = !create;
      const request = vi.fn(async ({ action }: { action: string }) => {
        if (action === "GetOrganization") return { Data: { OrgId: "org" } };
        if (action === "CreateTokenPlanInviteLink") active = true;
        return {
          Success: true,
          Data: active ? { Token: "private-token", ExpireTime: expiry } : null,
        };
      });
      await inviteLink(operation).run({
        ...context,
        client: {
          baseUrl: REGIONS.cn,
          openApiQueryJson: request,
          resolveOpenApiHost: (host: string) => host,
        },
        flags: {
          orgId: "org",
          ...(create ? { secretFile, ssoSource: "SAML", expireType: "DAYS_7" } : {}),
        },
      } as never);
      const [data, view] = context.output.result.mock.calls[0]!;
      expect(data.expiresAt).toBe(expiry);
      expect(view.text).toContain(formatDateTime(expiry));
      expect(view.text).toContain(create ? secretFile : "--secret-file");
      if (create) expect(view.text).toContain("7 days");
      expect(JSON.stringify(context.output.result.mock.calls)).not.toMatch(
        /private-token|accept-invite/,
      );
      expect(request).toHaveBeenCalledTimes(create ? 4 : 2);
    } finally {
      home.restore();
    }
  },
);
