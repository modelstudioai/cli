import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installConnector } from "../src/cli/connectors.ts";

describe("pctx connectors install", () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "pctx-conn-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("installs Claude SKILL.md, PreCompact/Stop hooks, and optional .mcp.json", () => {
    const dir = makeDir();
    const res = installConnector({ agent: "claude", projectDir: dir, type: "all" });
    expect(res.writtenFiles).toHaveLength(3);
    expect(existsSync(join(dir, ".claude", "skills", "bailian-context", "SKILL.md"))).toBe(true);

    const settings = JSON.parse(readFileSync(join(dir, ".claude", "settings.local.json"), "utf-8"));
    expect(settings.hooks.PreCompact).toBeDefined();
    expect(settings.hooks.UserPromptSubmit).toBeDefined();
    expect(settings.hooks.Stop).toBeDefined();

    const mcp = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf-8"));
    expect(mcp.mcpServers["bailian-context"].url).toBe("http://127.0.0.1:4321/mcp");
  });

  it("installs Cursor skill + rule and Desktop stdio MCP config", () => {
    const dir = makeDir();
    installConnector({ agent: "cursor", projectDir: dir, type: "all" });
    expect(existsSync(join(dir, ".cursor", "skills", "bailian-context", "SKILL.md"))).toBe(true);
    expect(existsSync(join(dir, ".cursor", "rules", "bailian-context.mdc"))).toBe(true);
    expect(existsSync(join(dir, ".cursor", "mcp.json"))).toBe(true);

    installConnector({ agent: "desktop", projectDir: dir });
    const desktopCfg = JSON.parse(readFileSync(join(dir, "claude_desktop_mcp.json"), "utf-8"));
    expect(desktopCfg.mcpServers["bailian-context"].command).toBe("pctx");
    expect(desktopCfg.mcpServers["bailian-context"].args).toEqual(["mcp-stdio"]);
  });
});
