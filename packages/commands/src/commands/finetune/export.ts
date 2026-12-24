import { defineCommand, exportCheckpoint, type FlagsDef } from "bailian-cli-core";

const EXPORT_FLAGS = {
  jobId: {
    type: "string",
    valueHint: "<id>",
    description: { "en-US": "Fine-tune job ID (required)", "zh-CN": "微调任务 ID（必填）" },
    required: true,
  },
  checkpoint: {
    type: "string",
    valueHint: "<name>",
    description: {
      "en-US": "Checkpoint identifier from `finetune checkpoints` (required)",
      "zh-CN": "来自 `finetune checkpoints` 的 Checkpoint 标识（必填）",
    },
    required: true,
  },
  modelName: {
    type: "string",
    valueHint: "<name>",
    description: { "en-US": "Deployable model name (required)", "zh-CN": "可部署模型名称（必填）" },
    required: true,
  },
} satisfies FlagsDef;

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Publish a checkpoint as a deployable model",
    "zh-CN": "将 Checkpoint 发布为可部署模型",
  },
  auth: "apiKey",
  usageArgs: "--job-id <id> --checkpoint <name> --model-name <name>",
  flags: EXPORT_FLAGS,
  exampleArgs: ["--job-id ft-xxx --checkpoint ckpt-3 --model-name my-qwen-sft"],
  notes: [
    {
      "en-US":
        "Required before `deploy <modality> create` can target a checkpoint. The platform may auto-export the best checkpoint when a job reaches SUCCEEDED — explicit export is the canonical path for non-best checkpoints.",
      "zh-CN":
        "必须先执行此操作，`deploy <modality> create` 才能使用 Checkpoint。任务达到 SUCCEEDED 后，平台可能自动导出最佳 Checkpoint；对于非最佳 Checkpoint，显式导出是标准方式。",
    },
    {
      "en-US":
        "Checkpoint export is available in cn-beijing and Singapore (ap-southeast-1); the request follows the profile endpoint's region (Beijing ws-example.cn-beijing.maas.aliyuncs.com / Singapore ws-example.ap-southeast-1.maas.aliyuncs.com). Use an API key from the same region.",
      "zh-CN":
        "Checkpoint 导出在华北2（北京）与新加坡（ap-southeast-1）开放；请求跟随 Profile 端点的地域（北京 ws-example.cn-beijing.maas.aliyuncs.com / 新加坡 ws-example.ap-southeast-1.maas.aliyuncs.com）。请使用同地域的 API Key。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const jobId = flags.jobId;
    const checkpoint = flags.checkpoint;
    const modelName = flags.modelName;

    if (settings.dryRun) {
      const resultData1 = {
        action: "finetune.export",
        job_id: jobId,
        checkpoint,
        model_name: modelName,
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }

    const response = await exportCheckpoint(ctx.client, jobId, checkpoint, modelName);

    ctx.output.result(
      response,
      ctx.settings.output === "text" ? { text: JSON.stringify(response, null, 2) } : undefined,
    );
  },
});
