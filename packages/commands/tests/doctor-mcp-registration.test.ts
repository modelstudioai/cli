import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { withIsolatedHome } from "e2e/isolation";
import { connectMcpAgents, manifestPath } from "../src/commands/mcp/agent-config.ts";
import { inventoryConnectedMcp } from "../src/commands/doctor/mcp-inventory.ts";
import { observeMcp } from "../src/commands/doctor/hosts.ts";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

test("inventoryConnectedMcp reports empty when there is no manifest", async () => {
  await withIsolatedHome(async (_home, configDir) => {
    const inventory = inventoryConnectedMcp(configDir, _home);
    expect(inventory).toMatchObject({
      status: "empty",
      managedCount: 0,
      matchedCount: 0,
      agents: [],
      serverCodes: [],
    });
  });
});

test("observeMcp marks registration pass when empty and keeps connectivity not_run", async () => {
  await withIsolatedHome(async (home, configDir) => {
    const identity = { binName: "bl", version: "0.0.0", clientName: "test", npmPackage: "test" };
    const observed = observeMcp(
      identity,
      (text) => (typeof text === "string" ? text : text["en-US"]),
      { configDir, home },
    );
    expect(observed.registeredStatus).toBe("pass");
    expect(observed.registeredSummary).toMatch(/no managed MCP registrations/i);
    expect(observed.subchecks.map((sub) => sub.name)).toEqual([
      "mcp_registered",
      "mcp_connectivity",
    ]);
    expect(observed.subchecks[0]).toMatchObject({ status: "pass", reason: null });
    expect(observed.subchecks[1]).toMatchObject({ status: "unknown", reason: "not_run" });
    expect(observed.subchecks[1]?.detail).toMatch(/mcp tools --server/i);
  });
});

test("agent-scoped empty MCP inventory does not claim a machine-wide scan", async () => {
  await withIsolatedHome(async (home, configDir) => {
    const identity = { binName: "bl", version: "0.0.0", clientName: "test", npmPackage: "test" };
    const english = observeMcp(
      identity,
      (text) => (typeof text === "string" ? text : text["en-US"]),
      { configDir, home, agent: "cursor" },
    );
    expect(english.registeredDetail).toContain("cursor");
    expect(english.registeredDetail).not.toMatch(/on this machine/i);
    const chinese = observeMcp(
      identity,
      (text) => (typeof text === "string" ? text : text["zh-CN"]),
      { configDir, home, agent: "cursor" },
    );
    expect(chinese.registeredDetail).toContain("cursor");
    expect(chinese.registeredDetail).not.toContain("本机");
  });
});

test("inventoryConnectedMcp reports stale when manifest has no matching native entry", async () => {
  await withIsolatedHome(async (home, configDir) => {
    writeFileSync(
      join(configDir, "mcp-registrations.json"),
      JSON.stringify({
        version: 1,
        registrations: {
          "cursor:atlasmcp": {
            agent: "cursor",
            name: "atlasmcp",
            serverCode: "atlasmcp",
            transport: "streamable-http",
            endpoint: "https://example.invalid/mcp",
            path: join(home, ".cursor", "mcp.json"),
            fingerprint: "stale-fingerprint",
            cliVersion: "0.0.0",
            updatedAt: new Date().toISOString(),
          },
        },
      }),
    );
    mkdirSync(join(home, ".cursor"), { recursive: true });
    writeFileSync(
      join(home, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          atlasmcp: { url: "https://example.invalid/mcp" },
        },
      }),
    );
    const inventory = inventoryConnectedMcp(configDir, home);
    expect(inventory.status).toBe("stale");
    expect(inventory.managedCount).toBe(1);
    expect(inventory.matchedCount).toBe(0);
    const identity = { binName: "bl", version: "0.0.0", clientName: "test", npmPackage: "test" };
    const observed = observeMcp(
      identity,
      (text) => (typeof text === "string" ? text : text["zh-CN"]),
      { configDir, home },
    );
    expect(observed.registeredStatus).toBe("warn");
    expect(observed.registeredSummary).toMatch(/失效|stale/i);
  });
});

test("partial stale registrations stay warnings and can be scoped to one agent", async () => {
  await withIsolatedHome(async (home, configDir) => {
    connectMcpAgents({
      agents: ["cursor", "claude-code"],
      spec: {
        name: "atlasmcp",
        serverCode: "atlasmcp",
        transport: "streamable-http",
        endpoint: "https://example.invalid/mcp",
        headers: {},
      },
      cliVersion: "0.0.0",
      home,
      configDir,
    });
    const cursorPath = join(home, ".cursor", "mcp.json");
    const cursor = JSON.parse(readFileSync(cursorPath, "utf8")) as {
      mcpServers: Record<string, { url: string }>;
    };
    cursor.mcpServers.atlasmcp!.url = "https://changed.invalid/mcp";
    writeFileSync(cursorPath, JSON.stringify(cursor));

    const inventory = inventoryConnectedMcp(configDir, home);
    expect(inventory).toMatchObject({
      status: "stale",
      managedCount: 2,
      matchedCount: 1,
      matchedRegistrationCount: 1,
      agents: ["claude-code"],
    });
    expect(inventoryConnectedMcp(configDir, home, "claude-code")).toMatchObject({
      status: "matched",
      managedCount: 1,
      matchedRegistrationCount: 1,
    });
    expect(inventoryConnectedMcp(configDir, home, "cursor")).toMatchObject({
      status: "stale",
      managedCount: 1,
      matchedRegistrationCount: 0,
    });
  });
});

test("inventoryConnectedMcp joins managed records against native entries", async () => {
  await withIsolatedHome(async (home, configDir) => {
    connectMcpAgents({
      agents: ["cursor"],
      spec: {
        name: "atlasmcp",
        serverCode: "atlasmcp",
        transport: "streamable-http",
        endpoint: "https://example.invalid/mcp",
        headers: {},
      },
      cliVersion: "0.0.0",
      home,
      configDir,
    });
    const inventory = inventoryConnectedMcp(configDir, home);
    expect(inventory).toMatchObject({
      status: "matched",
      managedCount: 1,
      matchedCount: 1,
      matchedRegistrationCount: 1,
      serverCodes: ["atlasmcp"],
    });
    expect(inventory.matchedRegistrationCount).toBeLessThanOrEqual(inventory.managedCount);
  });
});

test("agent-scoped inventory excludes another agent on the same server", async () => {
  await withIsolatedHome(async (home, configDir) => {
    connectMcpAgents({
      agents: ["cursor", "claude-code"],
      spec: {
        name: "atlasmcp",
        serverCode: "atlasmcp",
        transport: "streamable-http",
        endpoint: "https://example.invalid/mcp",
        headers: {},
      },
      cliVersion: "0.0.0",
      home,
      configDir,
    });
    expect(inventoryConnectedMcp(configDir, home, "cursor")).toMatchObject({
      status: "matched",
      managedCount: 1,
      matchedRegistrationCount: 1,
      agents: ["cursor"],
    });
  });
});

test("an unreadable native MCP config is not reported as stale", async () => {
  await withIsolatedHome(async (home, configDir) => {
    connectMcpAgents({
      agents: ["cursor"],
      spec: {
        name: "atlasmcp",
        serverCode: "atlasmcp",
        transport: "streamable-http",
        endpoint: "https://example.invalid/mcp",
        headers: {},
      },
      cliVersion: "0.0.0",
      home,
      configDir,
    });
    writeFileSync(join(home, ".cursor", "mcp.json"), "{ invalid json");
    const inventory = inventoryConnectedMcp(configDir, home);
    expect(inventory.status).toBe("unreadable");
    expect(inventory.matchedRegistrationCount).toBe(0);
    expect(inventory.unreadable).toContain(join(home, ".cursor", "mcp.json"));
  });
});

test("a manifest whose every entry is unusable is malformed, not empty", async () => {
  await withIsolatedHome(async (home, configDir) => {
    writeFileSync(
      manifestPath(configDir),
      JSON.stringify({
        version: 1,
        registrations: {
          "cursor:nameless": { name: "nameless" },
          "claude-code:ownerless": { serverCode: "ownerless" },
        },
      }),
    );
    const inventory = inventoryConnectedMcp(configDir, home);
    expect(inventory).toMatchObject({
      status: "malformed",
      managedCount: 0,
      malformedCount: 2,
    });

    const identity = { binName: "bl", version: "0.0.0", clientName: "test", npmPackage: "test" };
    const english = observeMcp(
      identity,
      (text) => (typeof text === "string" ? text : text["en-US"]),
      { configDir, home },
    );
    expect(english.registeredStatus).toBe("warn");
    expect(english.registeredDetail).toContain("not an empty registration list");
    expect(english.registeredDetail).not.toMatch(/no managed MCP registrations/i);
    const chinese = observeMcp(
      identity,
      (text) => (typeof text === "string" ? text : text["zh-CN"]),
      { configDir, home },
    );
    expect(chinese.registeredDetail).toContain("这不代表注册表为空");
  });
});

test("usable registrations still disclose the manifest entries that were dropped", async () => {
  await withIsolatedHome(async (home, configDir) => {
    connectMcpAgents({
      agents: ["cursor"],
      spec: {
        name: "atlasmcp",
        serverCode: "atlasmcp",
        transport: "streamable-http",
        endpoint: "https://example.invalid/mcp",
        headers: {},
      },
      cliVersion: "0.0.0",
      home,
      configDir,
    });
    const manifest = manifestPath(configDir);
    const stored = JSON.parse(readFileSync(manifest, "utf8")) as {
      version: number;
      registrations: Record<string, unknown>;
    };
    stored.registrations["cursor:corrupt"] = { name: "corrupt" };
    writeFileSync(manifest, JSON.stringify(stored));

    const inventory = inventoryConnectedMcp(configDir, home);
    // The usable record matches, so the verdict stays as before; the count proves the
    // dropped entry is outside every ratio rather than folded into "no registrations".
    expect(inventory).toMatchObject({ status: "matched", managedCount: 1, malformedCount: 1 });

    const identity = { binName: "bl", version: "0.0.0", clientName: "test", npmPackage: "test" };
    const observed = observeMcp(
      identity,
      (text) => (typeof text === "string" ? text : text["en-US"]),
      { configDir, home },
    );
    expect(observed.registeredDetail).toContain("1 registration(s) ignored");
  });
});
