import { RANKING_API, parseCommaNumberIds } from "./shared.ts";

export const RANKING_ID_FLAG = {
  rankingId: {
    type: "number",
    valueHint: "<id>",
    required: true,
    description: { "en-US": "Ranking ID", "zh-CN": "排行榜 ID" },
  },
} as const;

export const TASK_IDS_OPTIONAL_FLAG = {
  taskIds: {
    type: "string",
    valueHint: "<id,id>",
    description: {
      "en-US": "Task IDs, comma-separated",
      "zh-CN": "任务 ID，逗号分隔",
    },
  },
} as const;

export const TASK_IDS_REQUIRED_FLAG = {
  taskIds: {
    type: "string",
    valueHint: "<id,id>",
    required: true,
    description: {
      "en-US": "Task IDs, comma-separated",
      "zh-CN": "任务 ID，逗号分隔",
    },
  },
} as const;

export function parseTaskIds(value: string): number[] {
  return parseCommaNumberIds(value, "--task-ids");
}

/** bind sends numbers; unbind sends strings, like the console. */
export function bindRequest(rankingId: number, taskIds: number[]) {
  return { reqDTO: { leaderboardId: rankingId, taskIds } };
}

export function unbindRequest(rankingId: number, taskIds: number[]) {
  return {
    reqDTO: { leaderboardId: rankingId, taskIds: taskIds.map((taskId) => String(taskId)) },
  };
}

export const RANKING_BIND_API = RANKING_API.bind;
