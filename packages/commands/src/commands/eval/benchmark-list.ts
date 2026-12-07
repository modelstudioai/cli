import {
  BENCHMARK_LIST_API,
  BASELINE_SCENARIO_CHOICES,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
} from "./shared.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const BENCHMARK_CATEGORY = {
  type: "string",
  valueHint: "<category>",
  description: {
    "en-US":
      "Keep one category only, e.g. general, math, code, long_context, domain or safety; omit to return all categories",
    "zh-CN":
      "仅保留一个类目，如 general、math、code、long_context、domain、safety；省略时返回全部类目",
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "List the benchmark catalog of the current region, grouped by category",
    "zh-CN": "按类目列出当前地域的基线目录",
  },
  usageArgs: "[--scenario text-generation|vision-understanding] [--category <category>]",
  flags: {
    scenario: {
      type: "string",
      valueHint: "<scenario>",
      choices: BASELINE_SCENARIO_CHOICES,
      description: {
        "en-US": "Filter by evaluation scenario; omit to return all benchmarks of the tenant",
        "zh-CN": "按评测场景筛选；省略时返回当前租户的全部基线",
      },
    },
    category: BENCHMARK_CATEGORY,
  },
  exampleArgs: ["--scenario text-generation", "--scenario text-generation --category math"],
  notes: [
    {
      "en-US":
        "The response is a map of category → benchmark list. The code of each entry (e.g. mmmlu_v1) is what baseline create --benchmark-codes expects.",
      "zh-CN":
        "响应为类目到基线列表的映射。每项的 code（如 mmmlu_v1）即 baseline create --benchmark-codes 使用的值。",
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
    if (!isRecord(payload)) {
      emitJson(ctx, {});
      return;
    }
    const record = payload as Record<string, unknown>;
    emitJson(ctx, flags.category ? { [flags.category]: record[flags.category] ?? [] } : record);
  },
});
