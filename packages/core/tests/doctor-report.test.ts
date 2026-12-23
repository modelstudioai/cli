import { describe, expect, test } from "vite-plus/test";
import {
  DoctorReason,
  DoctorStatus,
  buildDoctorReport,
  computeDoctorCompletion,
  doctorReportExitCode,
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
});
