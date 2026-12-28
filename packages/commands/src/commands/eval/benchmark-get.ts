import { BailianError, ExitCode } from "bailian-cli-core";
import {
  BENCHMARK_LIST_API,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
} from "./shared.ts";
import { BENCHMARK_CATEGORY } from "./benchmark-list.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default defineEvalCommand({
  description: {
    "en-US": "Get one benchmark by code, including its item count and level schema",
    "zh-CN": "按编码查询单个基线，含题量和评测范围定义",
  },
  usageArgs:
    "--benchmark-code <code> [--scenario text-generation|vision-understanding] [--category <category>]",
  flags: {
    benchmarkCode: {
      type: "string",
      valueHint: "<code>",
      required: true,
      description: { "en-US": "Benchmark code, e.g. mmmlu_v1", "zh-CN": "基线编码，如 mmmlu_v1" },
    },
    scenario: {
      type: "string",
      valueHint: "<scenario>",
      choices: ["text-generation", "vision-understanding"] as const,
      description: {
        "en-US": "Restrict the lookup to one evaluation scenario; omit to search all scenarios",
        "zh-CN": "仅在某个评测场景中查找；省略时在全部场景中查找",
      },
    },
    category: BENCHMARK_CATEGORY,
  },
  exampleArgs: [
    "--benchmark-code mmmlu_v1",
    "--benchmark-code mmmlu_v1 --scenario text-generation",
  ],
  notes: [
    {
      "en-US":
        "There is no per-benchmark detail API; the catalog is listed and filtered locally by code. Exit 1 when the code is unknown in the current region.",
      "zh-CN": "没有单个基线的详情接口；本地按编码过滤目录列表。当前地域不存在该编码时退出 1。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = {
      reqDTO: flags.scenario
        ? {
            evalScenario:
              flags.scenario === "text-generation" ? "text_generation" : "visual_understanding",
          }
        : {},
    };
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, BENCHMARK_LIST_API, data));
      return;
    }
    const payload = await evalConsole(ctx.client, BENCHMARK_LIST_API, data);
    const record = isRecord(payload) ? payload : {};
    const categories = flags.category ? [flags.category] : Object.keys(record);
    for (const category of categories) {
      const entries = record[category];
      if (!Array.isArray(entries)) continue;
      const benchmark = entries.find(
        (entry) => isRecord(entry) && entry.code === flags.benchmarkCode,
      );
      if (isRecord(benchmark)) {
        emitJson(ctx, { category, ...benchmark });
        return;
      }
    }
    throw new BailianError(
      `Benchmark ${flags.benchmarkCode} was not found in the current region. / 当前地域未找到基线 ${flags.benchmarkCode}。`,
      ExitCode.GENERAL,
    );
  },
});
