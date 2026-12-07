import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initPctxHome } from "../src/store/init.ts";
import { runCli } from "../src/cli/main.ts";

describe("pctx init", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates full ~/.bailian-context directory layout idempotently", () => {
    const root = mkdtempSync(join(tmpdir(), "pctx-init-"));
    tempDirs.push(root);
    const home = join(root, "home");

    const first = initPctxHome({ home });
    expect(first.created.length).toBeGreaterThanOrEqual(7);
    expect(first.skipped).toEqual([]);
    expect(existsSync(join(home, "config.json"))).toBe(true);
    expect(existsSync(join(home, "state.json"))).toBe(true);
    expect(existsSync(join(home, "inbox.json"))).toBe(true);
    expect(existsSync(join(home, "profile.md"))).toBe(true);
    expect(existsSync(join(home, "active.md"))).toBe(true);
    expect(existsSync(join(home, "interests.yaml"))).toBe(true);
    expect(existsSync(join(home, "digest", "personal"))).toBe(true);
    expect(existsSync(join(home, "digest", "procedure"))).toBe(true);
    expect(existsSync(join(home, "digest", "wiki"))).toBe(true);
    expect(existsSync(join(home, "skills"))).toBe(true);
    expect(existsSync(join(home, "daily"))).toBe(true);
    expect(existsSync(join(home, "cache"))).toBe(true);
    expect(readFileSync(join(home, ".gitignore"), "utf-8")).toContain("cache/");

    const second = initPctxHome({ home });
    expect(second.created).toEqual([]);
    expect(second.skipped.length).toBeGreaterThanOrEqual(7);
  });

  it("supports CLI `pctx init --home <dir>`", async () => {
    const root = mkdtempSync(join(tmpdir(), "pctx-cli-init-"));
    tempDirs.push(root);
    const home = join(root, "cli-home");

    const code = await runCli(["init", "--home", home, "--json"]);
    expect(code).toBe(0);
    expect(existsSync(join(home, "config.json"))).toBe(true);
  });
});
