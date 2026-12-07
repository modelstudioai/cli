import { defineCommand, getFineTune, type HttpDeps, type FlagsDef } from "bailian-cli-core";

import { computeActualFee } from "./fee.ts";

const GET_FLAGS = {
  jobId: {
    type: "string",
    valueHint: "<id>",
    description: { "en-US": "Fine-tune job ID (required)", "zh-CN": "微调任务 ID（必填）" },
    required: true,
  },
} satisfies FlagsDef;

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Get details of a single fine-tune job",
    "zh-CN": "获取单个微调任务的详情",
  },
  auth: "apiKey",
  usageArgs: "--job-id <id>",
  flags: GET_FLAGS,
  exampleArgs: ["--job-id ft-xxx", "--job-id ft-xxx --output json"],
  async run(ctx) {
    const { settings, flags } = ctx;
    const diagnostics: Pick<HttpDeps, "debug"> = {
      debug: (diagnostic) => ctx.output.debug(diagnostic),
    };
    const jobId = flags.jobId;

    if (settings.dryRun) {
      const resultData1 = { action: "finetune.get", job_id: jobId };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }

    const response = await getFineTune(ctx.client, jobId);
    const job = response.output ?? response.data;

    if (!job) {
      const resultData2 = { job_id: jobId, error: "No data returned" };
      ctx.output.result(
        resultData2,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
      );
      return;
    }

    const hyperParameters = job.hyper_parameters;
    const hyperParts = Object.entries(hyperParameters ?? {}).map(
      ([parameterName, value]) =>
        `${parameterName}=${typeof value === "string" ? value : JSON.stringify(value)}`,
    );

    const usageTokens = typeof job.usage === "number" ? job.usage : undefined;

    const item: Record<string, unknown> = {
      job_id: job.job_id ?? jobId,
      job_name: job.job_name ?? "",
      priority: job.priority ?? "",
      hyper_parameters: hyperParameters ?? {},
      max_output_cnt: job.max_output_cnt ?? null,
      base_model: job.model ?? "",
      status: job.status ?? "",
      training_type: job.training_type ?? "",
      training_files: job.training_file_ids ?? [],
      validation_files: job.validation_file_ids ?? [],
      hyper_params: hyperParts.length ? hyperParts.join(" · ") : "",
      output_model: job.finetuned_output ?? "",
      model_name: job.model_name ?? "",
      created_at: job.create_time ?? job.gmt_create ?? "",
      updated_at: job.end_time ?? job.gmt_modified ?? "",
      usage_tokens: usageTokens ?? "",
      charge_type: typeof job.charge_type === "string" ? job.charge_type : "",
    };

    // OPD (pg_opd) readback fields — additive: only present on OPD jobs, so
    // sft/dpo output is unchanged.
    if (job.teacher_model !== undefined) item.teacher_model = job.teacher_model;
    if (job.training_datasets !== undefined) item.training_datasets = job.training_datasets;
    if (job.validation_datasets !== undefined) item.validation_datasets = job.validation_datasets;
    if (job.mtu_spec_code !== undefined) item.mtu_spec_code = job.mtu_spec_code;
    if (job.mtu_capacity !== undefined) item.mtu_capacity = job.mtu_capacity;
    // Descriptor-carrying jobs show data in training_datasets/validation_datasets;
    // the empty legacy id lists there mislead users into thinking upload failed.
    if (job.training_datasets !== undefined && (job.training_file_ids ?? []).length === 0) {
      delete item.training_files;
    }
    if (job.validation_datasets !== undefined && (job.validation_file_ids ?? []).length === 0) {
      delete item.validation_files;
    }

    // Actual fee: only when the platform reports a concrete token count
    // (SUCCEEDED / CANCELED) for token-billed jobs. MTU-billed jobs are
    // excluded — their fee accrues per training unit, not per token.
    // Best-effort — silently omitted on any lookup failure. When the catalog
    // has no "ft" price, the console getModelPrice unit price is the fallback.
    const chargeType = typeof job.charge_type === "string" ? job.charge_type : "";
    if (
      usageTokens !== undefined &&
      usageTokens > 0 &&
      job.model &&
      chargeType !== "mtu_prepaid" &&
      chargeType !== "mtu_postpaid"
    ) {
      const fee = await computeActualFee(
        settings,
        job.model,
        usageTokens,
        diagnostics,
        ctx.client.console.bind(ctx.client),
      );
      if (fee) {
        item.training_cost = fee.cost;
        item.cost_basis = `${fee.unitPrice} 元/${fee.priceUnit}`;
      }
    }

    const resultData3 = { ...item, request_id: response.request_id };
    ctx.output.result(
      resultData3,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData3, null, 2) } : undefined,
    );
  },
});
