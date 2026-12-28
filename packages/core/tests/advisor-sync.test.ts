import { httpTransport } from "../src/client/transport.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { withIsolatedHome } from "./helpers/isolation.ts";
import { buildTarBr } from "./helpers/skill-archive.ts";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { maybeSyncWikiData } from "../src/advisor/sync.ts";
import { readSkillLock } from "../src/skills/lock.ts";

const WIKI_SKILL_NAME = "bailian-docs-llm-wiki";
const CONTENT_HASH = `sha256:${"a".repeat(64)}`;

/** Same fingerprint rule as core skills/extract.ts computeDirContentHash */
function expectedHashOf(files: Record<string, string>): string {
  const hash = createHash("sha256");
  for (const rel of Object.keys(files).sort()) {
    hash.update(rel);
    hash.update(Buffer.from(files[rel]));
  }
  return `sha256:${hash.digest("hex")}`;
}

/** Stub the registry fetch to serve a wiki entry with the given fingerprint */
function stubRegistryIndex() {
  const fetchMock = vi.fn(async () =>
    Response.json({
      skills: {
        [WIKI_SKILL_NAME]: { contentHash: CONTENT_HASH, publishedAt: "2026-08-01 10:00:00" },
      },
    }),
  );
  vi.spyOn(httpTransport, "fetch").mockImplementation(fetchMock);
  return fetchMock;
}

/** Seed what postinstall leaves behind: canonical data + expired state + lock entry WITHOUT links */
function seedPostinstallState(configDir: string): void {
  const catalogDir = join(configDir, "skills", WIKI_SKILL_NAME);
  mkdirSync(join(catalogDir, "models"), { recursive: true });
  writeFileSync(join(catalogDir, "models", "models.jsonl"), "{}\n");
  writeFileSync(join(catalogDir, "SKILL.md"), "---\nname: wiki\ndescription: docs\n---\n");
  // State older than the 12h throttle so the hash-hit branch is reached
  writeFileSync(
    join(configDir, "wiki-sync-state.json"),
    JSON.stringify({ lastChecked: Date.now() - 13 * 3600_000, contentHash: CONTENT_HASH }),
  );
  writeFileSync(
    join(configDir, "skills", "skill-lock.json"),
    JSON.stringify({
      version: 1,
      skills: {
        [WIKI_SKILL_NAME]: {
          contentHash: CONTENT_HASH,
          installedAt: "2026-08-01T00:00:00.000Z",
          sourceType: "oss",
        },
      },
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("advisor sync: hash-hit neither fans out nor rewrites the lock", async () => {
  await withIsolatedHome(async (home) => {
    seedPostinstallState(process.env.BAILIAN_CONFIG_DIR!);
    mkdirSync(join(home, ".claude"), { recursive: true });
    const lockPath = join(process.env.BAILIAN_CONFIG_DIR!, "skills", "skill-lock.json");
    const lockBefore = readFileSync(lockPath, "utf-8");
    const fetchMock = stubRegistryIndex();

    const updated = await maybeSyncWikiData();

    // Content unchanged → only the throttle state moves on; agent dirs and lock stay untouched
    expect(updated).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readFileSync(lockPath, "utf-8")).toBe(lockBefore);
    expect(existsSync(join(home, ".claude", "skills", WIKI_SKILL_NAME))).toBe(false);

    // Second run: fresh throttle → no fetch
    await maybeSyncWikiData();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

test("advisor sync: content change updates the canonical copy without agent fan-out", async () => {
  await withIsolatedHome(async (home) => {
    seedPostinstallState(process.env.BAILIAN_CONFIG_DIR!);
    mkdirSync(join(home, ".claude"), { recursive: true });
    // A link recorded by an explicit `bl skill add` must survive the silent refresh
    const existingLink = join(home, ".claude", "skills", WIKI_SKILL_NAME);
    const lockPath = join(process.env.BAILIAN_CONFIG_DIR!, "skills", "skill-lock.json");
    const lockContent = JSON.parse(readFileSync(lockPath, "utf-8"));
    lockContent.skills[WIKI_SKILL_NAME].links = [existingLink];
    writeFileSync(lockPath, JSON.stringify(lockContent));

    const files = {
      "SKILL.md": "---\nname: wiki\ndescription: docs\n---\n",
      "models/models.jsonl": "{}\n",
    };
    const nextHash = expectedHashOf(files);
    const archive = await buildTarBr(files);
    const fetchMock = vi.fn(async (input: Request | string | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.endsWith("/index.json")
        ? Response.json({
            skills: {
              [WIKI_SKILL_NAME]: {
                contentHash: nextHash,
                publishedAt: "2026-08-02 10:00:00",
              },
            },
          })
        : new Response(new Uint8Array(archive));
    });
    vi.spyOn(httpTransport, "fetch").mockImplementation(fetchMock);

    const updated = await maybeSyncWikiData();

    expect(updated).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const locked = readSkillLock().skills[WIKI_SKILL_NAME];
    expect(locked?.contentHash).toBe(nextHash);
    expect(locked?.links).toEqual([existingLink]);
    expect(existsSync(join(home, ".claude", "skills", WIKI_SKILL_NAME))).toBe(false);
  });
});
