import {
  PREDICT_CONFIG_API,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
} from "./shared.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default defineEvalCommand({
  description: {
    "en-US": "Get the dynamic inference parameter schema of an evaluation target",
    "zh-CN": "查询评测对象的动态推理参数 schema",
  },
  usageArgs: "--target-id <id>",
  flags: {
    targetId: {
      type: "string",
      valueHint: "<model-id>",
      required: true,
      description: { "en-US": "Model ID", "zh-CN": "模型 ID" },
    },
  },
  exampleArgs: ["--target-id qwen-plus"],
  notes: [
    {
      "en-US":
        "predictConfig is returned by the service as a JSON string and is parsed here for readability. Modality and evaluation eligibility are only reported by target list.",
      "zh-CN":
        "服务端以 JSON 字符串返回 predictConfig，这里解析为对象便于阅读。模型模态和评测资格只由 target list 返回。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = { modelId: flags.targetId };
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, PREDICT_CONFIG_API, data));
      return;
    }
    const payload = await evalConsole(ctx.client, PREDICT_CONFIG_API, data);
    const record = isRecord(payload) ? payload : {};
    let predictConfig: unknown = record.predictConfig;
    if (typeof predictConfig === "string") {
      try {
        predictConfig = JSON.parse(predictConfig);
      } catch {
        // Keep the raw string when the service returns something that is not JSON.
      }
    }
    emitJson(ctx, { ...record, predictConfig });
  },
});
