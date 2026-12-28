import { httpTransport } from "../src/client/transport.ts";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildTarBr } from "./helpers/skill-archive.ts";
import { withIsolatedHome } from "./helpers/isolation.ts";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { BailianError } from "../src/errors/base.ts";
import type { AgentTarget } from "../src/skills/agents.ts";
import { atomicSwap, isSafeEntryName } from "../src/skills/extract.ts";
import { installSkillFromBuffer, installSkillWithFanout } from "../src/skills/installer.ts";
import { getSkillsDir } from "../src/skills/lock.ts";
import { downloadSkillAsset, fetchSkillsIndex } from "../src/skills/registry.ts";

/** rmSync wrapped in a spy so tests can simulate host deletion guards (e.g. safe-delete) */
const fsMocks = vi.hoisted(() => ({
  cpSync: vi.fn(),
  symlinkSync: vi.fn(),
  renameSync: vi.fn(),
  rmSync: vi.fn(),
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  fsMocks.cpSync.mockImplementation(actual.cpSync);
  fsMocks.symlinkSync.mockImplementation(actual.symlinkSync);
  fsMocks.renameSync.mockImplementation(actual.renameSync);
  fsMocks.rmSync.mockImplementation(actual.rmSync);
  return { ...actual, ...fsMocks };
});

/** Run in an isolated temp config dir, restore env afterwards. */
async function inTempConfigDir(fn: () => Promise<void>): Promise<void> {
  const saved = process.env.BAILIAN_CONFIG_DIR;
  const dir = mkdtempSync(join(tmpdir(), "bl-skill-install-"));
  process.env.BAILIAN_CONFIG_DIR = dir;
  try {
    await fn();
  } finally {
    if (saved === undefined) delete process.env.BAILIAN_CONFIG_DIR;
    else process.env.BAILIAN_CONFIG_DIR = saved;
    rmSync(dir, { recursive: true, force: true });
  }
}

const VALID_SKILL_MD = "---\nname: demo\ndescription: demo skill\n---\n\n# Demo v1\n";

test("installer: valid archive installs to canonical and returns metadata", async () => {
  await inTempConfigDir(async () => {
    const buf = await buildTarBr({
      "SKILL.md": VALID_SKILL_MD,
      "references/usage.md": "# usage\n",
    });
    const installed = await installSkillFromBuffer("demo", buf);
    expect(installed).toMatchObject({
      name: "demo",
      meta: { name: "demo", description: "demo skill" },
    });
    expect(readFileSync(join(getSkillsDir(), "demo", "SKILL.md"), "utf-8")).toBe(VALID_SKILL_MD);
    expect(existsSync(join(getSkillsDir(), "demo", "references", "usage.md"))).toBe(true);
    // No temp/backup dirs left behind
    expect(readdirSync(getSkillsDir()).filter((e) => e !== "demo")).toEqual([]);
  });
});

test("installer: reinstall atomically swaps, no old files left behind", async () => {
  await inTempConfigDir(async () => {
    await installSkillFromBuffer(
      "demo",
      await buildTarBr({ "SKILL.md": VALID_SKILL_MD, "old-only.md": "v1\n" }),
    );
    const v2 = "---\nname: demo\ndescription: demo skill v2\n---\n";
    await installSkillFromBuffer("demo", await buildTarBr({ "SKILL.md": v2 }));
    expect(readFileSync(join(getSkillsDir(), "demo", "SKILL.md"), "utf-8")).toBe(v2);
    expect(existsSync(join(getSkillsDir(), "demo", "old-only.md"))).toBe(false);
  });
});

test("installer: blocked Windows root rename falls back to in-place reconciliation", async () => {
  const root = mkdtempSync(join(tmpdir(), "bl-skill-swap-"));
  const destDir = join(root, "demo");
  const tmpDir = join(root, ".tmp-demo");
  mkdirSync(join(destDir, "stale"), { recursive: true });
  mkdirSync(join(tmpDir, "references"), { recursive: true });
  writeFileSync(join(destDir, "SKILL.md"), "old\n");
  writeFileSync(join(destDir, "stale", "old.md"), "old\n");
  writeFileSync(join(tmpDir, "SKILL.md"), "new\n");
  writeFileSync(join(tmpDir, "references", "usage.md"), "new reference\n");

  fsMocks.renameSync.mockImplementationOnce(() => {
    throw Object.assign(new Error("directory is locked"), { code: "EPERM" });
  });
  atomicSwap(tmpDir, destDir, { allowInPlaceFallback: true });

  expect(readFileSync(join(destDir, "SKILL.md"), "utf-8")).toBe("new\n");
  expect(readFileSync(join(destDir, "references", "usage.md"), "utf-8")).toBe("new reference\n");
  expect(existsSync(join(destDir, "stale"))).toBe(false);
  expect(readdirSync(root).filter((entry) => entry.includes(".old-"))).toEqual([]);
  rmSync(root, { recursive: true, force: true });
});

test("installer: blocked Windows rename restores the old files on commit failure", async () => {
  await withIsolatedHome(async (home) => {
    const dest = join(home, "demo");
    const next = join(home, "staged");
    mkdirSync(dest);
    mkdirSync(next);
    writeFileSync(join(dest, "SKILL.md"), "old");
    writeFileSync(join(next, "SKILL.md"), "new");
    fsMocks.renameSync.mockImplementationOnce(() => {
      throw Object.assign(new Error("directory is locked"), { code: "EPERM" });
    });
    expect(() =>
      atomicSwap(next, dest, {
        allowInPlaceFallback: true,
        afterSwap() {
          expect(readFileSync(join(dest, "SKILL.md"), "utf8")).toBe("new");
          throw new Error("lock write failed");
        },
      }),
    ).toThrow("lock write failed");
    expect(readFileSync(join(dest, "SKILL.md"), "utf8")).toBe("old");
    expect(readdirSync(home).filter((entry) => entry.includes(".old-"))).toEqual([]);
  });
});

test("installer: tar-slip entry → rejected and canonical not written", async () => {
  await inTempConfigDir(async () => {
    const buf = await buildTarBr({ "SKILL.md": VALID_SKILL_MD, "../evil.txt": "pwned\n" });
    await expect(installSkillFromBuffer("demo", buf)).rejects.toThrow(/unsafe tar entry/);
    expect(existsSync(join(getSkillsDir(), "demo"))).toBe(false);
    expect(existsSync(join(process.env.BAILIAN_CONFIG_DIR!, "evil.txt"))).toBe(false);
  });
});

test("installer: backslash entry names rejected (Windows tar-slip vector)", async () => {
  await inTempConfigDir(async () => {
    const buf = await buildTarBr({
      "SKILL.md": VALID_SKILL_MD,
      "foo\\..\\evil.txt": "pwned\n",
    });
    await expect(installSkillFromBuffer("demo", buf)).rejects.toThrow(/unsafe tar entry/);
    expect(existsSync(join(getSkillsDir(), "demo"))).toBe(false);
  });
});

test("installer: rejects a skill that would exceed a Windows agent path before swapping", async () => {
  await inTempConfigDir(async () => {
    await installSkillFromBuffer("demo", await buildTarBr({ "SKILL.md": VALID_SKILL_MD }));
    const longRoot = join("C:\\Users\\demo\\.agent\\skills", "x".repeat(230), "demo");
    const updated = "---\nname: demo\ndescription: updated\n---\n";

    await expect(
      installSkillFromBuffer("demo", await buildTarBr({ "SKILL.md": updated }), undefined, [
        longRoot,
      ]),
    ).rejects.toThrow(/Windows-incompatible path/);

    expect(readFileSync(join(getSkillsDir(), "demo", "SKILL.md"), "utf-8")).toBe(VALID_SKILL_MD);
  });
});

test("extract: entry name safety rules", async () => {
  expect(isSafeEntryName("SKILL.md")).toBe(true);
  expect(isSafeEntryName("references/usage.md")).toBe(true);
  expect(isSafeEntryName("../evil")).toBe(false);
  expect(isSafeEntryName("a/../../evil")).toBe(false);
  expect(isSafeEntryName("/abs/path")).toBe(false);
  expect(isSafeEntryName("C:/windows")).toBe(false);
  // Backslashes: drive-root escape and "\.." expansion on Windows
  expect(isSafeEntryName("foo\\bar")).toBe(false);
  expect(isSafeEntryName("\\evil")).toBe(false);
  expect(isSafeEntryName("foo\\..\\evil")).toBe(false);
  expect(isSafeEntryName("nul\0byte")).toBe(false);
});

test("installer: SKILL.md validation fails → previously installed version preserved as-is", async () => {
  await inTempConfigDir(async () => {
    await installSkillFromBuffer("demo", await buildTarBr({ "SKILL.md": VALID_SKILL_MD }));
    const bad = await buildTarBr({ "README.md": "no skill md\n" });
    await expect(installSkillFromBuffer("demo", bad)).rejects.toThrow(BailianError);
    // Old version untouched, temp dir cleaned up
    expect(readFileSync(join(getSkillsDir(), "demo", "SKILL.md"), "utf-8")).toBe(VALID_SKILL_MD);
    expect(readdirSync(getSkillsDir()).filter((e) => e !== "demo")).toEqual([]);
  });
});

test("installer: invalid skill name rejected outright", async () => {
  await inTempConfigDir(async () => {
    const buf = await buildTarBr({ "SKILL.md": VALID_SKILL_MD });
    await expect(installSkillFromBuffer("../escape", buf)).rejects.toThrow(/Invalid skill name/);
  });
});

/** Same accumulation as publisher computeContentHash: sorted rel path + bytes */
function expectedHashOf(files: Record<string, string>): string {
  const hash = createHash("sha256");
  for (const rel of Object.keys(files).sort()) {
    hash.update(rel);
    hash.update(Buffer.from(files[rel]));
  }
  return `sha256:${hash.digest("hex")}`;
}

test("installer: matching contentHash passes integrity check", async () => {
  await inTempConfigDir(async () => {
    const files = { "SKILL.md": VALID_SKILL_MD, "references/usage.md": "# usage\n" };
    const installed = await installSkillFromBuffer(
      "demo",
      await buildTarBr(files),
      expectedHashOf(files),
    );
    expect(installed.name).toBe("demo");
    expect(existsSync(join(getSkillsDir(), "demo", "SKILL.md"))).toBe(true);
  });
});

test("installer: contentHash mismatch → rejected, previous install preserved", async () => {
  await inTempConfigDir(async () => {
    await installSkillFromBuffer("demo", await buildTarBr({ "SKILL.md": VALID_SKILL_MD }));
    const tampered = await buildTarBr({ "SKILL.md": VALID_SKILL_MD, "extra.md": "tampered\n" });
    await expect(
      installSkillFromBuffer("demo", tampered, expectedHashOf({ "SKILL.md": VALID_SKILL_MD })),
    ).rejects.toThrow(/integrity check/);
    // Old version untouched, temp dir cleaned up
    expect(readFileSync(join(getSkillsDir(), "demo", "SKILL.md"), "utf-8")).toBe(VALID_SKILL_MD);
    expect(existsSync(join(getSkillsDir(), "demo", "extra.md"))).toBe(false);
    expect(readdirSync(getSkillsDir()).filter((e) => e !== "demo")).toEqual([]);
  });
});

// ---- installSkillWithFanout: download + install + fan-out + lock entry in one workflow ----

/** Stub the transport to serve the given archive for any asset URL. */
function stubAssetDownload(tarBrBuffer: Buffer): void {
  vi.spyOn(httpTransport, "fetch").mockImplementation(
    vi.fn(async () => new Response(new Uint8Array(tarBrBuffer))),
  );
}

function fakeAgent(id: string, baseDir: string): AgentTarget {
  return {
    id,
    displayName: id,
    skillsDir: join(baseDir, id, "skills"),
    detectDirs: [join(baseDir, id)],
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("fanout install: downloads, links agents, and builds lock entry with merged ledger", async () => {
  await inTempConfigDir(async () => {
    const configDir = process.env.BAILIAN_CONFIG_DIR!;
    const files = { "SKILL.md": VALID_SKILL_MD };
    stubAssetDownload(await buildTarBr(files));
    const agent = fakeAgent("claude-code", configDir);
    // Recorded path of an agent absent from this run: must survive into the merged ledger
    const orphanPath = join(configDir, "gone-agent", "skills", "demo");

    const record = await installSkillWithFanout(
      "demo",
      { contentHash: expectedHashOf(files), publishedAt: "2026-08-01 10:00:00" },
      [agent],
      [orphanPath],
    );

    expect(record.linkedAgents).toEqual(["claude-code"]);
    const linkPath = join(agent.skillsDir, "demo");
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
    expect(record.lockEntry).toMatchObject({
      contentHash: expectedHashOf(files),
      publishedAt: "2026-08-01 10:00:00",
      sourceType: "oss",
    });
    expect(record.lockEntry.links).toContain(linkPath);
    expect(record.lockEntry.links).toContain(orphanPath);
  });
});

test.each(["download", "prepared"])(
  "fanout install: a rejected pre-swap check preserves the original and cleans up (%s)",
  async (source) => {
    await withIsolatedHome(async (home) => {
      const agent = fakeAgent("claude-code", home);
      const canonical = join(getSkillsDir(), "demo");
      mkdirSync(canonical, { recursive: true });
      writeFileSync(join(canonical, "SKILL.md"), "user edit");
      const files = { "SKILL.md": VALID_SKILL_MD };
      const prepared = source === "prepared" ? join(home, "prepared") : undefined;
      if (prepared) {
        mkdirSync(prepared);
        writeFileSync(join(prepared, "SKILL.md"), VALID_SKILL_MD);
      } else stubAssetDownload(await buildTarBr(files));
      const beforeSwap = vi.fn(() => {
        expect(readFileSync(join(canonical, "SKILL.md"), "utf8")).toBe("user edit");
        throw new Error("local changes");
      });
      await expect(
        installSkillWithFanout(
          "demo",
          { contentHash: expectedHashOf(files) },
          [agent],
          [],
          undefined,
          prepared,
          { beforeSwap },
        ),
      ).rejects.toThrow("local changes");
      expect(beforeSwap).toHaveBeenCalledOnce();
      expect(readdirSync(getSkillsDir())).toEqual(["demo"]);
      expect(readFileSync(join(canonical, "SKILL.md"), "utf8")).toBe("user edit");
      expect(existsSync(agent.skillsDir)).toBe(false);
    });
  },
);

test("fanout install: preserved links see the update without acquiring new ownership", async () => {
  await withIsolatedHome(async (home) => {
    const outer = fakeAgent("claude-code", home);
    const middle = fakeAgent("universal", home);
    const fresh = fakeAgent("cursor", home);
    const canonical = join(getSkillsDir(), "demo");
    const shared = join(middle.skillsDir, "demo");
    const external = join(outer.skillsDir, "demo");
    mkdirSync(canonical, { recursive: true });
    writeFileSync(join(canonical, "SKILL.md"), "old");
    mkdirSync(middle.skillsDir, { recursive: true });
    mkdirSync(outer.skillsDir, { recursive: true });
    symlinkSync(canonical, shared, "junction");
    symlinkSync(shared, external, "junction");
    const original = readlinkSync(external);
    const files = { "SKILL.md": VALID_SKILL_MD };
    stubAssetDownload(await buildTarBr(files));
    const record = await installSkillWithFanout(
      "demo",
      { contentHash: expectedHashOf(files) },
      [outer, fresh, middle],
      [shared],
      undefined,
      undefined,
      { preserveLinks: new Set([external, shared]) },
    );
    expect(readlinkSync(external)).toBe(original);
    expect(readFileSync(join(external, "SKILL.md"), "utf8")).toBe(VALID_SKILL_MD);
    expect(record.linkedAgents).toEqual([outer.id, fresh.id, middle.id]);
    expect(record.linkResults.map((result) => result.path)).toEqual([
      external,
      join(fresh.skillsDir, "demo"),
      shared,
    ]);
    expect(record.lockEntry.links).toEqual([join(fresh.skillsDir, "demo"), shared]);
  });
});

test("fanout install: a failed copy fallback leaves no partial agent directory", async () => {
  await withIsolatedHome(async (home) => {
    const agent = fakeAgent("cursor", home);
    stubAssetDownload(await buildTarBr({ "SKILL.md": VALID_SKILL_MD }));
    fsMocks.symlinkSync.mockImplementationOnce(() => {
      throw new Error("symlinks disabled");
    });
    fsMocks.cpSync.mockImplementationOnce((_source, destination) => {
      mkdirSync(destination, { recursive: true });
      writeFileSync(join(destination, "partial"), "unfinished");
      throw new Error("out of space");
    });
    const record = await installSkillWithFanout("demo", {}, [agent]);
    expect(record.linkResults).toMatchObject([{ mode: "skipped", reason: "out of space" }]);
    expect(readdirSync(agent.skillsDir)).toEqual([]);
  });
});

test("fanout install: download failure exhausts retries and leaves no canonical dir", async () => {
  await inTempConfigDir(async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));
    vi.spyOn(httpTransport, "fetch").mockImplementation(fetchMock);
    await expect(
      installSkillWithFanout("demo", { contentHash: "sha256:whatever" }, []),
    ).rejects.toThrow(BailianError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(existsSync(join(getSkillsDir(), "demo"))).toBe(false);
  });
});

// ---- host deletion guards (safe-delete): backup cleanup must not fail a completed install ----

const GUARD_ERROR =
  '[safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED] {"count":1583,"threshold":500}';

test("installer: guard blocking backup deletion does not fail the install", async () => {
  await inTempConfigDir(async () => {
    await installSkillFromBuffer("demo", await buildTarBr({ "SKILL.md": VALID_SKILL_MD }));
    fsMocks.rmSync.mockImplementationOnce(() => {
      throw new Error(GUARD_ERROR);
    });
    const v2 = "---\nname: demo\ndescription: demo skill v2\n---\n";
    const installed = await installSkillFromBuffer("demo", await buildTarBr({ "SKILL.md": v2 }));
    expect(installed.name).toBe("demo");
    expect(readFileSync(join(getSkillsDir(), "demo", "SKILL.md"), "utf-8")).toBe(v2);
    // The blocked backup stays on disk but is inert (status scans ignore .old-*)
    const leftovers = readdirSync(getSkillsDir()).filter((entry) => entry.startsWith("demo.old-"));
    expect(leftovers).toHaveLength(1);
  });
});

test("installer: temp cleanup failure does not mask the original error", async () => {
  await inTempConfigDir(async () => {
    fsMocks.rmSync.mockImplementationOnce(() => {
      throw new Error(GUARD_ERROR);
    });
    const buf = await buildTarBr({ "SKILL.md": VALID_SKILL_MD, "../evil.txt": "pwned\n" });
    await expect(installSkillFromBuffer("demo", buf)).rejects.toThrow(/unsafe tar entry/);
  });
});

// ---- registry retry policy ----

test("registry: index fetch retries transient failures and succeeds", async () => {
  const indexPayload = { skills: { demo: { contentHash: "sha256:abc" } } };
  const fetchMock = vi.fn(async () => {
    if (fetchMock.mock.calls.length < 3) throw new Error("network down");
    return Response.json(indexPayload);
  });
  vi.spyOn(httpTransport, "fetch").mockImplementation(fetchMock);
  const index = await fetchSkillsIndex(1000);
  expect(index.skills.demo.contentHash).toBe("sha256:abc");
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test("registry: attempts=1 keeps the silent channel fail-fast", async () => {
  const fetchMock = vi.fn(async () => {
    throw new Error("network down");
  });
  vi.spyOn(httpTransport, "fetch").mockImplementation(fetchMock);
  await expect(fetchSkillsIndex(1000, 1)).rejects.toThrow(BailianError);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("registry: asset download retries transient HTTP errors", async () => {
  const fetchMock = vi.fn(async () => {
    if (fetchMock.mock.calls.length === 1) return new Response(null, { status: 503 });
    return new Response(new Uint8Array([1, 2, 3]));
  });
  vi.spyOn(httpTransport, "fetch").mockImplementation(fetchMock);
  const buffer = await downloadSkillAsset("demo");
  expect([...buffer]).toEqual([1, 2, 3]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
