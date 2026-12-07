import { expect, test } from "vite-plus/test";
import { parseAliyunOAuthProfile, profileSite } from "../src/auth/aliyun-config.ts";
import { UsageError } from "../src/errors/base.ts";

const PROFILE = {
  client_id: "fixture-client",
  scope: "openid /internal/bailian/cli",
  authorization_url: "https://authorize.example.test/authorize",
  oauth_base_url: "https://oauth.example.test",
  modelstudio_host: "modelstudio.example.test",
  console_gateway: "https://console.example.test",
  console_region: "cn-beijing",
  session_ref: "11111111-1111-4111-8111-111111111111",
  console_enabled: true,
  openapi_enabled: true,
};

test("旧 Profile 无 console_site 时解析兼容且缺省国内站", () => {
  const parsed = parseAliyunOAuthProfile(PROFILE);
  expect(parsed.console_site).toBeUndefined();
  expect(profileSite(parsed)).toBe("domestic");
});

test.each(["domestic", "international"] as const)("console_site=%s 原样保留", (site) => {
  const parsed = parseAliyunOAuthProfile({ ...PROFILE, console_site: site });
  expect(parsed.console_site).toBe(site);
  expect(profileSite(parsed)).toBe(site);
});

test.each(["", "intl", 1, null])("非法 console_site 拒绝：%j", (site) => {
  expect(() => parseAliyunOAuthProfile({ ...PROFILE, console_site: site })).toThrow(UsageError);
});
