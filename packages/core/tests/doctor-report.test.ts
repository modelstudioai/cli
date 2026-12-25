import { describe, expect, test } from "vite-plus/test";
import {
  DoctorReason,
  DoctorStatus,
  buildDoctorReport,
  computeDoctorCompletion,
  doctorChecks,
  doctorReportExitCode,
  localizedHeadline,
  localizedSuggestion,
  summarizeDoctorChecks,
  type DoctorCheckResult,
} from "../src/index.ts";

function check(
  id: string,
  status: DoctorCheckResult["status"],
  reason: DoctorCheckResult["reason"] = null,
): DoctorCheckResult {
  return { id, scope: id, status, reason };
}

describe("doctor report contract", () => {
  test("completion counts top-level verdicts only", () => {
    expect(
      computeDoctorCompletion([check("a", DoctorStatus.Pass), check("b", DoctorStatus.Fail)]),
    ).toBe("complete");
    expect(
      computeDoctorCompletion([
        check("a", DoctorStatus.Pass),
        check("b", DoctorStatus.Unknown, DoctorReason.NotRun),
      ]),
    ).toBe("partial");
    expect(computeDoctorCompletion([check("a", DoctorStatus.Unknown, DoctorReason.NoData)])).toBe(
      "none",
    );
    expect(computeDoctorCompletion([])).toBe("none");
  });

  test("not_applicable is out of scope and does not drag completion down", () => {
    const checks = [
      check("a", DoctorStatus.Pass),
      check("b", DoctorStatus.Unknown, DoctorReason.NotApplicable),
    ];
    expect(computeDoctorCompletion(checks)).toBe("complete");
    expect(summarizeDoctorChecks(checks)).toEqual({
      pass: 1,
      warn: 0,
      fail: 0,
      unknown: 1,
      unverified: 0,
    });
  });

  test("in-scope-but-skipped counts as a gap", () => {
    const checks = [
      check("a", DoctorStatus.Pass),
      check("b", DoctorStatus.Unknown, DoctorReason.NotRun),
    ];
    expect(computeDoctorCompletion(checks)).toBe("partial");
  });

  test("unverified counts open questions across subchecks, out-of-scope never counts", () => {
    const summary = summarizeDoctorChecks([
      {
        id: "identity",
        scope: "s",
        status: DoctorStatus.Pass,
        reason: null,
        subchecks: [
          { name: "server_side_verify", status: DoctorStatus.Unknown, reason: DoctorReason.NotRun },
          {
            name: "binary_arch_match",
            status: DoctorStatus.Unknown,
            reason: DoctorReason.NotApplicable,
          },
        ],
      },
      {
        id: "auth.console",
        scope: "s",
        status: DoctorStatus.Unknown,
        reason: DoctorReason.Timeout,
      },
    ]);
    // One skipped subcheck plus one inconclusive top-level row; the
    // not_applicable one is a deliberate scope decision, not an open question.
    expect(summary.unverified).toBe(2);
    expect(summary.pass).toBe(1);
    // Health and completion stay independent of that count.
    expect(summary.fail).toBe(0);
  });

  test("exit code is health, not completion", () => {
    const failing = buildDoctorReport({
      command: "doctor",
      mode: "offline",
      checks: [check("a", DoctorStatus.Warn), check("b", DoctorStatus.Fail)],
    });
    expect(doctorReportExitCode(failing)).toBe(1);

    const inconclusive = buildDoctorReport({
      command: "doctor",
      mode: "offline",
      checks: [check("a", DoctorStatus.Unknown, DoctorReason.NoPermission)],
    });
    expect(doctorReportExitCode(inconclusive)).toBe(0);
    expect(inconclusive.completion).toBe("none");
  });

  test("report keeps stable ids and omits an absent target", () => {
    const report = buildDoctorReport({
      command: "doctor account",
      mode: "online",
      checks: [check("account.team_plan", DoctorStatus.Pass)],
    });
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("doctor.account");
    expect(report.mode).toBe("online");
    expect(report.target).toBeUndefined();
    expect(report.findings.map((item) => item.id)).toEqual(["account.team_plan"]);
    expect(report.summary.counts.pass).toBe(1);
    expect(Date.parse(report.generatedAt)).not.toBeNaN();
  });

  test("conclusions and next steps retain independent locale sources", () => {
    const localize = (text: string | { "en-US": string; "zh-CN": string }) =>
      typeof text === "string" ? text : text["zh-CN"];
    const row: DoctorCheckResult = {
      id: "identity",
      scope: "scope",
      status: DoctorStatus.Warn,
      reason: null,
      ...localizedHeadline(localize, { "en-US": "English headline", "zh-CN": "中文结论" }),
      ...localizedSuggestion(localize, { "en-US": "English action", "zh-CN": "中文建议" }),
      suggestionRisk: "write-user-exec",
    };
    const report = buildDoctorReport({ command: "doctor", mode: "offline", checks: [row] });
    expect(report.findings[0]?.conclusion).toEqual({
      "en-US": "English headline",
      "zh-CN": "中文结论",
    });
    expect(report.findings[0]?.nextSteps[0]).toEqual({
      action: { "en-US": "English action", "zh-CN": "中文建议" },
      risk: "write-user-exec",
    });
    expect(doctorChecks(report)[0]).toMatchObject({
      headlineI18n: row.headlineI18n,
      suggestionI18n: row.suggestionI18n,
      suggestionRisk: "write-user-exec",
    });
  });

  test("an explicit diagnostic window is preserved in the report envelope", () => {
    const window = {
      start: Date.parse("2026-12-01T00:00:00.000Z"),
      end: Date.parse("2026-12-08T00:00:00.000Z"),
      timezone: "UTC",
      source: "default",
    } as const;
    const report = buildDoctorReport({
      command: "doctor account",
      mode: "online",
      generatedAt: "2026-12-08T00:00:00.000Z",
      window,
      checks: [],
    });
    expect(report.window).toEqual(window);
  });
});
