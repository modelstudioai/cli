import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { runCommandInProcess } from "./helpers.ts";
import {
  CONNECTOR_ROUTES,
  KNOWLEDGE_KB_DELETE_ROUTES,
  KNOWLEDGE_SEARCH_ROUTES,
  MEMORY_SEARCH_ROUTES,
  MANAGED_AGENT_WEBHOOK_ROUTES,
  MUSIC_ROUTES,
  PARSEX_ROUTES,
  SANDBOX_ROUTES,
  SECURITY_ROUTES,
  SPEECH_GENERATE_ROUTES,
  TEXT_CHAT_ROUTES,
  VIDEO_ROUTES,
  DECISION_ROUTES,
  DOCTOR_ROUTES,
  type E2eRouteExports,
} from "./topic-routes.ts";

const legacy = "https://dashscope.aliyuncs.com";
const workspace = "https://ws-profile.cn-beijing.maas.aliyuncs.com";
const profile = { api_key: "sk-offline", workspace_id: "ws-profile" };
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "bl-legacy-workspace-"));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

async function run(
  routes: E2eRouteExports,
  args: string[],
  config: object,
  env: NodeJS.ProcessEnv = {},
) {
  const path = join(directory, "config.json");
  const original = JSON.stringify({ telemetry: false, ...config });
  writeFileSync(path, original);
  const result = await runCommandInProcess(routes, [...args, "--output", "json"], {
    BAILIAN_CONFIG_DIR: directory,
    BAILIAN_WORKSPACE_ID: "",
    DASHSCOPE_API_KEY: "",
    DASHSCOPE_BASE_URL: "",
    ...env,
  });
  expect(readFileSync(path, "utf8")).toBe(original);
  expect(result.stdout + result.stderr).not.toContain("sk-offline");
  return result;
}

const search = ["knowledge", "search", "--query", "test", "--agent-id", "aid_test", "--dry-run"];
test.each([
  [KNOWLEDGE_SEARCH_ROUTES, search],
  [
    MEMORY_SEARCH_ROUTES,
    ["memory", "search", "--query", "test", "--user-id", "example", "--dry-run"],
  ],
  [CONNECTOR_ROUTES, ["connector", "tools", "--query", "time", "--dry-run"]],
  [SECURITY_ROUTES, ["agents", "security", "overview", "--dry-run"]],
  [SANDBOX_ROUTES, ["sandbox", "create", "--template-id", "tpl-test", "--dry-run"]],
  [PARSEX_ROUTES, ["parsex", "parse", "result", "--biz-id", "biz", "--dry-run"]],
  [SPEECH_GENERATE_ROUTES, ["speech", "generate", "--text-prompt", "test", "--dry-run"]],
  [MUSIC_ROUTES, ["music", "task", "get", "--task-id", "example", "--dry-run"]],
  [MANAGED_AGENT_WEBHOOK_ROUTES, ["managed-agent", "webhook", "list", "--dry-run"]],
  [VIDEO_ROUTES, ["video", "generate", "--model", "happywan", "--prompt", "test", "--dry-run"]],
  [
    VIDEO_ROUTES,
    ["video", "ref", "--image", "https://example.test/test.jpg", "--prompt", "test", "--dry-run"],
  ],
] satisfies [E2eRouteExports, string[]][])(
  "legacy profile selects its workspace for %j",
  async (routes, args) => {
    for (const base_url of [undefined, legacy]) {
      const result = await run(routes, args, { ...profile, base_url });
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain(workspace);
      expect(result.stderr).toContain("LEGACY_WORKSPACE_ENDPOINT");
      expect(result.stderr).toContain("--base-url");
    }
  },
);

test("confirmation shows the same workspace and migration notice as the request", async () => {
  const result = await run(
    KNOWLEDGE_KB_DELETE_ROUTES,
    ["knowledge", "delete", "--index-id", "idx_test"],
    {
      ...profile,
      base_url: legacy,
    },
  );
  expect(JSON.parse(result.stderr).error).toMatchObject({
    target: { base_url: workspace, resource_id: "idx_test" },
    notices: [{ code: "LEGACY_WORKSPACE_ENDPOINT" }],
  });
});

test("a verified alias wins over the Console workspace and the old public default", async () => {
  const workspaceOrigin = "https://assigned.cn-beijing.maas.aliyuncs.com";
  for (const base_url of [undefined, legacy]) {
    const result = await run(KNOWLEDGE_SEARCH_ROUTES, search, {
      ...profile,
      base_url,
      _model_key_origin: {
        origin: legacy,
        workspaceOrigin,
        workspaceId: "ws-logical",
        binding: createHash("sha256").update(profile.api_key).digest("hex"),
      },
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain(workspaceOrigin);
    expect(result.stderr.includes("LEGACY_WORKSPACE_ENDPOINT")).toBe(Boolean(base_url));
  }
});

test("an old auto-detected public origin can still use the saved workspace", async () => {
  const result = await run(KNOWLEDGE_SEARCH_ROUTES, search, {
    ...profile,
    base_url: legacy,
    _model_key_origin: {
      origin: legacy,
      autoDetectedBaseUrl: true,
      binding: createHash("sha256").update(profile.api_key).digest("hex"),
    },
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain(workspace);
  expect(result.stderr).toContain("LEGACY_WORKSPACE_ENDPOINT");
});

test("a temporary key never inherits the saved workspace or the legacy address", async () => {
  const saved = { ...profile, base_url: legacy };
  for (const result of [
    await run(KNOWLEDGE_SEARCH_ROUTES, [...search, "--api-key", "sk-temp"], saved),
    await run(KNOWLEDGE_SEARCH_ROUTES, search, saved, { DASHSCOPE_API_KEY: "sk-temp" }),
  ]) {
    expect(result.exitCode, result.stderr).toBe(3);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toMatch(/LEGACY_WORKSPACE_ENDPOINT|sk-temp/);
  }
});

test("pre-release derives only from its own profile and applies the host rewrite", async () => {
  mkdirSync(join(directory, "pre"));
  const path = join(directory, "pre", "control-pre.json");
  const original = JSON.stringify({
    ...profile,
    control_environment: "pre",
    workspace_id: "ws-pre",
    base_url: legacy,
  });
  writeFileSync(path, original);
  const result = await run(KNOWLEDGE_SEARCH_ROUTES, search, profile, { BAILIAN_PRE: "1" });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain("https://ws-pre.cn-beijing.pre-maas.aliyuncs.com/");
  expect(readFileSync(path, "utf8")).toBe(original);
});

test("invalid Profile values never become request targets or produce a successful migration warning", async () => {
  for (const config of [
    { ...profile, workspace_id: "other.example/path" },
    { ...profile, workspace_id: "trial" },
    { ...profile, base_url: "invalid" },
  ]) {
    const result = await run(KNOWLEDGE_SEARCH_ROUTES, search, config);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain("LEGACY_WORKSPACE_ENDPOINT");
  }
});

test("model address overrides and explicit trial survive an old Profile workspace", async () => {
  for (const base_url of [
    legacy,
    "https://trial.cn-beijing.maas.aliyuncs.com",
    "https://proxy.example.test",
    "https://ws-b.cn-beijing.maas.aliyuncs.com",
  ]) {
    for (const result of [
      await run(KNOWLEDGE_SEARCH_ROUTES, [...search, "--base-url", base_url], profile),
      await run(KNOWLEDGE_SEARCH_ROUTES, search, profile, { DASHSCOPE_BASE_URL: base_url }),
    ]) {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain(base_url);
      expect(result.stderr).not.toContain("LEGACY_WORKSPACE_ENDPOINT");
    }
  }
});

test("standard inference keeps its configured origin, Prime reuses the previous workspace", async () => {
  const args = ["text", "chat", "--message", "test", "--model", "qwen-plus", "--dry-run"];
  const config = { ...profile, base_url: legacy };
  const ordinary = await run(TEXT_CHAT_ROUTES, args, config);
  expect(ordinary.exitCode, ordinary.stderr).toBe(0);
  expect(ordinary.stderr).not.toContain("LEGACY_WORKSPACE_ENDPOINT");
  const prime = await run(TEXT_CHAT_ROUTES, [...args, "--prime"], config);
  expect(prime.exitCode, prime.stderr).toBe(0);
  expect(prime.stdout).toContain(workspace);
});

test("doctor ask can use its previous decision endpoint without changing credential diagnostics", async () => {
  for (const base_url of [undefined, legacy]) {
    const config = { ...profile, base_url };
    const ask = await run(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--message", "test", "--dry-run"],
      config,
    );
    expect(ask.exitCode, ask.stderr).toBe(0);
    expect(ask.stderr).toContain("LEGACY_WORKSPACE_ENDPOINT");
    expect(ask.stderr).toContain(workspace);
    const auth = await run(DOCTOR_ROUTES, ["doctor", "auth", "--dry-run"], config);
    expect(auth.exitCode, auth.stderr).toBe(0);
    expect(auth.stderr).not.toContain("LEGACY_WORKSPACE_ENDPOINT");
  }
});

test("a legacy workspace uses the service region when no endpoint is stored", async () => {
  const result = await run(
    DECISION_ROUTES,
    [
      "decision",
      "--region",
      "ap-southeast-1",
      "--state",
      "x",
      "--questions",
      JSON.stringify({ refund: { type: "noul", instructions: "Refund?" } }),
      "--dry-run",
    ],
    profile,
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain("https://ws-profile.ap-southeast-1.maas.aliyuncs.com/");
});

test("compatibility follows the selected Profile, never a different account's environment", async () => {
  const result = await run(
    KNOWLEDGE_SEARCH_ROUTES,
    search,
    {
      active_config: "saved",
      ...profile,
      saved: {
        api_key: "sk-other",
        workspace_id: "ws-intl",
        base_url: "https://dashscope-intl.aliyuncs.com",
      },
    },
    { BAILIAN_WORKSPACE_ID: "ws-external" },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain("https://ws-intl.ap-southeast-1.maas.aliyuncs.com/");
});

test("stored proxies, explicit trial, Token Plan and unscoped profiles keep their routes", async () => {
  for (const [config, expected] of [
    [{ ...profile, base_url: "https://proxy.example.test" }, "https://proxy.example.test"],
    [
      { ...profile, base_url: "https://dashscope.aliyuncs.com:8443" },
      "https://dashscope.aliyuncs.com:8443",
    ],
    [
      { ...profile, base_url: "https://trial.cn-beijing.maas.aliyuncs.com" },
      "https://trial.cn-beijing.maas.aliyuncs.com",
    ],
    [{ ...profile, api_key: "sk-sp-test" }, "https://token-plan.cn-beijing.maas.aliyuncs.com"],
    [{ api_key: "sk-offline" }, "https://trial.cn-beijing.maas.aliyuncs.com"],
    [{ api_key: "sk-offline", base_url: legacy }, legacy],
  ] as const) {
    const result = await run(KNOWLEDGE_SEARCH_ROUTES, search, config);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain(expected);
    expect(result.stderr).not.toContain("LEGACY_WORKSPACE_ENDPOINT");
  }
});
