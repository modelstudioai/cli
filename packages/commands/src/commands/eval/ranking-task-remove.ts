import { RANKING_API, defineEvalCommand, emitJson, evalConsole, evalPreview } from "./shared.ts";
import {
  RANKING_ID_FLAG,
  TASK_IDS_REQUIRED_FLAG,
  parseTaskIds,
  unbindRequest,
} from "./ranking-shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "Remove tasks from a ranking; the tasks themselves are kept",
    "zh-CN": "从排行榜移除任务；任务本身保留",
  },
  usageArgs: "--ranking-id <id> --task-ids <id,id> [--yes]",
  flags: { ...RANKING_ID_FLAG, ...TASK_IDS_REQUIRED_FLAG },
  exampleArgs: ["--ranking-id 7 --task-ids 1001 --dry-run", "--ranking-id 7 --task-ids 1001 --yes"],
  risk: {
    level: "high",
    reason: "destructive",
    message: {
      "en-US":
        "The tasks disappear from this ranking; delete them with task delete if no longer needed.",
      "zh-CN": "这些任务将从该排行榜消失；如不再需要请用 task delete 删除任务。",
    },
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = unbindRequest(flags.rankingId, parseTaskIds(flags.taskIds));
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, RANKING_API.unbind, data));
      return;
    }
    emitJson(ctx, await evalConsole(ctx.client, RANKING_API.unbind, data));
  },
});
