import { expect, test } from "vite-plus/test";
import { resolveCLIAccessTokenTarget } from "../src/auth/refresh-token.ts";
import { resolveConsole } from "../src/auth/resolver.ts";
import { effectiveConsoleGatewayConfig } from "../src/console/gateway.ts";
import { UsageError } from "../src/errors/base.ts";

test("预发缺省按国内站推导 cn-beijing/domestic", () => {
  expect(resolveCLIAccessTokenTarget({ preControlPlane: {} })).toEqual({
    region: "cn-beijing",
    site: "domestic",
  });
});

test("预发显式国内地域放行，跨地域组合拒绝", () => {
  expect(
    resolveCLIAccessTokenTarget({ consoleRegion: "cn-beijing", preControlPlane: {} }),
  ).toMatchObject({ region: "cn-beijing", site: "domestic" });
  expect(() =>
    resolveCLIAccessTokenTarget({ consoleRegion: "ap-southeast-1", preControlPlane: {} }),
  ).toThrow(UsageError);
});

test("预发国际站按 ap-southeast-1 解析，错误地域组合拒绝", () => {
  expect(
    resolveCLIAccessTokenTarget({ consoleSite: "international", preControlPlane: {} }),
  ).toEqual({ region: "ap-southeast-1", site: "international" });
  expect(() =>
    resolveCLIAccessTokenTarget({
      consoleSite: "international",
      consoleRegion: "cn-beijing",
      preControlPlane: {},
    }),
  ).toThrow("pre-release control plane supports");
});

test("线上地域与站点独立，显式配置原样返回", () => {
  expect(
    resolveCLIAccessTokenTarget({ consoleRegion: "ap-southeast-1", consoleSite: "international" }),
  ).toEqual({ region: "ap-southeast-1", site: "international" });
});

test.each([
  ["domestic", undefined, "cn-beijing"],
  ["international", undefined, "ap-southeast-1"],
  ["domestic", "ap-southeast-1", "ap-southeast-1"],
  ["international", "cn-beijing", "cn-beijing"],
] as const)("控制台的凭证、预览和换票使用相同地域 %s %s", (site, region, expected) => {
  const settings = { consoleSite: site, consoleRegion: region };
  const file = { access_token: "fixture", console_site: site, console_region: region };
  expect(resolveConsole({ file, flags: {}, env: {} }).region).toBe(expected);
  expect(effectiveConsoleGatewayConfig(settings).consoleRegion).toBe(expected);
  expect(resolveCLIAccessTokenTarget(settings).region).toBe(expected);
});
