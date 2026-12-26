import { legacyHome } from "./legacy-home.ts";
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
  private resultPolls = 0;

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
              scope: "default",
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
              scope: "default",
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
              scope: "default",
              skill_name: "deploy-prod",
              skill_description: "Production deploy workflow",
              skill_tags: ["deploy"],
            },
          },
          {
            memory_node_id: "node_private_1",
            content: "Private performance compensation target note.",
            memory_type: "observation",
            score: 0.96,
            meta_data: {
              scope: "private",
              summary: "Private compensation note",
              valid_from: "2026-12-01T00:00:00Z",
              valid_until: null,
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
          skill_description: "Production deploy workflow",
          skill_tags: ["deploy"],
          meta_data: { scope: "default" },
        },
      } as T;
    }

    if (req.url.includes("/add-async")) {
      return { request_id: "req_add", event_id: "ev_123" } as T;
    }

    if (req.url.includes("/events/ev_123")) {
      return {
        events: [
          {
            event_id: "ev_123",
            status: "COMPLETED",
            result: [{ memory_node_id: "node_created_99" }],
          },
        ],
      } as T;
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
              metadata: { doc_id: "doc_arch_1", doc_name: "gateway-design.md" },
            },
            {
              text: "Strictly private personal financial planning worksheet for next year.",
              score: 0.97,
              metadata: { doc_id: "doc_priv_1", doc_name: "[private] personal-plan.md" },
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

    if (req.url.includes("addFile") || req.url.endsWith("/file/add")) {
      return { data: { fileId: `file_doc_${this.fileCounter}` } } as T;
    }

    if (
      req.url.includes("/index/job/create") ||
      req.url.includes("submit_index_add_documents_job")
    ) {
      return { data: { id: `job_${this.fileCounter}` } } as T;
    }

    if (req.url.includes("/parse/submit")) {
      return {
        data: { biz_id: "biz_parse_1", status: "processing" },
      } as T;
    }

    if (req.url.includes("/parse/result")) {
      this.resultPolls += 1;
      if (this.resultPolls === 1) {
        return { data: { biz_id: "biz_parse_1", status: "processing" } } as T;
      }
      return {
        data: {
          biz_id: "biz_parse_1",
          status: "success",
          markdown: "# Parsed PDF Table\n| ColA | ColB |\n|---|---|\n| 1 | 2 |",
        },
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
    return legacyHome(dir);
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
    cfg.bailian.memory.userId = "user_1";
    cfg.bailian.memory.libraryId = "lib_1";
    cfg.bailian.knowledge.agentId = "agent_kb_1";
    cfg.bailian.knowledge.categoryId = "cat_1";
    cfg.bailian.knowledge.indexId = "idx_1";
    bundle.engine.stateStore.saveConfig(cfg);

    const res = await bundle.engine.query({
      query: "gateway timeout deploy",
      mode: "hybrid",
      host: "claude-code",
      scope: "default",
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

    // addMemory polls event and returns created memoryNodeId
    const added = await bundle.bailianMemory.addMemory({
      content: "New timeout rule",
      summary: "New timeout rule",
      scope: "default",
      pollIntervalMs: 1,
    });
    expect(added?.memoryNodeId).toBe("node_created_99");

    // softInvalidate on a skill node fetches and includes skill_name / skill_description / skill_tags
    await bundle.bailianMemory.softInvalidate(
      "node_skill_1",
      "Deploy Skill",
      "2026-12-08T12:00:00Z",
      null,
    );
    const patchReq = transport.requests.find((r) => r.method === "PATCH");
    expect(patchReq?.body).toMatchObject({
      skill_name: "deploy-prod",
      skill_description: "Production deploy workflow",
      skill_tags: ["deploy"],
    });

    // Private scope rejected for cloud memory & KB upload by default (syncPrivate=false)
    await expect(
      bundle.bailianMemory.addMemory({
        content: "secret",
        summary: "secret",
        scope: "private",
      }),
    ).rejects.toThrow(/local-only/);

    // Cloud private nodes & [private] KB chunks never leak to claude-code (["default"])
    expect(ids).not.toContain("node_private_1");
    expect(ids.some((id) => id.startsWith("rag:doc_priv_1"))).toBe(false);
  });

  it("allows private cloud sync when `bailian.syncPrivate=true` while preserving hostProfile BFF isolation", async () => {
    const home = makeHome();
    const transport = new MockBailianTransport();
    const bundle = createRuntimeBundle({ home, transport });

    const cfg = bundle.engine.getConfig();
    cfg.bailian.enabled = true;
    cfg.bailian.syncPrivate = true;
    cfg.bailian.workspaceId = "ws_test";
    cfg.bailian.memory.userId = "user_1";
    cfg.bailian.memory.libraryId = "lib_1";
    cfg.bailian.knowledge.agentId = "agent_kb_1";
    cfg.bailian.knowledge.categoryId = "cat_1";
    cfg.bailian.knowledge.indexId = "idx_1";
    bundle.engine.stateStore.saveConfig(cfg);

    // 1. Memory add with scope="private" writes meta_data.scope="private"
    const addedPriv = await bundle.bailianMemory.addMemory({
      content: "Private cross-device reminder",
      summary: "Private reminder",
      scope: "private",
      pollIntervalMs: 1,
    });
    expect(addedPriv?.memoryNodeId).toBe("node_created_99");
    const addReq = transport.requests.find((r) => r.url.includes("/add-async"));
    expect((addReq?.body as { meta_data?: { scope?: string } })?.meta_data?.scope).toBe("private");

    // 2. Private KB files carry both the filename prefix and the private tag.
    const privFile = join(home, "personal-plan.md");
    writeFileSync(privFile, "# Personal Plan\nConfidential personal notes.", "utf-8");
    const kbPriv = await bundle.bailianKnowledge.syncFile({
      filePath: privFile,
      scope: "private",
    });
    expect(kbPriv.action).toBe("uploaded");
    expect(kbPriv.scope).toBe("private");
    const leaseReq = transport.requests.find((r) => r.url.includes("applyFileUploadLease"));
    expect((leaseReq?.body as { fileName?: string })?.fileName).toBe("[private] personal-plan.md");
    // Live gateway contract: contentMd5 is 24-char base64 MD5 (ending with ==), and addFile uses parser="AUTO_SELECT"
    expect((leaseReq?.body as { contentMd5?: string })?.contentMd5).toMatch(
      /^[A-Za-z0-9+/]{22}==$/,
    );
    const addFileReq = transport.requests.find((r) => r.url.includes("addFile"));
    expect(addFileReq?.body).toMatchObject({ parser: "AUTO_SELECT", tags: ["pctx", "private"] });

    // SESSION_FILE upload omits `parser` per live gateway contract
    await bundle.bailianKnowledge.uploadFileToDataCenter({
      workspaceId: "ws_test",
      filePath: privFile,
      categoryId: "default",
      categoryType: "SESSION_FILE",
    });
    const sessionAddReq = transport.requests.filter((r) => r.url.includes("addFile")).at(-1)
      ?.body as Record<string, unknown>;
    expect(sessionAddReq?.["categoryType"]).toBe("SESSION_FILE");
    expect("parser" in (sessionAddReq ?? {})).toBe(false);

    // 3. `desktop` host (allowedScopes=["default", "private"]) only recalls public cloud items even with sync enabled
    const desktopQuery = await bundle.engine.query({
      query: "compensation planning gateway",
      mode: "hybrid",
      host: "desktop",
    });
    const desktopIds = desktopQuery.items.map((i) => i.id);
    expect(desktopIds).not.toContain("node_private_1");
    expect(desktopIds.some((id) => id.startsWith("rag:doc_priv_1"))).toBe(false);

    // 4. `claude-code` host (allowedScopes=["default"]) STILL cannot see private cloud memories or [private] KB chunks!
    const codingQuery = await bundle.engine.query({
      query: "compensation planning gateway",
      mode: "hybrid",
      host: "claude-code",
    });
    const codingIds = codingQuery.items.map((i) => i.id);
    expect(codingIds).not.toContain("node_private_1");
    expect(codingIds.some((id) => id.startsWith("rag:doc_priv_1"))).toBe(false);
    expect(codingIds).toContain("node_obs_active");
  });

  it("syncs knowledge docs by content_hash into indexId: uploads+indexes once, skips unchanged, deletes from index+datacenter on edit", async () => {
    const home = makeHome();
    const transport = new MockBailianTransport();
    const bundle = createRuntimeBundle({ home, transport });

    const cfg = bundle.engine.getConfig();
    cfg.bailian.enabled = true;
    cfg.bailian.workspaceId = "ws_test";
    cfg.bailian.knowledge.categoryId = "cat_default";
    cfg.bailian.knowledge.indexId = "idx_main";
    bundle.engine.stateStore.saveConfig(cfg);

    const docPath = join(home, "spec-v1.md");
    writeFileSync(docPath, "# Architecture Spec v1\nInitial content.", "utf-8");

    // Dry-run first
    const dry = await bundle.bailianKnowledge.syncFile({
      filePath: docPath,
      scope: "default",
      dryRun: true,
    });
    expect(dry.action).toBe("dry_run");
    expect(transport.ossUploads).toHaveLength(0);

    // First real upload -> uploads to data center AND submits index import job!
    const first = await bundle.bailianKnowledge.syncFile({ filePath: docPath, scope: "default" });
    expect(first.action).toBe("uploaded");
    expect(first.docId).toBe("file_doc_1");
    expect(first.indexId).toBe("idx_main");
    expect(transport.requests.find((r) => r.url.includes("addFile"))?.body).toMatchObject({
      tags: ["pctx", "default"],
    });
    expect(transport.ossUploads).toHaveLength(1);
    expect(
      transport.requests.some(
        (r) =>
          JSON.stringify(r.body).includes('"indexId":"idx_main"') &&
          JSON.stringify(r.body).includes('"DATA_CENTER_FILE"'),
      ),
    ).toBe(true);

    // Unchanged -> skipped
    const second = await bundle.bailianKnowledge.syncFile({ filePath: docPath, scope: "default" });
    expect(second.action).toBe("skipped_unchanged");
    expect(transport.ossUploads).toHaveLength(1);

    // Edited -> deletes old docId from BOTH KB index and data center, then uploads + indexes replacement
    writeFileSync(docPath, "# Architecture Spec v2\nUpdated thresholds.", "utf-8");
    const third = await bundle.bailianKnowledge.syncFile({ filePath: docPath, scope: "default" });
    expect(third.action).toBe("replaced");
    expect(third.previousDocId).toBe("file_doc_1");
    expect(third.docId).toBe("file_doc_2");
    expect(transport.ossUploads).toHaveLength(2);
    expect(
      transport.requests.some(
        (r) =>
          JSON.stringify(r.body).includes('"index_id":"idx_main"') &&
          JSON.stringify(r.body).includes('"doc_ids":["file_doc_1"]'),
      ),
    ).toBe(true);
  });

  it("bypasses ParseX for plain text and uses async 2-step submit+poll ParseX for binary attachments", async () => {
    const home = makeHome();
    const transport = new MockBailianTransport();
    const parsex = new BailianParsexAdapter(transport, {
      getWorkspaceId: () => "ws_test",
      uploadLocalForUrl: async () => "https://oss.example.com/temp/review.pdf",
    });

    const mdFile = join(home, "notes.md");
    writeFileSync(mdFile, "# Plain Markdown", "utf-8");
    const plainRes = await parsex.parseToMarkdown(mdFile);
    expect(plainRes.usedParsex).toBe(false);
    expect(plainRes.markdown).toBe("# Plain Markdown");

    const pdfFile = join(home, "review.pdf");
    writeFileSync(pdfFile, Buffer.from("%PDF-1.4 fake binary"));
    const pdfRes = await parsex.parseToMarkdown(pdfFile, { pollIntervalMs: 1 });
    expect(pdfRes.usedParsex).toBe(true);
    expect(pdfRes.bizId).toBe("biz_parse_1");
    expect(pdfRes.markdown).toContain("Parsed PDF Table");

    // Verify BailianMemoryAdapter skill export fallback
    const bundle = createRuntimeBundle({ home, transport });
    const cfg = bundle.engine.getConfig();
    cfg.bailian.enabled = true;
    cfg.bailian.workspaceId = "ws_test";
    cfg.bailian.memory.userId = "user_1";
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
