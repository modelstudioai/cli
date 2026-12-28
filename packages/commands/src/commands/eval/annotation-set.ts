import {
  TASK_API,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  parseConfigRecord,
} from "./shared.ts";

const CASE_CODE_FLAG = {
  caseCode: {
    type: "string",
    valueHint: "<code>",
    required: true,
    description: {
      "en-US": "Sample row code (evalOutputCode) from case list --view sample",
      "zh-CN": "逐次采样行 code（evalOutputCode），来自 case list --view sample",
    },
  },
} as const;

const LABELS_FLAG = {
  labels: {
    type: "string",
    valueHint: "<json|@file>",
    required: true,
    description: {
      "en-US":
        'Dimension labels {"<dimension-key>": "<value>"}; keys are columnConfig.graderColumns[].key of the task',
      "zh-CN": '维度标注 {"<dimension-key>": "<value>"}；键为任务 columnConfig.graderColumns[].key',
    },
  },
} as const;

/** {key: value} → [{key, value}]; non-string values are stringified. */
export function toGraderFields(labels: Record<string, unknown>): { key: string; value: string }[] {
  return Object.entries(labels).map(([key, value]) => ({
    key,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));
}

export default defineEvalCommand({
  description: {
    "en-US": "Submit a manual annotation for one sample row",
    "zh-CN": "提交单条采样的人工标注",
  },
  usageArgs: "--case-code <code> --labels <json|@file>",
  flags: { ...CASE_CODE_FLAG, ...LABELS_FLAG },
  exampleArgs: [
    '--case-code <code> --labels \'{"<dimension-key>": "Pass"}\'',
    "--case-code <code> --labels @labels.json",
  ],
  notes: [
    {
      "en-US":
        "One sample with several inferences has one code per inference; annotate each. Use annotation import for many rows.",
      "zh-CN": "单样本多次推理时每条采样各有一个 code，需逐个标注；多条请用 annotation import。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const labels = parseConfigRecord(flags.labels, "--labels");
    const data = { reqDTO: { code: flags.caseCode, graderFields: toGraderFields(labels) } };
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, TASK_API.submitManualResult, data));
      return;
    }
    emitJson(ctx, await evalConsole(ctx.client, TASK_API.submitManualResult, data));
  },
});
