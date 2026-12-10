import { readdirSync } from "node:fs";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import {
  BailianError,
  DoctorReason,
  DoctorStatus,
  ExitCode,
  type Identity,
  type LocalizedText,
} from "bailian-cli-core";
import type { DoctorLocalContext } from "../src/commands/doctor/local-context.ts";
import {
  classifyProbeError,
  errorText,
  implicatesCredential,
  overallProbeKind,
  redactSecrets,
  type ProbeAttempt,
} from "../src/commands/doctor/probe.ts";
import {
  aggregateStatus,
  hostState,
  inspectEntry,
  scanHost,
  worstState,
  type HostScan,
} from "../src/commands/doctor/hosts.ts";
import {
  binaryArchVerdict,
  checkPath,
  compareSemver,
  compatVerdict,
  executableArchitectures,
  scanPathHits,
} from "../src/commands/doctor/checks.ts";
import { serverCountLabel } from "../src/commands/doctor/counting.ts";

describe("probe failure classification", () => {
  test("a transport failure is never an auth rejection", () => {
    const refused = new BailianError("fetch failed", ExitCode.NETWORK, undefined, {
      cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
    });
    expect(classifyProbeError(refused)).toBe("transport");
    expect(classifyProbeError(new TypeError("fetch failed"))).toBe("transport");
    expect(
      classifyProbeError(Object.assign(new Error("x"), { cause: { code: "ENOTFOUND" } })),
    ).toBe("transport");
  });

  test("a timeout keeps its own reason so it cannot read as an invalid key", () => {
    expect(classifyProbeError(new BailianError("timed out", ExitCode.TIMEOUT))).toBe("timeout");
    expect(
      classifyProbeError(
        Object.assign(new Error("stalled"), { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } }),
      ),
    ).toBe("timeout");
  });

  test("the client refusing to build a request is a local gap, not a verdict", () => {
    expect(
      classifyProbeError(
        new BailianError("This command needs a model-domain API key.", ExitCode.AUTH),
      ),
    ).toBe("local");
  });

  test("an explicit platform rejection is the only thing that may fail the row", () => {
    expect(
      classifyProbeError(
        new BailianError("Invalid API-key provided.", ExitCode.GENERAL, undefined, {
          api: { httpStatus: 401, apiCode: "InvalidApiKey" },
        }),
      ),
    ).toBe("auth");
    expect(
      classifyProbeError(
        new BailianError("no permission", ExitCode.GENERAL, undefined, {
          api: { httpStatus: 403 },
        }),
      ),
    ).toBe("permission");
    expect(
      classifyProbeError(
        new BailianError("forbidden", ExitCode.GENERAL, undefined, {
          api: { httpStatus: 200, apiCode: "Forbidden" },
        }),
      ),
    ).toBe("permission");
  });

  test("TimeoutError from AbortSignal.timeout is classified as timeout", () => {
    const timedOut = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    expect(classifyProbeError(timedOut)).toBe("timeout");
    expect(classifyProbeError(Object.assign(new Error("wrapped"), { cause: timedOut }))).toBe(
      "timeout",
    );
  });

  test("errorText redacts secrets, Bearer tokens, and signatures", () => {
    const secret = "sk-secret-value-123456";
    expect(
      errorText(
        new BailianError(`Invalid key ${secret}`, ExitCode.GENERAL, undefined, {
          api: { httpStatus: 401, apiCode: "InvalidApiKey" },
        }),
        [secret],
      ),
    ).not.toContain(secret);
    expect(redactSecrets(`Authorization: Bearer ${secret}`, [secret])).not.toContain(secret);
    expect(redactSecrets("Signature=abcDEF123", [])).toContain("[REDACTED]");
  });

  test("any other server answer stays the server's own error", () => {
    expect(
      classifyProbeError(
        new BailianError("temporary failure", ExitCode.GENERAL, undefined, {
          api: { httpStatus: 503, apiCode: "ServiceUnavailable" },
        }),
      ),
    ).toBe("server");
  });

  test("an explicit rejection outranks a stalled probe, but never outranks nothing", () => {
    const attempts: ProbeAttempt[] = [
      { label: "a", kind: "transport", message: "unreachable" },
      { label: "b", kind: "auth", message: "rejected" },
    ];
    expect(overallProbeKind(attempts)).toBe("auth");
    expect(
      overallProbeKind([
        { label: "a", kind: "timeout", message: "m" },
        { label: "b", kind: "transport", message: "m" },
      ]),
    ).toBe("timeout");
  });
});

describe("version comparison", () => {
  test("a prerelease is older than its own release", () => {
    // Without this, `2.19.0-rc.1` compares equal to `2.19.0` and a genuinely
    // newer install on PATH stays invisible.
    expect(compareSemver("2.19.0-rc.1", "2.19.0")).toBe(-1);
    expect(compareSemver("2.19.0", "2.19.0-rc.1")).toBe(1);
    expect(compareSemver("v2.18.2", "2.18.2")).toBe(0);
    expect(compareSemver("2.18.2+build.9", "2.18.2")).toBe(0);
    expect(compareSemver("2.18.10", "2.18.9")).toBe(1);
  });
});

describe("count labels", () => {
  test("a missing server total is a lower bound, never a precise count", () => {
    expect(serverCountLabel(12, 3, localizeEn)).toBe("12");
    expect(serverCountLabel(undefined, 3, localizeEn)).toBe("at least 3");
    expect(
      serverCountLabel(undefined, 3, (text) => (typeof text === "string" ? text : text["zh-CN"])),
    ).toBe("至少 3");
    // 0 is a known total, not a missing one.
    expect(serverCountLabel(0, 0, localizeEn)).toBe("0");
  });
});

describe("credential attribution rule", () => {
  test("only a rejection or a missing local credential points back at the key", () => {
    // This is the rule that keeps `doctor auth` from telling someone to rotate
    // a key that the platform never actually rejected.
    expect(implicatesCredential("auth")).toBe(true);
    expect(implicatesCredential("local")).toBe(true);
    expect(implicatesCredential("permission")).toBe(false);
    expect(implicatesCredential("transport")).toBe(false);
    expect(implicatesCredential("timeout")).toBe(false);
    expect(implicatesCredential("server")).toBe(false);
    expect(implicatesCredential("unknown")).toBe(false);
  });
});

describe("host link legality", () => {
  /**
   * One canonical install dir plus hosts holding each kind of entry. The
   * managed root is passed explicitly, so the fixture never depends on the
   * machine running the suite.
   */
  function fixture(): {
    hostDir: string;
    cleanDir: string;
    absentDir: string;
    canonical: string;
    cleanup: () => void;
  } {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-hosts-")));
    const canonical = join(root, "config", "skills");
    const hostDir = join(root, "host", "skills");
    const cleanDir = join(root, "clean", "skills");
    mkdirSync(join(canonical, "bailian-cli"), { recursive: true });
    mkdirSync(join(canonical, "bailian-nomanifest"), { recursive: true });
    mkdirSync(join(root, "elsewhere"), { recursive: true });
    mkdirSync(join(hostDir, "bailian-copy"), { recursive: true });
    mkdirSync(cleanDir, { recursive: true });
    writeFileSync(join(canonical, "bailian-cli", "SKILL.md"), "# ok\n", "utf8");
    writeFileSync(join(root, "elsewhere", "SKILL.md"), "# unmanaged\n", "utf8");
    writeFileSync(join(hostDir, "bailian-copy", "SKILL.md"), "# copied\n", "utf8");
    symlinkSync(join(canonical, "bailian-cli"), join(hostDir, "bailian-cli"), "dir");
    symlinkSync(join(canonical, "gone"), join(hostDir, "bailian-broken"), "dir");
    symlinkSync(join(root, "elsewhere"), join(hostDir, "bailian-outside"), "dir");
    symlinkSync(join(canonical, "bailian-nomanifest"), join(hostDir, "bailian-nomanifest"), "dir");
    symlinkSync(join(canonical, "bailian-cli"), join(cleanDir, "bailian-cli"), "dir");
    return {
      hostDir,
      cleanDir,
      absentDir: join(root, "never-installed", "skills"),
      canonical,
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
  }

  function scan(dir: string, canonical: string): HostScan {
    return scanHost(
      { id: "fixture", displayName: "Fixture host", skillsDir: dir, detectDirs: [dir] },
      canonical,
    );
  }

  test("a link is only legal when it resolves inside the managed install dir", () => {
    const dir = fixture();
    try {
      expect(inspectEntry(join(dir.hostDir, "bailian-cli"), dir.canonical)).toBe("installed");
      expect(inspectEntry(join(dir.hostDir, "bailian-broken"), dir.canonical)).toBe("broken_link");
      // A link served from another manager is a shape, not a fault: the host
      // still loads it, and bl's installer deliberately leaves it alone.
      expect(inspectEntry(join(dir.hostDir, "bailian-outside"), dir.canonical)).toBe(
        "foreign_link",
      );
      expect(inspectEntry(join(dir.hostDir, "bailian-nomanifest"), dir.canonical)).toBe(
        "missing_manifest",
      );
      expect(inspectEntry(join(dir.hostDir, "bailian-copy"), dir.canonical)).toBe("copy");
      // An empty foreign directory must not pass before SKILL.md is checked.
      const emptyForeign = join(dir.canonical, "..", "empty-foreign");
      mkdirSync(emptyForeign, { recursive: true });
      symlinkSync(emptyForeign, join(dir.hostDir, "bailian-empty-foreign"), "dir");
      expect(inspectEntry(join(dir.hostDir, "bailian-empty-foreign"), dir.canonical)).toBe(
        "missing_manifest",
      );
    } finally {
      dir.cleanup();
    }
  });

  test("a foreign-managed link never turns a host red or yellow on its own", () => {
    const dir = fixture();
    try {
      // This host has only a link pointing outside the canonical dir, plus a
      // copy. Both load fine, so neither may drag the sweep into warning.
      const only = join(dir.hostDir, "..", "foreign-only", "skills");
      mkdirSync(only, { recursive: true });
      symlinkSync(join(dir.canonical, "..", "..", "elsewhere"), join(only, "bailian-x"), "dir");
      const scan = scanHost(
        { id: "foreign", displayName: "Foreign", skillsDir: only, detectDirs: [only] },
        dir.canonical,
      );
      expect(scan.entries[0]?.state).toBe("foreign_link");
      expect(hostState(scan)).toBe(DoctorStatus.Pass);
      expect(aggregateStatus([scan])).toBe(DoctorStatus.Pass);
    } finally {
      dir.cleanup();
    }
  });

  test("broken links fail and a clean sweep passes", () => {
    const dir = fixture();
    try {
      const messy = scan(dir.hostDir, dir.canonical);
      expect(hostState(messy)).toBe(DoctorStatus.Fail);
      expect(aggregateStatus([messy])).toBe(DoctorStatus.Fail);

      const clean = scan(dir.cleanDir, dir.canonical);
      expect(hostState(clean)).toBe(DoctorStatus.Pass);
      expect(aggregateStatus([clean])).toBe(DoctorStatus.Pass);
    } finally {
      dir.cleanup();
    }
  });

  test("an untouched host is out of scope in a sweep but a warning when asked for", () => {
    const dir = fixture();
    try {
      const absent = scan(dir.absentDir, dir.canonical);
      expect(absent.dirState).toBe("absent");
      expect(hostState(absent)).toBe(DoctorStatus.Unknown);
      // Asked about by name, "no skill here" is the answer the user wanted.
      expect(worstState(absent)).toBe(DoctorStatus.Warn);
      // In the sweep it neither fails, warns, nor hides a real problem.
      expect(aggregateStatus([scan(dir.cleanDir, dir.canonical), absent])).toBe(DoctorStatus.Pass);
      // Nothing installed anywhere is still worth a warning.
      expect(aggregateStatus([absent])).toBe(DoctorStatus.Warn);
    } finally {
      dir.cleanup();
    }
  });
});

const localizeEn = (text: LocalizedText): string =>
  typeof text === "string" ? text : text["en-US"];

/** Minimal identity/context pair: `path` only reads these fields. */
const BLANK_IDENTITY = {
  binName: "bl",
  version: "2.18.2",
  clientName: "bailian-cli",
  npmPackage: "bailian-cli",
} as unknown as Identity;

const BLANK_CONTEXT = {
  installMethod: "npm",
  profileName: "default",
  configFileState: "ok",
  configPath: "/tmp/bailian-doctor-blank/config.json",
} as unknown as DoctorLocalContext;

describe("executable header parsing", () => {
  /** Write a crafted header so every format is covered without shipping binaries. */
  function binaryOf(build: (head: Buffer) => void, size = 512): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-bin-")));
    const path = join(root, "payload");
    const head = Buffer.alloc(size);
    build(head);
    writeFileSync(path, head);
    return path;
  }

  test("thin Mach-O is read in host byte order", () => {
    const arm = binaryOf((head) => {
      head.writeUInt32LE(0xfeedfacf, 0);
      head.writeUInt32LE(0x0100000c, 4);
    });
    expect(executableArchitectures(arm)).toEqual(["arm64"]);
    const intel = binaryOf((head) => {
      head.writeUInt32LE(0xfeedfacf, 0);
      head.writeUInt32LE(0x01000007, 4);
    });
    expect(executableArchitectures(intel)).toEqual(["x64"]);
  });

  test("a fat header is always big-endian, and a byte-swapped one is not read as big-endian", () => {
    // Raw CA FE BA BE reads as 0xBEBAFECA on a little-endian host: fields stay BE.
    const normal = binaryOf((head) => {
      head.writeUInt32LE(0xbebafeca, 0);
      head.writeUInt32BE(1, 4);
      head.writeUInt32BE(0x0100000c, 8);
    });
    expect(executableArchitectures(normal)).toEqual(["arm64"]);
    // Raw BE BA FE CA is a swapped header: reading its fields big-endian would
    // invent an architecture that is not there.
    const swapped = binaryOf((head) => {
      head.writeUInt32LE(0xcafebabe, 0);
      head.writeUInt32LE(1, 4);
      head.writeUInt32LE(0x01000007, 8);
    });
    expect(executableArchitectures(swapped)).toEqual(["x64"]);
  });

  test("ELF and PE headers are parsed", () => {
    const elf = binaryOf((head) => {
      head[0] = 0x7f;
      head.write("ELF", 1, "latin1");
      head.writeUInt16LE(0x3e, 18);
    });
    expect(executableArchitectures(elf)).toEqual(["x64"]);
    const pe = binaryOf((head) => {
      head.write("MZ", 0, "latin1");
      head.writeUInt32LE(64, 0x3c);
      head.write("PE\0\0", 64, "latin1");
      head.writeUInt16LE(0xaa64, 68);
    });
    expect(executableArchitectures(pe)).toEqual(["arm64"]);
  });

  test("a non-binary payload yields no verdict, never a pass", () => {
    const junk = binaryOf((head) => head.write("not an executable at all", 0, "utf8"));
    expect(executableArchitectures(junk)).toBeUndefined();
  });

  test("a fat table wider than the old 64-byte window is still parsed", () => {
    // Four architectures need 8 + 4*20 = 88 bytes. Reading only 64 used to
    // throw past the buffer and be reported as "unreadable".
    const wide = binaryOf((head) => {
      head.writeUInt32LE(0xbebafeca, 0);
      head.writeUInt32BE(4, 4);
      head.writeUInt32BE(0x0100000c, 8);
      head.writeUInt32BE(0x01000007, 28);
      head.writeUInt32BE(0x00000007, 48);
      head.writeUInt32BE(0x0000000c, 68);
    });
    expect(executableArchitectures(wide)).toEqual(["arm64", "x64", "x64", "arm64"]);
  });

  test("a header claiming more arches than the file holds does not read past it", () => {
    const lying = binaryOf((head) => {
      head.writeUInt32LE(0xbebafeca, 0);
      head.writeUInt32BE(99, 4);
      head.writeUInt32BE(0x0100000c, 8);
    }, 28);
    // 28 bytes read: only (28-8)/20 = 1 descriptor is backed by data.
    expect(executableArchitectures(lying)).toEqual(["arm64"]);
  });

  test("the architecture verdict distinguishes mismatch from unreadable", () => {
    expect(binaryArchVerdict(["arm64"], "arm64")).toBe("matched");
    expect(binaryArchVerdict(["x64"], "arm64")).toBe("mismatch");
    expect(binaryArchVerdict(["x64", "arm64"], "arm64")).toBe("matched");
    expect(binaryArchVerdict(undefined, "arm64")).toBe("unreadable");
  });
});

describe("compat top-level verdict", () => {
  test("a red architecture subcheck reaches the exit code", () => {
    // The whole point: the report must not look red while behaving green.
    expect(
      compatVerdict({ name: "binary_arch_match", status: DoctorStatus.Fail, reason: null }).status,
    ).toBe(DoctorStatus.Fail);
    // Unreadable header on the binary channel is "no verdict", never a pass.
    expect(
      compatVerdict({
        name: "binary_arch_match",
        status: DoctorStatus.Unknown,
        reason: DoctorReason.Inconclusive,
      }).status,
    ).toBe(DoctorStatus.Unknown);
    // npm and other script channels have no payload: leave the row alone.
    expect(
      compatVerdict({
        name: "binary_arch_match",
        status: DoctorStatus.Unknown,
        reason: DoctorReason.NotApplicable,
      }),
    ).toEqual({ status: DoctorStatus.Pass, reason: null });
    expect(
      compatVerdict({ name: "binary_arch_match", status: DoctorStatus.Pass, reason: null }).status,
    ).toBe(DoctorStatus.Pass);
  });
});

/**
 * Whether a mode-000 directory really is unreadable for this process.
 *
 * Under root it is, so the case is *skipped by name* rather than passing
 * silently — a guard that returns early would read as coverage and not be.
 */
const unreadableDirsAreReal = (() => {
  const probeRoot = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-probe-")));
  try {
    const probe = join(probeRoot, "blocked");
    mkdirSync(probe, { recursive: true });
    chmodSync(probe, 0);
    try {
      readdirSync(probe);
      return false;
    } catch {
      return true;
    } finally {
      chmodSync(probe, 0o755);
    }
  } finally {
    rmSync(probeRoot, { recursive: true, force: true });
  }
})();

describe("PATH sweep budget", () => {
  test("the whole sweep honours an overall deadline, not only a per-directory one", async () => {
    const savedPath = process.env.PATH;
    try {
      // A per-directory timeout of 250ms across ~60 PATH entries would take
      // minutes; a zero budget must therefore skip everything, immediately.
      process.env.PATH = ["/usr/bin", "/bin", "/sbin", "/opt/homebrew/bin"].join(":");
      const scan = await scanPathHits(["bl"], 250, 0);
      expect(scan.hits).toEqual([]);
      // Not reached is reported as not reached, never as a permission problem.
      expect(scan.skipped).toEqual([]);
      expect(scan.unexamined.length).toBeGreaterThanOrEqual(1);
    } finally {
      process.env.PATH = savedPath;
    }
  });

  test("a directory that loses the race never becomes an unhandled rejection", async () => {
    const seen: unknown[] = [];
    const note = (reason: unknown): void => {
      seen.push(reason);
    };
    process.on("unhandledRejection", note);
    const savedPath = process.env.PATH;
    try {
      // Tiny deadline: the timer wins for real directories, so the losing
      // readdir promises settle *after* the race. If they reject unhandled,
      // Node's default mode turns this into a process crash.
      process.env.PATH = ["/usr/bin", "/bin", "/etc", "/tmp"].join(":");
      await scanPathHits(["bl"], 1, 50);
      await new Promise((resolveSettle) => setTimeout(resolveSettle, 50));
      expect(seen).toEqual([]);
    } finally {
      process.off("unhandledRejection", note);
      process.env.PATH = savedPath;
    }
  });
});

describe("PATH sweep", () => {
  test.runIf(unreadableDirsAreReal)(
    "an unreadable PATH entry is reported as a blind spot, a dead one is not",
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-path-")));
      const dead = join(root, "does-not-exist");
      const blocked = join(root, "blocked");
      mkdirSync(blocked, { recursive: true });
      chmodSync(blocked, 0);
      const savedPath = process.env.PATH;
      try {
        process.env.PATH = `${dead}:${blocked}`;
        const scan = await scanPathHits(["bl"]);
        // A stale PATH entry is normal and must not become a warning; a
        // directory that exists but cannot be opened is a real blind spot.
        expect(scan.skipped).toEqual([blocked]);
        expect(scan.unexamined).toEqual([]);
        expect(scan.hits).toEqual([]);

        // The report must surface that blind spot, and must not tell the user
        // to install a package we never managed to look for.
        const report = await checkPath(BLANK_IDENTITY, BLANK_CONTEXT, localizeEn);
        expect(report.status).toBe(DoctorStatus.Warn);
        expect(report.reason).toBeNull();
        expect((report.evidence ?? []).join(" ")).toContain("not checked");
        expect(report.suggestion ?? "").not.toMatch(/install the package/);
      } finally {
        chmodSync(blocked, 0o755);
        process.env.PATH = savedPath;
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  test("a dead PATH entry is silently tolerated", async () => {
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = `${join(tmpdir(), "bl-doctor-definitely-not-here")}`;
      const scan = await scanPathHits(["bl"]);
      expect(scan.skipped).toEqual([]);
    } finally {
      process.env.PATH = savedPath;
    }
  });
});

describe("runtime facts", () => {
  test("the executable header reader reports the architecture it is running as", () => {
    const arches = executableArchitectures(process.execPath);
    expect(arches, "node must expose a Mach-O / ELF / PE header").toBeDefined();
    expect(arches).toContain(process.arch);
  });

  test("an unreadable path yields no verdict instead of a pass", () => {
    expect(
      executableArchitectures(join(tmpdir(), "definitely-not-an-executable-xyz")),
    ).toBeUndefined();
  });
});
