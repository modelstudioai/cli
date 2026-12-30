import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildIsolatedCliEnv } from "e2e/isolation";
import { expect, test } from "vite-plus/test";
import { runCommandInProcess } from "./helpers.ts";
import { TOKEN_PLAN_ROUTES } from "./topic-routes.ts";

test.each([
  ["account get", "组织", "GetTokenPlanAccountDetail"],
  ["org get", "单点登录方式", "GetOrganization"],
  ["autorenew get --edition team", "自动续费状态", "CheckTokenPlanAutoRenewal"],
  ["catalog --anonymous --include-models", "支持的模型清单", "listTokenPlanModels"],
  ["status --edition personal", "赠送额度", "/personal/api/v2/usage"],
  ["status --edition team --seat-id seat123", "席位明细 · seat123", "GetSubscriptionSeatDetails"],
])("%s separates query previews from request details", async (path, summary, action) => {
  const isolated = buildIsolatedCliEnv();
  try {
    const environment = {
      ...isolated.env,
      HTTP_PROXY: undefined,
      HTTPS_PROXY: undefined,
      http_proxy: undefined,
      https_proxy: undefined,
      NODE_OPTIONS: undefined,
      NO_UPDATE_NOTIFIER: "1",
      DO_NOT_TRACK: "1",
    };
    const preview = ["token-plan", ...path.split(" "), "--dry-run", "--output", "text"];
    for (const language of ["zh-CN", "en-US"]) {
      writeFileSync(
        join(isolated.env.BAILIAN_CONFIG_DIR!, "config.json"),
        JSON.stringify({ language, telemetry: false }),
      );
      const result = await runCommandInProcess(
        TOKEN_PLAN_ROUTES,
        [...preview, "--verbose"],
        environment,
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain(language === "zh-CN" ? summary : "Planned checks");
      expect(result.stdout).not.toMatch(/requests:|zeldaHttp|dependsOn|endpoint:|action:/);
      expect(result.stderr).toContain(action);
      expect(result.stdout + result.stderr).not.toMatch(/reset-card|重置卡/i);
      if (path.includes("--seat-id"))
        expect(result.stdout).not.toMatch(/自动续费|Auto-renewal|团队版档位|Team tiers/);
    }
  } finally {
    isolated.dispose();
  }
});
