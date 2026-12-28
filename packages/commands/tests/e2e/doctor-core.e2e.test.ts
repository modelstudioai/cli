import { describe, expect, test, vi } from "vite-plus/test";
import { parseStdoutJson, runCommandE2e, runCommandHelp, runCommandInProcess } from "./helpers.ts";
import { DOCTOR_ROUTES } from "./topic-routes.ts";

interface CheckupReport {
  command: string;
  mode: string;
  findings: { id: string; status: string; reasonCode: string | null }[];
}

describe("e2e: offline doctor", () => {
  test("doctor and doctor agent help describe their local scope", async () => {
    for (const commandPath of [["doctor"], ["doctor", "agent"]]) {
      const { stderr, exitCode } = await runCommandHelp(DOCTOR_ROUTES, [...commandPath, "--help"]);
      expect(exitCode, stderr).toBe(0);
      expect(stderr).toMatch(/offline|离线/i);
    }
  });

  test("bare doctor emits fixed local check IDs with honest unknown verdicts", async () => {
    const network = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("doctor must stay offline");
    });
    let result: Awaited<ReturnType<typeof runCommandInProcess>>;
    try {
      result = await runCommandInProcess(DOCTOR_ROUTES, ["doctor", "--output", "json"]);
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
    const { stdout, stderr, exitCode } = result;
    expect([0, 1]).toContain(exitCode);
    expect(stderr).toBe("");
    const report = parseStdoutJson<CheckupReport>(stdout);
    expect(report.command).toBe("doctor");
    expect(report.mode).toBe("offline");
    expect(report.findings.map((finding) => finding.id)).toEqual([
      "path",
      "version",
      "compat",
      "config",
      "identity",
      "agent",
      "agent.mcp",
    ]);
    for (const finding of report.findings) {
      expect(finding.reasonCode === null).toBe(finding.status !== "unknown");
    }
  });

  test("doctor agent rejects an unknown host before scanning", async () => {
    const { exitCode, stderr } = await runCommandInProcess(DOCTOR_ROUTES, [
      "doctor",
      "agent",
      "--host",
      "unknown-host-id",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/unknown-host-id/);
  });

  // A subprocess covers the real CLI process boundary used by the PATH scan worker.
  test("doctor returns one JSON report from a subprocess", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(DOCTOR_ROUTES, [
      "doctor",
      "--output",
      "json",
    ]);
    expect([0, 1]).toContain(exitCode);
    expect(stderr).toBe("");
    expect(parseStdoutJson<CheckupReport>(stdout).command).toBe("doctor");
  });
});
