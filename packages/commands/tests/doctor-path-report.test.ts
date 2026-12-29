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
    [
      "entry path unresolved after a complete scan",
      scan({
        hits: ["/fixture/bl"],
        targets: { "/fixture/bl": "/real/bl" },
      }),
    ],
  ] as const)("%s never claims not installed or duplicate installs", async (_label, result) => {
    vi.mocked(scanPathHits).mockResolvedValue(result);
    const report = await checkPath(identity, context, localize);
    expect(report.status).toBe(DoctorStatus.Warn);
    expect(report.suggestionRisk).not.toBe("write-user-exec");
    const text = JSON.stringify(report);
    expect(text).toMatch(/complete result|incomplete|duplicate installs cannot be confirmed/i);
    expect(text).not.toMatch(
      /no bl found on PATH|not on PATH|不在 PATH|install the package|Multiple .* binaries|Remove the stale copy|删除旧副本/,
    );
  });

  test("aliases resolving to the same target remain a single install", async () => {
    vi.mocked(scanPathHits).mockResolvedValue(
      scan({
        hits: ["/fixture/bl"],
        targets: { "/fixture/bl": "/real/bl" },
        runningTarget: "/real/bl",
      }),
    );
    const report = await checkPath(identity, context, localize);
    expect(report.status).toBe(DoctorStatus.Pass);
    expect(JSON.stringify(report)).not.toMatch(/Multiple .* binaries|not on PATH|不在 PATH/);
  });

  test("confirmed different targets remain duplicate installs", async () => {
    vi.mocked(scanPathHits).mockResolvedValue(
      scan({
        hits: ["/one/bl", "/two/bl"],
        targets: { "/one/bl": "/real/one/bl", "/two/bl": "/real/two/bl" },
        runningTarget: "/real/one/bl",
      }),
    );
    const report = await checkPath(identity, context, localize);
    expect(report.status).toBe(DoctorStatus.Warn);
    expect(JSON.stringify(report)).toContain("2 installs on PATH");
    expect(JSON.stringify(report)).toContain("Multiple `bl` binaries are on PATH");
  });

  test("a complete empty scan alone suggests installation", async () => {
    vi.mocked(scanPathHits).mockResolvedValue(scan({}));
    const report = await checkPath(identity, context, localize);
    expect(report.status).toBe(DoctorStatus.Warn);
    expect(JSON.stringify(report)).toContain("no bl found on PATH");
    expect(JSON.stringify(report)).toContain("install the package");
  });

  test("a hit whose target is unknown is not counted as a duplicate install", async () => {
    vi.mocked(scanPathHits).mockResolvedValue(
      scan({
        hits: ["/one/bl", "/two/bl"],
        // The second hit is an unreadable Windows launcher stub: its real target
        // stayed unknown, so it cannot be compared against the running copy.
        targets: { "/one/bl": "/real/one/bl" },
        runningTarget: "/real/one/bl",
      }),
    );
    const report = await checkPath(identity, context, localize);
    const text = JSON.stringify(report);
    expect(report.status).toBe(DoctorStatus.Warn);
    expect(report.suggestionRisk).toBe("read");
    expect(text).toContain("1 PATH hit(s) could not be resolved");
    expect(text).not.toContain("2 installs on PATH");
    expect(text).not.toMatch(/Multiple .* binaries|Remove the stale copy/);
  });

  test("an incomplete sweep stops short of naming the copy a shell would run", async () => {
    vi.mocked(scanPathHits).mockResolvedValue(
      scan({
        hits: ["/one/bl", "/two/bl"],
        targets: { "/one/bl": "/real/one/bl", "/two/bl": "/real/two/bl" },
        runningTarget: "/opt/other/bl",
        unexamined: ["/slow-mount"],
      }),
    );
    const text = JSON.stringify(await checkPath(identity, context, localize));
    // Both copies are still named, but the count is not presented as the whole
    // PATH picture while an entry went unchecked.
    expect(text).toContain("PATH resolves to:");
    expect(text).not.toContain("installs on PATH");
    expect(text).toContain("the sweep was incomplete");
    expect(text).toContain("Make the PATH sweep complete first");
    expect(text).not.toMatch(/not on PATH \(source or ad-hoc\)/);
    expect(text).not.toMatch(/not the copy a shell would run/);
  });
});
