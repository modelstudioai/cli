import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ContextEngine, SequentialQueue } from "../src/engine/index.ts";

describe("ContextEngine & SequentialQueue (Phase 1 local loop)", () => {
  const dirs: string[] = [];
  const makeEngine = () => {
    const dir = mkdtempSync(join(tmpdir(), "pctx-engine-"));
    dirs.push(dir);
    return new ContextEngine({ home: dir });
  };

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("serializes concurrent writes and deduplicates identical jobKeys", async () => {
    const queue = new SequentialQueue();
    const order: string[] = [];

    const p1 = queue.enqueue("job-a", async () => {
      await new Promise((r) => setTimeout(r, 25));
      order.push("a");
      return "res-a";
    });
    const p1Dup = queue.enqueue("job-a", async () => {
      order.push("a-dup-should-not-run");
      return "dup";
    });
    const p2 = queue.enqueue("job-b", async () => {
      order.push("b");
      return "res-b";
    });

    const [r1, r1Dup, r2] = await Promise.all([p1, p1Dup, p2]);
    expect(r1).toBe("res-a");
    expect(r1Dup).toBe("res-a");
    expect(r2).toBe("res-b");
    expect(order).toEqual(["a", "b"]);
  });

  it("implements T1 local BM25, T0 cache hit, progressive cropping, and BFF expand", async () => {
    const engine = makeEngine();

    // 1. Short fact (<= 240 chars) -> returned verbatim
    await engine.curate({
      kind: "wiki",
      title: "JWT Timeout",
      text: "JWT access token expires in 24h; refresh token expires in 14d.",
      scope: "default",
    });

    // 2. Skill -> catalog only in query, full body via skillUse/expand
    const skillRes = await engine.curate({
      kind: "skill",
      title: "release-checklist",
      skillName: "Release Checklist",
      skillDescription: "Mandatory checklist before publishing npm packages",
      skillTags: ["release", "npm"],
      text: "Step 1: Run vp check.\nStep 2: Run full test suite.\nStep 3: Verify changelog dates.\n".repeat(
        8,
      ),
      scope: "default",
    });

    // 3. Long note (> 240 chars) -> preview + expandable
    const longRes = await engine.curate({
      kind: "wiki",
      title: "Gateway Architecture Deep Dive",
      summary: "Gateway enforces per-project whitelist and rate limits",
      text: "Detailed gateway architecture note. ".repeat(30),
      scope: "default",
    });

    // 4. Private note -> invisible to claude-code host profile
    await engine.curate({
      kind: "personal",
      title: "Private Bank Note",
      text: "Personal private finance reminder for weekend.",
      scope: "private",
      host: "desktop",
    });

    // Profile warm-up includes skill catalog without full body
    const prof = await engine.profile({ host: "claude-code" });
    expect(prof.catalog.skills.some((s) => s.id === skillRes.id)).toBe(true);
    expect(prof.scopes).toEqual(["default"]);

    // Query short fact -> T1 verbatim
    const q1 = await engine.query({ query: "JWT access token", host: "claude-code" });
    expect(q1.tier).toBe("T1");
    expect(q1.items[0]?.expandable).toBe(false);
    expect(q1.items[0]?.content).toContain("24h");

    // Watcher echo right after internal curate/reindex does not wipe T0 cache
    engine.reindex({ fromWatcher: true });

    // Repeat query -> T0 cache hit
    const q1Cached = await engine.query({ query: "JWT access token", host: "claude-code" });
    expect(q1Cached.tier).toBe("T0");

    // Query skill -> catalog only, expandable=true
    const qSkill = await engine.query({ query: "Release Checklist npm", host: "claude-code" });
    const hitSkill = qSkill.items.find((i) => i.id === skillRes.id);
    expect(hitSkill?.expandable).toBe(true);
    expect(hitSkill?.skill?.name).toBe("Release Checklist");
    expect(hitSkill?.content).toBeUndefined();

    const expandedSkill = await engine.skillUse(skillRes.id, { host: "claude-code" });
    expect(expandedSkill.content).toContain("Step 1: Run vp check.");

    // Query long note -> preview only, then expand from BFF cache
    const qLong = await engine.query({ query: "Gateway Architecture", host: "claude-code" });
    const hitLong = qLong.items.find((i) => i.id === longRes.id);
    expect(hitLong?.expandable).toBe(true);
    expect(hitLong?.preview).toContain("whitelist");
    const [expandedLong] = await engine.expand([longRes.id], { host: "claude-code" });
    expect(expandedLong?.found).toBe(true);
    expect(expandedLong?.content?.length).toBeGreaterThan(240);

    // Private scope blocked for claude-code
    await expect(
      engine.query({ query: "Private Bank", host: "claude-code", scope: "private" }),
    ).rejects.toThrow(/not permitted/);
    const qNoLeak = await engine.query({ query: "Private Bank", host: "claude-code" });
    expect(qNoLeak.items).toHaveLength(0);

    // Traces recorded in sidecar
    expect(engine.getTraces().length).toBeGreaterThanOrEqual(4);
  });
});
