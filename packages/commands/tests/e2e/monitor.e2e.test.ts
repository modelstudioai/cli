import { describe, expect, test } from "vite-plus/test";
import {
  isConsoleAuthFailure,
  isConsoleE2EReady,
  parseStdoutJson,
  runCommandE2e,
  runCommandHelp,
  runCommandInProcess,
  runConsoleCommandE2e,
} from "./helpers.ts";
import { MONITOR_ROUTES } from "./topic-routes.ts";

// 只覆盖 help / 参数校验 / dry-run；真实调用依赖 console 凭证与已开通的监控服务。
describe("e2e: monitor", () => {
  test("monitor overview --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandE2e(MONITOR_ROUTES, [
      "monitor",
      "overview",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--model");
    expect(stderr).toContain("--days");
    expect(stderr).toContain("--api-key-id");
  });

  test("monitor models --help 包含排序与分页参数", async () => {
    const { stderr, exitCode } = await runCommandE2e(MONITOR_ROUTES, [
      "monitor",
      "models",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--sort-by");
    expect(stderr).toContain("--max-results");
    expect(stderr).toContain("--next-token");
  });

  test("monitor models --max-results 超范围报错", async () => {
    const { stderr, exitCode } = await runCommandE2e(MONITOR_ROUTES, [
      "monitor",
      "models",
      "--max-results",
      "100",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("--max-results must be between 1 and 50");
  });

  test("monitor metrics 缺少 --metric 报错", async () => {
    const { stderr, exitCode } = await runCommandE2e(MONITOR_ROUTES, [
      "monitor",
      "metrics",
      "--days",
      "1",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("--metric");
  });

  test("monitor metrics 未知指标名报错", async () => {
    const { stderr, exitCode } = await runCommandE2e(MONITOR_ROUTES, [
      "monitor",
      "metrics",
      "--metric",
      "not_a_metric",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("Unknown metric");
  });

  test("monitor metrics --dry-run 输出 reqDTO 与自动 step", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "metrics",
      "--metric",
      "model_call_count,model_call_failed_count",
      "--agg",
      "p99",
      "--days",
      "1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      api?: string;
      data?: {
        reqDTO?: {
          metricFilters?: { metricName: string; aggMethod: string }[];
          step?: number;
        };
      };
    }>(stdout);
    expect(data.api).toBe("zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss");
    expect(data.data?.reqDTO?.metricFilters).toHaveLength(2);
    expect(data.data?.reqDTO?.metricFilters?.[0]?.aggMethod).toBe("p99");
    // 1 天范围自动 step = 3600s
    expect(data.data?.reqDTO?.step).toBe(3600);
  });

  test("monitor metrics 非法 step 报错", async () => {
    const { stderr, exitCode } = await runCommandE2e(MONITOR_ROUTES, [
      "monitor",
      "metrics",
      "--metric",
      "model_call_count",
      "--step",
      "300",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("--step must be one of 60, 3600, 86400");
  });

  test("monitor overview --dry-run 输出统计 API", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "overview",
      "--model",
      "qwen3.6-plus",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      api?: string;
      data?: { reqDTO?: { models?: string[] } };
    }>(stdout);
    expect(data.api).toBe("zeldaEasy.bailian-telemetry.platform-model.getModelStatistic");
    expect(data.data?.reqDTO?.models).toEqual(["qwen3.6-plus"]);
  });

  test("monitor errors --dry-run 输出错误码统计 API", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "errors",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ api?: string }>(stdout);
    expect(data.api).toBe(
      "zeldaEasy.bailian-telemetry.platform-model.getModelErrorCodeStatisticData",
    );
  });

  test("monitor delivery enable --dry-run 输出开通链路 API", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "delivery",
      "enable",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ apis?: string[] }>(stdout);
    expect(data.apis).toContain("zeldaEasy.bailian-telemetry.activate.getTelemetrySlrStatus");
    expect(data.apis).not.toContain("zeldaEasy.bailian-telemetry.activate.createTelemetrySlr");
    expect(data.apis).toContain("zeldaEasy.bailian-telemetry.activate.getTelemetryServiceStatus");
    expect(data.apis).toContain("zeldaEasy.bailian-telemetry.activate.initCmsService");
    expect(data.apis).toContain("zeldaEasy.bailian-telemetry.activate.initTelemetryStoreInstance");
    expect(data.apis).toContain("zeldaEasy.bailian-telemetry.telemetryGroup.enableTelemetryGroup");
  });

  test("monitor delivery disable --dry-run 输出 Monitor 开关关闭请求", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "delivery",
      "disable",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      api?: string;
      data?: { reqDTO?: { telemetryType?: string; resourceId?: string } };
    }>(stdout);
    expect(data.api).toBe("zeldaEasy.bailian-telemetry.telemetryGroup.disableTelemetryGroup");
    expect(data.data?.reqDTO?.telemetryType).toBe("Monitor");
    expect(data.data?.reqDTO?.resourceId).toBe("all");
  });

  test("--start-time 晚于 --end-time 报错", async () => {
    const { stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "overview",
      "--start-time",
      "2026-08-02",
      "--end-time",
      "2026-08-01",
      "--dry-run",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("--start-time must be earlier than --end-time");
  });
});

describe("e2e: monitor summary", () => {
  test("monitor summary --help 展示深度与退出码策略参数", async () => {
    const { stderr, exitCode } = await runCommandHelp(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--depth");
    expect(stderr).toContain("--top");
    expect(stderr).toContain("--sample");
    expect(stderr).toContain("--fail-on");
    expect(stderr).toContain("bl monitor summary --days 30 --depth deep --top 8");
  });

  // Representative subprocess: shell / stdio / env contract for the new leaf path.
  test("monitor summary --help 子进程冒烟", async () => {
    const { stderr, exitCode } = await runCommandE2e(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("--fail-on");
  });

  test("monitor summary --top 越界报用法错误", async () => {
    const { stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--top",
      "0",
      "--quiet",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("--top must be an integer between 1 and 20");
  });

  test("monitor summary --sample 与显式 quick/standard 冲突时报用法错误", async () => {
    for (const depth of ["quick", "standard"]) {
      const { stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
        "monitor",
        "summary",
        "--sample",
        "3",
        "--depth",
        depth,
        "--quiet",
      ]);
      expect(exitCode).toBe(2);
      expect(stderr).toContain("--sample cannot be combined with --depth quick or standard");
    }
  });

  test("monitor summary 只给 --sample 时自动提升到 deep", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--sample",
      "2",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const plan = parseStdoutJson<{ depth?: string; depthPromoted?: boolean }>(stdout);
    expect(plan.depth).toBe("deep");
    expect(plan.depthPromoted).toBe(true);
  });

  test("monitor summary --days 超上限报用法错误", async () => {
    const { stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--days",
      "40",
      "--quiet",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("--days must be an integer between 1 and 31");
  });

  test("monitor summary 不再接受 --timezone（固定 +08:00）", async () => {
    const { stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--timezone",
      "Asia/Shanghai",
      "--quiet",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("--timezone");
  });

  test("monitor summary 无偏移时间戳按本地时间解释（与日志显示同口径）", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--start-time",
      "2026-12-16T00:00:00",
      "--end-time",
      "2026-12-17T00:00:00",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const plan = parseStdoutJson<{ period?: { startTime?: number; timezone?: string } }>(stdout);
    expect(plan.period?.startTime).toBe(new Date(2026, 11, 16, 0, 0, 0).getTime());
    expect(plan.period?.timezone).toMatch(/^[+-]\d{2}:\d{2}$/);
  });

  test("monitor summary 显式 Z 偏移锁定绝对窗口", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--start-time",
      "2026-12-16T00:00:00Z",
      "--end-time",
      "2026-12-17T00:00:00Z",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const plan = parseStdoutJson<{ period?: { startTime?: number } }>(stdout);
    expect(plan.period?.startTime).toBe(Date.UTC(2026, 11, 16, 0, 0, 0));
  });

  test("monitor summary --concurrent 越界报用法错误", async () => {
    const { stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--concurrent",
      "9",
      "--quiet",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("--concurrent must be an integer between 1 and 8");
  });

  test("monitor summary --dry-run quick 只计划首层且零请求", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--depth",
      "quick",
      "--days",
      "7",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const plan = parseStdoutJson<{
      command?: string;
      depth?: string;
      planned?: Array<{ stage: string; api: string }>;
    }>(stdout);
    expect(plan.command).toBe("monitor.summary");
    expect(plan.depth).toBe("quick");
    expect(plan.planned?.every((entry) => entry.stage === "S1")).toBe(true);
    expect(plan.planned).toHaveLength(4);
  });

  test("monitor summary --dry-run deep 计划包含日志采样与正文回捞", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--depth",
      "deep",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const plan = parseStdoutJson<{ planned?: Array<{ stage: string; api: string }> }>(stdout);
    const stages = new Set(plan.planned?.map((entry) => entry.stage));
    expect(stages).toEqual(new Set(["S1", "S2", "S3", "S4"]));
    expect(plan.planned?.some((entry) => entry.api.includes("getModelOriginLog"))).toBe(true);
  });

  test("monitor summary 不接受 --timeout，help 与 introspect 均不展示", async () => {
    const help = await runCommandHelp(MONITOR_ROUTES, ["monitor", "summary", "--help"]);
    expect(help.exitCode, help.stderr).toBe(0);
    // The flag is not listed (the notes may still mention it by name).
    expect(help.stderr).not.toMatch(/^\s*--timeout\b/m);
    // Other monitor commands keep the global flag.
    const otherHelp = await runCommandHelp(MONITOR_ROUTES, ["monitor", "overview", "--help"]);
    expect(otherHelp.stderr).toMatch(/^\s*--timeout\b/m);

    const rejected = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--timeout",
      "45",
      "--quiet",
    ]);
    expect(rejected.exitCode).toBe(2);
    expect(rejected.stderr).toContain("--timeout");

    const introspect = await runCommandInProcess(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--introspect",
    ]);
    expect(introspect.exitCode, introspect.stderr).toBe(0);
    const schema = parseStdoutJson<{ globalFlags?: Record<string, unknown> }>(introspect.stdout);
    expect(schema.globalFlags?.["--timeout"]).toBeUndefined();
    expect(schema.globalFlags?.["--output"]).toBeDefined();
  });
});

describe.skipIf(!isConsoleE2EReady())("e2e: monitor summary（Console）", () => {
  test("monitor summary quick 真实首层研判", async () => {
    const result = await runConsoleCommandE2e(MONITOR_ROUTES, [
      "monitor",
      "summary",
      "--depth",
      "quick",
      "--days",
      "1",
      "--output",
      "json",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
    const report = parseStdoutJson<{
      schemaVersion?: number;
      command?: string;
      analysis?: { depth?: string };
    }>(result.stdout);
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("monitor.summary");
    expect(report.analysis?.depth).toBe("quick");
  });
});
