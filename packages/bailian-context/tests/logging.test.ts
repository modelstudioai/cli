import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FetchBailianTransport } from "../src/adapters/bailian/index.ts";
import { runCli } from "../src/cli/main.ts";
import { startDaemonServer, type RunningDaemon } from "../src/daemon/index.ts";
import { ContextEngine } from "../src/engine/index.ts";
import {
  capJsonlFileIfOversized,
  enforceCacheByteBudget,
  PctxLogger,
  rotateDaemonLogIfOversized,
} from "../src/shared/index.ts";
import { initPctxHome } from "../src/store/index.ts";
import { renderLocalWebUi } from "../src/web-ui/index.ts";

describe("structured diagnostic logs, secret redaction, T2 silent-degradation warnings & pctx logs CLI", () => {
  const dirs: string[] = [];
  const daemons: RunningDaemon[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const d of daemons.splice(0)) await d.stop();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("redacts sk- keys, Bearer tokens, x-pctx-token, and OSS signed URL query params before writing to disk", () => {
    const home = mkdtempSync(join(tmpdir(), "pctx-logs-redact-"));
    dirs.push(home);
    initPctxHome({ home });

    const logger = new PctxLogger({ home });
    logger.warn({
      module: "bailian",
      event: "http.error_response",
      message:
        "Auth failed with Bearer sk-1234567890abcdef and url https://oss-cn.aliyuncs.com/doc.md?OSSAccessKeyId=LTAI5t123&Signature=abcXYZ123&Expires=999",
      requestId: "req-dashscope-001",
      meta: {
        apiKey: "sk-1234567890abcdef",
        Authorization: "Bearer secret_jwt_value",
        "x-pctx-token": "local_daemon_tok",
        safeField: "keep-me",
      },
    });

    const rawFile = readFileSync(logger.getLogFilePath(), "utf-8");
    expect(rawFile).not.toContain("sk-1234567890abcdef");
    expect(rawFile).not.toContain("secret_jwt_value");
    expect(rawFile).not.toContain("local_daemon_tok");
    expect(rawFile).not.toContain("LTAI5t123");
    expect(rawFile).not.toContain("abcXYZ123");
    expect(rawFile).toContain("[REDACTED]");
    expect(rawFile).toContain("Expires=999");
    expect(rawFile).toContain("req-dashscope-001");
    expect(rawFile).toContain("keep-me");
  });

  it("logs T2 cloud degradation warning when Bailian Memory/Knowledge fails while still returning local hits", async () => {
    const home = mkdtempSync(join(tmpdir(), "pctx-logs-t2-"));
    dirs.push(home);

    const engine = new ContextEngine({
      home,
      cloudMemory: {
        isConfigured: () => true,
        async searchMemory() {
          throw new Error("Bailian 401 invalid sk-secretkey99999999");
        },
      },
      cloudKnowledge: {
        isConfigured: () => true,
        async searchKnowledge() {
          throw new Error("Knowledge agentDeploy timeout");
        },
      },
    });

    await engine.curate({
      kind: "wiki",
      title: "Fallback Local Note",
      text: "gateway retry timeout policy",
    });

    // Force T2 hybrid query (`chunks` or `hybrid` without high-conf T1 gap)
    const res = await engine.query({ query: "unknown cloud topic gateway", mode: "chunks" });
    expect(res.tier).toBe("T2");

    const warnLogs = engine.getLogs({ level: "warn", module: "engine" });
    expect(warnLogs.some((l) => l.event === "query.t2_knowledge_degraded")).toBe(true);

    // Also test hybrid where memory leg throws
    await engine.query({ query: "another topic without high T1 score", mode: "hybrid" });
    const allEngineWarns = engine.getLogs({ level: "warn", module: "engine" });
    const memWarn = allEngineWarns.find((l) => l.event === "query.t2_memory_degraded");
    expect(memWarn).toBeDefined();
    expect(memWarn?.message).not.toContain("sk-secretkey99999999");
    expect(memWarn?.message).toContain("memory, error");
    expect(memWarn?.message).not.toContain("invalid");
    expect(res.cloud).toEqual({ knowledge: "timeout" });
  });

  it("captures Bailian HTTP status & request_id in FetchBailianTransport and supports --debug live stderr", async () => {
    const home = mkdtempSync(join(tmpdir(), "pctx-logs-transport-"));
    dirs.push(home);
    initPctxHome({ home });

    const stderrChunks: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
      return true;
    });

    const logger = new PctxLogger({ home, debugStderr: true });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ request_id: "req-bailian-7788", code: "InvalidWorkspace" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const transport = new FetchBailianTransport("sk-livekey1234567890", { logger });
    await expect(
      transport.requestJson({
        url: "https://dashscope.aliyuncs.com/api/v2/apps/memory",
        method: "POST",
        body: { hello: "world" },
      }),
    ).rejects.toThrow(/400/);

    const logs = logger.readLogs({ level: "warn", module: "bailian" });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.requestId).toBe("req-bailian-7788");
    expect(logs[0]?.meta?.["code"]).toBe("InvalidWorkspace");
    expect(stderrChunks.join("")).toContain("req=req-bailian-7788");
  });

  it("serves authenticated /v1/logs for Web UI, filters via `pctx logs`, prunes >7d files, and rotates oversized daemon.log", async () => {
    const home = mkdtempSync(join(tmpdir(), "pctx-logs-cli-"));
    dirs.push(home);
    const engine = new ContextEngine({ home });

    engine.logger.info({
      module: "dream",
      event: "run.completed",
      message: "Distilled 2 files",
      durationMs: 412,
    });
    engine.logger.error({
      module: "plugin",
      event: "plugin.load_failed",
      message: "dws exited with code 1",
    });

    // 1. Daemon /v1/logs requires x-pctx-token when authToken is configured, and Web UI includes Logs tab
    const daemon = await startDaemonServer({
      engine,
      version: "0.4.0-test",
      port: 0,
      authToken: "log_tok_999",
      watchFiles: false,
      extensions: {
        renderWebUi: (tok) => renderLocalWebUi("0.4.0-test", tok),
      },
    });
    daemons.push(daemon);

    const html = await (await fetch(`${daemon.url}/`)).text();
    expect(html).toContain("系统日志 (Logs)");

    const unauthed = await fetch(`${daemon.url}/v1/logs`);
    expect(unauthed.status).toBe(401);

    const authed = await fetch(`${daemon.url}/v1/logs?level=error&module=plugin`, {
      headers: { "x-pctx-token": "log_tok_999" },
    });
    expect(authed.status).toBe(200);
    const payload = (await authed.json()) as { logs: Array<{ event: string }> };
    expect(payload.logs).toHaveLength(1);
    expect(payload.logs[0]?.event).toBe("plugin.load_failed");

    // 2. CLI `pctx logs --level error --json`
    const stdoutChunks: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      stdoutChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
      return true;
    });

    const code = await runCli(["logs", "--home", home, "--level", "error", "--json"]);
    expect(code).toBe(0);
    const cliParsed = JSON.parse(stdoutChunks.join("")) as {
      logs: Array<{ level: string; module: string; event: string }>;
    };
    expect(cliParsed.logs).toHaveLength(1);
    expect(cliParsed.logs[0]?.module).toBe("plugin");

    // 3. Retention pruning cleans expired app-YYYY-MM-DD.jsonl alongside trace-YYYY-MM-DD.jsonl
    const oldLogFile = join(engine.stateStore.paths.cacheDir, "app-2020-01-01.jsonl");
    writeFileSync(oldLogFile, '{"ts":"2020-01-01T00:00:00Z"}\n', "utf-8");
    expect(existsSync(oldLogFile)).toBe(true);
    const removed = engine.sidecar.pruneOldTraces(7);
    expect(removed).toContain("app-2020-01-01.jsonl");
    expect(existsSync(oldLogFile)).toBe(false);

    // 4. daemon.log > maxBytes rotation
    const daemonLog = engine.stateStore.paths.daemonLog;
    writeFileSync(daemonLog, "x".repeat(200_000), "utf-8");
    const rotated = rotateDaemonLogIfOversized(daemonLog, 100_000);
    expect(rotated).toBe(true);
    const afterText = readFileSync(daemonLog, "utf-8");
    expect(afterText).toContain("pctx daemon.log truncated");
    expect(Buffer.byteLength(afterText)).toBeLessThan(120_000);
  });

  it("enforces per-file & total cache byte budgets and supports `pctx logs clean` / `pctx clean` / `--stats` without touching memories", async () => {
    const home = mkdtempSync(join(tmpdir(), "pctx-logs-clean-"));
    dirs.push(home);
    const engine = new ContextEngine({ home });

    // Seed a real memory document to verify clean NEVER touches user memories
    const curated = await engine.curate({
      kind: "wiki",
      title: "Sacred Memory",
      text: "Must never be deleted by pctx clean",
    });

    const cacheDir = engine.stateStore.paths.cacheDir;

    // 1. Single-file cap snaps cleanly to newline boundary so remaining JSONL lines parse cleanly
    const bigToday = engine.logger.getLogFilePath("2026-12-09");
    const sampleLine = JSON.stringify({
      ts: "2026-12-09T00:00:00.000Z",
      level: "info",
      pid: 1,
      module: "daemon",
      event: "tick",
      message: "pad-".padEnd(400, "a"),
    });
    writeFileSync(bigToday, `${Array.from({ length: 260 }, () => sampleLine).join("\n")}\n`);
    const capped = capJsonlFileIfOversized(bigToday, 80_000);
    expect(capped).toBe(true);
    const remainingLines = readFileSync(bigToday, "utf-8").trim().split("\n");
    expect(remainingLines.length).toBeGreaterThan(10);
    expect(() => JSON.parse(remainingLines[0]!)).not.toThrow();

    // 2. Total directory byte budget evicts oldest dated files first
    writeFileSync(join(cacheDir, "app-2026-12-05.jsonl"), "a".repeat(120_000));
    writeFileSync(join(cacheDir, "app-2026-12-06.jsonl"), "b".repeat(120_000));
    writeFileSync(join(cacheDir, "trace-2026-12-07.jsonl"), "c".repeat(60_000));
    writeFileSync(engine.stateStore.paths.daemonLog, "daemon boot line\n");

    const budget = enforceCacheByteBudget(cacheDir, {
      maxFileBytes: 200_000,
      maxTotalBytes: 220_000,
    });
    expect(budget.removedFiles).toContain("app-2026-12-05.jsonl");
    expect(budget.remainingBytes).toBeLessThanOrEqual(220_000);

    // 3. `pctx logs --stats --json`
    const outStats: string[] = [];
    const spy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        outStats.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
        return true;
      });
    expect(await runCli(["logs", "--stats", "--home", home, "--json"])).toBe(0);
    const statsJson = JSON.parse(outStats.join("")) as {
      totalBytes: number;
      appLogBytes: number;
      traceBytes: number;
    };
    expect(statsJson.appLogBytes).toBeGreaterThan(0);
    expect(statsJson.traceBytes).toBeGreaterThan(0);

    // 4. `pctx logs clean --dry-run` leaves files intact, then `pctx logs clean` removes app logs & truncates daemon.log while keeping traces & memories
    outStats.length = 0;
    expect(await runCli(["logs", "clean", "--dry-run", "--home", home, "--json"])).toBe(0);
    const dryRes = JSON.parse(outStats.join("")) as { dryRun: boolean; freedBytes: number };
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.freedBytes).toBeGreaterThan(0);

    outStats.length = 0;
    expect(await runCli(["logs", "clean", "--home", home, "--json"])).toBe(0);
    const cleanRes = JSON.parse(outStats.join("")) as {
      removedFiles: string[];
      truncatedFiles: string[];
    };
    expect(cleanRes.truncatedFiles).toContain("daemon.log");
    // daemon.log still exists on disk (size 0) so open daemon fd stays valid
    expect(existsSync(engine.stateStore.paths.daemonLog)).toBe(true);
    expect(readFileSync(engine.stateStore.paths.daemonLog, "utf-8")).toBe("");
    // traces untouched unless `--all`
    expect(existsSync(join(cacheDir, "trace-2026-12-07.jsonl"))).toBe(true);

    // 5. `pctx clean --all` also clears traces, while user memory markdown remains 100% intact
    outStats.length = 0;
    expect(await runCli(["clean", "--all", "--home", home, "--json"])).toBe(0);
    spy.mockRestore();
    expect(existsSync(join(cacheDir, "trace-2026-12-07.jsonl"))).toBe(false);
    expect(engine.index.getById(curated.id)?.title).toBe("Sacred Memory");
  });
});
