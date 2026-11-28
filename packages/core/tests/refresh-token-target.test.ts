import { expect, test } from "vite-plus/test";
import { resolveCLIAccessTokenTarget } from "../src/auth/refresh-token.ts";
import { UsageError } from "../src/errors/base.ts";

const BASE_URL = "https://dashscope.aliyuncs.com";

test("预发缺省按国内站推导 cn-beijing/domestic", () => {
  expect(resolveCLIAccessTokenTarget({ preControlPlane: {} }, BASE_URL)).toEqual({
    region: "cn-beijing",
    site: "domestic",
  });
});

test("预发显式国内地域放行，跨地域组合拒绝", () => {
  expect(
    resolveCLIAccessTokenTarget({ consoleRegion: "cn-beijing", preControlPlane: {} }, BASE_URL),
  ).toMatchObject({ region: "cn-beijing", site: "domestic" });
  expect(() =>
    resolveCLIAccessTokenTarget({ consoleRegion: "ap-southeast-1", preControlPlane: {} }, BASE_URL),
  ).toThrow(UsageError);
});

test("预发国际站端点未确认时阻断，错误地域组合优先拒绝", () => {
  expect(() =>
    resolveCLIAccessTokenTarget({ consoleSite: "international", preControlPlane: {} }, BASE_URL),
  ).toThrow("International pre-release endpoints are not confirmed yet");
  expect(() =>
    resolveCLIAccessTokenTarget(
      { consoleSite: "international", consoleRegion: "cn-beijing", preControlPlane: {} },
      BASE_URL,
    ),
  ).toThrow("pre-release control plane supports");
});

test("线上地域与站点独立，显式配置原样返回", () => {
  expect(
    resolveCLIAccessTokenTarget(
      { consoleRegion: "ap-southeast-1", consoleSite: "international" },
      BASE_URL,
    ),
  ).toEqual({ region: "ap-southeast-1", site: "international" });
});

test("线上缺省地域从已知模型域名推导", () => {
  expect(resolveCLIAccessTokenTarget({}, "https://dashscope-intl.aliyuncs.com").region).toBe(
    "ap-southeast-1",
  );
  expect(resolveCLIAccessTokenTarget({}, BASE_URL).region).toBe("cn-beijing");
});
