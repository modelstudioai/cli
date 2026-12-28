import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { machine, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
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
  cacheFailureText,
  classifyProbeError,
  errorText,
  implicatesCredential,
  overallProbeKind,
  probeModelCatalog,
  probeOnce,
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
  checkCompat,
  checkVersion,
} from "../src/commands/doctor/checks.ts";
import { scanPathHitsInProcess } from "../src/commands/doctor/path-scan.ts";
import { serverCountLabel } from "../src/commands/doctor/counting.ts";

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, machine: vi.fn(actual.machine) };
});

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

  test("an operation-deny code is not proof of a dead credential", () => {
    // `UnauthorizedOperation` names an ACL refusal, not a rejected identity, and
    // the auth list is matched before the permission list. Matching the bare word
    // turned a pure permission denial into a red row and exit code 1.
    for (const httpStatus of [200, 401, 403] as const) {
      expect(
        classifyProbeError(
          new BailianError("operation is not authorized", ExitCode.GENERAL, undefined, {
            api: { httpStatus, apiCode: "UnauthorizedOperation" },
          }),
        ),
      ).toBe("permission");
    }
    expect(
      classifyProbeError(
        new BailianError("denied", ExitCode.GENERAL, undefined, {
          api: { httpStatus: 200, apiCode: "AccessDenied.Unauthorized" },
        }),
      ),
    ).toBe("permission");
    // A credential-specific rejection still names itself.
    expect(
      classifyProbeError(
        new BailianError("invalid", ExitCode.GENERAL, undefined, {
          api: { httpStatus: 200, apiCode: "InvalidAccessKeyId" },
        }),
      ),
    ).toBe("auth");
  });

  test("only complete known api codes classify as auth or permission", () => {
    const authLike = new BailianError("server message", ExitCode.GENERAL, undefined, {
      api: { httpStatus: 400, apiCode: "TokenExpiredButServiceIsHealthy" },
    });
    const permissionLike = new BailianError("server message", ExitCode.GENERAL, undefined, {
      api: { httpStatus: 400, apiCode: "ForbiddenWithoutMoreContext" },
    });
    expect(classifyProbeError(authLike)).toBe("server");
    expect(classifyProbeError(permissionLike)).toBe("server");
  });

  test("numeric api codes stay server errors without a secondary exception", () => {
    const error = new BailianError("numeric server code", ExitCode.GENERAL, undefined, {
      api: { httpStatus: 400, apiCode: 40001 as never },
    });
    expect(classifyProbeError(error)).toBe("server");
    expect(errorText(error)).toContain("40001");
  });

  test("every session code names a dead credential even when http 200 says success", () => {
    // The console gateway answers a dead session with HTTP 200 plus a business code,
    // so the code list — not the status — is what keeps `doctor auth` from reporting
    // a generic server error for the one failure the user can actually fix.
    for (const apiCode of [
      "TokenExpired",
      "ExpiredToken",
      "SessionExpired",
      "InvalidSession",
      "NotLogined",
      "LoginRequired",
    ]) {
      expect(
        classifyProbeError(
          new BailianError("server message", ExitCode.GENERAL, undefined, {
            api: { httpStatus: 200, apiCode },
          }),
        ),
        apiCode,
      ).toBe("auth");
    }
    for (const apiCode of ["Forbidden", "AccessDenied", "UnauthorizedOperation"]) {
      expect(
        classifyProbeError(
          new BailianError("server message", ExitCode.GENERAL, undefined, {
            api: { httpStatus: 200, apiCode },
          }),
        ),
        apiCode,
      ).toBe("permission");
    }
  });

  test("namespaced service codes match on their concrete segment", () => {
    // `BailianGateway.Login.NotLogined` states the failure in the last segment. The
    // split is on the service's own dot-separated structure, never on message text.
    for (const apiCode of [
      "BailianGateway.Login.NotLogined",
      "bailian-gateway.login.sessionexpired",
    ]) {
      expect(
        classifyProbeError(
          new BailianError("server message", ExitCode.GENERAL, undefined, {
            api: { httpStatus: 200, apiCode },
          }),
        ),
        apiCode,
      ).toBe("auth");
    }
    expect(
      classifyProbeError(
        new BailianError("server message", ExitCode.GENERAL, undefined, {
          api: { httpStatus: 200, apiCode: "BailianGateway.Workspace.AccessDenied" },
        }),
      ),
    ).toBe("permission");
    // An unknown namespace must not be read as a credential verdict.
    expect(
      classifyProbeError(
        new BailianError("server message", ExitCode.GENERAL, undefined, {
          api: { httpStatus: 200, apiCode: "Throttling.User" },
        }),
      ),
    ).toBe("server");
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

  test("a URL in service text keeps its origin and nothing below it", () => {
    const redacted = redactSecrets(
      "request to https://user:password@example.test/v1/resource?token=secret-value&page=2#access_token=fragment-value failed (HTTP 401).",
    );
    expect(redacted).toContain("https://example.test");
    expect(redacted).toContain("(HTTP 401).");
    // A path can itself carry a signed segment, so it is dropped rather than filtered.
    expect(redacted).not.toMatch(
      /user:password|secret-value|fragment-value|resource|token=|page=|access_token/,
    );
    expect(redactSecrets("https://[invalid")).toContain("[REDACTED URL]");
    // The sentence mark stays outside the origin instead of becoming part of it.
    const trailing = redactSecrets("see https://example.test/v1/download?sig=x.");
    expect(trailing).toContain("https://example.test.");
    expect(trailing).not.toMatch(/sig=x|\/v1\//);
  });

  test("a cache failure line never carries the credential it tripped over", () => {
    const accessKeyId = "LTAI5tCacheProbeAccessKey";
    const securityToken = "CAIS-probe-security-token-value";
    const message = [
      "ENOENT: cannot read ~/.bailian/oauth/6f1c9a2e.json",
      `GET https://sts.cn-beijing.aliyuncs.com/?AccessKeyId=${accessKeyId}&SecurityToken=${securityToken}&Signature=aB3%2DcD`,
      `Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.signature`,
      `fallback token STS.${securityToken}.json`,
    ].join("\n   ");
    const line = cacheFailureText(message, [accessKeyId, securityToken]);
    // Evidence lands in the report verbatim, so every known value must already be
    // masked here rather than relying on the reader to avoid printing it.
    expect(line).not.toContain(accessKeyId);
    expect(line).not.toContain(securityToken);
    expect(line).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    // A query string on a URL is dropped below its origin even when the caller
    // cannot name every parameter in it.
    expect(line).not.toMatch(/Signature|aB3/);
    // One evidence row is rendered on one line; a raw multi-line error would break
    // the column alignment of the text report.
    expect(line).not.toMatch(/[\r\n]/);
    expect(line).toContain("sts.cn-beijing.aliyuncs.com");
    expect(line).toContain("6f1c9a2e.json");
  });

  test("a cache failure line stays bounded and never empty", () => {
    expect(cacheFailureText("")).toBe("unreadable cache entry");
    expect(cacheFailureText("   \n  \t ")).toBe("unreadable cache entry");
    const long = cacheFailureText("x".repeat(5000), []);
    expect(long.length).toBeLessThanOrEqual(500);
    expect(long.endsWith("…")).toBe(true);
  });

  test("errorText keeps request context after a long server message", () => {
    const message = "server detail ".repeat(100);
    const text = errorText(
      new BailianError(message, ExitCode.GENERAL, undefined, {
        api: { httpStatus: 503, apiCode: "ServiceUnavailable", requestId: "req-123" },
      }),
    );
    expect(text.startsWith(message)).toBe(true);
    expect(text).toContain("HTTP 503");
    expect(text).toContain("code=ServiceUnavailable");
    expect(text).toContain("request_id=req-123");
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

describe("probe response validation", () => {
  test("a resolved but uninterpretable catalog response is not a pass", async () => {
    const requestJson = vi.fn(async () => ({}));
    const result = await probeModelCatalog({ requestJson } as never);
    expect(result.ok).toBe(false);
    expect(result.attempts).toHaveLength(1);
    expect(requestJson).toHaveBeenCalledTimes(1);
  });

  test("the selected catalog endpoint must return a catalog, never model limits", async () => {
    const requestJson = vi.fn().mockResolvedValue({ data: [] });
    const compatible = await probeModelCatalog(
      { baseUrl: "https://dashscope.aliyuncs.com", requestJson } as never,
      [],
      "token-plan",
    );
    expect(compatible).toMatchObject({ ok: true, probe: "compatible models" });
    expect(requestJson).toHaveBeenCalledWith({ path: "/compatible-mode/v1/models" });

    requestJson.mockReset().mockResolvedValue({ output: { models: [] } });
    const ordinary = await probeModelCatalog(
      { baseUrl: "https://dashscope-intl.aliyuncs.com", requestJson } as never,
      [],
      "ordinary",
    );
    expect(ordinary).toMatchObject({ ok: true, probe: "model catalog" });
    expect(requestJson).toHaveBeenCalledWith({ path: "/api/v1/models?page_no=1&page_size=1" });

    requestJson.mockReset().mockResolvedValue({ output: { quotas: [] } });
    const limitsOnly = await probeModelCatalog(
      { baseUrl: "https://dashscope-intl.aliyuncs.com", requestJson } as never,
      [],
      "ordinary",
    );
    expect(limitsOnly.ok).toBe(false);
    expect(requestJson).toHaveBeenCalledTimes(1);
  });

  test("workspace MaaS uses the compatible catalog regardless of key prefix", async () => {
    const requestJson = vi.fn().mockResolvedValue({ data: [] });
    const result = await probeModelCatalog(
      {
        baseUrl: "https://workspace.cn-beijing.maas.aliyuncs.com/v1",
        requestJson,
      } as never,
      [],
      "ordinary",
    );
    expect(result.ok).toBe(true);
    expect(requestJson).toHaveBeenCalledWith({ path: "/compatible-mode/v1/models" });
  });

  test("pre-release workspace MaaS also uses the compatible catalog", async () => {
    const requestJson = vi.fn().mockResolvedValue({ data: [] });
    const result = await probeModelCatalog(
      {
        baseUrl: "https://workspace.cn-beijing.pre-maas.aliyuncs.com/v1",
        requestJson,
      } as never,
      [],
      "ordinary",
    );
    expect(result.ok).toBe(true);
    expect(requestJson).toHaveBeenCalledWith({ path: "/compatible-mode/v1/models" });
  });

  test("probeOnce requires an explicit response verdict", async () => {
    const rejected = await probeOnce(
      "catalog",
      async () => ({}),
      () => false,
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.kind).toBe("unknown");
    const accepted = await probeOnce(
      "catalog",
      async () => ({ list: [] }),
      (value) => {
        return Boolean(value && typeof value === "object" && "list" in value);
      },
    );
    expect(accepted.ok).toBe(true);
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
    expect(compareSemver("2.19.0-rc.2", "2.19.0-rc.10")).toBe(-1);
    expect(compareSemver("2.19.0-rc.10", "2.19.0-rc.2")).toBe(1);
    expect(compareSemver("2.19.0-rc.1", "2.19.0-rc.beta")).toBe(-1);
    expect(compareSemver("2.19.0-rc.beta", "2.19.0-rc.1")).toBe(1);
    expect(compareSemver("2.19.0-alpha", "2.19.0-alpha.1")).toBe(-1);
    expect(compareSemver("2.19.0-alpha.1", "2.19.0-alpha")).toBe(1);
    expect(compareSemver("2.19.0+one", "2.19.0+two")).toBe(0);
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
      const directoryManifest = join(dir.canonical, "bailian-directory-manifest");
      mkdirSync(join(directoryManifest, "SKILL.md"), { recursive: true });
      symlinkSync(directoryManifest, join(dir.hostDir, "bailian-directory-manifest"), "dir");
      expect(inspectEntry(join(dir.hostDir, "bailian-directory-manifest"), dir.canonical)).toBe(
        "missing_manifest",
      );
    } finally {
      dir.cleanup();
    }
  });

  // Permission modes only bite for an unprivileged non-Windows process: root ignores
  // the mode bits and Windows needs ACLs, so the case would assert nothing there.
  const permissionCase =
    process.platform === "win32" || process.getuid?.() === 0 ? test.skip : test;

  permissionCase("a blocked link target is unreadable, never an invented broken link", () => {
    // existsSync turns EACCES into false, so a skill whose target sits under a
    // directory this process may not traverse was reported as a broken link, which
    // fails the row and the exit code on a machine where nothing is broken.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-sealed-")));
    const sealed = join(root, "sealed");
    const hidden = join(sealed, "bailian-cli");
    const link = join(root, "bailian-sealed");
    try {
      mkdirSync(hidden, { recursive: true });
      writeFileSync(join(hidden, "SKILL.md"), "# ok\n", "utf8");
      symlinkSync(hidden, link, "dir");
      chmodSync(sealed, 0o000);
      expect(inspectEntry(link, join(root, "canonical"))).toBe("unreadable");
    } finally {
      chmodSync(sealed, 0o755);
      rmSync(root, { recursive: true, force: true });
    }
  });

  permissionCase("the sealed target is genuinely present, so absence was the bug", () => {
    // Proves the case above exercises the permission path rather than a link that
    // was broken all along: open the directory and the same entry reads as installed.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-opened-")));
    const sealed = join(root, "sealed");
    const hidden = join(sealed, "bailian-cli");
    const canonical = join(root, "canonical");
    const link = join(root, "bailian-opened");
    try {
      mkdirSync(hidden, { recursive: true });
      writeFileSync(join(hidden, "SKILL.md"), "# ok\n", "utf8");
      mkdirSync(canonical, { recursive: true });
      symlinkSync(hidden, link, "dir");
      chmodSync(sealed, 0o000);
      expect(inspectEntry(link, canonical)).toBe("unreadable");
      chmodSync(sealed, 0o755);
      expect(inspectEntry(link, canonical)).toBe("foreign_link");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  permissionCase("a blocked SKILL.md is unreadable, and a true gap stays missing", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-manifest-")));
    const canonical = join(root, "canonical");
    const managed = join(canonical, "bailian-cli");
    const link = join(root, "host", "bailian-cli");
    try {
      mkdirSync(managed, { recursive: true });
      writeFileSync(join(managed, "SKILL.md"), "# ok\n", "utf8");
      mkdirSync(join(root, "host"), { recursive: true });
      symlinkSync(managed, link, "dir");
      expect(inspectEntry(link, canonical)).toBe("installed");
      chmodSync(managed, 0o000);
      expect(inspectEntry(link, canonical)).toBe("unreadable");
      chmodSync(managed, 0o755);
      // Removing the manifest returns a real missing_manifest, so the new branch did
      // not swallow the verdict it was meant to keep.
      rmSync(join(managed, "SKILL.md"));
      expect(inspectEntry(link, canonical)).toBe("missing_manifest");
    } finally {
      try {
        chmodSync(managed, 0o755);
      } catch {
        /* already open */
      }
      rmSync(root, { recursive: true, force: true });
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
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /** Write a crafted header so every format is covered without shipping binaries. */
  function binaryOf(build: (head: Buffer) => void, size = 512): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-bin-")));
    roots.push(root);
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
    // The last two are the 32-bit ids, and they keep their own names: 0x7 is i386
    // and 0xc is ARM, not the 64-bit x64 / arm64 the map used to hand out.
    expect(executableArchitectures(wide)).toEqual(["arm64", "x64", "ia32", "arm"]);
  });

  test("a 32-bit payload is not named as its 64-bit architecture", () => {
    // Reporting CPU_TYPE_X86 as `x64` made a 32-only binary look like a match on a
    // 64-bit host, so the wrong channel payload passed the check silently.
    const i386 = binaryOf((head) => {
      head.writeUInt32LE(0xfeedfacf, 0);
      head.writeUInt32LE(0x00000007, 4);
    });
    expect(executableArchitectures(i386)).toEqual(["ia32"]);
    expect(binaryArchVerdict(executableArchitectures(i386), "x64")).toBe("mismatch");
    const arm32 = binaryOf((head) => {
      head.writeUInt32LE(0xfeedfacf, 0);
      head.writeUInt32LE(0x0000000c, 4);
    });
    expect(executableArchitectures(arm32)).toEqual(["arm"]);
    expect(binaryArchVerdict(executableArchitectures(arm32), "arm64")).toBe("mismatch");
    // The 64-bit ids keep matching, so this is not a blanket failure.
    const x64 = binaryOf((head) => {
      head.writeUInt32LE(0xfeedfacf, 0);
      head.writeUInt32LE(0x01000007, 4);
    });
    expect(binaryArchVerdict(executableArchitectures(x64), "x64")).toBe("matched");
  });

  test("an unreadable architecture id yields no verdict, not a failed match", () => {
    // An invented label (`unknown-mach-o-12`) can never equal process.arch, so a
    // readable header with an unfamiliar cpu type was reported as a definite
    // mismatch and failed the whole check. Not knowing is not knowing it is wrong.
    const powerpc = binaryOf((head) => {
      head.writeUInt32LE(0xfeedfacf, 0);
      head.writeUInt32LE(0x00000012, 4);
    });
    expect(executableArchitectures(powerpc)).toBeUndefined();
    expect(binaryArchVerdict(executableArchitectures(powerpc), "arm64")).toBe("unreadable");
    const unknownElf = binaryOf((head) => {
      head[0] = 0x7f;
      head.write("ELF", 1, "latin1");
      head.writeUInt16LE(0x22, 18); // EM_IPPAARCH, not a channel we ship
    });
    expect(executableArchitectures(unknownElf)).toBeUndefined();
  });

  test("a fat table of only unknown ids yields no verdict", () => {
    // Silently dropping the unrecognised entries must not leave an empty list,
    // which would otherwise read as "carries no architecture we know about" and
    // still be judged against the host.
    const unknownFat = binaryOf((head) => {
      head.writeUInt32LE(0xbebafeca, 0);
      head.writeUInt32BE(2, 4);
      head.writeUInt32BE(0x00000012, 8);
      head.writeUInt32BE(0x00000018, 28);
    });
    expect(executableArchitectures(unknownFat)).toBeUndefined();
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

  test("the architecture verdict normalizes OS machine names and preserves unknowns", () => {
    for (const [machineName, nodeArch] of [
      ["x86_64", "x64"],
      ["AMD64", "x64"],
      ["aarch64", "arm64"],
      ["ARM64", "arm64"],
      ["i686", "ia32"],
    ] as const) {
      expect(binaryArchVerdict([nodeArch], machineName)).toBe("matched");
      expect(binaryArchVerdict([nodeArch === "x64" ? "arm64" : "x64"], machineName)).toBe(
        "mismatch",
      );
    }
    expect(binaryArchVerdict(["x64"], "riscv64")).toBe("unreadable");
    expect(binaryArchVerdict(undefined, "x86_64")).toBe("unreadable");
  });
});

describe("compat top-level verdict", () => {
  const localizeZh = (text: LocalizedText): string =>
    typeof text === "string" ? text : text["zh-CN"];

  test("version keeps a bilingual headline for live report consumers", () => {
    const expected = "2.18.2 (npm)";
    expect(checkVersion(BLANK_IDENTITY, BLANK_CONTEXT, localizeEn)).toMatchObject({
      headline: expected,
      headlineI18n: { "en-US": expected, "zh-CN": expected },
    });
  });

  test("a supported runtime keeps a bilingual compat headline", () => {
    const expected = `${process.platform} ${process.arch} · Node ${process.versions.node}`;
    expect(checkCompat(BLANK_IDENTITY, BLANK_CONTEXT, localizeEn)).toMatchObject({
      status: DoctorStatus.Pass,
      headline: expected,
      headlineI18n: { "en-US": expected, "zh-CN": expected },
    });
  });

  test("an unsupported Node version keeps the failure headline bilingual", () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.versions, "node")!;
    Object.defineProperty(process.versions, "node", { ...descriptor, value: "18.16.0" });
    try {
      const expected = `${process.platform} ${process.arch} · Node 18.16.0 (< 18.17.0)`;
      expect(checkCompat(BLANK_IDENTITY, BLANK_CONTEXT, localizeZh)).toMatchObject({
        status: DoctorStatus.Fail,
        headline: expected,
        headlineI18n: { "en-US": expected, "zh-CN": expected },
      });
    } finally {
      Object.defineProperty(process.versions, "node", descriptor);
    }
  });

  const executableArchesForMismatch = executableArchitectures(process.execPath);
  const mismatchedArchitecture = (["x86_64", "arm64", "i386"] as const).find(
    (host) => binaryArchVerdict(executableArchesForMismatch, host) === "mismatch",
  );
  test.runIf(mismatchedArchitecture !== undefined)(
    "an architecture mismatch never mixes localized detail into the English headline",
    () => {
      const actualHost = machine();
      vi.mocked(machine).mockReturnValue(mismatchedArchitecture!);
      try {
        const report = checkCompat(
          BLANK_IDENTITY,
          { ...BLANK_CONTEXT, installMethod: "binary" },
          localizeZh,
        );
        expect(report.status).toBe(DoctorStatus.Fail);
        expect(report.headline).toContain(mismatchedArchitecture);
        expect(report.headlineI18n?.["zh-CN"]).toBe(report.headline);
        expect(report.headlineI18n?.["en-US"]).toContain("executable carries");
        expect(report.headlineI18n?.["en-US"]).not.toContain("可执行文件");
        expect(report.subchecks?.[0]).not.toHaveProperty("detailI18n");
      } finally {
        vi.mocked(machine).mockReturnValue(actualHost);
      }
    },
  );

  test.each([
    [["x64"], "x86_64", "matched"],
    [["arm64"], "amd64", "mismatch"],
    [["x64", "arm64"], "i386", "mismatch"],
  ] as const)("architecture verdict %j on %s is %s", (arches, host, expected) => {
    expect(binaryArchVerdict(arches, host)).toBe(expected);
  });

  test("the host architecture comes from the OS rather than the Node ABI", () => {
    const actualHost = machine();
    const simulatedHost = "riscv64" as ReturnType<typeof machine>;
    vi.mocked(machine).mockReturnValue(simulatedHost);
    try {
      const report = checkCompat(
        BLANK_IDENTITY,
        { ...BLANK_CONTEXT, installMethod: "binary" },
        localizeEn,
      );
      expect(report.status).toBe(DoctorStatus.Unknown);
      expect(report.subchecks?.[0]?.detail).toContain(`host architecture ${simulatedHost}`);
    } finally {
      vi.mocked(machine).mockReturnValue(actualHost);
    }
  });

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
  test("a zero overall budget leaves PATH entries unexamined", async () => {
    const savedPath = process.env.PATH;
    try {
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

  test("an aborted parent signal leaves remaining PATH entries unexamined", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-abort-")));
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = [root, join(root, "not-reached")].join(delimiter);
      const scan = await scanPathHits(["bl"], 250, 2000, AbortSignal.abort());
      expect(scan).toEqual({
        hits: [],
        skipped: [],
        unexamined: [root, join(root, "not-reached")],
        versions: {},
        targets: {},
        versionsComplete: false,
      });
    } finally {
      process.env.PATH = savedPath;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("filesystem failures never become unhandled rejections", async () => {
    const seen: unknown[] = [];
    const note = (reason: unknown): void => {
      seen.push(reason);
    };
    process.on("unhandledRejection", note);
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = ["/usr/bin", "/bin", "/etc", "/tmp"].join(":");
      await scanPathHits(["bl"], 250, 50);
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

  test.runIf(process.platform !== "win32")(
    "POSIX PATH hits must be executable regular files",
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-posix-path-")));
      const executableDir = join(root, "executable");
      const plainDir = join(root, "plain");
      const directoryDir = join(root, "directory");
      mkdirSync(executableDir);
      mkdirSync(plainDir);
      mkdirSync(join(directoryDir, "bl"), { recursive: true });
      const executable = join(executableDir, "bl");
      writeFileSync(executable, "#!/bin/sh\n");
      chmodSync(executable, 0o755);
      const plain = join(plainDir, "bl");
      writeFileSync(plain, "not executable\n");
      chmodSync(plain, 0o644);
      const savedPath = process.env.PATH;
      try {
        process.env.PATH = [plainDir, directoryDir, executableDir].join(delimiter);
        const scan = await scanPathHits(["bl"]);
        expect(scan.hits).toEqual([executable]);
        expect(scan.skipped).toEqual([]);
      } finally {
        process.env.PATH = savedPath;
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  test("Windows PATH candidates follow PATHEXT order", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-win-path-")));
    try {
      const cmd = join(root, "bl.CMD");
      const exe = join(root, "bl.EXE");
      writeFileSync(cmd, "@echo off\n");
      writeFileSync(exe, "binary\n");
      const scan = await scanPathHitsInProcess(
        {
          path: root,
          pathext: ".CMD;.EXE",
          platform: "win32",
          binNames: ["bl"],
          entry: process.execPath,
          npmPackage: "bailian-cli",
          perDirTimeoutMs: 250,
          totalBudgetMs: 2000,
        },
        () => {},
      );
      expect(scan.hits).toEqual([cmd]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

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
