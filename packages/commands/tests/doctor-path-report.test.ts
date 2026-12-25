import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { DoctorStatus, type Identity, type LocalizedText } from "bailian-cli-core";
import { checkPath } from "../src/commands/doctor/checks.ts";
import { scanPathHits } from "../src/commands/doctor/path-scan-child.ts";
import type { DoctorLocalContext } from "../src/commands/doctor/local-context.ts";
import type { PathScanResult } from "../src/commands/doctor/path-scan.ts";

vi.mock("../src/commands/doctor/path-scan-child.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/commands/doctor/path-scan-child.ts")>()),
  scanPathHits: vi.fn(),
}));

const identity = {
  binName: "bl",
  version: "2.27.0",
  npmPackage: "bailian-cli",
} as Identity;
const context = { installMethod: "npm" } as DoctorLocalContext;
const localize = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);

function scan(overrides: Partial<PathScanResult>): PathScanResult {
  return {
    hits: [],
    skipped: [],
    unexamined: [],
    versions: {},
    targets: {},
    versionsComplete: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(scanPathHits).mockReset();
});

describe("incomplete PATH reports", () => {
  test.each([
    ["first directory blocked", scan({ unexamined: ["/slow"] })],
    ["version phase stopped after all directories", scan({ versionsComplete: false })],
    [
      "child exited during version reads",
      scan({
        hits: ["/fixture/bl"],
        targets: { "/fixture/bl": "/real/bl" },
        versionsComplete: false,
      }),
    ],
  ] as const)("%s never claims not installed or duplicate installs", async (_label, result) => {
    vi.mocked(scanPathHits).mockResolvedValue(result);
    const report = await checkPath(identity, context, localize);
    expect(report.status).toBe(DoctorStatus.Warn);
    const text = JSON.stringify(report);
    expect(text).toMatch(/complete result|incomplete|duplicate installs cannot be confirmed/i);
    expect(text).not.toMatch(/no bl found on PATH|install the package|Multiple .* binaries/);
  });

  test("a complete empty scan alone suggests installation", async () => {
    vi.mocked(scanPathHits).mockResolvedValue(scan({}));
    const report = await checkPath(identity, context, localize);
    expect(report.status).toBe(DoctorStatus.Warn);
    expect(JSON.stringify(report)).toContain("no bl found on PATH");
    expect(JSON.stringify(report)).toContain("install the package");
  });
});
