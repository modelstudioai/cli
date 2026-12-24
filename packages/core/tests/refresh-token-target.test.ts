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

test("预发国际站按 ap-southeast-1 解析，错误地域组合拒绝", () => {
  expect(
    resolveCLIAccessTokenTarget({ consoleSite: "international", preControlPlane: {} }, BASE_URL),
  ).toEqual({ region: "ap-southeast-1", site: "international" });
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

test("线上地域跟随控制台站点，不继承模型地址", () => {
  expect(resolveCLIAccessTokenTarget({}, "https://dashscope-intl.aliyuncs.com").region).toBe(
    "cn-beijing",
  );
  expect(resolveCLIAccessTokenTarget({ consoleSite: "international" }, BASE_URL).region).toBe(
    "ap-southeast-1",
  );
  expect(resolveCLIAccessTokenTarget({}, BASE_URL).region).toBe("cn-beijing");
});
