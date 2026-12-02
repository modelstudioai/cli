import { describe, expect, test } from "vite-plus/test";
import { runCommandHelp } from "./helpers.ts";
import { USAGE_ROUTES } from "./topic-routes.ts";

describe("e2e: usage/billing openapi commands help", () => {
  test("usage trend/dimensions/detail --help", async () => {
    for (const path of ["trend", "dimensions", "detail"] as const) {
      const { stderr, exitCode } = await runCommandHelp(USAGE_ROUTES, ["usage", path, "--help"]);
      expect(exitCode, stderr).toBe(0);
      expect(stderr).toContain(`bl usage ${path}`);
    }
  });

  test("billing overview/trend/details/breakdown/dimensions --help", async () => {
    for (const path of ["overview", "trend", "details", "breakdown", "dimensions"] as const) {
      const { stderr, exitCode } = await runCommandHelp(USAGE_ROUTES, ["billing", path, "--help"]);
      expect(exitCode, stderr).toBe(0);
      expect(stderr).toContain(`bl billing ${path}`);
    }
  });

  test("usage stats --help reflects openapi query flags", async () => {
    const { stderr, exitCode } = await runCommandHelp(USAGE_ROUTES, ["usage", "stats", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--details|--max-results|--granularity|--api-key-id/);
  });
});
