import { describe, expect, test } from "vite-plus/test";
import { parseStdoutJson, runCommandE2e } from "./e2e/helpers.ts";
import { MEMORY_LIST_ROUTES } from "./e2e/topic-routes.ts";
import type { MemoryDryRunBody } from "./e2e/memory/shared.ts";

describe("memory regional workspace endpoint routing", () => {
  test.each([
    {
      label: "ap-southeast-1 workspace --base-url",
      extraArgs: ["--base-url", "https://ws-test.ap-southeast-1.maas.aliyuncs.com"],
      env: {},
      expectedHost: "ws-test.ap-southeast-1.maas.aliyuncs.com",
    },
    {
      label: "ap-southeast-1 token-plan --base-url",
      extraArgs: ["--base-url", "https://token-plan.ap-southeast-1.maas.aliyuncs.com"],
      env: {},
      expectedHost: "ws-test.ap-southeast-1.maas.aliyuncs.com",
    },
    {
      label: "dashscope-intl --base-url",
      extraArgs: ["--base-url", "https://dashscope-intl.aliyuncs.com"],
      env: {},
      expectedHost: "ws-test.ap-southeast-1.maas.aliyuncs.com",
    },
    {
      label: "BAILIAN_MODELSTUDIO_REGION env",
      extraArgs: [],
      env: { BAILIAN_MODELSTUDIO_REGION: "ap-southeast-1" },
      expectedHost: "ws-test.ap-southeast-1.maas.aliyuncs.com",
    },
    {
      label: "explicit cn-beijing --base-url overrides BAILIAN_MODELSTUDIO_REGION env",
      extraArgs: ["--base-url", "https://ws-test.cn-beijing.maas.aliyuncs.com"],
      env: { BAILIAN_MODELSTUDIO_REGION: "ap-southeast-1" },
      expectedHost: "ws-test.cn-beijing.maas.aliyuncs.com",
    },
    {
      label: "default cn-beijing when no region is configured",
      extraArgs: [],
      env: { BAILIAN_MODELSTUDIO_REGION: "" },
      expectedHost: "ws-test.cn-beijing.maas.aliyuncs.com",
    },
  ])("routes memory list to $expectedHost for $label", async ({ extraArgs, env, expectedHost }) => {
    const { stdout, stderr, exitCode } = await runCommandE2e(
      MEMORY_LIST_ROUTES,
      [
        "memory",
        "list",
        "--user-id",
        "user1",
        "--workspace-id",
        "ws-test",
        "--api-key",
        "sk-fake",
        ...extraArgs,
        "--dry-run",
        "--output",
        "json",
      ],
      { BAILIAN_CONFIG_DIR: "/tmp", ...env },
    );
    expect(exitCode, stderr).toBe(0);
    const body = parseStdoutJson<MemoryDryRunBody>(stdout);
    expect(body.endpoint).toBeDefined();
    expect(new URL(body.endpoint!).hostname).toBe(expectedHost);
  });
});
