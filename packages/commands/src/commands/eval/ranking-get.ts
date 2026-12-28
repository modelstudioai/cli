import { BailianError, ExitCode } from "bailian-cli-core";
import {
  RANKING_API,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  parseConfigValue,
} from "./shared.ts";
import { RANKING_ID_FLAG } from "./ranking-shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "Get a ranking with its rows: per-task scores per bound dimension",
    "zh-CN": "查询排行榜详情：各任务在绑定维度上的得分",
  },
  usageArgs: "--ranking-id <id> [--filters <json>] [--sort <json>]",
  flags: {
    ...RANKING_ID_FLAG,
    filters: {
      type: "string",
      valueHint: "<json|@file>",
      description: {
        "en-US":
          'Dimension filters: [{"dimensionId":101,"operator":"GE","value":80}]; operators GE/LE/GT/LT/EQ',
        "zh-CN":
          '维度筛选：[{"dimensionId":101,"operator":"GE","value":80}]；操作符 GE/LE/GT/LT/EQ',
      },
    },
    sort: {
      type: "string",
      valueHint: "<json>",
      description: {
        "en-US": 'Sort by one dimension: {"dimensionId":101,"order":"desc"}',
        "zh-CN": '按单个维度排序：{"dimensionId":101,"order":"desc"}',
      },
    },
  },
  exampleArgs: [
    "--ranking-id 7",
    '--ranking-id 7 --sort \'{"dimensionId":101,"order":"desc"}\'',
    '--ranking-id 7 --filters \'[{"dimensionId":101,"operator":"GE","value":80}]\'',
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const filters =
      flags.filters !== undefined ? parseConfigValue(flags.filters, "--filters") : undefined;
    if (filters !== undefined && !Array.isArray(filters)) {
      throw new BailianError(
        "--filters must be a JSON/YAML array. / --filters 必须为 JSON/YAML 数组。",
        ExitCode.USAGE,
      );
    }
    const sorter =
      flags.sort !== undefined
        ? (parseConfigValue(flags.sort, "--sort") as Record<string, unknown>)
        : undefined;
    if (sorter !== undefined && (typeof sorter !== "object" || Array.isArray(sorter))) {
      throw new BailianError(
        "--sort must be a JSON/YAML object. / --sort 必须为 JSON/YAML 对象。",
        ExitCode.USAGE,
      );
    }
    const data = {
      reqDTO: {
        leaderboardId: flags.rankingId,
        ...(filters !== undefined ? { filters } : {}),
        ...(sorter !== undefined ? { sorter } : {}),
      },
    };
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, RANKING_API.detail, data));
      return;
    }
    emitJson(ctx, await evalConsole(ctx.client, RANKING_API.detail, data));
  },
});
