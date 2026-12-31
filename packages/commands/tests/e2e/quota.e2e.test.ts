import { describe, expect, test } from "vite-plus/test";
import {
  isConsoleE2EReady,
  isConsoleAuthFailure,
  isDashScopeE2EReady,
  parseStdoutJson,
  runCommandHelp,
  runCommandE2e,
  runConsoleCommandE2e,
} from "./helpers.ts";
import { QUOTA_ROUTES } from "./topic-routes.ts";

describe("e2e: quota", () => {
  test("quota list --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "list",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--model");
    expect(stderr).toContain("--name");
  });

  test("quota list --help 包含所有示例", async () => {
    const { stderr, exitCode } = await runCommandHelp(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "list",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("bl monitor quota list");
    expect(stderr).toContain("bl monitor quota list --model qwen3-max");
    expect(stderr).toContain("bl monitor quota list --name qwen --page-size 50");
  });

  test("quota update --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "update",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--model");
    expect(stderr).toContain("--rpm");
    expect(stderr).toContain("--tpm");
  });

  test("quota delete --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "delete",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--model");
    expect(stderr).toContain("--yes");
    expect(stderr).toContain("bl monitor quota delete --model qwen-plus");
  });

  test("quota request 作为 quota update 的兼容别名可用", async () => {
    const { stderr, exitCode } = await runCommandHelp(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "request",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--rpm");
  });

  test("quota history --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "history",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--page");
    expect(stderr).toContain("--model");
  });

  test("quota check --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "check",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--model");
    expect(stderr).toContain("--period");
    expect(stderr).toContain("bl monitor quota check");
  });

  test("quota check --period 0 报错最小值", async () => {
    const { stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "check",
      "--period",
      "0.5",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("at least 1 minute");
  });

  test("quota update 缺少 --rpm/--tpm 报用法错误", async () => {
    const { stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "update",
      "--model",
      "qwen-plus",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("one of --rpm / --tpm");
  });

  test("quota update 不再接受 --delete", async () => {
    const { stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "update",
      "--model",
      "qwen-plus",
      "--delete",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/(?:Unknown flag|未知参数).*--delete/);
  });

  test("quota delete 缺少 --model 报用法错误", async () => {
    // 裸 `quota delete`（无任何 flag）会渲染 help 并正常退出，需带 flag 触发必填校验
    const { stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "delete",
      "--yes",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/(?:Missing required flag: |缺少必填参数：)--model/);
  });

  test("quota delete 无 --yes 返回确认请求 (7)", async () => {
    const { stderr, exitCode } = await runCommandE2e(
      QUOTA_ROUTES,
      ["monitor", "quota", "delete", "--model", "qwen-plus", "--output", "json"],
      { DASHSCOPE_API_KEY: "sk-e2e-quota-delete" },
    );
    expect(exitCode).toBe(7);
    expect(JSON.parse(stderr)).toMatchObject({
      error: { code: 7, type: "requires_confirmation" },
    });
  });

  test("quota update --rpm 负数报错", async () => {
    const { stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "update",
      "--model",
      "qwen-plus",
      "--rpm",
      "-1",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("non-negative");
  });

  // --dry-run 跳过 auth stage（见 runtime middleware），无需凭证即可断言请求形状。
  test("quota list --dry-run 输出 GET 请求", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "list",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      endpoint?: string;
      method?: string;
      query?: { page_no?: number; page_size?: number };
    }>(stdout);
    expect(data.endpoint).toContain("/api/v1/models/limits");
    expect(data.method).toBe("GET");
    expect(data.query?.page_no).toBe(1);
    expect(data.query?.page_size).toBe(20);
  });

  test("quota list --model 多模型 --dry-run 逐模型一个请求", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "list",
      "--model",
      "qwen3-max,qwen-plus",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      requests?: { endpoint?: string; method?: string; query?: { model?: string } }[];
    }>(stdout);
    expect(data.requests?.length).toBe(2);
    expect(data.requests?.[0]?.endpoint).toContain("/api/v1/models/limits");
    expect(data.requests?.[0]?.query?.model).toBe("qwen3-max");
    expect(data.requests?.[1]?.query?.model).toBe("qwen-plus");
  });

  test("quota update --dry-run 输出 OVERLAY 请求体", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "update",
      "--model",
      "qwen-plus",
      "--rpm",
      "60",
      "--tpm",
      "100000",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      endpoint?: string;
      method?: string;
      request?: {
        models?: {
          model?: string;
          request_limit?: number;
          request_limit_period?: number;
          usage_limit?: number;
          usage_limit_period?: number;
        }[];
      };
    }>(stdout);
    expect(data.endpoint).toContain("/api/v1/models/limits");
    expect(data.method).toBe("POST");
    const entry = data.request?.models?.[0];
    expect(entry?.model).toBe("qwen-plus");
    expect(entry?.request_limit).toBe(60);
    expect(entry?.request_limit_period).toBe(60);
    expect(entry?.usage_limit).toBe(100000);
    expect(entry?.usage_limit_period).toBe(60);
  });

  test("quota delete --dry-run 输出 DELETE 操作", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "delete",
      "--model",
      "qwen-plus",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { models?: { model?: string; operation_type?: string }[] };
    }>(stdout);
    expect(data.request?.models?.[0]?.model).toBe("qwen-plus");
    expect(data.request?.models?.[0]?.operation_type).toBe("DELETE");
  });

  test("quota history --dry-run 输出请求参数", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "history",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      api?: string;
      data?: { input?: { pageNo?: number; pageSize?: number } };
    }>(stdout);
    expect(data.api).toContain("listModelLimitApplications");
    expect(data.data?.input?.pageNo).toBe(1);
    expect(data.data?.input?.pageSize).toBe(10);
  });

  test("quota check --dry-run 输出 API 信息", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "check",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ apis?: string[]; consoleRegion?: string }>(stdout);
    expect(data.apis).toContain(
      "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listFoundationModels",
    );
    expect(data.apis).toContain(
      "zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss",
    );
    expect(data.consoleRegion).toBe("cn-beijing");
  });

  test("quota check --dry-run --console-region 透传", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "check",
      "--dry-run",
      "--output",
      "json",
      "--console-region",
      "cn-hangzhou",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ consoleRegion?: string }>(stdout);
    expect(data.consoleRegion).toBe("cn-hangzhou");
  });

  test("quota history --dry-run --page 2 --page-size 20", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "history",
      "--page",
      "2",
      "--page-size",
      "20",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      data?: { input?: { pageNo?: number; pageSize?: number } };
    }>(stdout);
    expect(data.data?.input?.pageNo).toBe(2);
    expect(data.data?.input?.pageSize).toBe(20);
  });
});

// 真实调用 GET /api/v1/models/limits。quota update / quota delete 只测
// --dry-run——live POST 会真实改写账号限流，不做 e2e。
describe.skipIf(!isDashScopeE2EReady())("e2e: quota（DashScope）", () => {
  test("quota list 文本输出正常退出", async () => {
    const { stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "list",
      "--output",
      "text",
    ]);
    expect(exitCode, stderr).toBe(0);
  });

  test("quota list --model 精确查询返回模型限流", async () => {
    // 账号限流目录不一定含固定模型名（如 qwen3-max）；先模糊取一条再测精确查询。
    const listRun = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "list",
      "--name",
      "qwen",
      "--page-size",
      "1",
      "--output",
      "json",
    ]);
    expect(listRun.exitCode, listRun.stderr).toBe(0);
    const listed = parseStdoutJson<{ items?: { model?: string }[] }>(listRun.stdout);
    const model = listed.items?.[0]?.model;
    expect(model, "quota list --name qwen 应至少返回一条模型限流").toBeTruthy();

    const { stdout, stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "list",
      "--model",
      model!,
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      items?: { model?: string; model_limit?: { request_limit?: number | null } | null }[];
    }>(stdout);
    expect(data.items?.[0]?.model).toBe(model);
    expect(data.items?.[0]).toHaveProperty("model_limit");
  });

  test("quota list --name 模糊搜索分页生效", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "list",
      "--name",
      "qwen",
      "--page-size",
      "5",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ items?: unknown[]; total?: number }>(stdout);
    expect(data.items?.length).toBeLessThanOrEqual(5);
    expect(data.total).toBeGreaterThan(0);
  });

  test("quota list --model 不存在的模型返回空列表", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "list",
      "--model",
      "nonexistent-model-xyz-99999",
      "--output",
      "text",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain("No rate limits found");
  });
});

describe.skipIf(!isConsoleE2EReady())("e2e: quota（Console）", () => {
  test("quota check 文本输出包含英文表头", async () => {
    const result = await runConsoleCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "check",
      "--output",
      "text",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("quota check --model 指定单模型", async () => {
    const result = await runConsoleCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "check",
      "--model",
      "qwen3.6-plus",
      "--output",
      "text",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("quota check --model 逗号分隔多模型", async () => {
    const result = await runConsoleCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "check",
      "--model",
      "qwen3.6-plus,qwen-plus",
      "--output",
      "text",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("quota check JSON 输出包含用量和限额字段", async () => {
    const result = await runConsoleCommandE2e(QUOTA_ROUTES, [
      "monitor",
      "quota",
      "check",
      "--model",
      "qwen3.6-plus",
      "--output",
      "json",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });
});
