import { describe, expect, test } from "vite-plus/test";
import { PRE_INTL_MODEL_STUDIO_HOST, PRE_MODEL_STUDIO_HOST, type Client } from "bailian-cli-core";
import { prepareTokenPlanRequest, tryModelStudioHost } from "../src/commands/token-plan/utils.ts";

function hostForBaseUrl(baseUrl: string): string {
  const client = {
    baseUrl,
    resolveOpenApiHost: (host: string) => host,
  } as unknown as Client;
  return prepareTokenPlanRequest(client, "/readonly", {}).host;
}

describe("token-plan ModelStudio host derivation", () => {
  test.each([
    ["https://dashscope.aliyuncs.com", "modelstudio.cn-beijing.aliyuncs.com"],
    ["https://dashscope-intl.aliyuncs.com", "modelstudio.ap-southeast-1.aliyuncs.com"],
    ["https://modelstudio.ap-southeast-1.aliyuncs.com", "modelstudio.ap-southeast-1.aliyuncs.com"],
    [`https://${PRE_MODEL_STUDIO_HOST}`, "modelstudio.cn-beijing.aliyuncs.com"],
    [`https://${PRE_INTL_MODEL_STUDIO_HOST}`, "modelstudio.ap-southeast-1.aliyuncs.com"],
    ["https://ws_test.ap-southeast-1.maas.aliyuncs.com", "modelstudio.ap-southeast-1.aliyuncs.com"],
    [
      "https://ws_test.ap-southeast-1.pre-maas.aliyuncs.com",
      "modelstudio.ap-southeast-1.aliyuncs.com",
    ],
    ["https://ws_test.cn-beijing.maas.aliyuncs.com", "modelstudio.cn-beijing.aliyuncs.com"],
    ["https://ws_test.cn-beijing.pre-maas.aliyuncs.com", "modelstudio.cn-beijing.aliyuncs.com"],
  ])("derives the site host from %s", (baseUrl, expectedHost) => {
    expect(hostForBaseUrl(baseUrl)).toBe(expectedHost);
  });

  test.each([
    "https://dashscope.aliyuncs.com.evil.example",
    "https://evil-dashscope.aliyuncs.com",
    "https://dashscope.aliyuncs.com@evil.example",
    "https://ws_test.ap-southeast-1.maas.aliyuncs.com.evil.example",
  ])("does not attribute an untrusted hostname to ModelStudio: %s", (baseUrl) => {
    expect(tryModelStudioHost(baseUrl)).toBeUndefined();
  });
});
