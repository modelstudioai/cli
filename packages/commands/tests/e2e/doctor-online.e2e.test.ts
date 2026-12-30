import { spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  consoleCredentialKey,
  httpTransport,
  oauthConfigurationFingerprint,
  type ConfigFile,
} from "bailian-cli-core";
import { buildIsolatedCliEnv, withIsolatedHome } from "e2e/isolation";
import { connectMcpAgents } from "../../src/commands/mcp/agent-config.ts";
import { parseStdoutJson, runCommandHelp, runCommandInProcess } from "./helpers.ts";
import { CONFIG_ROUTES, DOCTOR_ROUTES } from "./topic-routes.ts";

interface DoctorJson {
  schemaVersion: number;
  command: string;
  mode: string;
  completion: string;
  target?: { host?: string; workspace?: string; profile?: string };
  identity?: { workspaceId?: string; profile?: string };
  declarations?: { workspaceId?: string | null };
  /** Envelope credential state: what this run actually holds, not what it proved. */
  credentials: { apiKey: string; console: string };
  summary: {
    counts: { pass: number; warn: number; fail: number; unknown: number };
    unverified: number;
  };
  findings: {
    id: string;
    status: string;
    reasonCode?: string | null;
    section?: string;
    headline?: string;
    headlineI18n?: { "en-US": string; "zh-CN": string };
    suggestion?: string;
    suggestionRisk?: string;
    nextSteps?: { risk?: string }[];
    evidence?: string[];
    structured?: Record<string, unknown>;
    subchecks?: {
      name: string;
      status?: string;
      reason?: string | null;
      detail?: string;
    }[];
  }[];
}

/**
 * A key that exists but cannot reach the platform. `doctor auth` must report
 * "could not verify", never "the key was rejected", and must not exit 1 — the
 * requirement states a timeout is not evidence of an invalid credential.
 */
const UNREACHABLE_ENV = {
  DASHSCOPE_BASE_URL: "https://ws-demo.cn-beijing.maas.aliyuncs.com",
  DASHSCOPE_API_KEY: "sk-doctor-e2e-unreachable-key",
  ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
};

/**
 * The contract's core rule: a status is a verdict, and a reason explains a
 * *missing* verdict. A row that is both judged and un-run is self-contradictory
 * and makes `completion` and `summary` meaningless.
 */
function expectVerdictReasonConsistency(report: DoctorJson): void {
  for (const check of report.findings) {
    if (check.status === "unknown") {
      expect(check.reasonCode, `${check.id}: unknown without a reason`).not.toBeNull();
      expect(check.reasonCode, `${check.id}: unknown without a reason`).toBeDefined();
    } else {
      expect(check.reasonCode, `${check.id}: ${check.status} must not carry a reason`).toBeNull();
    }
  }
}

const OAUTH_SESSION_REF = "6f1c9a2e-4b7d-4e1a-9c3f-2a5d8e7b1c40";
const OAUTH_CONSOLE_GATEWAY = "https://bailian.console.aliyun.com";

/** OAuth profile fields shared by doctor auth OAuth fixtures. */
function oauthProfileFields() {
  return {
    client_id: "4001958595402383681",
    scope: "openid /internal/bailian/cli",
    oauth_base_url: "https://oauth.aliyun.com",
    authorization_url: "https://signin.aliyun.com/oauth2/v1/auth",
    modelstudio_host: "modelstudio.cn-beijing.aliyuncs.com",
    console_gateway: OAUTH_CONSOLE_GATEWAY,
    console_region: "cn-beijing",
    console_site: "domestic" as const,
    session_ref: OAUTH_SESSION_REF,
    console_enabled: true,
    openapi_enabled: true,
    access_token_expires_at: Date.now() + 60_000,
  };
}

/**
 * A console-managed OAuth profile that passes the real schema validator. The
 * session reference resolves to nothing on a test machine, so commands must
 * fail closed on it; each case keeps the network away with an isolated transport.
 */
function oauthProfileConfig(): string {
  return `${JSON.stringify({ language: "en-US", aliyun_oauth: oauthProfileFields() }, null, 2)}\n`;
}

/** Write a readable OAuth session with a cached console token (no exchange). */
function writeOauthConsoleCache(configDir: string, token: string): void {
  const profile = oauthProfileFields();
  const key = consoleCredentialKey({
    region: profile.console_region,
    site: profile.console_site,
    gateway: profile.console_gateway,
  });
  const oauthDir = join(configDir, "oauth");
  mkdirSync(oauthDir, { recursive: true, mode: 0o700 });
  // Secure-store refuses group/world-writable oauth dirs on Unix.
  chmodSync(oauthDir, 0o700);
  const sessionPath = join(oauthDir, `${profile.session_ref}.json`);
  writeFileSync(
    sessionPath,
    JSON.stringify({
      reference: profile.session_ref,
      session: {
        accessToken: "doctor-oauth-access-token",
        refreshToken: "doctor-oauth-refresh-token",
        accessTokenExpiresAt: Date.now() + 3_600_000,
        configurationFingerprint: oauthConfigurationFingerprint(profile),
        consoleTokens: {
          [key]: { token, expiresAt: Date.now() + 3_600_000 },
        },
      },
    }),
    { encoding: "utf8", mode: 0o600 },
  );
  chmodSync(sessionPath, 0o600);
}

const OFFLINE_IDS = ["path", "version", "compat", "config", "identity", "agent", "agent.mcp"];

afterEach(() => vi.restoreAllMocks());

/** Console gateway success envelope carrying an arbitrary business payload. */
function consolePage(data: unknown): Response {
  return Response.json({ DataV2: { data: { successResponse: true, data } } });
}

/** Isolated credential-free HOME for a `doctor auth` case with a given config file. */
async function runDoctorAuthWithConfig(
  file: ConfigFile | Record<string, unknown>,
  args: string[] = ["--type", "console", "--output", "json"],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-auth-"));
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({ language: "en-US", ...file }),
    "utf8",
  );
  try {
    const run = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "auth", ...args],
      doctorEnv(configDir),
    );
    return run;
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}

test.each([
  {
    file: {},
    issue: { issue: "missing_model_base_url", source: "env" },
    fix: "DASHSCOPE_BASE_URL",
  },
  {
    file: {
      api_key: "sk-saved-fixture",
      base_url: "https://proxy.example.test",
      access_token: "console-fixture",
    },
    issue: { issue: "missing_model_base_url", source: "env" },
    fix: "DASHSCOPE_BASE_URL",
  },
  {
    file: { api_key: "sk-saved-fixture", base_url: "bad-secret-address" },
    issue: { issue: "invalid_model_base_url", source: "config" },
    fix: "base_url",
  },
  {
    file: { api_key: "sk-saved-fixture", console_region: "cn-shanghai" },
    issue: { issue: "unsupported_model_region" },
    fix: "Base URL",
  },
])(
  "offline doctor diagnoses $issue.issue separately from local Key presence",
  async ({ file, issue, fix }) => {
    const directory = mkdtempSync(join(tmpdir(), "bl-doctor-local-model-"));
    const path = join(directory, "config.json");
    const config = JSON.stringify({ language: "en-US", ...file });
    writeFileSync(path, config);
    const transport = vi
      .spyOn(httpTransport, "fetch")
      .mockRejectedValue(new Error("unexpected request"));
    try {
      const result = await runCommandInProcess(DOCTOR_ROUTES, ["doctor", "--output", "json"], {
        ...doctorEnv(directory),
        DASHSCOPE_API_KEY: issue.source === "env" ? "sk-env-fixture" : undefined,
        DASHSCOPE_BASE_URL: undefined,
      });
      const report = parseStdoutJson<DoctorJson>(result.stdout);
      expect(result.exitCode, result.stderr).toBe(1);
      expectVerdictReasonConsistency(report);
      const configCheck = report.findings.find((row) => row.id === "config");
      expect(configCheck).toMatchObject({ status: "fail", structured: issue });
      expect(configCheck?.suggestion).toContain(fix);
      expect(report.findings.find((row) => row.id === "identity")).toMatchObject({
        structured: { configured: "access_token" in file ? ["api-key", "console"] : ["api-key"] },
      });
      expect(result.stdout + result.stderr).not.toMatch(
        /no credentials configured|auth login --oauth|sk-(saved|env)-fixture|bad-secret-address|console-fixture/i,
      );
      expect(transport).not.toHaveBeenCalled();
      expect(readFileSync(path, "utf8")).toBe(config);
    } finally {
      transport.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test.each(["auth", "account"])(
  "doctor %s identifies the missing Base URL source without retrying login or probing the saved key",
  async (topic) => {
    const directory = mkdtempSync(join(tmpdir(), "bl-doctor-key-pair-"));
    const path = join(directory, "config.json");
    const file = JSON.stringify({
      api_key: "sk-saved-fixture",
      base_url: "https://proxy.example.test",
    });
    writeFileSync(path, file);
    const transport = vi
      .spyOn(httpTransport, "fetch")
      .mockRejectedValue(new Error("unexpected request"));
    try {
      for (const source of ["env", "flag"]) {
        const args = source === "flag" ? ["--api-key", "sk-flag-fixture"] : [];
        const result = await runCommandInProcess(
          DOCTOR_ROUTES,
          ["doctor", topic, "--output", "json", ...args],
          {
            ...doctorEnv(directory),
            DASHSCOPE_API_KEY: source === "env" ? "sk-env-fixture" : undefined,
            DASHSCOPE_BASE_URL: undefined,
          },
        );
        const report = parseStdoutJson<DoctorJson>(result.stdout);
        const finding = report.findings.find(
          (row) => row.id === (topic === "auth" ? "auth.api_key" : "account.model_limits"),
        );
        expect(finding).toMatchObject({
          status: "fail",
          structured: { issue: "missing_model_base_url", source },
        });
        expect(finding?.headline).toContain("Base URL");
        expect(finding?.suggestion).toContain(
          source === "env" ? "DASHSCOPE_BASE_URL" : "--base-url",
        );
        expect(finding?.suggestionRisk).toBe("write-user-exec");
        expect(result.exitCode, result.stderr).toBe(1);
        expect(result.stdout + result.stderr).not.toMatch(
          /sk-(saved|env|flag)-fixture|auth login --api-key/,
        );
      }
      expect(transport).not.toHaveBeenCalled();
      expect(readFileSync(path, "utf8")).toBe(file);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test.each(["doctor", "doctor auth", "doctor account"])(
  "%s keeps the missing environment variable visible in terminal output",
  async (command) => {
    const directory = mkdtempSync(join(tmpdir(), "bl-doctor-fix-"));
    try {
      for (const language of ["zh-CN", "en-US"]) {
        writeFileSync(join(directory, "config.json"), JSON.stringify({ language }));
        const result = await runCommandInProcess(
          DOCTOR_ROUTES,
          [...command.split(" "), "--output", "text"],
          {
            ...doctorEnv(directory),
            DASHSCOPE_API_KEY: "sk-env-fixture",
            DASHSCOPE_BASE_URL: undefined,
          },
        );
        const text = result.stdout + result.stderr;
        expect(text).toContain("DASHSCOPE_BASE_URL");
        expect(text).not.toMatch(
          /sk-env-fixture|unset DASHSCOPE_API_KEY|取消设置 DASHSCOPE_API_KEY/,
        );
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test.each(
  ["auth", "account"].flatMap((topic) => [
    {
      topic,
      region: "cn-beijing",
      baseUrl: "broken?token=invalid-secret",
      issue: { issue: "invalid_model_base_url", source: "config" },
    },
    {
      topic,
      region: "cn-shanghai",
      baseUrl: undefined,
      issue: { issue: "unsupported_model_region" },
    },
  ]),
)(
  "doctor $topic isolates a model connection error in $region from Console probes",
  async ({ topic, region, baseUrl, issue }) => {
    const directory = mkdtempSync(join(tmpdir(), "bl-doctor-bad-model-url-"));
    const path = join(directory, "config.json");
    const file = JSON.stringify({
      language: "en-US",
      api_key: "sk-doctor-fixture",
      base_url: baseUrl,
      access_token: "console-probe-fixture",
      console_region: region,
      console_site: "domestic",
    });
    writeFileSync(path, file);
    const calls: string[] = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      calls.push(url.searchParams.get("api") ?? url.pathname);
      return Response.json({
        data: { success: true, DataV2: { data: { success: true, data: { list: [], total: 0 } } } },
      });
    });
    try {
      const result = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", topic, "--output", "json"],
        { ...doctorEnv(directory), DASHSCOPE_BASE_URL: undefined },
      );
      expect(result.exitCode, result.stderr).toBe(1);
      const report = parseStdoutJson<DoctorJson>(result.stdout);
      const model = report.findings.find(
        (row) => row.id === (topic === "auth" ? "auth.api_key" : "account.model_limits"),
      );
      expect(model).toMatchObject({
        status: "fail",
        reasonCode: null,
        structured: issue,
      });
      expect(model?.headline).toMatch(/Base URL/i);
      expect(report.credentials.console).toBe("resolved");
      expect(calls.some((action) => action.includes("listMyWorkSpaces"))).toBe(true);
      expect(calls.join(" ")).not.toMatch(/createApiKey|models\/limits|\/api\/v1\/models/i);
      expect(result.stdout + result.stderr).not.toMatch(
        /invalid-secret|sk-doctor-fixture|console-probe-fixture/,
      );
      expect(readFileSync(path, "utf8")).toBe(file);
    } finally {
      vi.restoreAllMocks();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("doctor auth keeps model fallback and Console recovery on separate Profiles", async () => {
  const run = await runDoctorAuthWithConfig(
    {
      active_config: "plan",
      plan: { api_key_capabilities: ["text.chat"] },
    },
    ["--output", "json"],
  );
  expect(run.exitCode, run.stderr).toBe(0);
  const report = parseStdoutJson<DoctorJson>(run.stdout);
  const model = report.findings.find((finding) => finding.id === "auth.api_key");
  const consoleCheck = report.findings.find((finding) => finding.id === "auth.console");
  expect(model?.suggestion).toContain("--base-url");
  expect(model?.suggestion).toContain("--config default");
  expect(consoleCheck?.suggestion).toContain("--config plan");
});

test.each([false, true])(
  "doctor auth keeps Console credentials on the selected Profile during model fallback (own Console: %s)",
  async (hasOwnConsole) => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-profile-"));
    const defaultConsole = "default-console-token-123456";
    const selectedConsole = "selected-console-token-123456";
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({
        language: "en-US",
        active_config: "plan",
        base_url: "https://dashscope.aliyuncs.com",
        api_key: "sk-default-fallback-key",
        access_token: defaultConsole,
        plan: {
          api_key_capabilities: ["text.chat"],
          ...(hasOwnConsole ? { access_token: selectedConsole } : {}),
        },
      }),
    );
    const requests: Array<{
      method: string;
      path: string;
      api: string | null;
      auth: string | null;
    }> = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      requests.push({
        method: init?.method ?? "GET",
        path: url.pathname,
        api: url.searchParams.get("api"),
        auth: new Headers(init?.headers ?? {}).get("authorization"),
      });
      if (url.pathname === "/api/v1/models") return Response.json({ output: { models: [] } });
      return Response.json({
        data: { success: true, DataV2: { data: { success: true, data: { list: [], total: 0 } } } },
      });
    });
    try {
      const run = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "auth", "--output", "json"],
        { ...doctorEnv(configDir), DASHSCOPE_BASE_URL: undefined },
        { cwd: configDir },
      );
      expect(run.exitCode, run.stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(run.stdout);
      expect(report.target).toMatchObject({ profile: "plan", model_profile: "default" });
      expect(report.credentials).toEqual({
        apiKey: "resolved",
        console: hasOwnConsole ? "resolved" : "missing",
      });
      const modelRequests = requests.filter((request) => request.path === "/api/v1/models");
      expect(modelRequests).toEqual([
        {
          method: "GET",
          path: "/api/v1/models",
          api: null,
          auth: "Bearer sk-default-fallback-key",
        },
      ]);
      const consoleRequests = requests.filter((request) => request.path !== "/api/v1/models");
      const consoleCheck = report.findings.find((finding) => finding.id === "auth.console");
      if (hasOwnConsole) {
        expect(consoleRequests).toEqual([
          {
            method: "POST",
            path: "/cli/api.json",
            api: "zeldaEasy.bailian-dash-workspace.space.listMyWorkSpaces",
            auth: `Bearer ${selectedConsole}`,
          },
        ]);
        expect(consoleCheck?.status).toBe("pass");
      } else {
        expect(consoleRequests).toEqual([]);
        expect(consoleCheck?.status).toBe("unknown");
        expect(consoleCheck?.reasonCode).toBe("not_run");
        expect(consoleCheck?.suggestion).toContain("--config plan");
      }
      // Explicit --config locks model lookup to the named Profile.
      requests.length = 0;
      const explicit = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "auth", "--config", "plan", "--type", "api-key", "--output", "json"],
        { ...doctorEnv(configDir), DASHSCOPE_BASE_URL: undefined },
        { cwd: configDir },
      );
      expect(explicit.exitCode, explicit.stderr).toBe(0);
      const locked = parseStdoutJson<DoctorJson>(explicit.stdout);
      expect(locked.credentials?.apiKey).toBe("missing");
      expect(requests).toEqual([]);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  },
);

/**
 * Every credential source the resolver consults. An online doctor entry must be
 * proven without a credential here: leaving a key in place would turn the case into
 * a live API call, and a developer shell that exports a signing pair would leak a
 * real identity into a case that claims to prove the no-credential path.
 * `buildIsolatedCliEnv` keeps unrelated env vars on purpose, so clear them here.
 */
const NO_CREDENTIAL_ENV = {
  BAILIAN_PRE: undefined,
  DASHSCOPE_API_KEY: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
  ALIBABA_CLOUD_SECURITY_TOKEN: undefined,
  BAILIAN_ACCESS_KEY_ID: undefined,
  BAILIAN_ACCESS_KEY_SECRET: undefined,
  BAILIAN_SECURITY_TOKEN: undefined,
};

function doctorEnv(dir: string) {
  return {
    ...NO_CREDENTIAL_ENV,
    HOME: dir,
    USERPROFILE: dir,
    BAILIAN_CONFIG_DIR: dir,
    BAILIAN_PRE: undefined,
    BAILIAN_PRE_CONSOLE_ORIGIN: undefined,
    BAILIAN_PRE_CONSOLE_GATEWAY: undefined,
    BAILIAN_WORKSPACE_ID: undefined,
    HTTP_PROXY: undefined,
    HTTPS_PROXY: undefined,
    ALL_PROXY: undefined,
    http_proxy: undefined,
    https_proxy: undefined,
    all_proxy: undefined,
    NO_PROXY: undefined,
    no_proxy: undefined,
  };
}

async function runDoctorSubprocess(configDir: string, path: string, stallWorker: boolean) {
  const isolated = buildIsolatedCliEnv({ overrides: { ...doctorEnv(configDir), PATH: path } });
  const preload = stallWorker
    ? `data:text/javascript,${encodeURIComponent(`
        import childProcess from "node:child_process";
        import { syncBuiltinESMExports } from "node:module";
        const original = childProcess.spawn;
        childProcess.spawn = function(command, args, options) {
          if (Array.isArray(args) && args.some((arg) => String(arg).includes("path-scan-worker"))) {
            return original.call(this, process.execPath,
              ["-e", "process.channel?.ref(); setInterval(() => {}, 1000);"], options);
          }
          return original.call(this, command, args, options);
        };
        syncBuiltinESMExports();
      `)}`
    : undefined;
  const child = spawn(
    process.execPath,
    [
      ...(preload ? ["--import", preload] : []),
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(new URL("./harness/main.ts", import.meta.url)),
      "doctor",
      "--output",
      "json",
    ],
    {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      env: {
        ...isolated.env,
        BAILIAN_E2E_ROUTES: JSON.stringify(
          Object.entries(DOCTOR_ROUTES).map(([path, name]) => ({ path, export: name })),
        ),
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    },
  );
  let stdout = "";
  let stderr = "";
  let stdoutAt = 0;
  let timedOut = false;
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  child.stdout.on("end", () => (stdoutAt = Date.now()));
  const timer = setTimeout(() => {
    timedOut = true;
    if (process.platform === "win32") child.kill("SIGKILL");
    else process.kill(-child.pid!, "SIGKILL");
  }, 8000);
  try {
    const started = Date.now();
    const processHandle = child as unknown as EventEmitter;
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      processHandle.once("error", reject);
      processHandle.once("close", (code: number | null) => resolve(code));
    });
    return {
      stdout,
      stderr,
      exitCode,
      timedOut,
      reportAt: stdoutAt - started,
      elapsed: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    isolated.dispose();
  }
}

/**
 * `bl doctor` 离线体检 E2E
 *
 * 覆盖三条红线：离线零网络、固定 ID 契约、退出码只由 fail 决定。
 */
describe("e2e: doctor", () => {
  test("doctor --help 正常退出并说明离线边界", async () => {
    const { stderr, exitCode } = await runCommandHelp(DOCTOR_ROUTES, ["doctor", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/doctor/i);
    expect(stderr.toLowerCase()).toMatch(/offline|network|json/);
  });

  test("a stalled PATH worker cannot delay the report or leave IPC hanging", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-path-timeout-"));
    const pathDir = join(configDir, "bin");
    mkdirSync(pathDir);
    try {
      const result = await runDoctorSubprocess(configDir, pathDir, true);
      expect(result.timedOut, result.stderr).toBe(false);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.reportAt).toBeGreaterThan(0);
      expect(result.reportAt).toBeLessThan(8000);
      expect(result.elapsed).toBeLessThan(8000);
      const report = parseStdoutJson<DoctorJson>(result.stdout);
      expect(report.findings.filter((check) => check.id === "path")).toHaveLength(1);
      const pathCheck = report.findings.find((check) => check.id === "path");
      expect(pathCheck?.evidence?.join("\n")).toMatch(/not reached within the time budget/i);
      expect(pathCheck?.suggestion).not.toMatch(/reinstall|install the package/i);
      expect(result.stderr).toBe("");
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("the real PATH worker exits cleanly without duplicate report output", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-path-exit-"));
    const pathDir = join(configDir, "bin");
    mkdirSync(pathDir);
    try {
      const result = await runDoctorSubprocess(configDir, pathDir, false);
      expect(result.timedOut, result.stderr).toBe(false);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.reportAt).toBeGreaterThan(0);
      expect(result.reportAt).toBeLessThan(8000);
      expect(result.elapsed).toBeLessThan(8000);
      const report = parseStdoutJson<DoctorJson>(result.stdout);
      expect(report.findings.map((check) => check.id)).toEqual(OFFLINE_IDS);
      expect(result.stderr).toBe("");
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("doctor --output json 输出固定 ID 的离线契约", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(DOCTOR_ROUTES, [
      "doctor",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(stdout);
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("doctor");
    expect(report.mode).toBe("offline");
    expect(report.findings.map((check) => check.id)).toEqual(OFFLINE_IDS);
    const agent = report.findings.find((check) => check.id === "agent")!;
    expect(agent.status).toBe("warn");
    expect(agent.structured).toMatchObject({
      canonical_skills: 0,
      hosts: expect.any(Number),
      links: 0,
      attention_hosts: 0,
    });
    expect(agent.headline).toContain("no bailian skill installed anywhere");
    expect(agent.headline).not.toMatch(/all clear|skill\(s\) installed/);
    expect(["complete", "partial", "none"]).toContain(report.completion);
    const counted = report.findings.reduce(
      (total, check) => {
        if (check.status === "pass") total.pass += 1;
        else if (check.status === "warn") total.warn += 1;
        else if (check.status === "fail") total.fail += 1;
        else total.unknown += 1;
        if (check.status === "unknown" && check.reasonCode !== "not_applicable")
          total.unverified += 1;
        for (const sub of (check as { subchecks?: { status: string; reason?: string }[] })
          .subchecks ?? []) {
          if (sub.status === "unknown" && sub.reason !== "not_applicable") total.unverified += 1;
        }
        return total;
      },
      { pass: 0, warn: 0, fail: 0, unknown: 0, unverified: 0 },
    );
    expect({ ...report.summary.counts, unverified: report.summary.unverified }).toEqual(counted);
    expectVerdictReasonConsistency(report);
  });

  test("an unreadable config still produces a Doctor report but fails ordinary commands", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-unreadable-"));
    mkdirSync(join(configDir, "config.json"));
    const env = doctorEnv(configDir);
    try {
      const doctor = await runCommandInProcess(DOCTOR_ROUTES, ["doctor", "--output", "json"], env);
      expect(doctor.exitCode, doctor.stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(doctor.stdout);
      const config = report.findings.find((check) => check.id === "config");
      expect(config?.status).toBe("warn");
      expect(config?.headline).toMatch(/config file unreadable/i);

      const namedDoctor = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "--config", "staging", "--output", "json"],
        env,
      );
      expect(namedDoctor.exitCode, namedDoctor.stderr).toBe(0);
      const namedReport = parseStdoutJson<DoctorJson>(namedDoctor.stdout);
      expect(namedReport.target?.profile).toBe("staging");
      expect(namedReport.identity?.profile).toBe("staging");

      const ordinary = await runCommandInProcess(
        CONFIG_ROUTES,
        ["config", "show", "--output", "json"],
        env,
      );
      expect(ordinary.exitCode).not.toBe(0);
      expect(ordinary.stderr).toMatch(/EISDIR|directory/i);

      for (const args of [
        ["doctor", "ask", "--message", "InvalidApiKey", "--dry-run", "--output", "json"],
        ["doctor", "export", "--output", "json"],
      ]) {
        const existing = await runCommandInProcess(DOCTOR_ROUTES, args, env);
        expect(existing.exitCode).not.toBe(0);
        expect(existing.stderr).toMatch(/EISDIR|directory/i);
      }
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test.each([
    ["corrupted", "{broken", /config file corrupted/i],
    ["environment mismatch", JSON.stringify({ language: "en-US" }), /environment mismatch/i],
  ])(
    "a %s pre-release config still lets the doctor family run but rejects ordinary commands",
    async (_label, preConfig, expectedConfigHeadline) => {
      const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-pre-invalid-"));
      mkdirSync(join(configDir, "pre"));
      writeFileSync(
        join(configDir, "config.json"),
        JSON.stringify({ language: "en-US", workspace_id: "ws_production" }),
      );
      writeFileSync(join(configDir, "pre", "control-pre.json"), preConfig);
      const reportPath = join(configDir, "report.json");
      writeFileSync(
        reportPath,
        JSON.stringify({
          schemaVersion: 1,
          generatedAt: "2026-12-24T00:00:00.000Z",
          findings: [],
          evidence: [],
          summary: { overallStatus: "pass", unverified: 0 },
        }),
      );
      const outPath = join(configDir, "support-package.json");
      const env = {
        BAILIAN_CONFIG_DIR: configDir,
        BAILIAN_PRE_CONSOLE_ORIGIN: undefined,
        BAILIAN_PRE_CONSOLE_GATEWAY: undefined,
        BAILIAN_WORKSPACE_ID: undefined,
        ...NO_CREDENTIAL_ENV,
        BAILIAN_PRE: "1",
      };
      try {
        const doctor = await runCommandInProcess(
          DOCTOR_ROUTES,
          ["doctor", "--output", "json"],
          env,
        );
        expect(doctor.exitCode, doctor.stderr).toBe(1);
        const report = parseStdoutJson<DoctorJson>(doctor.stdout);
        const config = report.findings.find((check) => check.id === "config");
        expect(config?.status).toBe("fail");
        expect(config?.headline).toMatch(expectedConfigHeadline);

        const agent = await runCommandInProcess(
          DOCTOR_ROUTES,
          ["doctor", "agent", "--output", "json"],
          env,
        );
        expect(agent.exitCode, agent.stderr).toBe(0);
        expect(parseStdoutJson<DoctorJson>(agent.stdout).command).toBe("doctor.agent");

        const exported = await runCommandInProcess(
          DOCTOR_ROUTES,
          ["doctor", "export", "--report", reportPath, "--out", outPath, "--output", "json"],
          env,
        );
        expect(exported.exitCode).toBe(2);
        expect(exported.stderr).toMatch(/does not match|environment/i);

        const ordinary = await runCommandInProcess(
          CONFIG_ROUTES,
          ["config", "show", "--output", "json"],
          env,
        );
        expect(ordinary.exitCode).toBe(2);
        expect(ordinary.stderr).toMatch(/does not match|environment/i);
      } finally {
        rmSync(configDir, { recursive: true, force: true });
      }
    },
  );

  test("an unreadable pre control plane never assigns the production workspace to doctor account", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-pre-workspace-"));
    mkdirSync(join(configDir, "pre"));
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({ language: "en-US", workspace_id: "ws_production" }),
    );
    writeFileSync(join(configDir, "pre", "control-pre.json"), "{broken");
    const env = {
      ...doctorEnv(configDir),
      BAILIAN_PRE: "1",
    };
    try {
      const inherited = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "account", "--output", "json"],
        env,
      );
      expect(inherited.exitCode, inherited.stderr).toBe(0);
      expect(inherited.stderr).toContain("PRE_CONSOLE_CONFIG_UNAVAILABLE");
      const inheritedReport = parseStdoutJson<DoctorJson>(inherited.stdout);
      expect(inheritedReport.target?.workspace).toBeUndefined();
      expect(inheritedReport.identity?.workspaceId).toBeUndefined();
      expect(inheritedReport.declarations?.workspaceId).toBeNull();

      const explicit = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "account", "--workspace-id", "ws_explicit", "--output", "json"],
        env,
      );
      expect(explicit.exitCode, explicit.stderr).toBe(0);
      expect(parseStdoutJson<DoctorJson>(explicit.stdout).target?.workspace).toBe("ws_explicit");

      writeFileSync(
        join(configDir, "pre", "control-pre.json"),
        JSON.stringify({
          control_environment: "pre",
          language: "en-US",
          workspace_id: "ws_pre",
        }),
      );
      const pre = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "account", "--output", "json"],
        env,
      );
      expect(pre.exitCode, pre.stderr).toBe(0);
      expect(parseStdoutJson<DoctorJson>(pre.stdout).target?.workspace).toBe("ws_pre");
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("配置控制面错配时裸 doctor 报错且不会借用文件内凭证", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-config-mismatch-"));
    const productionPath = join(configDir, "config.json");
    const production = JSON.stringify({
      control_environment: "pre",
      language: "en-US",
      api_key: "sk-mismatched-production-key",
      access_token: "mismatched-production-token",
      workspace_id: "ws_mismatched_production",
    });
    writeFileSync(productionPath, production);
    const preDir = join(configDir, "pre");
    mkdirSync(preDir);
    const prePath = join(preDir, "control-pre.json");
    const pre = JSON.stringify({
      language: "en-US",
      api_key: "sk-mismatched-pre-key",
      access_token: "mismatched-pre-token",
      workspace_id: "ws_mismatched_pre",
    });
    writeFileSync(prePath, pre);
    const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new TypeError("offline"));
    try {
      for (const [path, env] of [
        [productionPath, doctorEnv(configDir)],
        [prePath, { ...doctorEnv(configDir), BAILIAN_PRE: "1" }],
      ] as const) {
        const before = readFileSync(path, "utf8");
        const doctor = await runCommandInProcess(
          DOCTOR_ROUTES,
          ["doctor", "--output", "json"],
          env,
        );
        expect(doctor.exitCode, doctor.stderr).toBe(1);
        const report = parseStdoutJson<DoctorJson>(doctor.stdout);
        expect(report.findings.find((check) => check.id === "config")?.status).toBe("fail");
        expect(report.credentials).toEqual({ apiKey: "missing", console: "missing" });
        expect(report.target?.workspace).toBeUndefined();
        expect(doctor.stdout).not.toMatch(/mismatched-(?:production|pre)-(?:key|token)/);
        expect(readFileSync(path, "utf8")).toBe(before);

        const ordinary = await runCommandInProcess(
          CONFIG_ROUTES,
          ["config", "show", "--output", "json"],
          env,
        );
        expect(ordinary.exitCode).toBe(2);
        expect(ordinary.stderr).toMatch(/does not match|environment/i);
      }
      expect(fetch).not.toHaveBeenCalled();

      const account = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "account", "--output", "json"],
        { ...doctorEnv(configDir), BAILIAN_PRE: "1" },
      );
      expect(account.exitCode, account.stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(account.stdout);
      expect(report.findings).toHaveLength(10);
      expect(report.findings.every((check) => check.status === "unknown")).toBe(true);
      expect(report.credentials).toEqual({ apiKey: "missing", console: "missing" });
      expect(fetch).not.toHaveBeenCalled();
      expect(readFileSync(productionPath, "utf8")).toBe(production);
      expect(readFileSync(prePath, "utf8")).toBe(pre);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("the online checks never buy an account uid with a signature and a Profile write", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-attribution-"));
    const configPath = join(configDir, "config.json");
    const config = JSON.stringify({
      language: "en-US",
      access_key_id: "LTAI-doctor-attribution-ak",
      access_key_secret: "doctor-attribution-secret",
      workspace_id: "ws_attribution",
    });
    writeFileSync(configPath, config);
    const actions: Array<string | null> = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (_input, init) => {
      const headers = new Headers(init?.headers ?? {});
      actions.push(headers.get("x-acs-action"));
      // A usable answer, so a backfill would have completed and been written if it ran.
      return Response.json({
        Success: true,
        AccountId: "123456789012",
        data: { success: true },
        limits: [],
        output: { quotas: [] },
      });
    });
    try {
      for (const args of [
        ["doctor", "account", "--model", "qwen-max", "--output", "json"],
        ["doctor", "auth", "--output", "json"],
      ]) {
        const run = await runCommandInProcess(DOCTOR_ROUTES, args, doctorEnv(configDir));
        expect(run.exitCode, run.stderr).toBe(0);
      }
      // Attribution is a signed STS call plus a uid cached back into the Profile. A
      // read-only diagnostic owes the user neither.
      expect(actions).not.toContain("GetCallerIdentity");
      // The business call did run, and its signer is a config-sourced AK/SK pair — the
      // exact binding shape the backfill writes under, so an unchanged file proves the
      // write path was never entered rather than that the lookup came back empty.
      expect(actions).toContain("ListModelLimits");
      expect(readFileSync(configPath, "utf8")).toBe(config);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("离线红线：零网络完成本机体检", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-offline-"));
    const fetch = vi
      .spyOn(httpTransport, "fetch")
      .mockRejectedValue(new Error("offline doctor attempted network access"));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "--output", "json"],
        doctorEnv(configDir),
      );
      expect(exitCode, stderr).toBe(0);
      expect(fetch).not.toHaveBeenCalled();
      const report = parseStdoutJson<DoctorJson>(stdout);
      expect(report.findings.map((check) => check.id)).toEqual(OFFLINE_IDS);
      // 服务端核验在离线模式必须是未运行，而不是被伪造或触发网络错误
      const identity = report.findings.find((check) => check.id === "identity");
      expect(identity?.status).not.toBe("fail");
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("doctor 文本输出默认列出全部检查项，状态标记单列对齐", async () => {
    const result = await runCommandInProcess(DOCTOR_ROUTES, ["doctor"]);
    expect(result.exitCode, result.stderr).toBe(0);
    const statusRows = result.stdout
      .split("\n")
      .filter((line) => /^ {2}[\u2713\u26a0\u2717?]/.test(line));
    for (const row of statusRows) {
      expect(row.slice(2, 3)).toMatch(/^[\u2713\u26a0\u2717?]$/);
    }
    expect(statusRows.length).toBeGreaterThanOrEqual(OFFLINE_IDS.length);
    for (const id of OFFLINE_IDS)
      expect(result.stdout).toContain(id === "agent" ? "agent.skill" : id);
    expect(result.stdout).toMatch(/通过|ok/);
    expect(result.stdout).toContain("agent.mcp");
    expect(result.stdout).not.toMatch(/mcp_connectivity|mcp tools/);
    expect(result.stdout).not.toMatch(/server_side_verify/);
    expect(result.stdout).toContain("doctor auth");
    // The deep per-host check is no longer delegated away: the bare report owns it.
    expect(result.stdout).not.toMatch(/per_host_deep_check/);
    // No short-report / --verbose split for body content.
    expect(result.stdout).not.toMatch(/--verbose/);
  });

  test("doctor auth 无凭证时全部诚实标未运行，不发请求也不失败", async () => {
    // Clear inherited credentials so this case proves the no-credential path
    // stays offline: a configured key would make the probe hit the network.
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "auth", "--output", "json"],
      NO_CREDENTIAL_ENV,
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(stdout);
    expect(report.command).toBe("doctor.auth");
    expect(report.mode).toBe("online");
    expect(report.findings.map((check) => check.id)).toEqual([
      "auth.api_key",
      "auth.console",
      "auth.openapi",
    ]);
    expect(report.summary.counts.fail).toBe(0);
    expect(report.completion).toBe("none");
    for (const check of report.findings) {
      expect(check.status).toBe("unknown");
      expect(check.reasonCode).toBe("not_run");
      expect(check.nextSteps).toEqual([expect.objectContaining({ risk: "write-user-exec" })]);
    }
    expectVerdictReasonConsistency(report);
  });

  test("裸 doctor 的 agent 与 agent.mcp 分列", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(DOCTOR_ROUTES, [
      "doctor",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(stdout);
    const agent = report.findings.find((check) => check.id === "agent")!;
    const mcp = report.findings.find((check) => check.id === "agent.mcp")!;
    const agentSubs =
      (agent as { subchecks?: { name: string; reason?: string }[] }).subchecks ?? [];
    expect(agentSubs.every((sub) => !sub.name.startsWith("mcp_"))).toBe(true);
    const mcpSubs = mcp.subchecks ?? [];
    expect(mcpSubs.map((sub) => sub.name)).toEqual(["mcp_registered", "mcp_connectivity"]);
    const registered = mcpSubs.find((sub) => sub.name === "mcp_registered")!;
    const connectivity = mcpSubs.find((sub) => sub.name === "mcp_connectivity")!;
    expect(["pass", "warn"]).toContain(registered.status);
    expect(registered.reason ?? null).toBeNull();
    expect(connectivity.status).toBe("unknown");
    expect(connectivity.reason).toBe("not_run");
    expect(connectivity.detail).toMatch(/mcp tools|mcp list/i);
  });

  test("doctor agent 技能与 MCP 分列且保持离线", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(DOCTOR_ROUTES, [
      "doctor",
      "agent",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(stdout);
    expect(report.command).toBe("doctor.agent");
    expect(report.mode).toBe("offline");
    expect(report.findings.map((check) => check.id)).toEqual(["agent.links", "agent.mcp"]);
    const links = report.findings[0]!;
    expect(links.suggestion ?? "").toMatch(/skill init|^$/);
    expect(JSON.stringify(links)).not.toMatch(/mcp connect/);
    const mcpSubs =
      (report.findings[1] as { subchecks?: { name: string; detail?: string }[] }).subchecks ?? [];
    expect(mcpSubs.some((sub) => sub.name === "mcp_connectivity")).toBe(true);
    expect(mcpSubs.find((sub) => sub.name === "mcp_connectivity")?.detail).toMatch(
      /mcp tools|mcp list/i,
    );
  });

  test("doctor agent --host 只报告指定宿主的 MCP 注册", async () => {
    await withIsolatedHome(async (home, configDir) => {
      connectMcpAgents({
        agents: ["cursor", "claude-code"],
        spec: {
          name: "atlasmcp",
          serverCode: "atlasmcp",
          transport: "streamable-http",
          endpoint: "https://example.invalid/mcp",
          headers: {},
        },
        cliVersion: "0.0.0",
        home,
        configDir,
      });
      const cursorPath = join(home, ".cursor", "mcp.json");
      const cursor = JSON.parse(readFileSync(cursorPath, "utf8")) as {
        mcpServers: Record<string, { url: string }>;
      };
      cursor.mcpServers.atlasmcp!.url = "https://changed.invalid/mcp";
      writeFileSync(cursorPath, JSON.stringify(cursor));
      const env = { ...doctorEnv(configDir), HOME: home, USERPROFILE: home };
      for (const [host, expected] of [
        ["claude-code", "pass"],
        ["cursor", "warn"],
      ] as const) {
        const { stdout, stderr, exitCode } = await runCommandInProcess(
          DOCTOR_ROUTES,
          ["doctor", "agent", "--host", host, "--output", "json"],
          env,
        );
        expect(exitCode, stderr).toBe(0);
        const report = parseStdoutJson<DoctorJson>(stdout);
        expect(report.target).toMatchObject({ host });
        expect(report.findings.map((check) => check.id)).toEqual(["agent.links", "agent.mcp"]);
        expect(report.findings.find((check) => check.id === "agent.mcp")?.status).toBe(expected);
      }
    });
  });

  test("doctor agent --host 未知 ID 报用法错误", async () => {
    const { stderr, exitCode } = await runCommandInProcess(DOCTOR_ROUTES, [
      "doctor",
      "agent",
      "--host",
      "definitely-not-an-agent",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/definitely-not-an-agent/);
  });

  test("已移除的 clock 子命令不得回退到裸 doctor", async () => {
    const { exitCode, stderr } = await runCommandInProcess(DOCTOR_ROUTES, ["doctor", "clock"]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("clock");
  });

  test("doctor account 输出 10 组固定字段 ID 与顺序", async () => {
    // No credential of any kind, and no reachable config: every account row has
    // to say "not run" instead of inventing a verdict. The isolated config dir
    // also keeps this case from reading the developer's own sign-in state.
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-account-empty-"));
    let stdout = "";
    let stderr = "";
    let exitCode = 1;
    try {
      ({ stdout, stderr, exitCode } = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "account", "--output", "json"],
        doctorEnv(configDir),
      ));
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(stdout);
    expect(report.findings.map((check) => check.id)).toEqual([
      "account.identity",
      "account.workspace",
      "account.free_tier",
      "account.personal_usage",
      "account.personal_subscription",
      "account.team_plan",
      "account.model_limits",
      "account.recent_usage",
      "account.log_delivery",
      "account.monitor_delivery",
    ]);
    // 未接入的字段必须是 unknown + not_run，不能被当成健康
    for (const check of report.findings) {
      expect(check.status).toBe("unknown");
      expect(check.reasonCode).toBe("not_run");
    }
    expect(report.completion).toBe("none");

    // The gap must be attributed to a missing input, never dressed up as health.
    const asText = JSON.stringify(report);
    expect(asText).toMatch(/needs a console session|no model API key|needs OpenAPI credentials/);
    expect(asText).not.toMatch(/probe not wired|未接入探针|not reachable from this CLI/);
  });

  test("配置了控制台会话时，账号字段不得整片报「未运行」", async () => {
    // The complaint this case locks out: an account report where every row says
    // "not run" reads like a broken feature even when the probes are wired.
    // With an OAuth-managed console present, the console-backed rows must at
    // least attempt the query — the mocked transport fails here, so they come
    // back inconclusive, which is a different (and honest) statement.
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-account-console-"));
    writeFileSync(
      join(configDir, "config.json"),
      `${JSON.stringify(
        {
          language: "en-US",
          api_key: "sk-doctor-e2e-account-key",
          access_token: "doctor-e2e-console-token",
          console_region: "cn-beijing",
          console_site: "domestic",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "account", "--output", "json"],
        doctorEnv(configDir),
      );
      expect(fetch).toHaveBeenCalled();
      expect(exitCode, stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(stdout);
      const byId = new Map(report.findings.map((check) => [check.id, check]));
      // model_limits rides on the stored key; identity/workspace/… ride console.
      const attemptedIds = [
        "account.identity",
        "account.model_limits",
        "account.workspace",
        "account.free_tier",
        "account.personal_usage",
        "account.personal_subscription",
        "account.recent_usage",
        "account.log_delivery",
        "account.monitor_delivery",
      ];
      for (const id of attemptedIds) {
        const row = byId.get(id)!;
        expect(row, `${id} missing`).toBeDefined();
        expect(row.reasonCode, `${id} never attempted the query`).not.toBe("not_run");
      }
      // The seat list signs as OpenAPI; a console token alone cannot open it, and
      // the row must say which credential is missing.
      const seats = byId.get("account.team_plan")!;
      expect(seats.reasonCode).toBe("not_run");
      expect(JSON.stringify(seats)).toMatch(/OpenAPI/);
      // A transport failure is not an account fault.
      expect(report.summary.counts.fail).toBe(0);
      // Billing fields are not part of this report.
      for (const id of ["account.funds", "account.repayment"]) {
        expect(byId.has(id), id).toBe(false);
      }
      expectVerdictReasonConsistency(report);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("传输失败不得写成凭证被拒绝，也不得因此退出 1", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-transport-"));
    const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "auth", "--type", "api-key", "--output", "json"],
        { ...doctorEnv(configDir), ...UNREACHABLE_ENV },
      );
      expect(fetch).toHaveBeenCalled();
      expect(exitCode, stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(stdout);
      const apiKey = report.findings.find((check) => check.id === "auth.api_key")!;
      expect(apiKey.status).toBe("unknown");
      expect(["inconclusive", "timeout"]).toContain(apiKey.reasonCode ?? "");
      expect(report.summary.counts.fail).toBe(0);
      expect(JSON.stringify(report)).not.toMatch(/rejected by|明确拒绝/);
      // The suggestion must not re-attribute the failure to the credential.
      const asText = JSON.stringify(apiKey);
      expect(asText).toMatch(/network|网络|可达/);
      expect(asText).not.toMatch(/auth login --api-key/);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("Console 权限拒绝保留双语结论，且只建议检查权限", async () => {
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.searchParams.get("api")?.includes("listMyWorkSpaces"))
        return Response.json({}, { status: 403 });
      throw new Error(`unexpected request: ${url.href}`);
    });
    const run = await runDoctorAuthWithConfig({
      access_token: "doctor-e2e-permission-token",
      console_region: "cn-beijing",
      console_site: "domestic",
    });
    expect(run.exitCode, run.stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(run.stdout);
    const consoleRow = report.findings.find((check) => check.id === "auth.console")!;
    expect(consoleRow.status).toBe("unknown");
    expect(consoleRow.reasonCode).toBe("no_permission");
    expect(consoleRow.headlineI18n).toEqual({
      "en-US": expect.stringContaining("the console gateway denied"),
      "zh-CN": expect.stringContaining("控制台网关 拒绝"),
    });
    expect(consoleRow.headlineI18n?.["en-US"]).not.toContain("控制台网关");
    expect(consoleRow.headlineI18n?.["zh-CN"]).not.toContain("the console gateway");
    expect(consoleRow.suggestion).toContain("permission to read workspace information");
    expect(consoleRow.suggestion).not.toMatch(/proxy|DNS|network|代理|网络/);
    expect(consoleRow.suggestionRisk).toBe("read");
  });

  test("doctor auth uses the Token Plan catalog path selected by the key", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-token-plan-"));
    const fetch = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith("/compatible-mode/v1/models")) return Response.json({ data: [] });
      throw new Error(`unexpected request: ${url.href}`);
    });
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "auth", "--type", "api-key", "--output", "json"],
        {
          ...doctorEnv(configDir),
          DASHSCOPE_API_KEY: "sk-sp-doctor-fixture",
          DASHSCOPE_BASE_URL: "https://dashscope.aliyuncs.com",
        },
      );
      expect(exitCode, stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(stdout);
      expect(report.findings.find((check) => check.id === "auth.api_key")?.status).toBe("pass");
      expect(fetch).toHaveBeenCalledTimes(1);
      const input = fetch.mock.calls[0]?.[0];
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
      expect(url).toContain("/compatible-mode/v1/models");
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("裸 doctor 与 doctor agent 对同一台机器的宿主结论一致", async () => {
    const bare = await runCommandInProcess(DOCTOR_ROUTES, ["doctor", "--output", "json"]);
    const deep = await runCommandInProcess(DOCTOR_ROUTES, ["doctor", "agent", "--output", "json"]);
    expect(bare.exitCode, bare.stderr).toBe(0);
    expect(deep.exitCode, deep.stderr).toBe(0);
    const bareAgent = parseStdoutJson<DoctorJson>(bare.stdout).findings.find(
      (c) => c.id === "agent",
    )!;
    const deepLinks = parseStdoutJson<DoctorJson>(deep.stdout).findings.find(
      (c) => c.id === "agent.links",
    )!;
    expect(deepLinks.status).toBe(bareAgent.status);
  });

  test("本地技能副本计入条目数，但不冒充软链数量", async () => {
    await withIsolatedHome(async (home, configDir) => {
      const canonical = join(configDir, "skills", "bailian-copy");
      const copied = join(home, ".claude", "skills", "bailian-copy");
      mkdirSync(canonical, { recursive: true });
      mkdirSync(copied, { recursive: true });
      writeFileSync(join(canonical, "SKILL.md"), "# canonical\n", "utf8");
      writeFileSync(join(copied, "SKILL.md"), "# copied\n", "utf8");
      const run = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "agent", "--output", "json"],
        {
          HOME: home,
          USERPROFILE: home,
          BAILIAN_CONFIG_DIR: configDir,
        },
      );
      expect(run.exitCode, run.stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(run.stdout);
      const links = report.findings.find((check) => check.id === "agent.links")!;
      expect(links.structured).toMatchObject({ entries: 1, links: 0 });
      expect(links.headline).toContain("1 entry/entries (0 known link(s))");
    });
  });

  test("OAuth 托管且无缓存会话时标未能核验，绝不报 pass", async () => {
    // A profile that claims console is OAuth-managed, with a session reference
    // that cannot resolve. The probe must fail closed: an unverifiable session
    // is `unknown`/`not_run`, never a green row.
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-oauth-"));
    writeFileSync(join(configDir, "config.json"), oauthProfileConfig(), "utf8");
    const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "auth", "--type", "console", "--output", "json"],
        doctorEnv(configDir),
      );
      expect(fetch).not.toHaveBeenCalled();
      // Exit 0 is part of the contract: an unverifiable session is not a found
      // fault, and a diagnostic that exits 1 here teaches people to ignore it.
      expect(exitCode, stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(stdout);
      const consoleRow = report.findings.find((check) => check.id === "auth.console")!;
      expect(consoleRow.status).toBe("unknown");
      expect(consoleRow.reasonCode).toBe("not_run");
      expect(consoleRow.status).not.toBe("pass");
      expect(report.summary.counts.fail).toBe(0);
      // The same report must not say the opposite in its envelope: a profile that
      // merely claims Console, with no cached session, is not a session this run holds.
      expect(report.credentials.console).toBe("missing");
      const asText = JSON.stringify(report);
      expect(asText).not.toMatch(
        /accepted the OAuth session|gateway accepted|console session valid|控制台会话有效/,
      );
      expect(asText).toMatch(/OAuth|oauth/);
      expect(asText).toMatch(/consoleTokens|cache miss|缓存/);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("OAuth consoleTokens 缓存命中时只读探测，不因托管而跳过", async () => {
    // Cached console token must be probed read-only; a transport failure proves
    // the attempt without depending on a local proxy port.
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-oauth-cache-"));
    writeFileSync(join(configDir, "config.json"), oauthProfileConfig(), "utf8");
    writeOauthConsoleCache(configDir, "doctor-oauth-cached-console-token");
    const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "auth", "--type", "console", "--output", "json"],
        doctorEnv(configDir),
      );
      expect(fetch).toHaveBeenCalled();
      expect(exitCode, stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(stdout);
      const consoleRow = report.findings.find((check) => check.id === "auth.console")!;
      expect(consoleRow.status).not.toBe("pass");
      expect(consoleRow.reasonCode).not.toBe("not_applicable");
      // A real probe was attempted against the cached token.
      expect(consoleRow.reasonCode).not.toBe("not_run");
      // The cached token is a session this run really holds, so the envelope says so.
      expect(report.credentials.console).toBe("resolved");
      const asText = JSON.stringify(report);
      expect(asText).toMatch(/oauth-cache/);
      expect(asText).not.toMatch(/cache miss/);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("OAuth 托管的 OpenAPI 凭证不得被描述成静态 AK/SK", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-oauth-openapi-"));
    writeFileSync(join(configDir, "config.json"), oauthProfileConfig(), "utf8");
    const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("unexpected query"));
    try {
      const run = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "auth", "--type", "openapi", "--output", "json"],
        doctorEnv(configDir),
      );
      expect(run.exitCode, run.stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(run.stdout);
      const openApiRow = report.findings.find((check) => check.id === "auth.openapi")!;
      expect(openApiRow).toMatchObject({ status: "unknown", reasonCode: "not_applicable" });
      expect(JSON.stringify(openApiRow)).toMatch(/OAuth login configured; not verified this run/);
      expect(JSON.stringify(openApiRow)).not.toMatch(/AK\/SK/);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("控制台探针必须读回工作空间列表，否则不得报会话有效", async () => {
    // unwrapConsoleResponse only proves the gateway envelope was not a failure. A
    // successful answer that carries no workspace list says nothing about whether
    // the session can actually read the plane, so the row must not claim 会话有效.
    const fetch = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
      const api = new URL(input instanceof Request ? input.url : String(input)).searchParams.get(
        "api",
      );
      if (api?.includes("listMyWorkSpaces")) return consolePage({ total: 1 });
      throw new Error(`unexpected request: ${api}`);
    });
    const run = await runDoctorAuthWithConfig({
      access_token: "doctor-e2e-listless-token",
      console_region: "cn-beijing",
      console_site: "domestic",
    });
    expect(run.exitCode, run.stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(run.stdout);
    const consoleRow = report.findings.find((check) => check.id === "auth.console")!;
    expect(consoleRow.status, JSON.stringify(consoleRow)).not.toBe("pass");
    expect(consoleRow.status).toBe("unknown");
    expect(consoleRow.reasonCode).toBe("inconclusive");
    expect(JSON.stringify(consoleRow)).not.toMatch(/console session valid|控制台会话有效/);
    expectVerdictReasonConsistency(report);
    // The envelope keeps answering a different question: this run *holds* a static
    // session even though one response could not be interpreted. Collapsing the two
    // would make a bad answer look like a missing credential.
    expect(report.credentials.console).toBe("resolved");
    expect(
      fetch.mock.calls.some((call) =>
        new URL(call[0] instanceof Request ? call[0].url : String(call[0])).searchParams
          .get("api")
          ?.includes("listMyWorkSpaces"),
      ),
    ).toBe(true);
  });

  test.each([
    ["duplicate ids", { list: [{ workspaceId: "same" }, { workspaceId: "same" }], total: 2 }],
    ["missing id", { list: [{}], total: 1 }],
    ["blank id", { list: [{ workspaceId: "   " }], total: 1 }],
    ["total below rows", { list: [{ workspaceId: "one" }, { workspaceId: "two" }], total: 1 }],
    ["invalid total", { list: [{ workspaceId: "one" }], total: -1 }],
  ])("malformed workspace pages cannot prove a Console session: %s", async (_label, page) => {
    const fetch = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
      const api = new URL(input instanceof Request ? input.url : String(input)).searchParams.get(
        "api",
      );
      if (api?.includes("listMyWorkSpaces")) return consolePage(page);
      throw new Error(`unexpected request: ${api}`);
    });
    const run = await runDoctorAuthWithConfig({
      access_token: "doctor-e2e-malformed-page-token",
      console_region: "cn-beijing",
      console_site: "domestic",
    });
    expect(run.exitCode, run.stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(run.stdout);
    expect(report.findings.find((check) => check.id === "auth.console")).toMatchObject({
      status: "unknown",
      reasonCode: "inconclusive",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("读回工作空间列表时控制台探针通过，并记录行数", async () => {
    // The counterpart of the listless case: a well-formed page — even an empty one,
    // which is a legitimate answer for a fresh account — proves the session.
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
      const api = new URL(input instanceof Request ? input.url : String(input)).searchParams.get(
        "api",
      );
      if (api?.includes("listMyWorkSpaces"))
        return consolePage({ list: [{ workspaceId: "ws-doctor-e2e" }], total: 1 });
      throw new Error(`unexpected request: ${api}`);
    });
    const run = await runDoctorAuthWithConfig({
      access_token: "doctor-e2e-valid-token",
      console_region: "cn-beijing",
      console_site: "domestic",
    });
    expect(run.exitCode, run.stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(run.stdout);
    const consoleRow = report.findings.find((check) => check.id === "auth.console")!;
    expect(consoleRow.status, JSON.stringify(consoleRow)).toBe("pass");
    expect(consoleRow.headline).toMatch(/console session valid/);
    expectVerdictReasonConsistency(report);
    // The page it read back is part of the evidence, so a reader can tell a real
    // list from an empty-but-valid one.
    expect(consoleRow.structured).toMatchObject({ workspace_rows: 1, source: "static" });
    // The envelope agrees: a probed, usable session is a held session either way.
    expect(report.credentials.console).toBe("resolved");
  });

  test("仅有 OpenAPI 凭证时信封不得声称持有控制台会话", async () => {
    // The contradiction this locks out: `auth.console` honestly says not_run because
    // doctor never exchanges a session, while the envelope still read OpenAPI presence
    // as a resolved Console credential.
    const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("unexpected query"));
    const run = await runDoctorAuthWithConfig({
      api_key: "sk-doctor-e2e-presence-key",
      access_key_id: "LTAI-doctor-e2e",
      access_key_secret: "doctor-e2e-secret",
    });
    expect(run.exitCode, run.stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(run.stdout);
    const consoleRow = report.findings.find((check) => check.id === "auth.console")!;
    expect(consoleRow.status).toBe("unknown");
    expect(consoleRow.reasonCode).toBe("not_run");
    expect(consoleRow.headline).toContain("OpenAPI credentials configured");
    expect(JSON.stringify(consoleRow.headlineI18n)).not.toMatch(/AK\/SK/);
    expect(report.credentials.apiKey).toBe("resolved");
    expect(report.credentials.console).toBe("missing");
    // An offline presence answer must not have cost a request.
    expect(fetch).not.toHaveBeenCalled();
  });

  test("--type 大小写不敏感", async () => {
    const upper = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "auth", "--type", "API-KEY", "--output", "json"],
      NO_CREDENTIAL_ENV,
    );
    // A case variant of a valid value must not crash, and must not silently
    // select nothing.
    expect(upper.exitCode, upper.stderr).toBe(0);
    expect(parseStdoutJson<DoctorJson>(upper.stdout).findings.map((check) => check.id)).toEqual([
      "auth.api_key",
    ]);
  });

  test("--type 显式空值报用法错误，不回退为全部类型", async () => {
    const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("unexpected query"));
    const empty = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "auth", "--type", "", "--output", "json"],
      NO_CREDENTIAL_ENV,
    );
    // An empty value is a mistyped selection, not a wildcard. Treating it as "unset"
    // made the command probe every credential domain the user had just narrowed away.
    expect(empty.exitCode).toBe(2);
    expect(JSON.parse(empty.stderr).error.message).toContain("--type must be one of");
    expect(fetch).not.toHaveBeenCalled();

    const unset = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "auth", "--output", "json"],
      NO_CREDENTIAL_ENV,
    );
    expect(unset.exitCode, unset.stderr).toBe(0);
    expect(parseStdoutJson<DoctorJson>(unset.stdout).findings.length).toBeGreaterThan(1);
  });

  test("doctor 子命令 help 均可渲染", async () => {
    for (const sub of ["account", "agent", "auth"]) {
      const result = await runCommandHelp(DOCTOR_ROUTES, ["doctor", sub, "--help"]);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr.toLowerCase()).toContain("doctor");
    }
  });
});
