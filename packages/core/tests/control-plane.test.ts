import { expect, test } from "vite-plus/test";
import {
  requirePreConsoleGateway,
  resolvePreControlPlane,
  resolvePreOpenApiHost,
} from "../src/config/control-plane.ts";
import { UsageError } from "../src/errors/base.ts";

const DOMESTIC_GATEWAY = "https://pre-bailian-cs.console.aliyun.com";
const INTL_GATEWAY = "https://pre-bailian-singapore-cs.alibabacloud.com";
const INTL_ORIGIN = "https://pre-modelstudio.console.alibabacloud.com";

test("env 解析接受国内与国际两组可信 origin/gateway", () => {
  expect(
    resolvePreControlPlane({
      BAILIAN_PRE: "1",
      BAILIAN_PRE_CONSOLE_ORIGIN: INTL_ORIGIN,
      BAILIAN_PRE_CONSOLE_GATEWAY: INTL_GATEWAY,
    }),
  ).toEqual({ consoleOrigin: INTL_ORIGIN, consoleGateway: INTL_GATEWAY });
  expect(
    resolvePreControlPlane({ BAILIAN_PRE: "1", BAILIAN_PRE_CONSOLE_GATEWAY: DOMESTIC_GATEWAY }),
  ).toEqual({ consoleGateway: DOMESTIC_GATEWAY });
});

test("env 解析拒绝未确认的 origin/gateway 值", () => {
  expect(() =>
    resolvePreControlPlane({
      BAILIAN_PRE: "1",
      BAILIAN_PRE_CONSOLE_GATEWAY: "https://evil.example.com",
    }),
  ).toThrow("BAILIAN_PRE_CONSOLE_GATEWAY must match a confirmed pre-release endpoint");
  expect(() =>
    resolvePreControlPlane({
      BAILIAN_PRE: "1",
      BAILIAN_PRE_CONSOLE_ORIGIN: "https://evil.example.com",
    }),
  ).toThrow(UsageError);
});

test("命令期校验 site×gateway 一致性：国际网关配国内站点拒绝", () => {
  expect(
    requirePreConsoleGateway({ consoleGateway: INTL_GATEWAY }, { site: "international" }),
  ).toBe(INTL_GATEWAY);
  expect(() =>
    requirePreConsoleGateway({ consoleGateway: INTL_GATEWAY }, { site: "domestic" }),
  ).toThrow("Set BAILIAN_PRE_CONSOLE_GATEWAY to the confirmed domestic pre-release CLI gateway");
  expect(() => requirePreConsoleGateway({}, { site: "international" })).toThrow(
    "Set BAILIAN_PRE_CONSOLE_GATEWAY to the confirmed international pre-release CLI gateway",
  );
});

test("OpenAPI 域名按 region 模板映射到预发，不区分站点", () => {
  expect(resolvePreOpenApiHost("modelstudio.aliyuncs.com")).toBe("modelstudio-pre.aliyuncs.com");
  expect(resolvePreOpenApiHost("modelstudio.cn-beijing.aliyuncs.com")).toBe(
    "modelstudio-pre.aliyuncs.com",
  );
  expect(resolvePreOpenApiHost("bailiancontrol.cn-beijing.aliyuncs.com")).toBe(
    "bailiancontrol-pre.aliyuncs.com",
  );
  expect(resolvePreOpenApiHost("modelstudio.ap-southeast-1.aliyuncs.com")).toBe(
    "modelstudio-pre.ap-southeast-1.aliyuncs.com",
  );
  expect(resolvePreOpenApiHost("bailiancontrol.ap-southeast-1.aliyuncs.com")).toBe(
    "bailiancontrol-pre.ap-southeast-1.aliyuncs.com",
  );
});

test("预发 OpenAPI 域名映射到自身，未知域名拒绝", () => {
  expect(resolvePreOpenApiHost("modelstudio-pre.ap-southeast-1.aliyuncs.com")).toBe(
    "modelstudio-pre.ap-southeast-1.aliyuncs.com",
  );
  expect(resolvePreOpenApiHost("bailiancontrol-pre.ap-southeast-1.aliyuncs.com")).toBe(
    "bailiancontrol-pre.ap-southeast-1.aliyuncs.com",
  );
  expect(() => resolvePreOpenApiHost("modelstudio.cn-hangzhou.aliyuncs.com")).toThrow(
    "not available in the pre-release control plane",
  );
});
