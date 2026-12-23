import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { consoleCredentialKey, oauthConfigurationFingerprint } from "bailian-cli-core";
import { parseStdoutJson, runCommandHelp, runCommandInProcess } from "./helpers.ts";
import { DOCTOR_ROUTES } from "./topic-routes.ts";

interface DoctorJson {
  schemaVersion: number;
  command: string;
  mode: string;
  completion: string;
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
    suggestion?: string;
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
  DASHSCOPE_API_KEY: "sk-doctor-e2e-unreachable-key",
  ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
  https_proxy: "http://127.0.0.1:9",
  http_proxy: "http://127.0.0.1:9",
  NO_PROXY: "",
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
 * fail closed on it; the black-hole proxy in each case keeps the network away.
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

/**
 * Online doctor entries must be proven without a credential here: leaving the
 * key in place would turn the case into a live API call.
 */
const NO_CREDENTIAL_ENV = {
  DASHSCOPE_API_KEY: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
};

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

  test("离线红线：黑洞代理下仍零网络完成本机体检", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "--output", "json"],
      {
        https_proxy: "http://127.0.0.1:9",
        http_proxy: "http://127.0.0.1:9",
        ALL_PROXY: "http://127.0.0.1:9",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(stdout);
    expect(report.findings.map((check) => check.id)).toEqual(OFFLINE_IDS);
    // 服务端核验在离线模式必须是未运行，而不是被伪造或触发网络错误
    const identity = report.findings.find((check) => check.id === "identity");
    expect(identity?.status).not.toBe("fail");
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
    for (const id of OFFLINE_IDS) expect(result.stdout).toContain(id);
    expect(result.stdout).toMatch(/通过|ok/);
    expect(result.stdout).toContain("agent.mcp");
    expect(result.stdout).toMatch(/mcp_connectivity|mcp tools/);
    expect(result.stdout).toMatch(/server_side_verify/);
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
        {
          ...NO_CREDENTIAL_ENV,
          HOME: configDir,
          USERPROFILE: configDir,
          BAILIAN_CONFIG_DIR: configDir,
        },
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
    // least attempt the query — here they hit a black-hole proxy, so they come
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
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "account", "--output", "json"],
        {
          HOME: configDir,
          USERPROFILE: configDir,
          BAILIAN_CONFIG_DIR: configDir,
          DASHSCOPE_API_KEY: undefined,
          ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
          ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
          https_proxy: "http://127.0.0.1:9",
          http_proxy: "http://127.0.0.1:9",
          NO_PROXY: "",
        },
      );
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
      // A transport black hole is not an account fault.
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
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "auth", "--type", "api-key", "--output", "json"],
      UNREACHABLE_ENV,
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<DoctorJson>(stdout);
    const apiKey = report.findings.find((check) => check.id === "auth.api_key")!;
    expect(apiKey.status).toBe("unknown");
    expect(["inconclusive", "timeout"]).toContain(apiKey.reasonCode ?? "");
    expect(report.summary.counts.fail).toBe(0);
    expect(JSON.stringify(report)).not.toMatch(/rejected by|明确拒绝/);
    // The suggestion must not re-attribute the failure to the credential.
    const asText = JSON.stringify(apiKey);
    expect(asText).toMatch(/proxy|网络|可达/);
    expect(asText).not.toMatch(/auth login --api-key/);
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

  test("OAuth 托管且无缓存会话时标未能核验，绝不报 pass", async () => {
    // A profile that claims console is OAuth-managed, with a session reference
    // that cannot resolve. The probe must fail closed: an unverifiable session
    // is `unknown`/`not_run`, never a green row.
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-oauth-"));
    writeFileSync(join(configDir, "config.json"), oauthProfileConfig(), "utf8");
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "auth", "--type", "console", "--output", "json"],
        {
          HOME: configDir,
          USERPROFILE: configDir,
          BAILIAN_CONFIG_DIR: configDir,
          DASHSCOPE_API_KEY: undefined,
          ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
          ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
          // Nothing may reach a real gateway from this case.
          https_proxy: "http://127.0.0.1:9",
          http_proxy: "http://127.0.0.1:9",
          NO_PROXY: "",
        },
      );
      // Exit 0 is part of the contract: an unverifiable session is not a found
      // fault, and a diagnostic that exits 1 here teaches people to ignore it.
      expect(exitCode, stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(stdout);
      const consoleRow = report.findings.find((check) => check.id === "auth.console")!;
      expect(consoleRow.status).toBe("unknown");
      expect(consoleRow.reasonCode).toBe("not_run");
      expect(consoleRow.status).not.toBe("pass");
      expect(report.summary.counts.fail).toBe(0);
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
    // Cached console token must be probed (read-only). Black-hole proxy proves
    // a network attempt happened: status stays non-pass, but reason must not be
    // not_applicable / not_run cache-miss skip.
    const configDir = mkdtempSync(join(tmpdir(), "bl-doctor-oauth-cache-"));
    writeFileSync(join(configDir, "config.json"), oauthProfileConfig(), "utf8");
    writeOauthConsoleCache(configDir, "doctor-oauth-cached-console-token");
    try {
      const { stdout, stderr, exitCode } = await runCommandInProcess(
        DOCTOR_ROUTES,
        ["doctor", "auth", "--type", "console", "--output", "json"],
        {
          HOME: configDir,
          USERPROFILE: configDir,
          BAILIAN_CONFIG_DIR: configDir,
          DASHSCOPE_API_KEY: undefined,
          ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
          ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
          https_proxy: "http://127.0.0.1:9",
          http_proxy: "http://127.0.0.1:9",
          NO_PROXY: "",
        },
      );
      expect(exitCode, stderr).toBe(0);
      const report = parseStdoutJson<DoctorJson>(stdout);
      const consoleRow = report.findings.find((check) => check.id === "auth.console")!;
      expect(consoleRow.status).not.toBe("pass");
      expect(consoleRow.reasonCode).not.toBe("not_applicable");
      // A real probe was attempted against the cached token.
      expect(consoleRow.reasonCode).not.toBe("not_run");
      const asText = JSON.stringify(report);
      expect(asText).toMatch(/oauth-cache/);
      expect(asText).not.toMatch(/cache miss/);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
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

  test("doctor 子命令 help 均可渲染", async () => {
    for (const sub of ["account", "agent", "auth"]) {
      const result = await runCommandHelp(DOCTOR_ROUTES, ["doctor", sub, "--help"]);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr.toLowerCase()).toContain("doctor");
    }
  });
});
