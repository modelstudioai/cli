import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applySetupPatch,
  inspectSetupStatus,
  resolveBailianAuth,
  type BailianHttpRequest,
  type BailianTransport,
} from "../src/adapters/bailian/index.ts";
import { runCli } from "../src/cli/main.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";

class MockCloudInitTransport implements BailianTransport {
  readonly requests: BailianHttpRequest[] = [];
  readonly ossUploads: number[] = [];
  private libraries: Array<{ memory_library_id: string; name: string }> = [];
  private rules: Array<{ project_id: string; name: string; memory_type?: string }> = [];
  private categories: Array<{ categoryId: string; categoryName: string }> = [];
  private indexes: Array<{ id: string; name: string }> = [];
  private agents: Array<{ agent_id: string; agent_name: string; status: string }> = [];

  async requestJson<T>(req: BailianHttpRequest): Promise<T> {
    this.requests.push(req);

    // Memory Libraries
    if (req.url.includes("/api/v2/apps/memory/libraries") && req.method === "GET") {
      return { memory_libraries: this.libraries } as T;
    }
    if (req.url.includes("/api/v2/apps/memory/libraries") && req.method === "POST") {
      const body = req.body as { name: string };
      const item = { memory_library_id: "lib_auto_01", name: body.name };
      this.libraries.push(item);
      return item as T;
    }

    if (req.url.includes("/memory_projects/") && req.method === "GET")
      return this.rules.find(
        (row) => row.project_id === new URL(req.url).pathname.split("/").pop(),
      ) as T;
    // Memory Rules (Projects)
    if (req.url.includes("/api/v2/apps/memory/memory_projects") && req.method === "GET") {
      return { memory_projects: this.rules } as T;
    }
    if (req.url.includes("/api/v2/apps/memory/memory_projects") && req.method === "POST") {
      const body = req.body as { name: string; memory_type?: string };
      const id = body.memory_type === "skill" ? "proj_skill_01" : "proj_obs_01";
      const item = { ...body, project_id: id };
      this.rules.push(item);
      return item as T;
    }

    // Data Center Categories (live gateway returns `data.categoryList`)
    if (req.url.includes("listCategory")) {
      return { data: { categoryList: this.categories } } as T;
    }
    if (req.url.includes("addCategory")) {
      const body = req.body as { categoryName: string };
      const item = { categoryId: "cat_auto_01", categoryName: body.categoryName };
      this.categories.push(item);
      return { data: item } as T;
    }

    // Seed Upload for Index Creation
    if (req.url.includes("lease") || req.url.includes("applyFileUploadLease")) {
      return {
        data: {
          leaseId: "lease_seed_01",
          param: { url: "https://oss.example.com/seed_01", headers: {} },
        },
      } as T;
    }
    if (req.url.includes("addFile") || req.url.endsWith("/file/add")) {
      return { data: { fileId: "file_seed_01" } } as T;
    }

    // Knowledge Base Index
    if (req.url.includes("/index/list")) {
      return { data: { rows: this.indexes } } as T;
    }
    if (req.url.includes("/index/create")) {
      const body = req.body as { name: string };
      const item = { id: "idx_auto_01", name: body.name };
      this.indexes.push(item);
      return { data: { pipelineId: item.id } } as T;
    }

    // Retrieval Service (Agent — real gateway path is /rag/app/*, list filters by pipeline_id)
    if (req.url.includes("/rag/app/list")) {
      const body = req.body as { pipeline_id?: string };
      expect(body.pipeline_id).toBeTruthy();
      return { data: { rows: this.agents } } as T;
    }
    if (req.url.includes("/rag/app/create")) {
      const body = req.body as {
        agent_name: string;
        agent_config?: { kb_search_configs?: Array<Record<string, unknown>> };
      };
      expect(body.agent_config?.kb_search_configs?.[0]?.["enable_reranking"]).toBe(true);
      const item = { agent_id: "agent_auto_01", agent_name: body.agent_name, status: "deployed" };
      this.agents.push(item);
      return { data: { agent_id: item.agent_id } } as T;
    }
    if (req.url.includes("/rag/app/deploy")) {
      return { data: { agent_id: "agent_auto_01" } } as T;
    }

    return {} as T;
  }

  async putRaw(_url: string, data: Uint8Array): Promise<void> {
    this.ossUploads.push(data.byteLength);
  }
}

describe("pctx setup, 3-tier auth priority (zero dsh binding) & pctx cloud init", () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "pctx-setup-cloud-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("resolves auth from bailian-cli config.json active_config fallback, supports pctx setup overrides, and enforces 0o600 permissions", async () => {
    const root = makeDir();
    const home = join(root, "pctx-home");
    const blConfigPath = join(root, "bl-config.json");

    // Real `~/.bailian/config.json` layout: top-level default fields + top-level named profile blocks
    writeFileSync(
      blConfigPath,
      JSON.stringify({
        active_config: "work_prod",
        api_key: "sk-default-unused",
        workspace_id: "llm-default",
        work_prod: {
          api_key: "sk-bl-active-12345678",
          workspace_id: "llm-active-ws",
          base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        },
      }),
      "utf-8",
    );

    const bundle = createRuntimeBundle({ home, blConfigPath });

    // Saved env vars so host environment doesn't interfere
    const prevKey = process.env["DASHSCOPE_API_KEY"];
    const prevWs = process.env["BAILIAN_WORKSPACE_ID"];
    delete process.env["DASHSCOPE_API_KEY"];
    delete process.env["BAILIAN_WORKSPACE_ID"];

    try {
      // 1. Falls back to ~/.bailian/config.json active_config ("work_prod") when pctx config is empty
      const fallbackAuth = resolveBailianAuth(bundle.engine.getConfig(), blConfigPath);
      expect(fallbackAuth.apiKey).toBe("sk-bl-active-12345678");
      expect(fallbackAuth.apiKeySource).toBe("bl-config");
      expect(inspectSetupStatus(bundle.engine.stateStore, blConfigPath).permissions).toMatchObject({
        credentialsConfigured: true,
        retrieval: false,
      });
      expect(fallbackAuth.workspaceId).toBe("llm-active-ws");
      expect(fallbackAuth.blActiveProfile).toBe("work_prod");

      // 2. `pctx setup` overrides credentials + resource IDs directly in ~/.bailian-context/config.json
      const updated = applySetupPatch(
        bundle.engine.stateStore,
        {
          apiKey: "sk-pctx-override-99990000",
          workspaceId: "llm-pctx-ws",
          userId: "custom_user_01",
          libraryId: "lib_manual_01",
          indexId: "idx_manual_01",
          enableCloud: true,
        },
        blConfigPath,
      );

      expect(updated.enabled).toBe(true);
      expect(updated.auth.apiKeySource).toBe("pctx-config");
      expect(updated.auth.apiKey).toBe("sk-pc***0000"); // masked!
      expect(updated.memory.userId).toBe("custom_user_01");
      expect(updated.memory.libraryId).toBe("lib_manual_01");
      expect(updated.knowledge.indexId).toBe("idx_manual_01");

      // Verify 0o600 permission on config.json when apiKey is stored (POSIX)
      if (process.platform !== "win32") {
        const mode = statSync(bundle.engine.stateStore.paths.config).mode & 0o777;
        expect(mode).toBe(0o600);
      }

      // 3. CLI `pctx setup` toggles `--sync-private` & `--include-private` on and off cleanly
      expect(inspectSetupStatus(bundle.engine.stateStore, blConfigPath).syncPrivate).toBe(false);
      expect(inspectSetupStatus(bundle.engine.stateStore, blConfigPath).dreamIncludePrivate).toBe(
        false,
      );

      const codeEnablePriv = await runCli([
        "setup",
        "--sync-private",
        "true",
        "--include-private",
        "true",
        "--home",
        home,
        "--bl-config",
        blConfigPath,
      ]);
      expect(codeEnablePriv).toBe(0);
      expect(inspectSetupStatus(bundle.engine.stateStore, blConfigPath).syncPrivate).toBe(true);
      expect(inspectSetupStatus(bundle.engine.stateStore, blConfigPath).dreamIncludePrivate).toBe(
        true,
      );

      const codeDisablePriv = await runCli([
        "setup",
        "--sync-private",
        "false",
        "--no-include-private",
        "--home",
        home,
        "--bl-config",
        blConfigPath,
      ]);
      expect(codeDisablePriv).toBe(0);
      expect(inspectSetupStatus(bundle.engine.stateStore, blConfigPath).syncPrivate).toBe(false);
      expect(inspectSetupStatus(bundle.engine.stateStore, blConfigPath).dreamIncludePrivate).toBe(
        false,
      );

      // 4. CLI `pctx setup --show` works cleanly
      const code = await runCli(["setup", "--show", "--home", home, "--bl-config", blConfigPath]);
      expect(code).toBe(0);
    } finally {
      if (prevKey !== undefined) process.env["DASHSCOPE_API_KEY"] = prevKey;
      if (prevWs !== undefined) process.env["BAILIAN_WORKSPACE_ID"] = prevWs;
    }
  });

  it("provisions Memory + Knowledge suites via `pctx cloud init`, supports --dry-run, and reuses existing resources idempotently", async () => {
    const root = makeDir();
    const home = join(root, "pctx-cloud-home");
    const transport = new MockCloudInitTransport();
    const bundle = createRuntimeBundle({ home, transport });

    applySetupPatch(bundle.engine.stateStore, {
      apiKey: "sk-cloud-init-secret-1234",
      workspaceId: "llm-cloud-ws",
    });

    // 1. Dry-run makes zero mutating cloud calls and does not persist IDs
    const dry = await bundle.initializeCloud({
      type: "all",
      dryRun: true,
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.resources).toHaveLength(7);
    expect(dry.resources.every((r) => r.action === "planned_dry_run")).toBe(true);
    expect(transport.requests).toHaveLength(0);
    expect(inspectSetupStatus(bundle.engine.stateStore).permissions).toMatchObject({
      mode: "auto",
      bailian: true,
      memoryConfigured: false,
      knowledgeConfigured: false,
      retrieval: false,
    });

    // 2. Real `cloud init --type all` creates all 7 resources (userId, library, 2 rules, category, index, agent)
    const created = await bundle.initializeCloud({
      type: "all",
      prefix: "pctx",
    });
    expect(created.enabled).toBe(true);
    expect(created.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          resource: "memoryLibraryId",
          id: "lib_auto_01",
          action: "created",
        }),
        expect.objectContaining({ resource: "obsProjectId", id: "proj_obs_01", action: "created" }),
        expect.objectContaining({
          resource: "skillProjectId",
          id: "proj_skill_01",
          action: "created",
        }),
        expect.objectContaining({ resource: "categoryId", id: "cat_auto_01", action: "created" }),
        expect.objectContaining({ resource: "indexId", id: "idx_auto_01", action: "created" }),
        expect.objectContaining({ resource: "agentId", id: "agent_auto_01", action: "created" }),
      ]),
    );

    const savedCfg = bundle.engine.getConfig();
    expect(savedCfg.bailian.enabled).toBe(true);
    expect(inspectSetupStatus(bundle.engine.stateStore).permissions).toMatchObject({
      mode: "auto",
      dream: "knowledge",
      retrieval: true,
      routing: true,
    });
    expect(savedCfg.dream.autoKnowledge).toBeDefined();
    expect(savedCfg.bailian.memory.userId).toMatch(/^pctx_/);
    expect(savedCfg.bailian.memory.libraryId).toBe("lib_auto_01");
    expect(savedCfg.bailian.knowledge.indexId).toBe("idx_auto_01");
    expect(savedCfg.bailian.knowledge.agentId).toBe("agent_auto_01");

    // 3. Re-running on a fresh local config pointing at the same cloud workspace reuses remote resources!
    const home2 = join(root, "pctx-cloud-home-2");
    const bundle2 = createRuntimeBundle({ home: home2, transport });
    applySetupPatch(bundle2.engine.stateStore, {
      apiKey: "sk-cloud-init-secret-1234",
      workspaceId: "llm-cloud-ws",
    });
    const reused = await bundle2.initializeCloud({
      type: "all",
      prefix: "pctx",
    });
    expect(
      reused.resources
        .filter((r) => r.resource !== "userId")
        .every((r) => r.action === "reused_remote"),
    ).toBe(true);
  });
});
