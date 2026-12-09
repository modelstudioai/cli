import { describe, expect, test } from "vite-plus/test";
import { PRE_INTL_MODEL_STUDIO_HOST, PRE_MODEL_STUDIO_HOST, type Client } from "bailian-cli-core";
import { prepareTokenPlanRequest } from "../src/commands/token-plan/utils.ts";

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
  ])("derives the site host from %s", (baseUrl, expectedHost) => {
    expect(hostForBaseUrl(baseUrl)).toBe(expectedHost);
  });
});
