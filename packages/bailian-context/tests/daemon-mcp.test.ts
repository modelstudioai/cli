import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ContextEngine } from "../src/engine/index.ts";
import { startDaemonServer, type RunningDaemon } from "../src/daemon/index.ts";

describe("daemon HTTP server & MCP Streamable HTTP", () => {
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
        scope: "dev",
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
});
