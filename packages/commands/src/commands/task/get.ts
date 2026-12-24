import {
  defineCommand,
  taskPath,
  stripUndefined,
  type DashScopeTaskResponse,
} from "bailian-cli-core";
import { publicTaskArtifactUrls } from "../shared/task-artifacts.ts";
import { VIDEO_TASK_ENDPOINT_NOTE } from "../video/model-defaults.ts";

export default defineCommand({
  description: { "en-US": "Query async task status", "zh-CN": "查询异步任务状态" },
  auth: "apiKey",
  usageArgs: "--task-id <id>",
  flags: {
    taskId: {
      type: "string",
      valueHint: "<id>",
      description: { "en-US": "Async task ID", "zh-CN": "异步任务 ID" },
      required: true,
    },
  },
  exampleArgs: [
    "--task-id 3b256896-3e70-xxxx-xxxx-xxxxxxxxxxxx",
    "--task-id 3b256896-3e70-xxxx --output json",
  ],
  notes: [
    VIDEO_TASK_ENDPOINT_NOTE,
    {
      "en-US":
        "Works for video, image, and translation async tasks. The result includes choices, image_url, Data, and collected artifact URLs when the server returns them. artifacts[] lists distinct URLs in mixed original order, with output_video_url before video_url. The array order is the index used by task download --index.",
      "zh-CN":
        "可用于视频、图片和翻译异步任务。服务端返回时，结果会包含 choices、image_url、Data 以及汇总后的产物 URL。artifacts[] 按混合原始顺序列出不重复的 URL，且 output_video_url 排在 video_url 之前。数组顺序就是 task download --index 使用的序号。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const taskId = flags.taskId;

    if (settings.dryRun) {
      ctx.output.result({ task_id: taskId });
      return;
    }

    const response = await ctx.client.requestJson<DashScopeTaskResponse>({
      path: taskPath(taskId),
    });

    const artifacts = publicTaskArtifactUrls(response.output);
    // Pass through server failure fields and translation outputs for image/omni tasks.
    ctx.output.result(
      stripUndefined({
        task_id: response.output.task_id,
        task_status: response.output.task_status,
        video_url: response.output.video_url,
        output_video_url: response.output.output_video_url,
        image_url: response.output.image_url,
        choices: response.output.choices,
        results: response.output.results,
        Success: response.output.Success,
        Code: response.output.Code,
        Message: response.output.Message,
        RequestId: response.output.RequestId,
        Data: response.output.Data,
        artifacts: artifacts.length > 0 ? artifacts : undefined,
        submit_time: response.output.submit_time,
        scheduled_time: response.output.scheduled_time,
        end_time: response.output.end_time,
        code: response.output.code,
        message: response.output.message,
        request_id: response.request_id,
      }),
    );
  },
});
