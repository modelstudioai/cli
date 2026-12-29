import { defineCommand, listCheckpoints, type FlagsDef } from "bailian-cli-core";

const CHECKPOINTS_FLAGS = {
  jobId: {
    type: "string",
    valueHint: "<id>",
    description: { "en-US": "Fine-tune job ID (required)", "zh-CN": "微调任务 ID（必填）" },
    required: true,
  },
} satisfies FlagsDef;

const EXPIRY_WARN_THRESHOLD_MS = 72 * 60 * 60 * 1000; // 72 hours

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "List checkpoints produced by a fine-tune job",
    "zh-CN": "列出微调任务生成的 Checkpoint",
  },
  auth: "apiKey",
  usageArgs: "--job-id <id>",
  flags: CHECKPOINTS_FLAGS,
  exampleArgs: ["--job-id ft-xxx", "--job-id ft-xxx --output json"],
  notes: [
    {
      "en-US":
        "Pass the `model_name` of a SUCCEEDED checkpoint to `--model-name` on `deploy text create`, `deploy audio create` or `deploy image create` according to the model type.",
      "zh-CN":
        "按模型类型选择 `deploy text create`、`deploy audio create` 或 `deploy image create`，将 SUCCEEDED 检查点的 `model_name` 传给 `--model-name`。",
    },
    {
      "en-US":
        "Checkpoints expire ~15 days after creation; `expire_time` shows the deadline. Export or deploy before expiry.",
      "zh-CN": "Checkpoint 创建后约 15 天过期，`expire_time` 显示截止时间。请在过期前导出或部署。",
    },
    {
      "en-US":
        "The Checkpoint API is available in cn-beijing and Singapore (ap-southeast-1); the request follows the profile endpoint's region (Beijing ws-example.cn-beijing.maas.aliyuncs.com / Singapore ws-example.ap-southeast-1.maas.aliyuncs.com). Use an API key from the same region.",
      "zh-CN":
        "Checkpoint API 在华北2（北京）与新加坡（ap-southeast-1）开放；请求跟随 Profile 端点的地域（北京 ws-example.cn-beijing.maas.aliyuncs.com / 新加坡 ws-example.ap-southeast-1.maas.aliyuncs.com）。请使用同地域的 API Key。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const jobId = flags.jobId;

    if (settings.dryRun) {
      const resultData1 = { action: "finetune.checkpoints", job_id: jobId };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }

    const response = await listCheckpoints(ctx.client, jobId);
    const payload = response.output ?? response.data;
    const ckpts = Array.isArray(payload) ? payload : (payload?.checkpoints ?? []);
    const total = Array.isArray(payload) ? payload.length : (payload?.total ?? ckpts.length);

    const items = ckpts.map((item) => ({
      checkpoint: item.checkpoint ?? item.checkpoint_id ?? "",
      step: item.step !== undefined ? String(item.step) : "",
      status: item.status ?? "",
      model_name: item.model_name ?? "",
      expire_time: item.expire_time ?? "",
    }));

    const resultData2 = { items, total, request_id: response.request_id };
    ctx.output.result(
      resultData2,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
    );

    // Near-expiry warning: check if any non-expired checkpoint is within 72h of expiry.
    const now = Date.now();
    const expiringSoon = items.filter((item) => {
      if (!item.expire_time) return false;
      const deadline = new Date(item.expire_time).getTime();
      if (Number.isNaN(deadline)) return false;
      const remaining = deadline - now;
      return remaining > 0 && remaining < EXPIRY_WARN_THRESHOLD_MS;
    });
    if (expiringSoon.length > 0) {
      ctx.output.warning({
        code: "CHECKPOINTS_EXPIRING_SOON",
        message: {
          "en-US": `${expiringSoon.length} checkpoint(s) will expire within 72 hours. Export or deploy before expiry to avoid losing the model artifact.`,
          "zh-CN": `${expiringSoon.length} 个 Checkpoint 将在 72 小时内过期。请在过期前导出或部署，避免丢失模型产物。`,
        },
        details: { checkpoints: expiringSoon },
      });
    }
  },
});
