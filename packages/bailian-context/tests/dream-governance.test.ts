import { legacyHome } from "./legacy-home.ts";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BailianHttpRequest, BailianTransport } from "../src/adapters/bailian/index.ts";
import type { LlmProvider } from "../src/adapters/llm/index.ts";
import { HeuristicLlmProvider } from "../src/adapters/llm/index.ts";
import { findLatestCronMatchBetween, matchesCron } from "../src/engine/index.ts";
import { defineContextPlugin } from "../src/plugins/index.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";

class MockDreamGovTransport implements BailianTransport {
  readonly requests: BailianHttpRequest[] = [];
  readonly ossUploads: number[] = [];

  async requestJson<T>(req: BailianHttpRequest): Promise<T> {
    this.requests.push(req);
    if (req.url.includes("/add-async")) {
      return { event_id: "ev_dream_1" } as T;
    }
    if (req.url.includes("/events/ev_dream_1")) {
      return {
        events: [{ status: "COMPLETED", result: [{ memory_node_id: "cloud_node_dream_1" }] }],
      } as T;
    }
    if (req.url.includes("lease") || req.url.includes("applyFileUploadLease")) {
      return {
        data: {
          leaseId: "lease_kb_uri",
          param: { url: "https://oss.example.com/kb_uri", headers: {} },
        },
      } as T;
    }
    if (req.url.includes("addFile") || req.url.endsWith("/file/add")) {
      return { data: { fileId: "file_kb_uri_1" } } as T;
    }
    if (
      req.url.includes("/index/job/create") ||
      req.url.includes("submit_index_add_documents_job")
    ) {
      return { data: { id: "job_kb_uri_1" } } as T;
    }
    return {} as T;
  }

  async putRaw(_url: string, data: Uint8Array): Promise<void> {
    this.ossUploads.push(data.byteLength);
  }
}

describe("Phase 2 Auto Dream, Inbox Gatekeeper, Forget, and Cron", () => {
  const dirs: string[] = [];
  const makeHome = () => {
    const dir = mkdtempSync(join(tmpdir(), "pctx-dream-"));
    dirs.push(dir);
    return legacyHome(dir);
  };

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("applies updates with bi-temporal soft-invalidation, persists cloud_node_id, and intercepts derives into inbox.json", async () => {
    const home = makeHome();
    const transport = new MockDreamGovTransport();

    const mockLlm: LlmProvider = {
      summarizeBatch: async () => ({
        summary: "",
        actionItems: [],
        decisions: [],
        attachments: [],
      }),
      synthesizeMultiHop: async () => ({ answer: "", citations: [] }),
      distillDream: async () => ({
        operations: [
          {
            type: "updates",
            targetKind: "wiki",
            targetId: "auth-policy",
            title: "Auth Policy V2",
            summary: "Switched to IP whitelist",
            content: "Auth switched from static API key to per-project IP whitelist.",
            scope: "default",
            source: "daily/2026-12-08.md",
            links: ["[[digest/procedure/security]]"],
          },
          {
            type: "derives",
            targetKind: "profile",
            title: "Prefer risk-first summaries",
            summary: "Lead executive reports with risks",
            content: "- Always put risks and blockers at the top of status updates.",
            scope: "default",
            source: "daily/2026-12-08.md",
            links: [],
          },
        ],
        interests: ["bailian-context", "security"],
      }),
    };

    const bundle = createRuntimeBundle({ home, llm: mockLlm, transport });
    const cfg = bundle.engine.getConfig();
    cfg.bailian.enabled = true;
    cfg.bailian.workspaceId = "ws_dream";
    cfg.bailian.memory.userId = "user_dream";
    bundle.engine.stateStore.saveConfig(cfg);

    // Seed existing wiki doc with an existing cloudNodeId and a daily log
    bundle.engine.mdStore.writeDigestEntry({
      id: "auth-policy",
      kind: "wiki",
      title: "Auth Policy V1",
      summary: "Uses static API key",
      content: "Service uses static API key only.",
      scope: "default",
      cloudNodeId: "cloud_node_old_1",
      fileName: "auth-policy",
    });
    await bundle.engine.curate({
      kind: "daily",
      title: "Security sync",
      text: "Decided to switch auth to per-project IP whitelist.",
      scope: "default",
    });

    // Dry-run does not mutate disk
    const dry = await bundle.dream.run({ dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.applied).toHaveLength(1);
    expect(dry.queuedToInbox).toHaveLength(1);
    expect(bundle.governance.listInbox().items).toHaveLength(0);

    // Real run applies update + soft-invalidates old cloud node + persists new cloud_node_id + intercepts derive
    const res = await bundle.dream.run({ dryRun: false });
    expect(res.applied).toHaveLength(1);
    expect(res.applied[0]?.cloudSynced).toBe(true);
    expect(res.queuedToInbox).toHaveLength(1);
    expect(bundle.engine.mdStore.readInterests().topics).toContain("bailian-context");

    // Old cloud node received PATCH soft-invalidation, and new local doc persisted cloud_node_id!
    expect(
      transport.requests.some((r) => r.method === "PATCH" && r.url.includes("cloud_node_old_1")),
    ).toBe(true);
    const newDoc = bundle.engine.index.getById(res.applied[0]!.id);
    expect(newDoc?.frontmatter.cloud_node_id).toBe("cloud_node_dream_1");

    // Old doc is soft-invalidated (valid_until set), excluded from active query
    const oldDoc = bundle.engine.index.getById("auth-policy");
    expect(oldDoc?.frontmatter.valid_until).toBeTruthy();
    expect(oldDoc?.frontmatter.superseded_by).toBe(res.applied[0]?.id);

    const activeHits = await bundle.engine.query({
      query: "static API key whitelist",
      scope: "default",
    });
    expect(activeHits.items.map((i) => i.id)).not.toContain("auth-policy");

    // Profile was NOT silently modified; must be approved via Inbox
    expect(bundle.engine.mdStore.readProfile()).not.toContain("risks and blockers");
    const inboxId = res.queuedToInbox[0]!.id;
    await bundle.governance.approveInboxItem(inboxId);
    expect(bundle.engine.mdStore.readProfile()).toContain("risks and blockers");
  });

  it("approves kb_candidate items with URI pointers (no local filePath) via PointerResolver and stable logicalKey", async () => {
    const home = makeHome();
    const transport = new MockDreamGovTransport();
    const pointerPlugin = defineContextPlugin({
      id: "doc-src",
      version: "1.0.0",
      schemes: ["demodoc"],
      doctor: async () => ({ ok: true, details: [] }),
      resolvePointer: async (uri) => ({
        title: "API Final Spec",
        text: `Full resolved spec content from ${uri}`,
      }),
    });

    const bundle = createRuntimeBundle({
      home,
      transport,
      builtinLoaders: { "builtin:doc-src": async () => pointerPlugin },
    });
    const cfg = bundle.engine.getConfig();
    cfg.bailian.enabled = true;
    cfg.bailian.workspaceId = "ws_kb";
    cfg.bailian.knowledge.categoryId = "cat_1";
    cfg.bailian.knowledge.indexId = "idx_1";
    bundle.engine.stateStore.saveConfig(cfg);

    bundle.pluginHost.addExternalPlugin("doc-src", "builtin:doc-src", "default");
    await bundle.pluginHost.enablePlugin("doc-src");

    bundle.engine.stateStore.addInboxItem({
      id: "inbox_kb_uri_1",
      createdAt: new Date().toISOString(),
      status: "pending",
      kind: "kb_candidate",
      scope: "default",
      title: "API Final Spec",
      reason: "Finalized V2 API Spec attachment",
      trust: "external_untrusted",
      payload: {
        uri: "demodoc://file/spec_v2",
      },
    });

    const approved = await bundle.governance.approveInboxItem("inbox_kb_uri_1");
    expect(approved.item.status).toBe("approved");
    expect(transport.ossUploads).toHaveLength(1);
    const state = bundle.engine.stateStore.loadState();
    expect(state.kbDocs["demodoc://file/spec_v2"]?.docId).toBe("file_kb_uri_1");
    expect(state.kbDocs["demodoc://file/spec_v2"]?.indexId).toBe("idx_1");
  });

  it("supports semantic forget with --dry-run preview before soft-invalidating", async () => {
    const home = makeHome();
    const bundle = createRuntimeBundle({ home });

    await bundle.engine.curate({
      kind: "wiki",
      title: "Legacy Migration Plan",
      text: "Deprecated legacy migration checklist for old cluster.",
      scope: "default",
    });

    const preview = await bundle.governance.forgetSemantic({
      query: "legacy migration checklist",
      scope: "default",
      dryRun: true,
    });
    expect(preview.candidates).toHaveLength(1);
    expect(preview.invalidatedIds).toHaveLength(0);

    const applied = await bundle.governance.forgetSemantic({
      query: "legacy migration checklist",
      scope: "default",
      dryRun: false,
    });
    expect(applied.invalidatedIds).toHaveLength(1);

    const afterHits = await bundle.engine.query({
      query: "legacy migration checklist",
      scope: "default",
    });
    expect(afterHits.items).toHaveLength(0);
  });

  it("evaluates 5-field cron expressions and heuristic attachment triage accurately", async () => {
    expect(matchesCron("0 23 * * *", new Date(2026, 11, 8, 23, 0))).toBe(true);
    expect(matchesCron("0 23 * * *", new Date(2026, 11, 8, 22, 0))).toBe(false);
    expect(matchesCron("*/15 9-18 * * 1-5", new Date(2026, 11, 8, 10, 30))).toBe(true);

    const heuristic = new HeuristicLlmProvider();
    const summary = await heuristic.summarizeBatch([
      {
        id: "m1",
        bucketId: "cid_1",
        sender: "Alice",
        timestamp: "2026-12-08T10:00:00Z",
        text: "这是最终定稿的 V2 API 手册，请大家确认使用。",
        attachments: [{ name: "api-v2-spec.pdf", uri: "dingtalk://file/f1" }],
      },
      {
        id: "m2",
        bucketId: "cid_1",
        sender: "Bob",
        timestamp: "2026-12-08T10:01:00Z",
        text: "@我 帮忙看一下这个报错截图",
        mentionsMe: true,
        attachments: [{ name: "error.png", uri: "dingtalk://file/f2" }],
      },
    ]);

    expect(summary.attachments[0]?.disposition).toBe("kb_candidate");
    expect(summary.attachments[1]?.disposition).toBe("temp_review");
    expect(summary.actionItems.length).toBeGreaterThanOrEqual(1);
    expect(summary.decisions.length).toBeGreaterThanOrEqual(1);
  });

  it("strips `scope: private` daily sections before cloud Dream LLM by default, and includes/syncs them when opted in", async () => {
    const home = makeHome();
    const transport = new MockDreamGovTransport();
    const capturedPrompts: Array<{
      daily: Array<{ relPath: string; content: string }>;
      digestIds: string[];
    }> = [];

    const spyLlm: LlmProvider = {
      summarizeBatch: async () => ({
        summary: "",
        actionItems: [],
        decisions: [],
        attachments: [],
      }),
      synthesizeMultiHop: async () => ({ answer: "", citations: [] }),
      distillDream: async (daily, existing) => {
        capturedPrompts.push({
          daily,
          digestIds: existing.map((e) => e.id),
        });
        const hasPrivateText = daily.some((d) => d.content.includes("My secret salary"));
        return {
          operations: hasPrivateText
            ? [
                {
                  type: "extends",
                  targetKind: "personal",
                  title: "Private Career Goal",
                  summary: "Personal salary note",
                  content: "Target compensation note.",
                  scope: "private",
                  source: daily[0]?.relPath ?? "daily.md",
                  links: [],
                },
              ]
            : [],
          interests: [],
        };
      },
    };

    const bundle = createRuntimeBundle({ home, llm: spyLlm, transport });
    const cfg = bundle.engine.getConfig();
    cfg.bailian.enabled = true;
    cfg.bailian.workspaceId = "ws_dream_priv";
    cfg.bailian.memory.userId = "user_dream_priv";
    bundle.engine.stateStore.saveConfig(cfg);

    bundle.engine.mdStore.writeDigestEntry({
      id: "priv-digest-1",
      kind: "personal",
      title: "Private Health Note",
      summary: "Annual checkup",
      content: "Checkup scheduled.",
      scope: "private",
      fileName: "priv-digest-1",
    });
    bundle.engine.reindex();

    await bundle.engine.curate({
      kind: "daily",
      title: "Public tech note",
      text: "Migrated monorepo bundler to tsdown.",
      scope: "default",
    });
    await bundle.engine.curate({
      kind: "daily",
      title: "Private note",
      text: "My secret salary target is confidential.",
      scope: "private",
      host: "desktop",
    });

    // 1. Default (`dream.includePrivate=false`): private daily section & private digest never leave local disk to cloud LLM
    await bundle.dream.run({ dryRun: true });
    expect(capturedPrompts).toHaveLength(1);
    expect(capturedPrompts[0]?.daily[0]?.content).toContain("Migrated monorepo bundler");
    expect(capturedPrompts[0]?.daily[0]?.content).not.toContain("My secret salary");
    expect(capturedPrompts[0]?.digestIds).not.toContain("priv-digest-1");

    // 2. Opt-in (`dream.includePrivate=true` + `bailian.syncPrivate=true`): includes private entries & syncs private memory
    const cfgOptIn = bundle.engine.getConfig();
    cfgOptIn.dream.includePrivate = true;
    cfgOptIn.bailian.syncPrivate = true;
    bundle.engine.stateStore.saveConfig(cfgOptIn);

    const optInRes = await bundle.dream.run({ dryRun: false });
    expect(capturedPrompts).toHaveLength(2);
    expect(capturedPrompts[1]?.daily[0]?.content).toContain("My secret salary");
    expect(capturedPrompts[1]?.digestIds).toContain("priv-digest-1");
    expect(optInRes.applied).toHaveLength(1);
    expect(optInRes.applied[0]?.cloudSynced).toBe(true);
  });

  it("catches up missed 23:00 Dream windows after laptop sleep/wake, retries after Wi-Fi reconnect delay, and avoids misfiring after idle days", async () => {
    const home = makeHome();
    let llmCalls = 0;
    let simulateWifiOffline = false;

    const wakeLlm: LlmProvider = {
      summarizeBatch: async () => ({
        summary: "",
        actionItems: [],
        decisions: [],
        attachments: [],
      }),
      synthesizeMultiHop: async () => ({ answer: "", citations: [] }),
      distillDream: async (daily) => {
        llmCalls += 1;
        if (simulateWifiOffline) {
          throw new Error("ENOTFOUND dashscope.aliyuncs.com (Wi-Fi reconnecting)");
        }
        return {
          operations: [
            {
              type: "extends",
              targetKind: "wiki",
              title: "Sleep Wake Catchup Note",
              summary: "Distilled after morning lid open",
              content: "Captured during missed 23:00 window.",
              scope: "default",
              source: daily[0]?.relPath ?? "daily.md",
              links: [],
            },
          ],
          interests: ["wake-catchup"],
        };
      },
    };

    const bundle = createRuntimeBundle({ home, llm: wakeLlm });

    // Verify cron window helper across a multi-hour sleep jump
    const dec8At2210 = new Date(2026, 11, 8, 22, 10, 0).getTime();
    const dec9At0915 = new Date(2026, 11, 9, 9, 15, 10).getTime();
    const missedMatch = findLatestCronMatchBetween("0 23 * * *", dec8At2210, dec9At0915);
    expect(missedMatch?.getHours()).toBe(23);
    expect(missedMatch?.getMinutes()).toBe(0);

    // 1. User writes a daily note on Dec 8 at 15:00 local time
    const dec8At1500 = new Date(2026, 11, 8, 15, 0, 0);
    const written = bundle.engine.mdStore.appendDailyEntry({
      text: "Refactored wake-resilient Dream scheduler.",
      scope: "default",
      date: dec8At1500,
      title: "Afternoon coding",
    });
    utimesSync(written.filePath, dec8At1500, dec8At1500);

    // At Dec 8 18:00 (before 23:00), Dream is NOT due yet
    const afternoonCheck = await bundle.dream.maybeCatchUp({
      now: new Date(2026, 11, 8, 18, 0, 0),
    });
    expect(afternoonCheck.triggered).toBe(false);
    expect(afternoonCheck.reason).toBe("not_due");
    expect(llmCalls).toBe(0);

    // 2. Laptop lid closed across 23:00; wakes Dec 9 09:15:00 before Wi-Fi finishes reconnecting
    simulateWifiOffline = true;
    const firstWakeAttempt = await bundle.dream.maybeCatchUp({
      now: new Date(2026, 11, 9, 9, 15, 0),
    });
    expect(firstWakeAttempt.triggered).toBe(false);
    expect(firstWakeAttempt.reason).toBe("failed");
    expect(firstWakeAttempt.error).toContain("Wi-Fi reconnecting");
    expect(llmCalls).toBe(1);

    // 30s later (09:15:30): respects 1-minute retry cooldown without hammering LLM
    const cooldownTick = await bundle.dream.maybeCatchUp({
      now: new Date(2026, 11, 9, 9, 15, 30),
    });
    expect(cooldownTick.triggered).toBe(false);
    expect(cooldownTick.reason).toBe("cooldown");
    expect(llmCalls).toBe(1);

    // 3. At 09:16:05 Wi-Fi is back online -> catch-up succeeds and advances dreamCheckpoint!
    simulateWifiOffline = false;
    const recoveredWake = await bundle.dream.maybeCatchUp({
      now: new Date(2026, 11, 9, 9, 16, 5),
    });
    expect(recoveredWake.triggered).toBe(true);
    expect(recoveredWake.reason).toBe("completed");
    expect(recoveredWake.result?.applied).toHaveLength(1);
    expect(llmCalls).toBe(2);

    // Immediate next tick (09:16:35) does not re-run
    const postCatchUpTick = await bundle.dream.maybeCatchUp({
      now: new Date(2026, 11, 9, 9, 16, 35),
    });
    expect(postCatchUpTick.triggered).toBe(false);
    expect(postCatchUpTick.reason).toBe("no_eligible_daily_logs");

    // 4. Idle day (Dec 9 night passes with 0 notes), then user writes a brand-new note on Dec 10 at 14:00:
    //    must NOT misfire at 14:00:30 from Dec 9's empty 23:00 window!
    const dec10At1400 = new Date(2026, 11, 10, 14, 0, 0);
    const sunNote = bundle.engine.mdStore.appendDailyEntry({
      text: "Started next sprint planning.",
      scope: "default",
      date: dec10At1400,
      title: "Afternoon planning",
    });
    utimesSync(sunNote.filePath, dec10At1400, dec10At1400);

    const sunAfternoonCheck = await bundle.dream.maybeCatchUp({
      now: new Date(2026, 11, 10, 14, 0, 30),
    });
    expect(sunAfternoonCheck.triggered).toBe(false);
    expect(sunAfternoonCheck.reason).toBe("not_due");
    expect(llmCalls).toBe(2);
  });
});
