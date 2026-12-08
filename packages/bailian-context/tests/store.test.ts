import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  initPctxHome,
  LocalMemoryIndex,
  MarkdownStore,
  SidecarStore,
  StateStore,
  tokenizeText,
} from "../src/store/index.ts";

describe("local store, BM25 index, wikilink graph & sidecar", () => {
  const dirs: string[] = [];
  const makeHome = () => {
    const dir = mkdtempSync(join(tmpdir(), "pctx-store-"));
    dirs.push(dir);
    initPctxHome({ home: dir });
    return dir;
  };

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("tokenizes CJK phrases, English words, and camelCase/snake_case symbols", () => {
    const tokens = tokenizeText("百炼记忆库 memory_library_id getUserProfile");
    expect(tokens).toContain("百炼");
    expect(tokens).toContain("记忆");
    expect(tokens).toContain("memory");
    expect(tokens).toContain("library");
    expect(tokens).toContain("user");
    expect(tokens).toContain("profile");
  });

  it("ranks bilingual BM25 hits, traverses wikilinks, and enforces bi-temporal bounds", () => {
    const home = makeHome();
    const md = new MarkdownStore(home);

    const oldDoc = md.writeDigestEntry({
      id: "release-v1",
      kind: "wiki",
      title: "发布排期 V1",
      summary: "原定周五发布百炼网关",
      content: "百炼网关原定周五发布，参见 [[digest/procedure/release-sop]]。",
      scope: "default",
      validFrom: "2026-12-01T00:00:00Z",
      validUntil: "2026-12-05T00:00:00Z",
      supersededBy: "release-v2",
      fileName: "release-v1",
    });
    expect(oldDoc.frontmatter.valid_until).toBe("2026-12-05T00:00:00Z");

    md.writeDigestEntry({
      id: "release-v2",
      kind: "wiki",
      title: "发布排期 V2",
      summary: "改为周三发布百炼网关",
      content: "百炼网关发布日期改为周三，详见 [[digest/procedure/release-sop]]。",
      scope: "default",
      validFrom: "2026-12-05T00:00:00Z",
      fileName: "release-v2",
    });

    md.writeDigestEntry({
      id: "release-sop",
      kind: "procedure",
      title: "Release SOP",
      summary: "发版前必须跑 vp check 和 smoke test",
      content: "Run vp check and smoke tests before release.",
      scope: "default",
      fileName: "release-sop",
    });

    const index = new LocalMemoryIndex();
    index.rebuild(md.listAllDocuments());

    // Default query hides superseded release-v1
    const activeHits = index.search("百炼网关发布", { allowedScopes: ["default"] });
    expect(activeHits.map((h) => h.doc.id)).toContain("release-v2");
    expect(activeHits.map((h) => h.doc.id)).not.toContain("release-v1");

    // Historical asOf query finds release-v1
    const pastHits = index.search("百炼网关发布", {
      allowedScopes: ["default"],
      asOf: "2026-12-03T12:00:00Z",
    });
    expect(pastHits.map((h) => h.doc.id)).toContain("release-v1");
    expect(pastHits.map((h) => h.doc.id)).not.toContain("release-v2");

    // Wikilink traversal
    const graph = index.traverse("release-v2", ["default"], 1);
    expect(graph.root?.id).toBe("release-v2");
    expect(graph.neighbors.map((n) => n.id)).toContain("release-sop");

    // Reject path traversal outside home
    expect(() => md.writeRawRelative("../../evil.md", "nope")).toThrow(/escapes base directory/);
    expect(() => md.resolveRelativePath("../../etc/passwd")).toThrow(/escapes base directory/);
  });

  it("upserts active signals idempotently and prunes old sidecar traces", () => {
    const home = makeHome();
    const md = new MarkdownStore(home);
    const sidecar = new SidecarStore(home);
    const state = new StateStore(home);

    md.upsertActiveSignal({
      id: "cal_1",
      category: "calendar",
      title: "Architecture Review",
      dueAt: "14:00",
    });
    md.upsertActiveSignal({
      id: "cal_1",
      category: "calendar",
      title: "Architecture Review (Moved)",
      dueAt: "15:00",
    });
    const active = md.readActive();
    expect(active).toContain("Architecture Review (Moved)");
    expect(active.match(/signal:cal_1/g)).toHaveLength(1);

    sidecar.recordHits(["mem_1", "mem_1", "mem_2"]);
    expect(sidecar.readStats().entries["mem_1"]?.hits).toBe(2);

    writeFileSync(join(sidecar.paths.cacheDir, "trace-2020-01-01.jsonl"), "{}\n", "utf-8");
    const removed = sidecar.pruneOldTraces(7);
    expect(removed).toContain("trace-2020-01-01.jsonl");

    const updated = state.updateState((s) => {
      s.dreamCheckpoint = "2026-12-08T00:00:00Z";
    });
    expect(updated.dreamCheckpoint).toBe("2026-12-08T00:00:00Z");
  });
});
