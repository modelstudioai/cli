import { RANKING_API, defineEvalCommand, emitJson, evalConsole, evalPreview } from "./shared.ts";
import { RANKING_ID_FLAG } from "./ranking-shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "Delete a ranking; bound tasks are kept",
    "zh-CN": "删除排行榜；已绑定的任务保留",
  },
  usageArgs: "--ranking-id <id> [--yes]",
  flags: RANKING_ID_FLAG,
  exampleArgs: ["--ranking-id 7 --dry-run", "--ranking-id 7 --yes"],
  risk: {
    level: "high",
    reason: "destructive",
    message: {
      "en-US": "This deletes the ranking; the bound evaluation tasks are not deleted.",
      "zh-CN": "该操作会删除排行榜；已绑定的评测任务不会被删除。",
    },
  },
  notes: [
    {
      "en-US":
        "The delete request is {leaderboardId} without reqDTO, unlike the other ranking APIs.",
      "zh-CN": "删除请求为 {leaderboardId}，不包在 reqDTO 中，与其他排行榜接口不同。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = { leaderboardId: flags.rankingId };
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, RANKING_API.delete, data));
      return;
    }
    emitJson(ctx, await evalConsole(ctx.client, RANKING_API.delete, data));
  },
});
