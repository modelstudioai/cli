import { execFile, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, test } from "vite-plus/test";

const execFileAsync = promisify(execFile);
const runtimeRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const harness = join(runtimeRoot, "tests/harness/publish-cancel-main.ts");
const preload = pathToFileURL(join(runtimeRoot, "tests/harness/publish-cancel-preload.ts")).href;
const bun = process.env.BAILIAN_TEST_BUN ?? "bun";
const hasBun = spawnSync(bun, ["--version"], { stdio: "ignore" }).status === 0;

function invocation(runtime: string, scenario: string): { command: string; args: string[] } {
  if (runtime === "node") {
    return {
      command: process.execPath,
      args: ["--import", import.meta.resolve("tsx"), "--import", preload, harness, scenario],
    };
  }
  return { command: bun, args: ["--preload", preload, harness, scenario] };
}

describe.each(["node", ...(hasBun ? ["bun"] : [])])("publish cancel (%s)", (runtime) => {
  test.each(["hang", "abort"])(
    "a write failure exits promptly while the response stays open (%s)",
    async (scenario) => {
      const target = invocation(runtime, scenario);
      const { stdout, stderr } = await execFileAsync(target.command, target.args, {
        cwd: runtimeRoot,
        timeout: 10_000,
        env: {
          ...process.env,
          NODE_NO_WARNINGS: "1",
          DO_NOT_TRACK: "1",
          NO_UPDATE_NOTIFIER: "1",
        },
      });
      expect(stderr).toBe("");
      const parsed = JSON.parse(stdout) as {
        ok: boolean;
        stage?: string;
        exitCode?: number;
        message?: string;
        elapsedMs: number;
        leftovers: string[];
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.stage).toBe("publish");
      expect(parsed.exitCode).toBe(1);
      expect(parsed.message).toMatch(/ENOSPC|injected write/);
      expect(parsed.elapsedMs).toBeLessThan(3_000);
      expect(parsed.leftovers).toEqual([]);
    },
    15_000,
  );
});
