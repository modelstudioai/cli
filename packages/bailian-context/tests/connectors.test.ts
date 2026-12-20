import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installConnector } from "../src/cli/connectors.ts";
import { runCli } from "../src/cli/main.ts";
import { initPctxHome } from "../src/store/index.ts";

describe("pctx connectors install & lifecycle hooks", () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "pctx-conn-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("installs Claude SKILL.md, SessionStart/PreCompact/Stop hooks, and optional .mcp.json", () => {
    const dir = makeDir();
    const res = installConnector({ agent: "claude", projectDir: dir, type: "all" });
    expect(res.writtenFiles).toHaveLength(3);
    expect(existsSync(join(dir, ".claude", "skills", "bailian-context", "SKILL.md"))).toBe(true);

    const settings = JSON.parse(readFileSync(join(dir, ".claude", "settings.local.json"), "utf-8"));
    expect(settings.hooks.SessionStart).toBeDefined();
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

  it("installs Antigravity / Orca (`agy`) project & global connectors with hooks.json and executes `pctx hook` fail-open", async () => {
    const projDir = makeDir();
    const projRes = installConnector({ agent: "orca", projectDir: projDir, type: "all" });
    expect(projRes.agent).toBe("agy");
    expect(projRes.scope).toBe("project");
    expect(existsSync(join(projDir, ".agents", "skills", "bailian-context", "SKILL.md"))).toBe(
      true,
    );
    const projHooks = JSON.parse(readFileSync(join(projDir, ".agents", "hooks.json"), "utf-8"));
    expect(projHooks["bailian-context"].SessionStart[0].command).toContain(
      "pctx hook agy-session-start",
    );
    expect(projHooks["bailian-context"].Stop[0].command).toContain("pctx hook agy-stop");
    expect(existsSync(join(projDir, ".agents", "mcp_config.json"))).toBe(true);

    // Global agy + codex install writes without clobbering pre-existing hook array entries
    const fakeUserHome = makeDir();
    mkdirSync(join(fakeUserHome, ".codex"), { recursive: true });
    writeFileSync(
      join(fakeUserHome, ".codex", "hooks.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [{ matcher: "*", hooks: [{ type: "command", command: "existing-hook" }] }],
        },
      }),
    );

    const globalRes = installConnector({
      agent: "agy",
      projectDir: fakeUserHome,
      global: true,
      type: "all",
    });
    expect(globalRes.scope).toBe("global");
    expect(existsSync(join(fakeUserHome, ".gemini", "config", "hooks.json"))).toBe(true);
    expect(
      existsSync(join(fakeUserHome, ".gemini", "config", "skills", "bailian-context", "SKILL.md")),
    ).toBe(true);
    expect(existsSync(join(fakeUserHome, ".agents", "skills", "bailian-context", "SKILL.md"))).toBe(
      true,
    );

    installConnector({ agent: "codex", projectDir: fakeUserHome, global: true });
    // Re-run idempotently to ensure no duplicate pctx entries
    installConnector({ agent: "codex", projectDir: fakeUserHome, global: true });
    expect(existsSync(join(fakeUserHome, ".codex", "skills", "bailian-context", "SKILL.md"))).toBe(
      true,
    );
    const mergedCodexHooks = JSON.parse(
      readFileSync(join(fakeUserHome, ".codex", "hooks.json"), "utf-8"),
    );
    expect(mergedCodexHooks.hooks.SessionStart.map((g: { matcher: string }) => g.matcher)).toEqual([
      "*",
      "startup",
      "resume",
    ]);
    const skill = readFileSync(
      join(fakeUserHome, ".codex", "skills", "bailian-context", "SKILL.md"),
      "utf8",
    );
    expect(skill).toContain("学习一下");
    expect(skill).toContain("pctx expand <returned-id>");

    expect(mergedCodexHooks.hooks.SessionStart[0].hooks[0].command).toBe("existing-hook");

    // 1. Fail-open when pctx home is not initialized yet: returns `{}` without creating files or throwing
    const uninitHome = join(makeDir(), "not-initialized");
    const outChunks: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      outChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
      return true;
    });

    expect(await runCli(["hook", "agy-session-start", "--home", uninitHome])).toBe(0);
    expect(JSON.parse(outChunks.join(""))).toEqual({});
    expect(existsSync(uninitHome)).toBe(false);

    // 2. When initialized, `agy-session-start` emits Antigravity `injectSteps` JSON with `<pctx_bootstrap>`
    const pctxHome = makeDir();
    initPctxHome({ home: pctxHome });
    outChunks.length = 0;
    expect(await runCli(["hook", "agy-session-start", "--home", pctxHome, "--local"])).toBe(0);
    const agyStartJson = JSON.parse(outChunks.join("")) as {
      injectSteps: Array<{ systemMessage: { systemMessage: string } }>;
    };
    expect(agyStartJson.injectSteps[0]?.systemMessage.systemMessage).toContain("<pctx_bootstrap>");

    // 3. `agy-stop` emits `{"decision":""}`
    outChunks.length = 0;
    expect(await runCli(["hook", "agy-stop", "--home", pctxHome, "--local"])).toBe(0);
    expect(JSON.parse(outChunks.join(""))).toEqual({ decision: "" });

    // 4. `codex-session-start` emits `hookSpecificOutput` JSON & `claude-session-start` outputs plain-text `<pctx_bootstrap>`
    outChunks.length = 0;
    expect(await runCli(["hook", "codex-session-start", "--home", pctxHome, "--local"])).toBe(0);
    const codexStartJson = JSON.parse(outChunks.join("")) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(codexStartJson.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(codexStartJson.hookSpecificOutput.additionalContext).toContain("<pctx_bootstrap>");
    expect(codexStartJson.hookSpecificOutput.additionalContext).toContain(
      "--kind wiki --host codex --scope default",
    );
    expect(codexStartJson.hookSpecificOutput.additionalContext).toContain(
      "pctx expand <returned-id> --host codex --scope default",
    );

    outChunks.length = 0;
    expect(await runCli(["hook", "claude-session-start", "--home", pctxHome, "--local"])).toBe(0);
    expect(outChunks.join("")).toContain("<pctx_bootstrap>");
  });
});
