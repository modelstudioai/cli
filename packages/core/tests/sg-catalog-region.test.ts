import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { httpTransport } from "../src/client/transport.ts";
import {
  catalogConsoleSettings,
  fetchModelCapability,
  isNonBeijingDashScopeEndpoint,
  isSingaporeModelEndpoint,
  type Settings,
} from "../src/index.ts";

const baseSettings: Settings = {
  output: "json",
  outputExplicit: true,
  timeout: 30,
  watermark: true,
  verbose: false,
  quiet: true,
  dryRun: false,
  telemetry: false,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isSingaporeModelEndpoint", () => {
  test("recognizes the public intl DashScope domain", () => {
    expect(isSingaporeModelEndpoint("https://dashscope-intl.aliyuncs.com")).toBe(true);
    expect(isSingaporeModelEndpoint("https://dashscope-intl.aliyuncs.com/api/v1")).toBe(true);
  });

  test("recognizes ap-southeast-1 workspace and regional POP hosts", () => {
    expect(isSingaporeModelEndpoint("https://ws-vxxx.ap-southeast-1.maas.aliyuncs.com")).toBe(true);
    expect(isSingaporeModelEndpoint("https://ws-vxxx.ap-southeast-1.pre-maas.aliyuncs.com")).toBe(
      true,
    );
    expect(isSingaporeModelEndpoint("https://ws_vxxx.ap-southeast-1.maas.aliyuncs.com")).toBe(true);
    expect(isSingaporeModelEndpoint("https://ws_vxxx.ap-southeast-1.pre-maas.aliyuncs.com")).toBe(
      true,
    );
    expect(isSingaporeModelEndpoint("https://ap-southeast-1.dashscope.aliyuncs.com")).toBe(true);
  });

  test("does not match Beijing, other international regions, or custom hosts", () => {
    expect(isSingaporeModelEndpoint("https://dashscope.aliyuncs.com")).toBe(false);
    expect(isSingaporeModelEndpoint("https://dashscope-us.aliyuncs.com")).toBe(false);
    expect(isSingaporeModelEndpoint("https://cn-hongkong.dashscope.aliyuncs.com")).toBe(false);
    expect(isSingaporeModelEndpoint("https://ws-vxxx.us-east-1.maas.aliyuncs.com")).toBe(false);
    expect(isSingaporeModelEndpoint("https://ws_vxxx.cn-beijing.maas.aliyuncs.com")).toBe(false);
    expect(isSingaporeModelEndpoint("https://proxy.example.test")).toBe(false);
    expect(isSingaporeModelEndpoint(undefined)).toBe(false);
    expect(isSingaporeModelEndpoint("")).toBe(false);
  });
});

describe("catalogConsoleSettings", () => {
  test("follows a Singapore model connection when console target is unset", () => {
    const resolved = catalogConsoleSettings(baseSettings, "https://dashscope-intl.aliyuncs.com");
    expect(resolved.consoleRegion).toBe("ap-southeast-1");
    expect(resolved.consoleSite).toBe("international");
  });

  test("keeps defaults for Beijing, other regions, custom hosts, and missing base URL", () => {
    for (const baseUrl of [
      "https://dashscope.aliyuncs.com",
      "https://dashscope-us.aliyuncs.com",
      "https://proxy.example.test",
      undefined,
    ]) {
      const resolved = catalogConsoleSettings(baseSettings, baseUrl);
      expect(resolved.consoleRegion).toBeUndefined();
      expect(resolved.consoleSite).toBeUndefined();
    }
  });

  test("explicit console region or site always wins over the model connection", () => {
    const byRegion = catalogConsoleSettings(
      { ...baseSettings, consoleRegion: "cn-beijing" },
      "https://dashscope-intl.aliyuncs.com",
    );
    expect(byRegion.consoleRegion).toBe("cn-beijing");
    expect(byRegion.consoleSite).toBeUndefined();

    const bySite = catalogConsoleSettings(
      { ...baseSettings, consoleSite: "domestic" },
      "https://dashscope-intl.aliyuncs.com",
    );
    expect(bySite.consoleSite).toBe("domestic");
    expect(bySite.consoleRegion).toBeUndefined();
  });
});

describe("fetchModelCapability catalog region", () => {
  function mockCatalog(): { urls: string[]; bodies: string[] } {
    const urls: string[] = [];
    const bodies: string[] = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (url, init) => {
      urls.push(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
      bodies.push(typeof init?.body === "string" ? init.body : "");
      return Response.json({
        data: { total: 1, list: [{ model: "qwen3-14b", supports: { sft: true } }] },
      });
    });
    return { urls, bodies };
  }

  test("queries the Singapore international gateway for an intl model connection", async () => {
    const { urls, bodies } = mockCatalog();
    const capability = await fetchModelCapability(
      baseSettings,
      "qwen3-14b",
      {},
      "https://dashscope-intl.aliyuncs.com",
    );
    expect(capability?.model).toBe("qwen3-14b");
    expect(urls[0]).toMatch(/^https:\/\/bailian-singapore-cs\.alibabacloud\.com\/cli\/api\.json/);
    expect(new URLSearchParams(bodies[0]).get("region")).toBe("ap-southeast-1");
  });

  test("queries the Beijing domestic gateway for a domestic model connection", async () => {
    const { urls, bodies } = mockCatalog();
    await fetchModelCapability(baseSettings, "qwen3-14b", {}, "https://dashscope.aliyuncs.com");
    expect(urls[0]).toMatch(/^https:\/\/bailian-cs\.console\.aliyun\.com\/cli\/api\.json/);
    expect(new URLSearchParams(bodies[0]).get("region")).toBe("cn-beijing");
  });

  test("explicit console region overrides the model connection region", async () => {
    const { urls, bodies } = mockCatalog();
    await fetchModelCapability(
      { ...baseSettings, consoleRegion: "cn-beijing", consoleSite: "domestic" },
      "qwen3-14b",
      {},
      "https://dashscope-intl.aliyuncs.com",
    );
    expect(urls[0]).toMatch(/^https:\/\/bailian-cs\.console\.aliyun\.com\/cli\/api\.json/);
    expect(new URLSearchParams(bodies[0]).get("region")).toBe("cn-beijing");
  });
});

test("RL region guard signal: Beijing is allowed, international is not", () => {
  expect(isNonBeijingDashScopeEndpoint("https://dashscope.aliyuncs.com")).toBe(false);
  expect(isNonBeijingDashScopeEndpoint("https://dashscope-intl.aliyuncs.com")).toBe(true);
  expect(isNonBeijingDashScopeEndpoint("https://dashscope-us.aliyuncs.com")).toBe(true);
  expect(isNonBeijingDashScopeEndpoint("https://proxy.example.test")).toBe(false);
});
