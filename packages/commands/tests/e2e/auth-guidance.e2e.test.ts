import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { AUTH_ROUTES } from "./topic-routes.ts";
import { ExitCode } from "bailian-cli-core";
import { expect, test } from "vite-plus/test";
import { makeE2eOutputDir, runCommandInProcess } from "./helpers.ts";

const routes = {
  ...AUTH_ROUTES,
  "usage analyze": "usageAnalyze",
  "workspace list": "workspaceList",
};
const cleanEnv = {
  BAILIAN_ACCESS_KEY_ID: "",
  BAILIAN_ACCESS_KEY_SECRET: "",
  BAILIAN_SECURITY_TOKEN: "",
  ALIBABA_CLOUD_ACCESS_KEY_ID: "",
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: "",
  ALIBABA_CLOUD_SECURITY_TOKEN: "",
  DASHSCOPE_API_KEY: "",
};

test.each(["mcp", "finetune"])(
  "%s list without flags reports an unusable region instead of help",
  async (group) => {
    const directory = makeE2eOutputDir("invalid-model-region");
    writeFileSync(
      join(directory, "config.json"),
      JSON.stringify({ api_key: "sk-fixture", console_region: "cn-shanghai" }),
    );
    const result = await runCommandInProcess(
      { "mcp list": "mcpList", "finetune list": "finetuneList" },
      [group, "list"],
      { ...cleanEnv, BAILIAN_CONFIG_DIR: directory, DASHSCOPE_BASE_URL: "" },
    );
    expect(result.exitCode, result.stderr).toBe(ExitCode.USAGE);
    expect(result.stderr).toContain("--base-url");
    expect(result.stderr).not.toContain("Usage: bl");
  },
);

test("bare commands still show help for missing command arguments", async () => {
  const result = await runCommandInProcess(
    { "finetune capability": "finetuneCapability" },
    ["finetune", "capability"],
    cleanEnv,
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toContain("Usage: bl finetune capability");
});

test.each(["text", "json"])(
  "missing credentials guide only the blocked step (%s)",
  async (format) => {
    async function failure(args: string[], overrides: NodeJS.ProcessEnv = {}) {
      const result = await runCommandInProcess(
        routes,
        [...args, "--output", format],
        { ...cleanEnv, ...overrides },
        { modelKeyProvisioning: true },
      );
      expect(result.exitCode, result.stderr).toBe(ExitCode.AUTH);
      expect(result.stdout).toBe("");
      return format === "json" ? (JSON.parse(result.stderr).error.hint as string) : result.stderr;
    }
    const analyze = ["usage", "analyze", "--days", "7"];
    const openApi = await failure(analyze);
    expect(openApi).toContain("bl auth login --open-api");
    expect(openApi).toContain("bl auth login --oauth");
    expect(openApi).not.toContain("--api-key");

    // An explicit environment pair disables automatic key creation. A saved pair
    // could instead trigger a real credential exchange before reaching this error.
    const model = await failure(analyze, {
      BAILIAN_ACCESS_KEY_ID: "test-only",
      BAILIAN_ACCESS_KEY_SECRET: "test-only",
    });
    expect(model).toContain("https://bailian.console.aliyun.com/cn-beijing/?tab=app#/api-key");
    expect(model).toContain("bl auth login --api-key");
    expect(model).not.toContain("--open-api");

    const inputOnly = await failure(["usage", "analyze", "--input", "-"]);
    expect(inputOnly).toContain("bl auth login --api-key");
    expect(inputOnly).not.toMatch(/--open-api|--oauth/u);

    const consoleSession = await failure(["workspace", "list"]);
    expect(consoleSession).toContain("bl auth login --oauth");
    expect(consoleSession).toMatch(/browser|浏览器/u);
    expect(consoleSession).not.toMatch(/--api-key|--open-api/u);
  },
);

test("Console recovery retains explicit site and region in the OAuth command", async () => {
  const result = await runCommandInProcess(
    routes,
    [
      "workspace",
      "list",
      "--console-site",
      "international",
      "--console-region",
      "ap-southeast-1",
      "--output",
      "json",
    ],
    cleanEnv,
  );
  expect(result.exitCode).toBe(ExitCode.AUTH);
  expect(JSON.parse(result.stderr).error.hint).toContain(
    "bl auth login --oauth --console-site international --console-region ap-southeast-1",
  );
});

test("auth status sends international profiles and subscriptions to their own key page", async () => {
  const directory = makeE2eOutputDir("credential-pages");
  const international = { console_site: "international", console_region: "ap-southeast-1" };
  writeFileSync(
    join(directory, "config.json"),
    JSON.stringify({
      overseas: international,
      "token-plan": { access_token: "fixture-token", console_region: "cn-beijing" },
      subscription: {
        ...international,
        base_url: "https://token-plan.ap-southeast-1.maas.aliyuncs.com",
      },
    }),
  );
  async function status(profile: string) {
    const result = await runCommandInProcess(
      routes,
      ["auth", "status", "--config", profile, "--output", "json"],
      { ...cleanEnv, BAILIAN_CONFIG_DIR: directory },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    return JSON.parse(result.stdout).hint as string;
  }
  const overseas = await status("overseas");
  expect(overseas).toContain("modelstudio.console.alibabacloud.com/ap-southeast-1/");
  expect(overseas).toContain("--open-api --console-site international --config overseas");
  const plan = await status("token-plan");
  expect(plan).toContain("subscription/overview");
  expect(plan).toContain("--config token-plan");
  expect(plan).not.toMatch(/ordinary key|普通 Key|#\/api-key/u);
  expect(await status("subscription")).toContain(
    "modelstudio.console.alibabacloud.com/ap-southeast-1/subscription/overview",
  );
});

test.each([
  {
    flags: ["--region-id", "us-east-1"],
    env: { BAILIAN_MODELSTUDIO_REGION: "cn-beijing" },
    region: "us-east-1",
  },
  { flags: [], env: { BAILIAN_MODELSTUDIO_REGION: "us-east-1" }, region: "us-east-1" },
  {
    flags: [],
    env: { DASHSCOPE_BASE_URL: "https://dashscope-us.aliyuncs.com" },
    region: undefined,
  },
  {
    flags: ["--region-id", "ap-southeast-1"],
    env: { BAILIAN_MODELSTUDIO_REGION: "us-east-1" },
    region: "ap-southeast-1",
  },
])(
  "OpenAPI guidance respects the requested Model Studio region $region ($flags, $env)",
  async ({ flags, env, region }) => {
    const result = await runCommandInProcess(
      routes,
      ["usage", "analyze", "--days", "7", ...flags, "--output", "json"],
      {
        ...cleanEnv,
        BAILIAN_MODELSTUDIO_REGION: "",
        ...env,
      },
    );
    expect(result.exitCode, result.stderr).toBe(ExitCode.AUTH);
    const hint = JSON.parse(result.stderr).error.hint;
    if (!region) {
      // A model URL must not select the control-plane region.
      expect(hint).toContain("--oauth");
      expect(hint).not.toMatch(/--console-region|us-east-1/u);
      return;
    }
    expect(hint).toContain(region);
    if (region === "us-east-1") {
      expect(hint).toContain("BAILIAN_ACCESS_KEY_ID");
      expect(hint).not.toMatch(/--oauth|--open-api/u);
    } else expect(hint).toContain("--oauth --console-region ap-southeast-1");
  },
);

test.each(["text", "json"])(
  "OpenAPI guide returns the URL and save command once even in quiet mode (%s)",
  async (format) => {
    for (const preview of [false, true]) {
      const result = await runCommandInProcess(
        routes,
        [
          "auth",
          "login",
          "--open-api",
          "--no-browser",
          "--console-site",
          "international",
          "--config",
          "release-review",
          "--output",
          format,
          "--quiet",
          ...(preview ? ["--dry-run"] : []),
        ],
        cleanEnv,
      );
      expect(result.exitCode, result.stderr).toBe(0);
      const paste =
        "bl auth login --open-api --access-key-id <id> --access-key-secret <secret> --console-site international --config release-review";
      expect(
        result.stdout.match(/https:\/\/modelstudio\.console\.alibabacloud\.com\/aksk-guide/g),
      ).toHaveLength(1);
      expect(result.stdout.split(paste)).toHaveLength(2);
      expect(result.stderr).toBe("");
      if (format === "json") {
        expect(JSON.parse(result.stdout)).toMatchObject({
          url: expect.stringContaining("/aksk-guide"),
          paste_command: paste,
          no_browser: true,
          ...(preview ? {} : { browser_opened: false }),
        });
      }
    }
  },
);

test.each(["text", "json"])(
  "auth status keeps Console state without a redundant OAuth prompt (%s)",
  async (format) => {
    const directory = makeE2eOutputDir("status-recovery");
    writeFileSync(
      join(directory, "config.json"),
      JSON.stringify({
        paired: { api_key: "sk-fixture", access_key_id: "mock-ak", access_key_secret: "mock-sk" },
        empty: {},
      }),
    );
    async function status(profile: string) {
      const result = await runCommandInProcess(
        routes,
        ["auth", "status", "--config", profile, "--output", format],
        { ...cleanEnv, BAILIAN_CONFIG_DIR: directory },
      );
      expect(result.exitCode, result.stderr).toBe(0);
      return result.stdout;
    }
    const paired = await status("paired");
    expect(paired).not.toMatch(/--oauth|--open-api/);
    if (format === "text")
      expect(paired).toMatch(/Console gateway: +not configured|控制台网关： +未配置/);
    else {
      expect(JSON.parse(paired).openapi.source).toBe("config");
      expect(JSON.parse(paired).console).toBeUndefined();
    }
    const empty = await status("empty");
    expect(empty.match(/--oauth/g)).toHaveLength(1);
    expect(empty).toContain("--open-api");
    expect(empty).toContain("--api-key");
  },
);
