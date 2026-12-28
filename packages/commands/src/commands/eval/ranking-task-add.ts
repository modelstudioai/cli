import { RANKING_API, defineEvalCommand, emitJson, evalConsole, evalPreview } from "./shared.ts";
import {
  RANKING_ID_FLAG,
  TASK_IDS_REQUIRED_FLAG,
  bindRequest,
  parseTaskIds,
} from "./ranking-shared.ts";

export default defineEvalCommand({
  description: { "en-US": "Bind existing tasks to a ranking", "zh-CN": "把已有任务加入排行榜" },
  usageArgs: "--ranking-id <id> --task-ids <id,id>",
  flags: { ...RANKING_ID_FLAG, ...TASK_IDS_REQUIRED_FLAG },
  exampleArgs: ["--ranking-id 7 --task-ids 1001,1002"],
  notes: [
    {
      "en-US":
        "Tasks must share the ranking's dimensions; constraints are validated by the server and its error is passed through.",
      "zh-CN": "任务须与排行榜维度一致；约束由服务端校验，错误原样透传。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = bindRequest(flags.rankingId, parseTaskIds(flags.taskIds));
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, RANKING_API.bind, data));
      return;
    }
    emitJson(ctx, await evalConsole(ctx.client, RANKING_API.bind, data));
  },
});
