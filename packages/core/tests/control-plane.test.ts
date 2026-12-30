import { expect, test, vi } from "vite-plus/test";
import {
  PRE_BATCH_DASHSCOPE_HOST,
  PRE_DASHSCOPE_HOST,
  requirePreConsoleGateway,
  resolvePreControlPlane,
  resolvePreOpenApiHost,
  rewriteHostnameForPre,
  rewriteUrlForPre,
  workspaceMaaSOrigin,
} from "../src/config/control-plane.ts";
import { UsageError } from "../src/errors/base.ts";
import {
  batchChatBaseUrl,
  chatPath,
  customModelImportEndpoint,
  ragEndpoint,
} from "../src/client/endpoints.ts";
import { Client } from "../src/client/client.ts";
import { httpTransport } from "../src/client/transport.ts";
import { resolveModelBaseUrlState } from "../src/auth/resolver.ts";
import { REGIONS } from "../src/config/schema.ts";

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

test("host 改写：DashScope / batch / maas → 预发形态，且幂等", () => {
  expect(rewriteHostnameForPre("dashscope.aliyuncs.com")).toBe(PRE_DASHSCOPE_HOST);
  expect(rewriteHostnameForPre("dashscope-intl.aliyuncs.com")).toBe(PRE_DASHSCOPE_HOST);
  expect(rewriteHostnameForPre("cn-hongkong.dashscope.aliyuncs.com")).toBe(PRE_DASHSCOPE_HOST);
  expect(rewriteHostnameForPre("batch.dashscope.aliyuncs.com")).toBe(PRE_BATCH_DASHSCOPE_HOST);
  expect(rewriteHostnameForPre("ws.cn-beijing.maas.aliyuncs.com")).toBe(
    "ws.cn-beijing.pre-maas.aliyuncs.com",
  );
  expect(rewriteHostnameForPre(PRE_DASHSCOPE_HOST)).toBe(PRE_DASHSCOPE_HOST);
  expect(rewriteHostnameForPre(PRE_BATCH_DASHSCOPE_HOST)).toBe(PRE_BATCH_DASHSCOPE_HOST);
  expect(rewriteHostnameForPre("ws.cn-beijing.pre-maas.aliyuncs.com")).toBe(
    "ws.cn-beijing.pre-maas.aliyuncs.com",
  );
  expect(rewriteHostnameForPre("example.com")).toBe("example.com");
  expect(rewriteUrlForPre("https://dashscope.aliyuncs.com/api/v1/models")).toBe(
    `https://${PRE_DASHSCOPE_HOST}/api/v1/models`,
  );
  expect(workspaceMaaSOrigin("llm-x", "cn-beijing")).toBe(
    "https://llm-x.cn-beijing.maas.aliyuncs.com",
  );
  expect(rewriteHostnameForPre("llm-x.cn-beijing.maas.aliyuncs.com")).toBe(
    "llm-x.cn-beijing.pre-maas.aliyuncs.com",
  );
});

test("resolveModelBaseUrlState 在 preControlPlane 下改写默认与配置的 DashScope/MaaS", () => {
  const empty = {
    flags: {},
    env: {},
    file: {},
    preControlPlane: {},
  };
  expect(resolveModelBaseUrlState(empty).baseUrl).toBe(
    "https://trial.cn-beijing.pre-maas.aliyuncs.com",
  );
  expect(resolveModelBaseUrlState(empty).baseUrlIsDefault).toBe(true);
  expect(
    resolveModelBaseUrlState({
      ...empty,
      flags: { baseUrl: "https://ws.cn-beijing.maas.aliyuncs.com" },
    }).baseUrl,
  ).toBe("https://ws.cn-beijing.pre-maas.aliyuncs.com");
  expect(resolveModelBaseUrlState({ flags: {}, env: {}, file: {} }, REGIONS.cn).baseUrl).toBe(
    REGIONS.cn,
  );
});

test("endpoint builders stay on online hosts; Client rewrites under preControlPlane", async () => {
  expect(ragEndpoint("ws-a", "/api/v1/indices/rag/index/list")).toBe(
    "https://ws-a.cn-beijing.maas.aliyuncs.com/api/v1/indices/rag/index/list",
  );
  expect(batchChatBaseUrl()).toBe("https://batch.dashscope.aliyuncs.com");
  expect(customModelImportEndpoint("https://ws-test.cn-beijing.maas.aliyuncs.com")).toBe(
    "https://ws-test.cn-beijing.maas.aliyuncs.com/api/v1/custom-models/import",
  );

  const identity = {
    binName: "test-cli",
    version: "0.0.0-test",
    npmPackage: "test-cli",
    clientName: "test-client",
  };
  const settingsBase = {
    output: "json" as const,
    outputExplicit: true,
    timeout: 5,
    watermark: true,
    verbose: false,
    quiet: true,
    dryRun: false,
    telemetry: false,
  };
  const international = new Client({
    identity,
    settings: { ...settingsBase, preControlPlane: {} },
    ...resolveModelBaseUrlState({
      flags: {},
      env: {},
      file: { base_url: REGIONS.intl },
      preControlPlane: {},
    }),
    baseUrlFromFlag: false,
  });
  expect(international.batchChatUrl()).toBe(`https://${PRE_DASHSCOPE_HOST}${chatPath()}`);

  const online = new Client({
    identity,
    settings: settingsBase,
    baseUrl: "https://dashscope.aliyuncs.com",
    baseUrlIsDefault: true,
    apiCred: {
      token: "offline-test-only",
      baseUrl: "https://dashscope.aliyuncs.com",
      source: "flag",
    },
  });
  expect(online.url(chatPath(), batchChatBaseUrl)).toBe(
    "https://batch.dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  );

  const pre = new Client({
    identity,
    settings: { ...settingsBase, preControlPlane: {} },
    baseUrl: `https://${PRE_DASHSCOPE_HOST}`,
    baseUrlIsDefault: true,
    apiCred: {
      token: "offline-test-only",
      baseUrl: `https://${PRE_DASHSCOPE_HOST}`,
      source: "flag",
    },
  });
  expect(pre.url(chatPath(), batchChatBaseUrl)).toBe(
    `https://${PRE_BATCH_DASHSCOPE_HOST}/compatible-mode/v1/chat/completions`,
  );

  const seen: string[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    seen.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    return Response.json({});
  });
  await pre.requestJson({
    path: ragEndpoint("ws-a", "/api/v1/indices/rag/index/list"),
    method: "GET",
  });
  await pre.requestJson({
    path: customModelImportEndpoint("https://ws-test.cn-beijing.maas.aliyuncs.com"),
    method: "GET",
  });
  expect(seen[0]).toBe(
    "https://ws-a.cn-beijing.pre-maas.aliyuncs.com/api/v1/indices/rag/index/list",
  );
  expect(seen[1]).toBe(
    "https://ws-test.cn-beijing.pre-maas.aliyuncs.com/api/v1/custom-models/import",
  );
  vi.restoreAllMocks();
});

test("apiKey+pre: exportApiCredential and connectBailianMcp rewrite online baseUrl", async () => {
  const identity = {
    binName: "test-cli",
    version: "0.0.0-test",
    npmPackage: "test-cli",
    clientName: "test-client",
  };
  const settingsBase = {
    output: "json" as const,
    outputExplicit: true,
    timeout: 5,
    watermark: true,
    verbose: false,
    quiet: true,
    dryRun: false,
    telemetry: false,
  };
  // A saved production-form URL is rewritten only for the pre-release request.
  const pre = new Client({
    identity,
    settings: { ...settingsBase, preControlPlane: {} },
    baseUrl: "https://dashscope.aliyuncs.com",
    baseUrlIsDefault: true,
    apiCred: {
      token: "offline-test-only",
      baseUrl: "https://dashscope.aliyuncs.com",
      source: "flag",
    },
  });
  expect(pre.baseUrl).toBe(`https://${PRE_DASHSCOPE_HOST}`);
  expect(pre.exportApiCredential()?.baseUrl).toBe(`https://${PRE_DASHSCOPE_HOST}`);
  expect(pre.exportApiCredential()?.token).toBe("offline-test-only");

  const online = new Client({
    identity,
    settings: settingsBase,
    baseUrl: "https://dashscope.aliyuncs.com",
    baseUrlIsDefault: true,
    apiCred: {
      token: "offline-test-only",
      baseUrl: "https://dashscope.aliyuncs.com",
      source: "flag",
    },
  });
  expect(online.baseUrl).toBe("https://dashscope.aliyuncs.com");
  expect(online.exportApiCredential()?.baseUrl).toBe("https://dashscope.aliyuncs.com");

  const seenMcp: string[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    seenMcp.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    throw new Error("offline fixture — do not reach the network");
  });
  await expect(pre.connectBailianMcp("example")).rejects.toThrow(/offline fixture/);
  expect(pre.lastResolvedOrigin).toBe(`https://${PRE_DASHSCOPE_HOST}`);
  expect(seenMcp.some((url) => url.includes(PRE_DASHSCOPE_HOST))).toBe(true);
  expect(seenMcp.every((url) => !url.includes("://dashscope.aliyuncs.com/"))).toBe(true);

  await expect(
    pre.connectBailianMcp("example", "https://dashscope.aliyuncs.com/custom-mcp"),
  ).rejects.toThrow(/offline fixture/);
  expect(pre.lastResolvedOrigin).toBe(`https://${PRE_DASHSCOPE_HOST}`);

  await expect(pre.connectBailianMcp("example", "https://mcp.example.test/v1")).rejects.toThrow(
    /offline fixture/,
  );
  expect(pre.lastResolvedOrigin).toBe("https://mcp.example.test");
  vi.restoreAllMocks();

  expect(
    new Client({
      identity,
      settings: { ...settingsBase, preControlPlane: {} },
      baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com",
      apiCred: {
        token: "sk-sp-test",
        baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com",
        source: "flag",
      },
    }).usesTokenPlanEndpoint(),
  ).toBe(true);
});
