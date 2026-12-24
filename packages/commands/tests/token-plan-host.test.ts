import { expect, test } from "vite-plus/test";
import type { Client } from "bailian-cli-core";
import { prepareTokenPlanRequest } from "../src/commands/token-plan/utils.ts";

test.each([
  ["cn-beijing", "https://ws-team.ap-southeast-1.maas.aliyuncs.com"],
  ["ap-southeast-1", "https://dashscope.aliyuncs.com"],
])(
  "Token Plan follows the control region %s regardless of model gateway",
  (controlRegion, baseUrl) => {
    const client = {
      baseUrl,
      controlRegion,
      resolveOpenApiHost: (host: string) => host,
    } as unknown as Client;
    expect(prepareTokenPlanRequest(client, "/readonly", {}).host).toBe(
      "modelstudio." + controlRegion + ".aliyuncs.com",
    );
  },
);
