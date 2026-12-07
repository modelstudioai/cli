import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BailianMemoryAdapter,
  BailianParsexAdapter,
  type BailianHttpRequest,
  type BailianTransport,
} from "../src/adapters/bailian/index.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";

class MockBailianTransport implements BailianTransport {
  readonly requests: BailianHttpRequest[] = [];
  readonly ossUploads: Array<{ url: string; bytes: number }> = [];
  private fileCounter = 0;

  async requestJson<T>(req: BailianHttpRequest): Promise<T> {
    this.requests.push(req);

    if (req.url.includes("/memory_nodes/search")) {
      return {
        request_id: "req_mem_search",
        memory_nodes: [
          {
            memory_node_id: "node_obs_active",
            content: "Gateway timeout is 30 seconds on production.",
            memory_type: "observation",
            score: 0.91,
            meta_data: {
              scope: "dev",
              summary: "Gateway timeout 30s",
              valid_from: "2026-12-01T00:00:00Z",
              valid_until: null,
              source: "dingtalk://minutes/min_1",
            },
          },
          {
            memory_node_id: "node_obs_stale",
            content: "Old gateway timeout was 10 seconds.",
            memory_type: "observation",
            score: 0.95,
            meta_data: {
              scope: "dev",
              summary: "Old gateway timeout 10s",
              valid_from: "2026-11-01T00:00:00Z",
              valid_until: "2026-12-01T00:00:00Z",
              superseded_by: "node_obs_active",
            },
          },
          {
            memory_node_id: "node_skill_1",
            content: "# Deploy Skill\nStep 1... Step 2... Step 3...",
            memory_type: "skill",
            score: 0.88,
            meta_data: {
              scope: "dev",
              skill_name: "deploy-prod",
              skill_description: "Production deploy workflow",
              skill_tags: ["deploy"],
            },
          },
        ],
      } as T;
    }

    if (req.url.includes("/skill/export/")) {
      return {
        request_id: "req_export",
        memory_node: {
          memory_node_id: "node_skill_1",
          content: "# Deploy Skill Full Body\n1. Check health\n2. Rollout canary",
          skill_name: "deploy-prod",
          meta_data: { scope: "dev" },
        },
      } as T;
    }

    if (req.url.includes("/add-async")) {
      return { request_id: "req_add", event_id: "ev_123" } as T;
    }

    if (
      req.url.includes("/knowledge/search") ||
      req.url.includes("knowledgeSearch") ||
      req.url.includes("/retrieve")
    ) {
      return {
        data: {
          nodes: [
            {
              text: "Complete architecture specification for gateway retry policy and circuit breaker thresholds. ".repeat(
                5,
              ),
              score: 0.89,
              metadata: { doc_id: "doc_arch_1", doc_name: "gateway-design.md", scope: "dev" },
            },
          ],
        },
      } as T;
    }

    if (req.url.includes("applyFileUploadLease") || req.url.includes("lease")) {
      this.fileCounter += 1;
      return {
        data: {
          leaseId: `lease_${this.fileCounter}`,
          param: {
            url: `https://oss.example.com/upload/${this.fileCounter}`,
            headers: { "Content-Type": "application/octet-stream" },
          },
        },
      } as T;
    }

    if (req.url.includes("addFile") || req.url.includes("/files")) {
      return { data: { fileId: `file_doc_${this.fileCounter}` } } as T;
    }

    if (req.url.includes("parsex") || req.url.includes("/parse/submit")) {
      return {
        output: { markdown: "# Parsed PDF Table\n| ColA | ColB |\n|---|---|\n| 1 | 2 |" },
      } as T;
    }

    return {} as T;
  }

  async putRaw(url: string, data: Uint8Array): Promise<void> {
    this.ossUploads.push({ url, bytes: data.byteLength });
  }
}

describe("Phase 2 Bailian adapters & Tier 2 RRF hybrid retrieval", () => {
  const dirs: string[] = [];
  const makeHome = () => {
    const dir = mkdtempSync(join(tmpdir(), "pctx-bailian-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("fuses local + Bailian Memory + Knowledge RAG via RRF, filters stale bi-temporal nodes, and crops skills", async () => {
    const home = makeHome();
    const transport = new MockBailianTransport();
    const bundle = createRuntimeBundle({ home, transport });

    const cfg = bundle.engine.getConfig();
    cfg.bailian.enabled = true;
    cfg.bailian.workspaceId = "ws_test";
    cfg.bailian.userId = "user_1";
    cfg.bailian.knowledge.agentId = "agent_kb_1";
    cfg.bailian.knowledge.categoryByScope.dev = "cat_dev";
    bundle.engine.stateStore.saveConfig(cfg);
    bundle.engine.setCloudProviders({
      cloudMemory: bundle.bailianMemory,
      cloudKnowledge: bundle.bailianKnowledge,
    });

    const res = await bundle.engine.query({
      query: "gateway timeout deploy",
      mode: "hybrid",
      host: "claude-code",
      scope: "dev",
    });

    expect(res.tier).toBe("T2");
    const ids = res.items.map((i) => i.id);
    expect(ids).toContain("node_obs_active");
    expect(ids).not.toContain("node_obs_stale"); // bi-temporal valid_until filtered out!
    expect(ids).toContain("node_skill_1");
    expect(ids.some((id) => id.startsWith("rag:doc_arch_1"))).toBe(true);

    // Skill item is catalog-only in query response, expandable from BFF cache
    const skillItem = res.items.find((i) => i.id === "node_skill_1");
    expect(skillItem?.expandable).toBe(true);
    expect(skillItem?.skill?.name).toBe("deploy-prod");
    expect(skillItem?.content).toBeUndefined();

    const [expandedSkill] = await bundle.engine.expand(["node_skill_1"], { host: "claude-code" });
    expect(expandedSkill?.found).toBe(true);
    expect(expandedSkill?.content).toContain("Deploy Skill");

    // Private scope rejected for cloud memory upload
    await expect(
      bundle.bailianMemory.addMemory({
        content: "secret",
        summary: "secret",
        scope: "private",
      }),
    ).rejects.toThrow(/local-only/);
  });

  it("syncs knowledge docs by content_hash: uploads once, skips unchanged, replaces on edit", async () => {
    const home = makeHome();
    const transport = new MockBailianTransport();
    const bundle = createRuntimeBundle({ home, transport });

    const cfg = bundle.engine.getConfig();
    cfg.bailian.enabled = true;
    cfg.bailian.workspaceId = "ws_test";
    cfg.bailian.knowledge.categoryByScope.dev = "cat_dev";
    bundle.engine.stateStore.saveConfig(cfg);

    const docPath = join(home, "spec-v1.md");
    writeFileSync(docPath, "# Architecture Spec v1\nInitial content.", "utf-8");

    // Dry-run first
    const dry = await bundle.bailianKnowledge.syncFile({
      filePath: docPath,
      scope: "dev",
      dryRun: true,
    });
    expect(dry.action).toBe("dry_run");
    expect(transport.ossUploads).toHaveLength(0);

    // First real upload
    const first = await bundle.bailianKnowledge.syncFile({ filePath: docPath, scope: "dev" });
    expect(first.action).toBe("uploaded");
    expect(first.docId).toBe("file_doc_1");
    expect(transport.ossUploads).toHaveLength(1);

    // Unchanged -> skipped
    const second = await bundle.bailianKnowledge.syncFile({ filePath: docPath, scope: "dev" });
    expect(second.action).toBe("skipped_unchanged");
    expect(transport.ossUploads).toHaveLength(1);

    // Edited -> deletes old docId then uploads replacement
    writeFileSync(docPath, "# Architecture Spec v2\nUpdated thresholds.", "utf-8");
    const third = await bundle.bailianKnowledge.syncFile({ filePath: docPath, scope: "dev" });
    expect(third.action).toBe("replaced");
    expect(third.previousDocId).toBe("file_doc_1");
    expect(third.docId).toBe("file_doc_2");
    expect(transport.ossUploads).toHaveLength(2);
    expect(
      transport.requests.some(
        (r) => r.url.includes("delete") || JSON.stringify(r.body).includes("file_doc_1"),
      ),
    ).toBe(true);
  });

  it("bypasses ParseX for plain text files and invokes ParseX only for binary formats", async () => {
    const home = makeHome();
    const transport = new MockBailianTransport();
    const parsex = new BailianParsexAdapter(transport);

    const mdFile = join(home, "notes.md");
    writeFileSync(mdFile, "# Plain Markdown", "utf-8");
    const plainRes = await parsex.parseToMarkdown(mdFile);
    expect(plainRes.usedParsex).toBe(false);
    expect(plainRes.markdown).toBe("# Plain Markdown");

    const pdfFile = join(home, "review.pdf");
    writeFileSync(pdfFile, Buffer.from("%PDF-1.4 fake binary"));
    const pdfRes = await parsex.parseToMarkdown(pdfFile);
    expect(pdfRes.usedParsex).toBe(true);
    expect(pdfRes.markdown).toContain("Parsed PDF Table");

    // Verify BailianMemoryAdapter skill export fallback
    const bundle = createRuntimeBundle({ home, transport });
    const cfg = bundle.engine.getConfig();
    cfg.bailian.enabled = true;
    cfg.bailian.workspaceId = "ws_test";
    cfg.bailian.userId = "user_1";
    bundle.engine.stateStore.saveConfig(cfg);
    const memAdapter = new BailianMemoryAdapter({
      transport,
      getConfig: () => bundle.engine.getConfig(),
      getWorkspaceId: () => "ws_test",
    });
    const exported = await memAdapter.exportSkill("node_skill_1");
    expect(exported?.content).toContain("Rollout canary");
  });
});
