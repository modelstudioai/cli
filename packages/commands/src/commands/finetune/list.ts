import { defineCommand, listFineTunes, type FlagsDef } from "bailian-cli-core";

const LIST_FLAGS = {
  page: {
    type: "number",
    valueHint: "<n>",
    description: { "en-US": "Page number (default: 1)", "zh-CN": "页码（默认：1）" },
  },
  pageSize: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Results per page (default: 10, max 100)",
      "zh-CN": "每页结果数（默认：10，最多：100）",
    },
  },
  status: {
    type: "string",
    valueHint: "<s>",
    description: {
      "en-US": "Filter by status (PENDING / RUNNING / SUCCEEDED / FAILED / CANCELED)",
      "zh-CN": "按状态筛选（PENDING / RUNNING / SUCCEEDED / FAILED / CANCELED）",
    },
  },
  baseModel: {
    type: "string",
    valueHint: "<model>",
    description: {
      "en-US": "Filter by base model ID (server-side)",
      "zh-CN": "按基础模型 ID 筛选（服务端筛选）",
    },
  },
  workspaceId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US":
        "Workspace sent as X-DashScope-WorkSpace; omit when the API key is workspace-bound. Needed when the key can access several workspaces so the list stays scoped.",
      "zh-CN":
        "以 X-DashScope-WorkSpace 头发送的业务空间 ID；API Key 已绑定空间时可省略。Key 可访问多个空间时用于限定列表范围。",
    },
  },
} satisfies FlagsDef;

export default defineCommand({
  defaultOutput: "json",
  description: { "en-US": "List fine-tune jobs", "zh-CN": "列出微调任务" },
  auth: "apiKey",
  usageArgs:
    "[--page <n>] [--page-size <n>] [--status <s>] [--base-model <model>] [--workspace-id <id>]",
  flags: LIST_FLAGS,
  exampleArgs: [
    "",
    "--status RUNNING",
    "--base-model qwen3-8b",
    "--page-size 20",
    "--base-model qwen3.5-27b --page-size 20 --workspace-id ws-xxx",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const pageNo = flags.page;
    const pageSize = flags.pageSize;
    const status = flags.status || undefined;
    const model = flags.baseModel || undefined;
    const workspaceId = flags.workspaceId ?? settings.workspaceId;

    if (settings.dryRun) {
      const resultData1 = {
        action: "finetune.list",
        page: pageNo,
        page_size: pageSize,
        status,
        model,
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }

    const response = await listFineTunes(ctx.client, {
      pageNo,
      pageSize,
      status,
      model,
      workspaceId,
    });
    const payload = response.output ?? response.data;
    const jobs = payload?.jobs ?? [];
    const total = payload?.total;

    const items = jobs.map((job) => ({
      job_id: job.job_id ?? "",
      base_model: job.model ?? "",
      status: job.status ?? "",
      training_type: job.training_type ?? "",
      output_model: job.finetuned_output ?? "",
      created_at: job.create_time ?? job.gmt_create ?? "",
    }));

    const resultData2 = { items, total, request_id: response.request_id };
    ctx.output.result(
      resultData2,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
    );
  },
});
