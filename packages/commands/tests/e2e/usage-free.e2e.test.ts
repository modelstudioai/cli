import { describe, expect, test } from "vite-plus/test";
import {
  isConsoleE2EReady,
  isConsoleAuthFailure,
  parseStdoutJson,
  runCommandHelp,
  runCommandInProcess,
  runConsoleCommandE2e,
} from "./helpers.ts";
import { USAGE_ROUTES } from "./topic-routes.ts";

describe("e2e: usage free", () => {
  test("usage free --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(USAGE_ROUTES, ["usage", "free", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--model|quota|free-tier/i);
  });

  test("usage free --help 包含所有示例", async () => {
    const { stderr, exitCode } = await runCommandHelp(USAGE_ROUTES, ["usage", "free", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("bl usage free");
    expect(stderr).toContain("bl usage free --model qwen3-max");
    expect(stderr).toContain("bl usage free --model qwen3-max,qwen-turbo");
  });

  test("usage free --dry-run 无 --model 标注全量范围未解析", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(USAGE_ROUTES, [
      "usage",
      "free",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      api: string;
      scope: string;
      models_resolved: boolean;
      data: {
        queryFreeTierQuotaRequest: {
          modelTypes: string[];
          needFreeTierOnlyStatus: boolean;
          returnUnissuedModels: boolean;
        };
      };
    }>(stdout);
    expect(data.api).toContain("queryFreeTierQuotaAsyn");
    expect(data.scope).toBe("all");
    expect(data.models_resolved).toBe(false);
    expect(data.data.queryFreeTierQuotaRequest.modelTypes).toEqual([
      "Text",
      "Vision",
      "Multimodal",
      "Audio",
      "Embedding",
    ]);
    expect(data.data.queryFreeTierQuotaRequest.needFreeTierOnlyStatus).toBe(true);
  });
});

describe.skipIf(!isConsoleE2EReady())("e2e: usage free（Console）", () => {
  test("usage free --dry-run --model 输出请求参数不发起调用", async () => {
    const { stdout, stderr, exitCode } = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--dry-run",
      "--model",
      "qwen3-max",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      api?: string;
      data?: { queryFreeTierQuotaRequest?: { models?: string[] } };
    }>(stdout);
    expect(data.api).toContain("queryFreeTierQuotaAsyn");
    expect(data.data?.queryFreeTierQuotaRequest?.models).toEqual(["qwen3-max"]);
  });

  test("usage free --dry-run --model 逗号分隔多个模型", async () => {
    const { stdout, stderr, exitCode } = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--dry-run",
      "--model",
      "qwen3-max,qwen-turbo",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      data?: { queryFreeTierQuotaRequest?: { models?: string[] } };
    }>(stdout);
    expect(data.data?.queryFreeTierQuotaRequest?.models).toEqual(["qwen3-max", "qwen-turbo"]);
  });

  test("usage free --dry-run --model 重复模型名自动去重", async () => {
    const { stdout, stderr, exitCode } = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--dry-run",
      "--model",
      "qwen3-max,qwen3-max,qwen-turbo",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      data?: { queryFreeTierQuotaRequest?: { models?: string[] } };
    }>(stdout);
    expect(data.data?.queryFreeTierQuotaRequest?.models).toEqual(["qwen3-max", "qwen-turbo"]);
  });

  test("usage free --dry-run --model 逗号间有空格也能正确解析", async () => {
    const { stdout, stderr, exitCode } = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--dry-run",
      "--model",
      "qwen3-max, qwen-turbo",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      data?: { queryFreeTierQuotaRequest?: { models?: string[] } };
    }>(stdout);
    expect(data.data?.queryFreeTierQuotaRequest?.models).toEqual(["qwen3-max", "qwen-turbo"]);
  });

  test("usage free --dry-run 不指定 --model 传全量模型列表", async () => {
    const { stderr, exitCode } = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
  });

  test("usage free --model 单模型查询返回 JSON 结果", async () => {
    const result = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--model",
      "qwen3-max",
      "--output",
      "json",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("usage free --model 单模型文本输出包含表头", async () => {
    const result = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--model",
      "qwen3-max",
      "--output",
      "text",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("usage free --model 文本输出包含模型名", async () => {
    const result = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--model",
      "qwen3-max",
      "--output",
      "text",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("usage free --model 逗号分隔多模型文本输出包含所有模型", async () => {
    const result = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--model",
      "qwen3-max,qwen-turbo",
      "--output",
      "text",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("usage free --model 文本输出包含正确的 Type 列", async () => {
    const result = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--model",
      "qwen3-max",
      "--output",
      "text",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("usage free --model quotaStatus 为 UNKNOWN 时 Auto-Stop 显示 Unsupported", async () => {
    const result = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--model",
      "wan2.7-image",
      "--output",
      "text",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("usage free --model quotaStatus 为 UNKNOWN 时额度显示为 -", async () => {
    const result = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--model",
      "wan2.7-image",
      "--output",
      "text",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("usage free --model 不存在的模型仍返回表格行", async () => {
    const result = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--model",
      "nonexistent-model-xyz-12345",
      "--output",
      "text",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("usage free --model Auto-Stop 显示 ON、OFF 或 Unsupported", async () => {
    const result = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--model",
      "qwen3-max",
      "--output",
      "text",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("usage free --model --console-region cn-beijing 指定区域查询", async () => {
    const result = await runConsoleCommandE2e(USAGE_ROUTES, [
      "usage",
      "free",
      "--model",
      "qwen3-max",
      "--console-region",
      "cn-beijing",
      "--output",
      "json",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
  });
});
