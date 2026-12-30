import { describe, expect, test } from "vite-plus/test";
import { runCli } from "./helpers.ts";
describe("usage compatibility at product entry", () => {
  test.each([
    ["stats", "usage models"],
    ["summary", "usage overview"],
    ["free", "benefit free-tier"],
    ["freetier", "free-quota-only"],
  ])("usage %s keeps Console auth and emits migration guidance", async (path, target) => {
    const help = await runCli(["usage", path, "--help"]);
    expect(help.exitCode, help.stderr).toBe(0);
    expect(help.stderr).toMatch(/Deprecated|已废弃|已弃用/);
    expect(help.stderr).toContain(target);
    expect(help.stderr).toContain("--console-region");
    expect(help.stderr).not.toContain("--access-key-id");
    const result = await runCli([
      "usage",
      path,
      "--workspace-id",
      "ws-test",
      ...(path === "freetier" ? ["--model", "qwen-plus"] : []),
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain("DEPRECATED_COMMAND");
    expect(result.stdout).not.toContain("DEPRECATED_COMMAND");
    expect(JSON.parse(result.stdout)).toBeTruthy();
  });
  test("benefit parent and action are both runnable", async () => {
    const plan = await runCli(["benefit", "free-tier", "--dry-run", "--output", "json"]);
    expect(plan.exitCode, plan.stderr).toBe(0);
    expect(JSON.parse(plan.stdout).api).toContain("queryFreeTierQuotaAsyn");
    const gate = await runCli([
      "benefit",
      "free-tier",
      "free-quota-only",
      "--all",
      "--off",
      "--output",
      "json",
    ]);
    expect(gate.exitCode, gate.stderr).toBe(7);
  });
});
