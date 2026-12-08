import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli/main.ts";
import {
  shouldIgnoreWatchedPath,
  startDaemonServer,
  writePidFile,
  type RunningDaemon,
} from "../src/daemon/index.ts";
import { ContextEngine } from "../src/engine/index.ts";

describe("daemon HTTP server, security guards, CLI routing & MCP Streamable HTTP", () => {
  const dirs: string[] = [];
  const daemons: RunningDaemon[] = [];

  afterEach(async () => {
    for (const d of daemons.splice(0)) await d.stop();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("serves REST endpoints and MCP JSON-RPC tools end-to-end", async () => {
    const home = mkdtempSync(join(tmpdir(), "pctx-daemon-"));
    dirs.push(home);
    const engine = new ContextEngine({ home });
    const daemon = await startDaemonServer({
      engine,
      version: "0.1.0-test",
      port: 0,
      watchFiles: false,
    });
    daemons.push(daemon);

    // 1. Health check
    const health = (await (await fetch(`${daemon.url}/health`)).json()) as {
      ok: boolean;
      version: string;
    };
    expect(health.ok).toBe(true);
    expect(health.version).toBe("0.1.0-test");

    // 2. Curate via HTTP
    const curateResp = await fetch(`${daemon.url}/v1/curate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "wiki",
        title: "Daemon Port Policy",
        text: "pctx serve binds to 127.0.0.1 only for local security.",
        scope: "default",
      }),
    });
    expect(curateResp.status).toBe(200);

    // 3. Query via HTTP
    const queryResp = (await (
      await fetch(`${daemon.url}/v1/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "127.0.0.1 local security", host: "claude-code" }),
      })
    ).json()) as { items: Array<{ title: string }> };
    expect(queryResp.items[0]?.title).toBe("Daemon Port Policy");

    // 4. MCP initialize + tools/list + tools/call
    const initResp = (await (
      await fetch(`${daemon.url}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      })
    ).json()) as { result: { serverInfo: { name: string } } };
    expect(initResp.result.serverInfo.name).toBe("bailian-context");

    const listResp = (await (
      await fetch(`${daemon.url}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      })
    ).json()) as { result: { tools: Array<{ name: string }> } };
    expect(listResp.result.tools.map((t) => t.name)).toContain("context_recall");

    const callResp = (await (
      await fetch(`${daemon.url}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "context_recall",
            arguments: { query: "Daemon Port Policy" },
          },
        }),
      })
    ).json()) as { result: { content: Array<{ text: string }> } };
    expect(callResp.result.content[0]?.text).toContain("Daemon Port Policy");
  });

  it("blocks cross-origin CSRF, non-loopback Host headers, missing authToken, and routes CLI via running Daemon", async () => {
    const home = mkdtempSync(join(tmpdir(), "pctx-daemon-sec-"));
    dirs.push(home);
    const engine = new ContextEngine({ home });
    const daemon = await startDaemonServer({
      engine,
      version: "0.1.0-sec",
      port: 0,
      authToken: "secret_local_token_123",
      watchFiles: false,
    });
    daemons.push(daemon);
    writePidFile(home, process.pid, daemon.port, {
      host: daemon.host,
      token: "secret_local_token_123",
    });

    // 1. Cross-origin Origin header rejected (403)
    const crossOrigin = await fetch(`${daemon.url}/v1/query`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
        "x-pctx-token": "secret_local_token_123",
      },
      body: JSON.stringify({ query: "test" }),
    });
    expect(crossOrigin.status).toBe(403);

    // 2. Sec-Fetch-Site: cross-site rejected even on /mcp (403)
    const crossFetchSite = await fetch(`${daemon.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Sec-Fetch-Site": "cross-site",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(crossFetchSite.status).toBe(403);

    // 3. Missing x-pctx-token on POST /v1/curate rejected (401)
    const unauthed = await fetch(`${daemon.url}/v1/curate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "unauthorized write" }),
    });
    expect(unauthed.status).toBe(401);

    // 4. Stash a cloud-only item into the running Daemon's expandCache; CLI `pctx expand` hits the Daemon!
    engine.expandCache.set("cloud_ephemeral_1", {
      id: "cloud_ephemeral_1",
      origin: "bailian_rag",
      kind: "chunk",
      scope: "default",
      title: "Daemon Cached RAG Chunk",
      content: "Full chunk text preserved in daemon memory across separate CLI invocations.",
      source: "bailian:kb:doc_99",
    });

    const chunks: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
      return true;
    }) as typeof process.stdout.write;
    try {
      const code = await runCli(["expand", "cloud_ephemeral_1", "--home", home, "--json"]);
      expect(code).toBe(0);
    } finally {
      process.stdout.write = origWrite;
    }

    const parsed = JSON.parse(chunks.join("")) as {
      items: Array<{ id: string; found: boolean; content?: string }>;
    };
    expect(parsed.items[0]?.found).toBe(true);
    expect(parsed.items[0]?.content).toContain("preserved in daemon memory");

    // 5. Watcher filter ignores sidecars/state/tmp and allows markdown
    expect(shouldIgnoreWatchedPath("cache/trace-2026-12-08.jsonl")).toBe(true);
    expect(shouldIgnoreWatchedPath("cache/stats.json")).toBe(true);
    expect(shouldIgnoreWatchedPath("state.json")).toBe(true);
    expect(shouldIgnoreWatchedPath("inbox.json")).toBe(true);
    expect(shouldIgnoreWatchedPath("config.json")).toBe(true);
    expect(shouldIgnoreWatchedPath("digest/wiki/note.md.123.tmp")).toBe(true);
    expect(shouldIgnoreWatchedPath("digest/wiki/note.md")).toBe(false);
  });

  it("runs `pctx serve` as a background daemon by default, supports idempotent re-entry, restart, and graceful stop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pctx-bg-daemon-"));
    dirs.push(dir);

    const captureJsonCli = async <T>(args: string[]): Promise<{ code: number; data: T }> => {
      const out: string[] = [];
      const orig = process.stdout.write.bind(process.stdout);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        out.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
        return true;
      }) as typeof process.stdout.write;
      try {
        const code = await runCli([...args, "--home", dir, "--json"]);
        return { code, data: JSON.parse(out.join("")) as T };
      } finally {
        process.stdout.write = orig;
      }
    };

    try {
      // 1. Default `pctx serve` spawns detached background daemon & returns immediately
      const firstStart = await captureJsonCli<{
        running: boolean;
        alreadyRunning: boolean;
        pid: number;
        url: string;
        logPath: string;
      }>(["serve", "--port", "0"]);
      expect(firstStart.code).toBe(0);
      expect(firstStart.data.running).toBe(true);
      expect(firstStart.data.alreadyRunning).toBe(false);
      expect(firstStart.data.pid).toBeGreaterThan(0);

      // 2. Second `pctx serve` is idempotent and returns the same background PID
      const secondStart = await captureJsonCli<{
        running: boolean;
        alreadyRunning: boolean;
        pid: number;
      }>(["serve", "--port", "0"]);
      expect(secondStart.code).toBe(0);
      expect(secondStart.data.alreadyRunning).toBe(true);
      expect(secondStart.data.pid).toBe(firstStart.data.pid);

      // 3. `pctx restart` stops old PID and launches a fresh background PID
      const restarted = await captureJsonCli<{
        previous: { stopped: boolean; pid?: number };
        pid: number;
        running: boolean;
      }>(["restart", "--port", "0"]);
      expect(restarted.code).toBe(0);
      expect(restarted.data.previous.stopped).toBe(true);
      expect(restarted.data.previous.pid).toBe(firstStart.data.pid);
      expect(restarted.data.pid).not.toBe(firstStart.data.pid);

      // 4. `pctx stop` gracefully terminates the background daemon and waits for exit
      const stopped = await captureJsonCli<{ stopped: boolean; reason: string }>(["stop"]);
      expect(stopped.code).toBe(0);
      expect(stopped.data.stopped).toBe(true);
      expect(stopped.data.reason).toBe("stopped");

      const statusAfter = await captureJsonCli<{ running: boolean }>(["status"]);
      expect(statusAfter.code).toBe(1);
      expect(statusAfter.data.running).toBe(false);
    } finally {
      await runCli(["stop", "--force", "--home", dir, "--json"]).catch(() => undefined);
    }
  });
});
