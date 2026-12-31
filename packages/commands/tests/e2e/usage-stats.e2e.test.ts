import { expect, test, vi } from "vite-plus/test";
import { httpTransport } from "bailian-cli-core";
import { runCommandInProcess } from "./helpers.ts";
import { USAGE_ROUTES } from "./topic-routes.ts";

test.each([
  ["stats", [], "usage overview"],
  ["stats", ["--model", "qwen-plus", "--type", "Text", "--dry-run"], "usage models"],
  ["summary", [], "benefit free-tier"],
  ["summary", ["--dry-run", "--days", "30", "--console-region", "cn-beijing"], "benefit free-tier"],
] as const)(
  "retired usage %s gives offline migration guidance (%#)",
  async (command, flags, replacement) => {
    const fetch = vi
      .spyOn(httpTransport, "fetch")
      .mockRejectedValue(new Error("unexpected request"));
    try {
      const result = await runCommandInProcess(
        USAGE_ROUTES,
        ["usage", command, "--workspace-id", "ws-test", ...flags, "--output", "json"],
        {
          NODE_OPTIONS: undefined,
          HTTP_PROXY: undefined,
          HTTPS_PROXY: undefined,
          http_proxy: undefined,
          https_proxy: undefined,
        },
      );
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(replacement);
      expect(result.stderr).toContain("--workspace-id");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  },
);
