import { buildToolSources } from "../src/commands/doctor/shared.ts";
import { describe, expect, test } from "vite-plus/test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  BailianError,
  buildDoctorReport,
  resolveCredentialState,
  DoctorStatus,
  ExitCode,
  type DoctorCheckResult,
  type Identity,
  type LocalizedText,
  type ResolutionSources,
  type Settings,
} from "bailian-cli-core";
import { withIsolatedHomeSync } from "e2e/isolation";
import {
  buildDoctorLocalContext,
  credentialReplayFields,
  doctorCredentialState,
  inspectConfigFileState,
} from "../src/commands/doctor/local-context.ts";
import type { DoctorLocalContext } from "../src/commands/doctor/local-context.ts";
import { checkAgent, checkConfig, checkIdentity } from "../src/commands/doctor/checks.ts";
import { errorText } from "../src/commands/doctor/probe.ts";
import { sanitizeTerminalText } from "../src/commands/doctor/render.ts";
import {
  aggregateStatus,
  agentRepairRisk,
  agentRepairSummary,
  agentRepairSummaryRisk,
  agentRepairText,
  attentionHosts,
  hostState,
  hostSubcheck,
  worstState,
  type HostScan,
} from "../src/commands/doctor/hosts.ts";
import {
  describePersonalSubscription,
  deliverySuggestion,
} from "../src/commands/doctor/account-display.ts";
import { readTokenPlanSubscription } from "../src/commands/doctor/token-plan-read.ts";

const en = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);

const IDENTITY = {
  binName: "bl",
  version: "2.27.0",
  clientName: "bailian-cli",
  npmPackage: "bailian-cli",
} as unknown as Identity;

const SETTINGS = { configName: "default" } as Settings;

/** Only `file` and `configPath` matter to the pure resolvers these checks use. */
function sourcesOf(file: Record<string, unknown>, configPath: string): ResolutionSources {
  return {
    flags: {},
    env: {},
    file,
    configName: "default",
    configPath,
  } as unknown as ResolutionSources;
}

const MODEL_PATH = "/tmp/bailian-doctor-hygiene/config.json";
const PRE_PATH = "/tmp/bailian-doctor-hygiene/config-pre.json";

function hostScan(
  overrides: Omit<Partial<HostScan>, "target"> & { target?: Partial<HostScan["target"]> },
): HostScan {
  const target = {
    id: "h",
    displayName: "H",
    skillsDir: "/tmp/h/skills",
    detectDirs: [],
    ...overrides.target,
  };
  return {
    entries: [],
    dirState: "populated",
    ...overrides,
    target,
  } as HostScan;
}

describe("pre-release credential isolation", () => {
  test("doctor tools inherit the selected pre-release account and the effective model pair", () => {
    const selected = {
      ...sourcesOf({ access_token: "pre-session" }, PRE_PATH),
      configName: "selected",
      preControlPlane: {},
    };
    const tools = buildToolSources({
      sources: selected,
      settings: { configName: "selected", preControlPlane: {} },
      client: {
        exportApiCredential: () => ({ token: "sk-temp", baseUrl: "https://model.example" }),
      },
    } as never);
    expect(tools.file).toBe(selected.file);
    expect(tools.configPath).toBe(PRE_PATH);
    expect(tools.preControlPlane).toEqual({});
    expect(tools.flags).toMatchObject({ apiKey: "sk-temp", baseUrl: "https://model.example" });
    expect(selected.flags.apiKey).toBeUndefined();
  });
  test("a failed model fallback cannot reintroduce the excluded profile key into Doctor tools", () => {
    const selected = {
      ...sourcesOf(
        {
          access_token: "pre-session",
          api_key: "sk-sp-fixture",
          api_key_capabilities: ["text.chat"],
        },
        PRE_PATH,
      ),
      configName: "plan",
      preControlPlane: {},
    };
    const tools = buildToolSources({
      sources: selected,
      modelSources: { ...selected, configName: undefined, file: {} },
      settings: { configName: "plan", preControlPlane: {} },
      client: { exportApiCredential: () => undefined },
    } as never);
    expect(resolveCredentialState(tools)).toMatchObject({ console: "resolved", apiKey: "missing" });
    expect(tools.configName).toBe("plan");
    expect(selected.file.api_key).toBe("sk-sp-fixture");
  });
  test("an unpaired temporary key and an overridden gateway both require reentry", () => {
    for (const flags of [{ apiKey: "sk-fixture" }, { baseUrl: "https://example.invalid" }]) {
      const sources = { ...sourcesOf({ api_key: "sk-saved" }, MODEL_PATH), flags };
      const context = buildDoctorLocalContext(IDENTITY, SETTINGS, { sources });
      expect(credentialReplayFields(context).requires_reentry).toBe(true);
    }
  });
  test("model fallback never replaces the selected Console session", () => {
    const model = sourcesOf({ api_key: "sk-model", access_token: "default-token" }, PRE_PATH);
    const control = sourcesOf(
      {
        aliyun_oauth: {
          session_ref: "pre-ref",
          console_enabled: true,
          console_region: "cn-beijing",
        },
      },
      PRE_PATH,
    );
    const context = buildDoctorLocalContext(IDENTITY, SETTINGS, {
      sources: control,
      modelSources: model,
    });
    expect(context.auth.console).toBeUndefined();
    expect(context.auth.openapi).toBeUndefined();
    expect(context.auth.aliyunOAuth?.session_ref).toBe("pre-ref");
    // The model key stays: it belongs to the model domain, not the control plane.
    expect(context.auth.apiKey?.token).toBe("sk-model");
  });

  test("one profile still shares its own console credential", () => {
    const model = sourcesOf({ access_token: "prod-token" }, MODEL_PATH);
    const context = buildDoctorLocalContext(IDENTITY, SETTINGS, { sources: model });
    expect(context.auth.console?.token).toBe("prod-token");
    expect(doctorCredentialState(context).console).toBe("resolved");
  });

  test("the envelope only claims a console session that was actually held", () => {
    const model = sourcesOf({ access_token: "prod-token" }, MODEL_PATH);
    const context = buildDoctorLocalContext(IDENTITY, SETTINGS, { sources: model });
    // The online rows report not_run when a peek finds nothing; the envelope agrees.
    expect(doctorCredentialState(context, { consoleSession: false }).console).toBe("missing");
    expect(doctorCredentialState(context, { consoleSession: true }).console).toBe("resolved");
  });

  test("OAuth enablement alone does not claim a cached Console session", () => {
    const oauth = sourcesOf(
      {
        aliyun_oauth: {
          session_ref: "cached-ref",
          console_enabled: true,
          openapi_enabled: true,
          console_region: "cn-beijing",
        },
      },
      MODEL_PATH,
    );
    const context = buildDoctorLocalContext(IDENTITY, SETTINGS, { sources: oauth });
    expect(context.auth.aliyunOAuth?.session_ref).toBe("cached-ref");
    expect(doctorCredentialState(context).console).toBe("missing");
  });

  test("a run that is entirely pre-release keeps sharing its one control plane", () => {
    const pre = sourcesOf({ access_token: "pre-token" }, PRE_PATH);
    (pre as { preControlPlane?: unknown }).preControlPlane = {
      consoleGateway: "https://pre-bailian.console.aliyun.com",
    };
    const context = buildDoctorLocalContext(IDENTITY, SETTINGS, { sources: pre });
    expect(context.auth.console?.token).toBe("pre-token");
    expect(doctorCredentialState(context).console).toBe("resolved");
  });
});

describe("config readability", () => {
  test.each([
    ["null", null],
    ["array", []],
    ["string", "config"],
    ["number", 1],
    ["boolean", true],
  ])("a %s config root is corrupted rather than valid", (_label, root) => {
    withIsolatedHomeSync((_home, configDir) => {
      const configPath = join(configDir, "config.json");
      writeFileSync(configPath, JSON.stringify(root));
      expect(inspectConfigFileState(configPath)).toBe("corrupted");
    });
  });

  test("an object config root remains valid", () => {
    withIsolatedHomeSync((_home, configDir) => {
      const configPath = join(configDir, "config.json");
      writeFileSync(configPath, JSON.stringify({ language: "en-US" }));
      expect(inspectConfigFileState(configPath)).toBe("ok");
    });
  });

  test("an unreadable config path degrades the config check without throwing", () => {
    const state = inspectConfigFileState(tmpdir());
    expect(state).toBe("unreadable");
    const context = {
      installMethod: "npm",
      profileName: "default",
      configFileState: state,
      configPath: tmpdir(),
      provenance: {},
      connectionMismatch: false,
    } as unknown as DoctorLocalContext;
    const check = checkConfig(IDENTITY, context, en);
    expect(check.status).toBe(DoctorStatus.Warn);
    expect(check.headline).toMatch(/unreadable|不可读/i);
  });

  test("every advice branch states its repair risk", () => {
    // An unlabelled suggestion reaches JSON as no risk at all, so an agent reading
    // the report cannot tell a read-only tip from an instruction to change files.
    const riskOf = (check: DoctorCheckResult) =>
      buildDoctorReport({
        command: "doctor",
        mode: "offline",
        checks: [check],
        generatedAt: "2026-12-24T10:00:00.000Z",
      }).findings[0]?.nextSteps[0]?.risk;
    const contextOf = (overrides: Record<string, unknown>) =>
      ({
        installMethod: "npm",
        profileName: "default",
        configFileState: "ok",
        configPath: join(tmpdir(), "bailian-hygiene-config.json"),
        provenance: {},
        connectionMismatch: false,
        auth: {},
        ...overrides,
      }) as unknown as DoctorLocalContext;

    expect(riskOf(checkConfig(IDENTITY, contextOf({ configFileState: "unreadable" }), en))).toBe(
      "read",
    );
    expect(riskOf(checkConfig(IDENTITY, contextOf({ configFileState: "corrupted" }), en))).toBe(
      "write-user-exec",
    );
    expect(
      riskOf(checkConfig(IDENTITY, contextOf({ configFileState: "environment_mismatch" }), en)),
    ).toBe("write-user-exec");
    expect(
      riskOf(
        checkConfig(
          IDENTITY,
          contextOf({
            connectionMismatch: true,
            provenance: { apiKeySource: "env", baseUrlSource: "config" },
          }),
          en,
        ),
      ),
    ).toBe("read");
    // Nothing configured: the advice is to sign in, which writes credentials.
    expect(riskOf(checkIdentity(IDENTITY, contextOf({ auth: {} }), en))).toBe("write-user-exec");
  });

  test("the sign-in advice names a login mode and pins the measured Profile", () => {
    const named = checkIdentity(
      IDENTITY,
      { profileName: "team", auth: {} } as unknown as DoctorLocalContext,
      en,
    );
    const pinnedDefault = checkIdentity(
      IDENTITY,
      {
        profileName: "team",
        recoveryConfigName: "default",
        consoleSite: "international",
        auth: {},
      } as unknown as DoctorLocalContext,
      en,
    );
    // Bare `auth login` rejects itself — a mode is mandatory — and an unpinned one signs
    // into whichever Profile happens to be active instead of the one this report covers.
    expect(named.suggestion).toBe(
      "Configure credentials with bl auth login --oauth --config team to enable platform-side checks.",
    );
    // OAuth is a Console-domain mode, so the site that was probed travels with it.
    expect(pinnedDefault.suggestion).toBe(
      "Configure credentials with bl auth login --oauth --console-site international --config default to enable platform-side checks.",
    );
  });
});

describe("terminal sanitisation", () => {
  // Built by code point so this file carries no literal control characters.
  const ESC = String.fromCharCode(27);
  const BEL = String.fromCharCode(7);
  const CR = String.fromCharCode(13);
  const LF = String.fromCharCode(10);
  const TAB = String.fromCharCode(9);
  const TICK = String.fromCharCode(0x2713);

  test("only the bytes that drive the terminal are neutralised", () => {
    const forged = `rejected${ESC}[31m${CR}${TICK} pass${BEL}`;
    const clean = sanitizeTerminalText(forged);
    // An escape byte is the injection vector: without it "[31m" is inert text.
    expect(clean).not.toContain(ESC);
    expect(clean).not.toContain(BEL);
    expect(clean).not.toContain(CR);
    // A printable tick is part of what the server said, so it survives: rewriting it
    // would break the rule that server text passes through verbatim.
    expect(clean).toContain(TICK);
    // Sanitising is not deleting; the readable payload stays readable.
    expect(clean).toContain("rejected");
    expect(clean).toContain("pass");
  });

  test("line separators and tabs become visible before layout", () => {
    expect(sanitizeTerminalText(`en${LF}zh`)).toBe("en\\nzh");
    expect(sanitizeTerminalText(`tab${TAB}here`)).toBe("tab\\there");
    expect(sanitizeTerminalText(`first${CR}${LF}second`)).toBe("first\\nsecond");
    expect(sanitizeTerminalText(`lone${CR}cr`)).toBe("lone\\ncr");
    expect(sanitizeTerminalText(`line${String.fromCharCode(0x2028)}sep`)).toBe("line\\nsep");
    expect(sanitizeTerminalText(`para${String.fromCharCode(0x2029)}sep`)).toBe("para\\nsep");
  });
});

describe("probe error evidence", () => {
  test("keeps the request id that server-side triage needs", () => {
    const error = new BailianError("rate limited", ExitCode.GENERAL, undefined, {
      api: { httpStatus: 429, apiCode: "Throttling", requestId: "req-42" },
    });
    expect(errorText(error)).toContain("req-42");
    expect(errorText(error)).toContain("Throttling");
  });

  test("does not repeat a context the gateway already embedded", () => {
    const message = "denied (HTTP 200; code=Denied; request_id=req-9)";
    const error = new BailianError(message, ExitCode.GENERAL, undefined, {
      api: { httpStatus: 200, apiCode: "Denied", requestId: "req-9" },
    });
    expect(errorText(error).match(/req-9/g)).toHaveLength(1);
  });

  test("masks every credential handed to it, not only a session token", () => {
    const apiKey = "sk-model-abcdefghijklmnopqrstuvwxyz";
    const accessKeyId = "LTAI-fixture-access-key-id";
    const accessKeySecret = "fixture-access-key-secret-value";
    const text = errorText(
      new Error(`rejected ${apiKey} signed by ${accessKeyId} using ${accessKeySecret}`),
      [apiKey, accessKeyId, accessKeySecret],
    );
    expect(text).not.toContain(apiKey);
    expect(text).not.toContain(accessKeyId);
    expect(text).not.toContain(accessKeySecret);
  });
});

describe("delivery advice", () => {
  test("an unknown authorization never tells the user to authorize", () => {
    const service = { openStatus: true, instanceStatus: "Ready" } as never;
    const unknown = deliverySuggestion(null, service, true, "bl monitor delivery status", en);
    expect(unknown).toMatch(/Confirm/i);
    expect(unknown).not.toMatch(/Authorize the service-linked role/i);
    const refused = deliverySuggestion(false, service, true, "bl monitor delivery status", en);
    expect(refused).toMatch(/Authorize the service-linked role/i);
  });
});

describe("subscription expiry evidence", () => {
  test("a zero day floor does not override a precise future end time", () => {
    const nowMs = 1_700_000_000_000;
    // remainingDays is a whole-day floor; without an exact end time it cannot prove expiry.
    const valid = describePersonalSubscription(
      readTokenPlanSubscription({ status: "VALID", remainingDays: 0, endTime: nowMs + 3_600_000 }),
      en,
      nowMs,
    );
    expect(valid.status).toBe(DoctorStatus.Pass);
    const noEndTime = describePersonalSubscription(
      readTokenPlanSubscription({ status: "VALID", remainingDays: 0 }),
      en,
      nowMs,
    );
    expect(noEndTime.status).toBe(DoctorStatus.Pass);
    expect(noEndTime.headline).not.toMatch(/expired/i);
  });

  test("negative remaining days contradict VALID and never pass", () => {
    const finding = describePersonalSubscription(
      readTokenPlanSubscription({ status: "VALID", remainingDays: -1 }),
      en,
      1_700_000_000_000,
    );
    expect(finding.status).toBe(DoctorStatus.Unknown);
    expect(finding.reason).toBe("inconclusive");
    expect(finding.headline).toMatch(/contradictory/i);
  });
});

describe("host sweep scope", () => {
  test("agent repair advice keeps both translations through report conversion", () => {
    withIsolatedHomeSync((home) => {
      const skillDir = join(home, ".codex", "skills", "bailian-cli");
      mkdirSync(skillDir, { recursive: true });
      for (const language of ["en-US", "zh-CN"] as const) {
        const check = checkAgent(IDENTITY, (text) =>
          typeof text === "string" ? text : text[language],
        );
        expect(check.suggestionI18n).toMatchObject({
          "en-US": expect.stringContaining("incomplete skill installations"),
          "zh-CN": expect.stringContaining("不完整的技能安装"),
        });
        const report = buildDoctorReport({
          command: "doctor",
          mode: "offline",
          checks: [check],
          generatedAt: "2026-12-24T10:00:00.000Z",
        });
        expect(report.findings[0]?.nextSteps).toEqual([
          {
            action: {
              "en-US": expect.stringContaining("bl skill init"),
              "zh-CN": expect.stringContaining("bl skill init"),
            },
            risk: "write-user-exec",
          },
        ]);
      }
    });
  });

  test("an existing directory holding no managed skill is out of scope", () => {
    // The installer links only into hosts the user chose, so a directory that merely
    // exists says nothing about a fault. "Nothing is installed anywhere" is still a
    // finding, and that rule belongs to aggregateStatus alone.
    const untouched = hostScan({ dirState: "populated" });
    expect(hostState(untouched)).toBe(DoctorStatus.Unknown);
    // Asked about by name, "no skill here" is precisely the answer the user wanted.
    expect(worstState(untouched)).toBe(DoctorStatus.Warn);
    const linked = hostScan({ entries: [{ name: "bailian-cli", state: "installed" }] });
    expect(aggregateStatus([linked, untouched])).toBe(DoctorStatus.Pass);
    expect(aggregateStatus([untouched])).toBe(DoctorStatus.Warn);
  });

  test("an unreadable directory is still a warning", () => {
    expect(hostState(hostScan({ dirState: "unreadable" }))).toBe(DoctorStatus.Warn);
    expect(aggregateStatus([hostScan({ dirState: "unreadable" })])).toBe(DoctorStatus.Warn);
  });

  test("repair risk follows the action in the advice", () => {
    const unreadable = hostScan({ target: { id: "blocked" }, dirState: "unreadable" });
    const untouched = hostScan({ target: { id: "untouched" }, dirState: "populated" });
    const incomplete = hostScan({
      target: { id: "incomplete" },
      entries: [{ name: "bailian-cli", state: "missing_manifest" }],
    });
    const broken = hostScan({
      target: { id: "broken" },
      entries: [{ name: "bailian-cli", state: "broken_link" }],
    });

    expect(agentRepairRisk(unreadable)).toBe("read");
    expect(agentRepairRisk(untouched)).toBe("write-user-exec");
    expect(agentRepairRisk(incomplete)).toBe("write-user-exec");
    expect(agentRepairRisk(broken)).toBe("write-user-exec");
    expect(agentRepairSummaryRisk([unreadable, untouched])).toBe("read");
    expect(agentRepairSummaryRisk([unreadable, incomplete])).toBe("write-user-exec");
    expect(agentRepairSummaryRisk([unreadable, broken])).toBe("write-user-exec");
    expect(agentRepairSummaryRisk([untouched])).toBe("write-user-exec");
  });

  test("per-host subchecks follow the sweep rule, not the strict one", () => {
    // A subcheck is a row inside a sweep, so a directory that merely exists and
    // holds no bailian skill is out of scope. It used to read the host through
    // `worstState`, which treats that shape as a warning: on a machine with dozens
    // of agent dirs the JSON showed a wall of warnings while the top-level row
    // simultaneously said the sweep was fine — the same machine, two answers.
    const untouched = hostScan({ dirState: "populated" });
    const sub = hostSubcheck(untouched, en);
    expect(sub.status).toBe(DoctorStatus.Unknown);
    // `not_applicable` is what keeps it out of `unverified`: an untouched host is a
    // deliberate scope decision, not an open question.
    expect(sub.reason).toBe("not_applicable");
    // A host with links keeps its real verdict, so nothing is being blanket-suppressed.
    const linked = hostScan({ entries: [{ name: "bailian-cli", state: "installed" }] });
    expect(hostSubcheck(linked, en).status).toBe(DoctorStatus.Pass);
    expect(hostSubcheck(linked, en).reason).toBeNull();
    const incomplete = hostScan({ entries: [{ name: "bailian-cli", state: "missing_manifest" }] });
    expect(hostSubcheck(incomplete, en).status).toBe(DoctorStatus.Warn);
    const broken = hostScan({ entries: [{ name: "bailian-cli", state: "broken_link" }] });
    expect(hostSubcheck(broken, en).status).toBe(DoctorStatus.Fail);
  });

  test("an unreadable empty directory is never reported as out of scope", () => {
    // The unreadable branch must stay ahead of the empty-list branch: a blocked
    // directory yields no entries at all, and calling that "nothing installed here,
    // not applicable" would demote a real warning and hide it from `unverified`.
    const blocked = hostScan({ dirState: "unreadable" });
    expect(blocked.entries).toHaveLength(0);
    const sub = hostSubcheck(blocked, en);
    expect(sub.status).toBe(DoctorStatus.Warn);
    expect(sub.reason).toBeNull();
    expect(sub.detail).toContain("unreadable");
  });

  test("attention list and aggregate status agree on the same sweep", () => {
    // The count people read is now derived from the same rule as the verdict, so a
    // report cannot print "3 hosts need attention" above a green row.
    const untouched = hostScan({ target: { id: "untouched" }, dirState: "populated" });
    const linked = hostScan({
      target: { id: "linked" },
      entries: [{ name: "bailian-cli", state: "installed" }],
    });
    const broken = hostScan({
      target: { id: "broken" },
      entries: [{ name: "bailian-cli", state: "broken_link" }],
    });
    const scans = [untouched, linked, broken];
    expect(aggregateStatus(scans)).toBe(DoctorStatus.Fail);
    expect(attentionHosts(scans).map((scan) => scan.target.id)).toEqual(["broken"]);
    // Worst first, so the sample names the failing host rather than an alphabetical one.
    const warned = hostScan({ target: { id: "aaa-blocked" }, dirState: "unreadable" });
    expect(attentionHosts([broken, warned]).map((scan) => scan.target.id)).toEqual([
      "broken",
      "aaa-blocked",
    ]);
    // A sweep with nothing installed anywhere is still a finding even though no
    // single host is at fault, and the attention list correctly stays empty.
    expect(aggregateStatus([untouched])).toBe(DoctorStatus.Warn);
    expect(attentionHosts([untouched])).toEqual([]);
  });

  test("healthy foreign-managed links are not named as repairs", () => {
    const foreign = hostScan({
      target: { id: "foreign" },
      entries: [{ name: "bailian-cli", state: "foreign_link" }],
    });
    const broken = hostScan({
      target: { id: "broken" },
      entries: [{ name: "bailian-cli", state: "broken_link" }],
    });
    const incomplete = hostScan({
      target: { id: "incomplete" },
      entries: [{ name: "bailian-cli", state: "missing_manifest" }],
    });
    const summary = agentRepairSummary([foreign, broken, incomplete], "bl skill init");
    expect(summary["en-US"]).toContain("broken");
    expect(summary["en-US"]).toContain("incomplete");
    expect(summary["en-US"]).not.toContain("foreign");
    expect(agentRepairText(foreign, "bl skill init")["en-US"]).not.toContain("incomplete");
  });
});
