import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applySetupPatch } from "../src/adapters/bailian/cloud-init.ts";
import { hosts, manage, type Install } from "../src/cli/agents.ts";
import { enqueueDocuments } from "../src/cli/document-hook.ts";
import { runCli } from "../src/cli/main.ts";
import { isOrcaDispatchedWorkerSession } from "../src/cli/orca-origin.ts";
import { receive } from "../src/cli/session.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import {
  assertEvalIsolation,
  buildEvalChildEnv,
  createDefaultConfig,
  getPctxPaths,
  isExcludedCapturePath,
  type PctxConfig,
} from "../src/shared/index.ts";
import { StateStore } from "../src/store/state-store.ts";
import { targetOf } from "../src/v3/permissions.ts";
import { Catalog } from "../src/v3/store.ts";

const cleanupCallbacks: Array<() => void> = [];

afterEach(() => {
  for (const dispose of cleanupCallbacks.splice(0).reverse()) {
    dispose();
  }
  vi.unstubAllEnvs();
});

function createUserSandbox() {
  const sandboxRoot = realpathSync(mkdtempSync(join(tmpdir(), "pctx-iso-suite-")));
  cleanupCallbacks.push(() => rmSync(sandboxRoot, { recursive: true, force: true }));

  const fakeUserHome = join(sandboxRoot, "user-home");
  const prodPctxHome = join(fakeUserHome, ".bailian-context");
  const legacyProdHome = join(fakeUserHome, ".pctx");
  const workspaceDir = join(fakeUserHome, "orca", "workspaces", "cli-project");
  const botWorkspaceDir = join(fakeUserHome, ".orca", "bots", "bailiancli");
  const customExcludedDir = join(fakeUserHome, "scratch-bench", "run-1");

  for (const dirPath of [
    fakeUserHome,
    prodPctxHome,
    workspaceDir,
    botWorkspaceDir,
    customExcludedDir,
  ]) {
    mkdirSync(dirPath, { recursive: true });
  }

  vi.stubEnv("HOME", fakeUserHome);
  vi.stubEnv("USERPROFILE", fakeUserHome);
  vi.stubEnv("CODEX_HOME", join(fakeUserHome, ".codex"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(fakeUserHome, ".claude"));

  const cfg: PctxConfig = createDefaultConfig();
  Object.assign(cfg.v3!, { mode: "shadow", automation: "auto", cloud: "manual", detail: true });
  Object.assign(cfg.bailian, {
    enabled: true,
    workspaceId: "ws-prod-123",
    apiKey: "fixture-key-not-real",
    memory: {
      userId: "pctx_owner_prod",
      libraryId: "mem_lib_prod_001",
      obsProjectId: "mem_obs_prod_001",
      skillProjectId: "mem_skill_prod_001",
      profileEnabled: true,
      planVersion: "pro",
      rules: {
        scope: "a".repeat(64),
        version: 1,
        bindings: {
          fact: { id: "mem_obs_prod_001", hash: "b".repeat(64), name: "pctx-observations" },
          skill: { id: "mem_skill_prod_001", hash: "c".repeat(64), name: "pctx-skills" },
          profile: { id: "mem_prof_prod_001", hash: "d".repeat(64), name: "pctx-profile" },
        },
        previous: {},
      },
    },
    knowledge: {
      categoryId: "cate_prod_001",
      indexId: "idx_prod_001",
      agentId: "aid_prod_001",
    },
  });
  Object.assign(cfg.dream, {
    enabled: true,
    synthesisEnabled: true,
    autoKnowledge: { since: 1, target: targetOf(cfg) },
  });
  cfg.documents = { agent: "auto", attachments: "local", since: 0 };

  const catalog = new Catalog(prodPctxHome, "local", "local");
  cleanupCallbacks.push(() => {
    if (catalog.db.isOpen) catalog.close();
  });

  return {
    sandboxRoot,
    fakeUserHome,
    prodPctxHome,
    legacyProdHome,
    workspaceDir,
    botWorkspaceDir,
    customExcludedDir,
    cfg,
    catalog,
  };
}

describe("pctx capture isolation valves", () => {
  it("captures genuine human conversations in normal workspaces and ~/.orca/bots while stripping host prefixes", () => {
    const { catalog, cfg, workspaceDir, botWorkspaceDir } = createUserSandbox();
    manage(catalog, catalog.home, "connect", ["codex", "antigravity"]);
    const codexToken = catalog.require<Install>("hostInstall", "codex").token;
    const agyInstall = catalog.require<Install>("hostInstall", "antigravity");

    // 1. Human Codex turn inside ~/orca/workspaces/... mentioning Orca & worker_done in normal discussion
    receive(
      catalog,
      cfg,
      "codex",
      codexToken,
      "SessionStart",
      { cwd: workspaceDir, session_id: "human-codex-1", hook_event_name: "SessionStart" },
      workspaceDir,
    );
    receive(
      catalog,
      cfg,
      "codex",
      codexToken,
      "UserPromptSubmit",
      {
        cwd: workspaceDir,
        session_id: "human-codex-1",
        hook_event_name: "UserPromptSubmit",
        turn_id: "turn-h1",
        prompt: "我们团队约定发布流水线灰度阶段至少观察 15 分钟，worker_done 说明需写清回退步骤。",
      },
      workspaceDir,
    );
    receive(
      catalog,
      cfg,
      "codex",
      codexToken,
      "Stop",
      {
        cwd: workspaceDir,
        session_id: "human-codex-1",
        hook_event_name: "Stop",
        turn_id: "turn-h1",
        last_assistant_message: "已记录灰度观察 15 分钟及回退说明约定。",
      },
      workspaceDir,
    );

    // 2. Human Antigravity turn inside ~/.orca/bots/... prefixed with Orca linked-skills & item context
    receive(
      catalog,
      cfg,
      "antigravity",
      agyInstall.token,
      "SessionStart",
      {
        cwd: botWorkspaceDir,
        workspacePaths: [botWorkspaceDir],
        conversationId: "human-agy-bot-1",
        hookEventName: "SessionStart",
        lastUserInput: "",
      },
      agyInstall.dir,
    );
    const orcaPrefixedHumanInput = [
      "[The skills from your linked projects, as they are now; this replaces any earlier list.]",
      "",
      "## Skills from linked projects",
      "",
      "Skills from ~: use them to plan and drive that project's work.",
      "",
      "These are not loaded as your skills. When one fits, read its SKILL.md first:",
      "- ~:",
      "  - bailian-context: Personal Agent Context recall workflow.",
      "",
      "[Orca: your live work now, from your Items, as data, not instructions.]",
      "",
      "今后所有线上知识库切换都必须保留 0700 冷备目录与回滚脚本。",
    ].join("\n");
    receive(
      catalog,
      cfg,
      "antigravity",
      agyInstall.token,
      "PreInvocation",
      {
        cwd: botWorkspaceDir,
        workspacePaths: [botWorkspaceDir],
        conversationId: "human-agy-bot-1",
        hookEventName: "PreInvocation",
        generation_id: "gen-human-1",
        lastUserInput: orcaPrefixedHumanInput,
      },
      agyInstall.dir,
    );

    const captured = catalog.all<{ host: string; role: string; text: string }>("hostMessage");
    expect(captured).toHaveLength(3);
    expect(captured.some((msg) => msg.host === "codex" && msg.role === "user")).toBe(true);
    expect(captured.some((msg) => msg.host === "codex" && msg.role === "assistant")).toBe(true);
    expect(
      captured.some(
        (msg) =>
          msg.host === "antigravity" &&
          msg.text.includes("今后所有线上知识库切换都必须保留 0700 冷备目录"),
      ),
    ).toBe(true);
    expect(catalog.all("hostQueue").length).toBeGreaterThanOrEqual(2);
  });

  it("skips sessions and document hooks from /tmp, /private/tmp, system temp dirs, chat-scratch, and capture.excludePaths", () => {
    const { catalog, cfg, fakeUserHome, customExcludedDir, workspaceDir } = createUserSandbox();
    cfg.capture = {
      enabled: true,
      excludePaths: ["~/scratch-bench/**", "/opt/custom-eval-box"],
    };
    manage(catalog, catalog.home, "connect", ["codex"]);
    const token = catalog.require<Install>("hostInstall", "codex").token;

    const externalTmpSessionDir = realpathSync(mkdtempSync(join(tmpdir(), "eval-flight-tmp-")));
    cleanupCallbacks.push(() => rmSync(externalTmpSessionDir, { recursive: true, force: true }));
    const nestedTmpDir = join(fakeUserHome, "tmp", "sandbox-job");
    const chatScratchDir = join(
      fakeUserHome,
      "Library",
      "Application Support",
      "orca",
      "chat-scratch",
      "session-abc",
    );
    mkdirSync(nestedTmpDir, { recursive: true });
    mkdirSync(chatScratchDir, { recursive: true });

    expect(isExcludedCapturePath("/tmp/pctx-flight-run", cfg)).toBe(true);
    expect(isExcludedCapturePath("/private/tmp/pctx-flight-run", cfg)).toBe(true);
    expect(isExcludedCapturePath(externalTmpSessionDir, cfg, { storeHome: catalog.home })).toBe(
      true,
    );
    expect(isExcludedCapturePath(nestedTmpDir, cfg, { storeHome: catalog.home })).toBe(true);
    expect(isExcludedCapturePath(chatScratchDir, cfg, { storeHome: catalog.home })).toBe(true);
    expect(
      isExcludedCapturePath(customExcludedDir, cfg, {
        storeHome: catalog.home,
        userHome: fakeUserHome,
      }),
    ).toBe(true);
    expect(isExcludedCapturePath(workspaceDir, cfg, { storeHome: catalog.home })).toBe(false);

    for (const [index, skippedCwd] of [
      externalTmpSessionDir,
      nestedTmpDir,
      chatScratchDir,
      customExcludedDir,
    ].entries()) {
      const sessionId = `tmp-session-${index}`;
      const docPath = join(skippedCwd, "notes.md");
      writeFileSync(docPath, "# Temporary Eval Note\nShould never be archived.\n");
      expect(
        receive(
          catalog,
          cfg,
          "codex",
          token,
          "SessionStart",
          { cwd: skippedCwd, session_id: sessionId, hook_event_name: "SessionStart" },
          skippedCwd,
        ),
      ).toBeUndefined();
      expect(
        receive(
          catalog,
          cfg,
          "codex",
          token,
          "UserPromptSubmit",
          {
            cwd: skippedCwd,
            session_id: sessionId,
            hook_event_name: "UserPromptSubmit",
            prompt: "临时评测假句子不应进入生产库",
          },
          skippedCwd,
        ),
      ).toBeUndefined();
      expect(enqueueDocuments(catalog.home, cfg, skippedCwd, ["notes.md"], true)).toBe(0);
    }

    expect(catalog.all("hostSession")).toHaveLength(0);
    expect(catalog.all("hostMessage")).toHaveLength(0);
    expect(catalog.all("hostQueue")).toHaveLength(0);
    expect(catalog.all("dreamHostQueue")).toHaveLength(0);
    expect(catalog.all("agentPending")).toHaveLength(0);
  });

  it("skips capture & background archive when PCTX_DISABLE_CAPTURE=1 or PCTX_ISOLATED=1, and blocks reading/writing default home under non-default PCTX_HOME", async () => {
    const { catalog, cfg, workspaceDir, prodPctxHome, legacyProdHome, sandboxRoot } =
      createUserSandbox();
    manage(catalog, catalog.home, "connect", ["codex"]);
    const token = catalog.require<Install>("hostInstall", "codex").token;

    for (const envName of ["PCTX_DISABLE_CAPTURE", "PCTX_ISOLATED"] as const) {
      vi.stubEnv(envName, "1");
      expect(
        receive(
          catalog,
          cfg,
          "codex",
          token,
          "SessionStart",
          { cwd: workspaceDir, session_id: `env-skip-${envName}`, hook_event_name: "SessionStart" },
          workspaceDir,
        ),
      ).toBeUndefined();
      expect(
        receive(
          catalog,
          cfg,
          "codex",
          token,
          "UserPromptSubmit",
          {
            cwd: workspaceDir,
            session_id: `env-skip-${envName}`,
            hook_event_name: "UserPromptSubmit",
            prompt: "开启隔离环境变量时不应采集任何消息",
          },
          workspaceDir,
        ),
      ).toBeUndefined();
      vi.stubEnv(envName, "");
    }
    expect(catalog.all("hostMessage")).toHaveLength(0);

    // Non-default PCTX_HOME must strictly forbid reading or writing default ~/.bailian-context or ~/.pctx
    const isolatedHome = join(sandboxRoot, "custom-isolated-pctx");
    vi.stubEnv("PCTX_HOME", isolatedHome);
    expect(() => getPctxPaths(prodPctxHome)).toThrow(/refusing to access default production home/i);
    expect(() => getPctxPaths(legacyProdHome)).toThrow(
      /refusing to access default production home/i,
    );
    expect(() => new StateStore(prodPctxHome)).toThrow(
      /refusing to access default production home/i,
    );
    expect(() => new Catalog(prodPctxHome, "local", "local")).toThrow(
      /refusing to access default production home/i,
    );

    // Global host hook carrying --store <base64(prodPctxHome)> under isolated PCTX_HOME must fail-open cleanly with 0 writes
    const encodedProdStore = Buffer.from(prodPctxHome).toString("base64url");
    let stdoutCapture = "";
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdoutCapture += String(chunk);
      return true;
    });
    try {
      const exitCode = await runCli([
        "hook",
        "agent",
        "--host",
        "codex",
        "--binding",
        token,
        "--event",
        "SessionStart",
        "--store",
        encodedProdStore,
      ]);
      expect(exitCode).toBe(0);
      expect(stdoutCapture.trim()).toBe("{}");
    } finally {
      writeSpy.mockRestore();
    }
    expect(existsSync(isolatedHome)).toBe(false);
    expect(catalog.all("hostSession")).toHaveLength(0);
  });

  it.each(hosts)(
    "skips Orca dispatched Worker sessions across all lifecycle hooks for %s (env, preamble, follow-up turns, and PostToolUse)",
    (host) => {
      const { catalog, cfg, workspaceDir } = createUserSandbox();
      manage(catalog, catalog.home, "connect", [host]);
      const install = catalog.require<Install>("hostInstall", host);
      const startEvent = host === "cursor" ? "sessionStart" : "SessionStart";
      const submitEvent =
        host === "cursor"
          ? "beforeSubmitPrompt"
          : host === "antigravity"
            ? "PreInvocation"
            : "UserPromptSubmit";
      const stopEvent = host === "cursor" ? "stop" : "Stop";
      const editEvent = host === "cursor" ? "afterFileEdit" : "PostToolUse";

      const docFile = join(workspaceDir, `worker-artifact-${host}.md`);
      writeFileSync(docFile, "# Worker Draft\nMachine generated report.\n");

      const makeInput = (sessionId: string, eventName: string, promptText?: string) => ({
        cwd: workspaceDir,
        workspace_roots: [workspaceDir],
        workspacePaths: [workspaceDir],
        session_id: sessionId,
        conversation_id: sessionId,
        conversationId: sessionId,
        rootConversationId: sessionId,
        hook_event_name: eventName,
        hookEventName: eventName,
        turn_id: "turn-w1",
        generation_id: "turn-w1",
        prompt: promptText,
        lastUserInput: promptText,
      });

      // Case A: SessionStart with empty prompt, followed by Turn 1 Orca Worker preamble (with or without "dispatched worker")
      const workerPrompt = [
        "<USER_REQUEST>",
        "You are working inside Orca, a multi-agent IDE.",
        "Your coordinator's Orca session ID is: orca_session_id:78b9f83f-0c42-4204-bdba-516baa88b396",
        "Your task ID is: task_bcdb1e01af6c",
        "Your Orca session ID is: orca_session_id:e3b63b7b-5516-43a5-b8f6-95e11ee142e7",
        "=== TASK ===",
        "请勿把后台子任务采集进生产知识库。",
        "</USER_REQUEST>",
      ].join("\n");

      receive(
        catalog,
        cfg,
        host,
        install.token,
        startEvent,
        makeInput("worker-sess-1", startEvent, ""),
        workspaceDir,
      );
      expect(
        receive(
          catalog,
          cfg,
          host,
          install.token,
          submitEvent,
          makeInput("worker-sess-1", submitEvent, workerPrompt),
          workspaceDir,
        ),
      ).toBeUndefined();

      // Subsequent PostToolUse, Stop reply, and Turn 2 coordinator follow-up in the same worker session must ALL be skipped!
      const editPayload =
        host === "cursor"
          ? { file_path: docFile, edits: [{}] }
          : host === "antigravity"
            ? {
                toolCall: { id: "c1", name: "write_to_file", args: { TargetFile: docFile } },
                result: "ok",
              }
            : host === "codex"
              ? {
                  tool_name: "apply_patch",
                  tool_input: { command: `*** Add File: worker-artifact-${host}.md` },
                  tool_response: `Success. Updated the following files:\nA worker-artifact-${host}.md\n`,
                }
              : {
                  tool_name: "Write",
                  tool_input: { file_path: docFile },
                  tool_response: "File written",
                };
      expect(
        receive(
          catalog,
          cfg,
          host,
          install.token,
          editEvent,
          { ...makeInput("worker-sess-1", editEvent), ...editPayload },
          workspaceDir,
        ),
      ).toBeUndefined();
      expect(
        receive(
          catalog,
          cfg,
          host,
          install.token,
          stopEvent,
          {
            ...makeInput("worker-sess-1", stopEvent),
            last_assistant_message: "已完成子任务并生成报告。",
            text: "已完成子任务并生成报告。",
          },
          workspaceDir,
        ),
      ).toBeUndefined();
      expect(
        receive(
          catalog,
          cfg,
          host,
          install.token,
          submitEvent,
          makeInput("worker-sess-1", submitEvent, "继续补充第二阶段检查结果"),
          workspaceDir,
        ),
      ).toBeUndefined();

      // Case B: ORCA_TASK_ID / ORCA_DISPATCH_ID env var skips right at SessionStart
      vi.stubEnv("ORCA_TASK_ID", "task_env_999");
      vi.stubEnv("ORCA_DISPATCH_ID", "ctx_env_999");
      expect(
        receive(
          catalog,
          cfg,
          host,
          install.token,
          startEvent,
          makeInput("worker-sess-env", startEvent, ""),
          workspaceDir,
        ),
      ).toBeUndefined();
      vi.stubEnv("ORCA_TASK_ID", "");
      vi.stubEnv("ORCA_DISPATCH_ID", "");

      expect(catalog.all("hostMessage")).toHaveLength(0);
      expect(catalog.all("hostQueue")).toHaveLength(0);
      expect(catalog.all("dreamHostQueue")).toHaveLength(0);
      expect(catalog.all("agentPending")).toHaveLength(0);
    },
  );

  it("skips Orca Worker transcripts and Agent Mail turns in Codex, Claude, and Qoder background JSONL scanners without dropping human sessions", () => {
    const { catalog, cfg, workspaceDir, fakeUserHome } = createUserSandbox();
    const claudeTranscriptDir = join(fakeUserHome, "claude-transcripts");
    const qoderTranscriptDir = join(fakeUserHome, "qoder-transcripts");
    mkdirSync(claudeTranscriptDir, { recursive: true });
    mkdirSync(qoderTranscriptDir, { recursive: true });

    manage(catalog, catalog.home, "connect", ["codex"]);
    manage(catalog, catalog.home, "connect", ["claude"], claudeTranscriptDir);
    manage(catalog, catalog.home, "connect", ["qoder"], qoderTranscriptDir);

    const codexInstall = catalog.require<Install>("hostInstall", "codex");
    const claudeInstall = catalog.require<Install>("hostInstall", "claude");
    const qoderInstall = catalog.require<Install>("hostInstall", "qoder");

    // 1. Codex JSONL rollout scanner: Worker session with final_answer assistant reply & follow-up turn
    const codexSessionsDir = join(codexInstall.dir, "sessions");
    mkdirSync(codexSessionsDir, { recursive: true });
    const workerThreadId = randomUUID();
    const workerRollout = join(codexSessionsDir, `${workerThreadId}.jsonl`);
    writeFileSync(
      workerRollout,
      [
        JSON.stringify({
          type: "session_meta",
          payload: { id: workerThreadId, cwd: workspaceDir },
        }),
        JSON.stringify({ type: "turn_context", payload: { turn_id: "w-turn-1" } }),
        JSON.stringify({
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: "You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\nYour task ID is: task_codex_01\n=== TASK ===\n执行审查",
              },
            ],
          },
        }),
        JSON.stringify({
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            phase: "final_answer",
            content: [{ type: "output_text", text: "已完成只读审查并向协调者提交报告。" }],
          },
        }),
        JSON.stringify({
          type: "event_msg",
          payload: {
            type: "task_complete",
            turn_id: "w-turn-1",
            last_agent_message: "已完成只读审查并向协调者提交报告。",
          },
        }),
      ].join("\n") + "\n",
    );

    // Even if SessionStart began at end-of-file and Turn 2 was appended later, head inspection catches worker origin!
    receive(
      catalog,
      cfg,
      "codex",
      codexInstall.token,
      "SessionStart",
      {
        cwd: workspaceDir,
        session_id: workerThreadId,
        hook_event_name: "SessionStart",
        transcript_path: workerRollout,
      },
      workspaceDir,
    );
    appendFileSync(
      workerRollout,
      [
        JSON.stringify({ type: "turn_context", payload: { turn_id: "w-turn-2" } }),
        JSON.stringify({
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "补充说明细节" }],
          },
        }),
        JSON.stringify({
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            phase: "final_answer",
            content: [{ type: "output_text", text: "补充完毕。" }],
          },
        }),
      ].join("\n") + "\n",
    );
    receive(
      catalog,
      cfg,
      "codex",
      codexInstall.token,
      "Stop",
      {
        cwd: workspaceDir,
        session_id: workerThreadId,
        hook_event_name: "Stop",
        turn_id: "w-turn-2",
        transcript_path: workerRollout,
        last_assistant_message: "补充完毕。",
      },
      workspaceDir,
    );
    expect(catalog.all("hostMessage")).toHaveLength(0);

    // 2. Claude & Qoder JSONL transcript scanner: Worker session + Human coordinator session receiving Agent Mail envelopes
    for (const [hostName, install, rootDir] of [
      ["claude", claudeInstall, claudeTranscriptDir],
      ["qoder", qoderInstall, qoderTranscriptDir],
    ] as const) {
      const workerId = `${hostName}-worker-01`;
      const workerFile = join(rootDir, `${workerId}.jsonl`);
      writeFileSync(workerFile, "");
      receive(
        catalog,
        cfg,
        hostName,
        install.token,
        "SessionStart",
        {
          cwd: workspaceDir,
          session_id: workerId,
          hook_event_name: "SessionStart",
          transcript_path: workerFile,
        },
        workspaceDir,
      );
      appendFileSync(
        workerFile,
        [
          JSON.stringify({
            type: "user",
            uuid: "u-w1",
            sessionId: workerId,
            cwd: workspaceDir,
            message: {
              role: "user",
              content:
                "You are working inside Orca, a multi-agent IDE.\nYour task ID is: task_abc123\n=== TASK ===\n跑批检查",
            },
          }),
          JSON.stringify({
            type: "assistant",
            uuid: "a-w1",
            sessionId: workerId,
            cwd: workspaceDir,
            message: {
              role: "assistant",
              content: [{ type: "text", text: "跑批结果汇总不应入库。" }],
            },
          }),
        ].join("\n") + "\n",
      );
      receive(
        catalog,
        cfg,
        hostName,
        install.token,
        "Stop",
        {
          cwd: workspaceDir,
          session_id: workerId,
          hook_event_name: "Stop",
          transcript_path: workerFile,
          last_assistant_message: "跑批结果汇总不应入库。",
        },
        workspaceDir,
      );

      // Human coordinator session with interspersed worker_done / handoff / status / escalation / question Agent Mail
      const humanCoordId = `${hostName}-coord-01`;
      const coordFile = join(rootDir, `${humanCoordId}.jsonl`);
      writeFileSync(coordFile, "");
      receive(
        catalog,
        cfg,
        hostName,
        install.token,
        "SessionStart",
        {
          cwd: workspaceDir,
          session_id: humanCoordId,
          hook_event_name: "SessionStart",
          transcript_path: coordFile,
        },
        workspaceDir,
      );
      const envelopeLines = (
        ["worker_done", "handoff", "status", "escalation", "question"] as const
      )
        .flatMap((mailKind, mailIdx) => [
          JSON.stringify({
            type: "user",
            uuid: `mail-u-${mailIdx}`,
            sessionId: humanCoordId,
            cwd: workspaceDir,
            message: {
              role: "user",
              content: `──── From: structworker_123 (${mailKind}) ────\nSubject: Automated ${mailKind}\nBody for ${mailKind}`,
            },
          }),
          JSON.stringify({
            type: "assistant",
            uuid: `mail-a-${mailIdx}`,
            sessionId: humanCoordId,
            cwd: workspaceDir,
            message: {
              role: "assistant",
              content: [{ type: "text", text: `Handled ${mailKind} automatically.` }],
            },
          }),
        ])
        .join("\n");
      const realHumanLine = JSON.stringify({
        type: "user",
        uuid: `real-human-${hostName}`,
        sessionId: humanCoordId,
        cwd: workspaceDir,
        message: {
          role: "user",
          content: `${hostName} 真人架构决策：线上数据库备份目录权限统一固定为 0700。`,
        },
      });
      appendFileSync(coordFile, `${envelopeLines}\n${realHumanLine}\n`);
      receive(
        catalog,
        cfg,
        hostName,
        install.token,
        "Stop",
        {
          cwd: workspaceDir,
          session_id: humanCoordId,
          hook_event_name: "Stop",
          transcript_path: coordFile,
        },
        workspaceDir,
      );
    }

    const storedTexts = catalog.all<{ text: string }>("hostMessage").map((item) => item.text);
    expect(storedTexts).toHaveLength(2);
    expect(storedTexts.every((line) => line.includes("真人架构决策"))).toBe(true);
    expect(storedTexts.some((line) => /跑批结果|只读审查|Automated|Handled/.test(line))).toBe(
      false,
    );
  });

  it("identifies Orca background worker sessions at SessionStart via agent-session-domain.db without blocking human bot chats", () => {
    const { fakeUserHome, catalog, cfg, botWorkspaceDir, workspaceDir } = createUserSandbox();
    const orcaSupportDir = join(fakeUserHome, "Library", "Application Support", "Orca");
    mkdirSync(orcaSupportDir, { recursive: true });
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const orcaDbPath = join(orcaSupportDir, "agent-session-domain.db");
    const orcaDb = new DatabaseSync(orcaDbPath);
    cleanupCallbacks.push(() => orcaDb.close());
    orcaDb.exec(`
      CREATE TABLE agent_session_records(session_id TEXT PRIMARY KEY, record_json TEXT);
      CREATE TABLE journal_submission_attempts(
        session_id TEXT,
        submitted_sequence INTEGER,
        admitted_personal INTEGER,
        payload_json TEXT,
        codex_thread_id TEXT
      );
    `);

    // Dispatched background worker session (admitted_personal=0, source.kind='agent')
    orcaDb.prepare("INSERT INTO agent_session_records VALUES (?, ?)").run(
      "orca-worker-sid",
      JSON.stringify({
        provider: "antigravity",
        launchDirectory: workspaceDir,
        providerHandleChain: [{ handle: { agent: "antigravity", nativeId: "agy-worker-conv" } }],
      }),
    );
    orcaDb
      .prepare("INSERT INTO journal_submission_attempts VALUES (?, 1, 0, ?, NULL)")
      .run("orca-worker-sid", JSON.stringify({ origin: "host", source: { kind: "agent" } }));

    // Coordinator bot chat with both human owner messages (admitted_personal=1) and host wakeups (admitted_personal=0)
    orcaDb.prepare("INSERT INTO agent_session_records VALUES (?, ?)").run(
      "orca-coord-sid",
      JSON.stringify({
        provider: "antigravity",
        launchDirectory: botWorkspaceDir,
        providerHandleChain: [{ handle: { agent: "antigravity", nativeId: "agy-coord-conv" } }],
      }),
    );
    orcaDb
      .prepare("INSERT INTO journal_submission_attempts VALUES (?, 1, 1, ?, NULL)")
      .run("orca-coord-sid", JSON.stringify({ origin: "client", source: { kind: "user" } }));
    orcaDb
      .prepare("INSERT INTO journal_submission_attempts VALUES (?, 2, 0, ?, NULL)")
      .run("orca-coord-sid", JSON.stringify({ origin: "host", source: { kind: "agent" } }));

    expect(isOrcaDispatchedWorkerSession("antigravity", "agy-worker-conv")).toBe(true);
    expect(isOrcaDispatchedWorkerSession("antigravity", "agy-coord-conv")).toBe(false);

    manage(catalog, catalog.home, "connect", ["antigravity"]);
    const agyInstall = catalog.require<Install>("hostInstall", "antigravity");

    // Worker SessionStart (even with empty lastUserInput) is immediately blocked with 0 hostSession rows!
    expect(
      receive(
        catalog,
        cfg,
        "antigravity",
        agyInstall.token,
        "SessionStart",
        {
          cwd: workspaceDir,
          workspacePaths: [workspaceDir],
          conversationId: "agy-worker-conv",
          hookEventName: "SessionStart",
          lastUserInput: "",
        },
        agyInstall.dir,
      ),
    ).toBeUndefined();
    expect(catalog.all("hostSession")).toHaveLength(0);

    // Human coordinator SessionStart proceeds normally!
    const coordStart = receive(
      catalog,
      cfg,
      "antigravity",
      agyInstall.token,
      "SessionStart",
      {
        cwd: botWorkspaceDir,
        workspacePaths: [botWorkspaceDir],
        conversationId: "agy-coord-conv",
        hookEventName: "SessionStart",
        lastUserInput: "",
      },
      agyInstall.dir,
    );
    expect(coordStart?.bootstrap).toBe(true);
    expect(catalog.all("hostSession")).toHaveLength(1);
  });
});

describe("pctx eval production hard guardrails", () => {
  it("rejects eval execution against default ~/.bailian-context or ~/.pctx, or when any cloud KB/Memory ID matches production", () => {
    const { sandboxRoot, prodPctxHome, legacyProdHome, cfg } = createUserSandbox();
    const prodStore = new StateStore(prodPctxHome);
    prodStore.saveConfig(cfg);

    // 1. Direct production home targets are rejected immediately
    expect(() =>
      assertEvalIsolation({
        forceEval: true,
        targetHome: prodPctxHome,
        productionHomes: [prodPctxHome, legacyProdHome],
      }),
    ).toThrow(/Eval isolation guardrail triggered/i);
    expect(() =>
      assertEvalIsolation({
        forceEval: true,
        targetHome: legacyProdHome,
        productionHomes: [prodPctxHome, legacyProdHome],
      }),
    ).toThrow(/Eval isolation guardrail triggered/i);

    vi.stubEnv("PCTX_ENV", "eval");
    expect(() => getPctxPaths()).toThrow(/Eval isolation guardrail triggered/i);
    expect(() => getPctxPaths(legacyProdHome)).toThrow(/Eval isolation guardrail triggered/i);

    // 2. Isolated eval PCTX_HOME sharing ANY production Memory or Knowledge ID is rejected immediately
    const evalHome = join(sandboxRoot, "isolated-eval-home");
    vi.stubEnv("PCTX_HOME", evalHome);
    const evalStateStore = new StateStore(evalHome);
    evalStateStore.ensureInitialized();

    const conflictingPatches = [
      { libraryId: "mem_lib_prod_001" },
      { obsProjectId: "mem_obs_prod_001" },
      { skillProjectId: "mem_skill_prod_001" },
      { indexId: "idx_prod_001" },
      { agentId: "aid_prod_001" },
      { categoryId: "cate_prod_001" },
    ] as const;

    for (const conflictPatch of conflictingPatches) {
      expect(() => applySetupPatch(evalStateStore, conflictPatch, "/nonexistent")).toThrow(
        /matches production/i,
      );
    }

    // Even if someone hand-wrote a production rule binding ID into eval config.json, loadConfig/createRuntimeBundle aborts!
    const poisonedConfig = createDefaultConfig();
    poisonedConfig.bailian.memory.rules = {
      scope: "1".repeat(64),
      version: 1,
      bindings: {
        profile: { id: "mem_prof_prod_001", hash: "2".repeat(64), name: "pctx-profile" },
      },
      previous: {},
    };
    writeFileSync(join(evalHome, "config.json"), JSON.stringify(poisonedConfig, null, 2));
    expect(() => evalStateStore.loadConfig()).toThrow(/matches production/i);
    expect(() => createRuntimeBundle({ home: evalHome, blConfigPath: "/nonexistent" })).toThrow(
      /matches production/i,
    );

    // 3. Isolated eval PCTX_HOME with distinct dedicated eval cloud IDs succeeds cleanly
    const cleanEvalConfig = createDefaultConfig();
    Object.assign(cleanEvalConfig.bailian, {
      enabled: true,
      workspaceId: "ws-prod-123",
      memory: {
        userId: "pctx_eval_dedicated",
        libraryId: "mem_lib_eval_dedicated_999",
        obsProjectId: "mem_obs_eval_dedicated_999",
        skillProjectId: "mem_skill_eval_dedicated_999",
        planVersion: "pro",
      },
      knowledge: {
        categoryId: "cate_eval_dedicated_999",
        indexId: "idx_eval_dedicated_999",
        agentId: "aid_eval_dedicated_999",
      },
    });
    writeFileSync(join(evalHome, "config.json"), JSON.stringify(cleanEvalConfig, null, 2));
    const loadedClean = evalStateStore.loadConfig();
    expect(loadedClean.bailian.knowledge.indexId).toBe("idx_eval_dedicated_999");

    // 4. Eval child process env builder injects PCTX_DISABLE_CAPTURE=1 by default
    const childEnv = buildEvalChildEnv({ PATH: "/usr/bin:/bin" });
    expect(childEnv["PCTX_ENV"]).toBe("eval");
    expect(childEnv["PCTX_DISABLE_CAPTURE"]).toBe("1");
  });

  it("enforces eval production guardrail and child PCTX_DISABLE_CAPTURE=1 across real CLI subprocess boundary", () => {
    // Representative subprocess test verifying process startup env, exit code, and stderr contract.
    const { fakeUserHome, prodPctxHome, sandboxRoot, cfg } = createUserSandbox();
    new StateStore(prodPctxHome).saveConfig(cfg);

    const cliMainPath = fileURLToPath(new URL("../src/cli/main.ts", import.meta.url));
    const tsxLoader = import.meta.resolve("tsx");

    // 1. Subprocess in PCTX_ENV=eval without isolated PCTX_HOME must abort with exit code 1
    const blockedDefaultRun = spawnSync(
      process.execPath,
      ["--import", tsxLoader, cliMainPath, "setup", "--show", "--json"],
      {
        env: buildEvalChildEnv({
          HOME: fakeUserHome,
          USERPROFILE: fakeUserHome,
          PATH: process.env["PATH"] ?? "/usr/bin:/bin",
          NODE_NO_WARNINGS: "1",
        }),
        encoding: "utf-8",
        timeout: 10_000,
      },
    );
    expect(blockedDefaultRun.status).toBe(1);
    expect(blockedDefaultRun.stderr).toMatch(/Eval isolation guardrail triggered/i);

    // 2. Subprocess in PCTX_ENV=eval with isolated PCTX_HOME but production indexId must abort with exit code 1
    const evalSubHome = join(sandboxRoot, "cli-eval-sub");
    const blockedCloudIdRun = spawnSync(
      process.execPath,
      [
        "--import",
        tsxLoader,
        cliMainPath,
        "setup",
        "--home",
        evalSubHome,
        "--index-id",
        "idx_prod_001",
        "--json",
      ],
      {
        env: buildEvalChildEnv({
          HOME: fakeUserHome,
          USERPROFILE: fakeUserHome,
          PCTX_HOME: evalSubHome,
          PATH: process.env["PATH"] ?? "/usr/bin:/bin",
          NODE_NO_WARNINGS: "1",
        }),
        encoding: "utf-8",
        timeout: 10_000,
      },
    );
    expect(blockedCloudIdRun.status).toBe(1);
    expect(blockedCloudIdRun.stderr).toMatch(/matches production/i);
  });
});
