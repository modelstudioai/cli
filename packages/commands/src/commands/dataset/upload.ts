import {
  formatCommand,
  defineCommand,
  uploadDataset,
  formatIssue,
  parseLegacyDatasetSchema,
  resolveDatasetMaxBytesForFile,
  BailianError,
  ExitCode,
  type FlagsDef,
} from "bailian-cli-core";
import { preValidateDataset } from "./shared.ts";

const UPLOAD_FLAGS = {
  file: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US":
        "Local dataset file (.jsonl or .zip; ≤300MB text/CPT/decision/TTS, ≤1GB image/video zip)",
      "zh-CN":
        "本地数据集文件（.jsonl 或 .zip；文本/CPT/决策/TTS 不超过 300MB，图像/视频 ZIP 不超过 1GB）",
    },
    required: true,
  },
  purpose: {
    type: "string",
    valueHint: "<name>",
    description: {
      "en-US": 'Dataset purpose tag (default: "fine-tune")',
      "zh-CN": '数据集用途标签（默认："fine-tune"）',
    },
  },
  schema: {
    type: "string",
    valueHint: "<s>",
    description: {
      "en-US":
        "Dataset type: a type name or number from the dataset type configuration, or a legacy alias (chatml, dpo, cpt, decision, tts, tts-eval, image, video). Omit to recognize the type from the first record; without a type configuration the legacy per-record detection is used.",
      "zh-CN":
        "数据集类型：类型配置中的名称或编号、旧版别名（chatml、dpo、cpt、decision、tts、tts-eval、image、video）。省略时按首条记录自动判型；无类型配置时回退旧版逐条识别。",
    },
  },
  refreshTypeConfig: {
    type: "switch",
    description: {
      "en-US":
        "Refresh the dataset type configuration from the console before validating; otherwise the cached snapshot is reused",
      "zh-CN": "校验前从控制台刷新数据集类型配置；否则复用本地缓存的快照",
    },
  },
  noValidate: {
    type: "switch",
    description: {
      "en-US": "Skip the local JSONL pre-flight check (not recommended)",
      "zh-CN": "跳过本地 JSONL 预检查（不推荐）",
    },
  },
  fullValidate: {
    type: "switch",
    description: {
      "en-US": "JSON.parse every line instead of sampling (slower)",
      "zh-CN": "使用 JSON.parse 检查每一行，而不是抽样检查（速度较慢）",
    },
  },
} satisfies FlagsDef;

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Upload a dataset file (.jsonl or .zip) to Bailian",
    "zh-CN": "将数据集文件（.jsonl 或 .zip）上传到百炼",
  },
  auth: "apiKey",
  usageArgs:
    "--file <path> [--purpose <name>] [--schema <name|numCode|alias>] [--no-validate] [--full-validate] [--refresh-type-config]",
  flags: UPLOAD_FLAGS,
  exampleArgs: [
    "--file train.jsonl",
    "--file dpo.jsonl --schema dpo",
    "--file cpt.jsonl --schema cpt",
    "--file decision.jsonl --schema decision",
    "--file audio.zip --schema tts",
    "--file train.jsonl --full-validate",
    "--file train.jsonl --no-validate",
    "--file train.jsonl --schema train_sft",
  ],
  notes: [
    {
      "en-US":
        'Supports .jsonl (text/decision) and .zip (audio/image/video archives with a data.jsonl manifest). Seven record schemas are recognized: chatml = {messages:[...]} (SFT); dpo = {messages:[...], chosen, rejected}; cpt = {text:"..."}; decision = {state:{content}, questions:{...}}; tts = {wav_fn:"train/xxx.wav", text:"..."}; image = {img_path:"..."}; video = {first_frame_path:...}.',
      "zh-CN":
        '支持 .jsonl（文本/决策）和 .zip（包含 data.jsonl 清单的音频、图片或视频归档）。可识别七种记录 Schema：chatml = {messages:[...]}（SFT）；dpo = {messages:[...], chosen, rejected}；cpt = {text:"..."}；decision = {state:{content}, questions:{...}}；tts = {wav_fn:"train/xxx.wav", text:"..."}；image = {img_path:"..."}；video = {first_frame_path:...}。',
    },
    {
      "en-US":
        "With no --schema, state/questions is validated as decision data, wav_fn as TTS, img_path as image, chosen/rejected as DPO, text (no messages) as CPT, otherwise ChatML.",
      "zh-CN":
        "未指定 --schema 时，state/questions 记录按 decision 验证，包含 wav_fn 的按 TTS 验证，包含 img_path 的按 image 验证，包含 chosen/rejected 的按 DPO 验证，仅含 text（无 messages）的按 CPT 验证，其他记录按 ChatML 验证。",
    },
    {
      "en-US":
        "Upload cap: 300MB for text, CPT, decision and TTS data; 1GB for image/video ZIPs. Without --schema, ZIP archives are sniffed from their first data.jsonl record so image/video ZIPs get 1GB automatically; pass --schema only to override. Upload uses the OpenAI-compatible /compatible-mode/v1/files endpoint so the purpose tag is persisted.",
      "zh-CN":
        "上传上限：文本、CPT、决策与 TTS 数据 300MB；图像/视频 ZIP 1GB。未指定 --schema 时会读取 ZIP 内 data.jsonl 的首条记录自动识别，图像/视频 ZIP 自动适用 1GB；仅在需要覆盖时传 --schema。上传使用 OpenAI 兼容的 /compatible-mode/v1/files 接口，以确保持久化 purpose 标签。",
    },
    {
      "en-US":
        "Local/API upload follows the profile endpoint's region and is supported in both cn-beijing and Singapore (ap-southeast-1, ws-example.ap-southeast-1.maas.aliyuncs.com). Importing from OSS and OSS dataset mounting (finetune create --datasets oss://...) are cn-beijing-only.",
      "zh-CN":
        "本地/API 上传跟随 Profile 端点的地域，华北2（北京）与新加坡（ap-southeast-1，ws-example.ap-southeast-1.maas.aliyuncs.com）均支持。从 OSS 导入与 OSS 数据集挂载（finetune create --datasets oss://...）仅支持华北2（北京）。",
    },
  ],
  async run(ctx) {
    const { identity, settings, flags } = ctx;
    const filePath = flags.file;
    const purpose = flags.purpose || "fine-tune";
    // Legacy size cap (image/video ZIP 1GB, text 300MB) — used by the legacy
    // checker path and shown in the dry-run preview; the configuration path
    // applies the type's own max_size instead.
    const legacySchema = parseLegacyDatasetSchema(flags.schema);
    const legacyMaxBytes = await resolveDatasetMaxBytesForFile(legacySchema, filePath);

    if (!flags.noValidate) {
      const { result } = await preValidateDataset(ctx, {
        file: filePath,
        schemaFlag: flags.schema,
        fullValidate: flags.fullValidate,
        refreshTypeConfig: flags.refreshTypeConfig === true,
        resolveLegacyMaxBytes: (schema) =>
          Promise.resolve(resolveDatasetMaxBytesForFile(schema ?? legacySchema, filePath)),
      });
      if (!result.valid) {
        const lines = [
          `Dataset validation failed for ${filePath}`,
          ...result.errors.slice(0, 10).map(formatIssue),
        ];
        if (result.errors.length > 10) {
          lines.push(`  … and ${result.errors.length - 10} more error(s).`);
        }
        lines.push(
          "",
          `Hint: re-run \`${formatCommand(identity, "dataset validate --file <path>")}\` for the full report,`,
          "      or pass --no-validate to skip this check at your own risk.",
        );
        throw new BailianError(lines.join("\n"), ExitCode.GENERAL);
      }
      // Surface warnings to stderr but keep going.
      if (result.warnings.length > 0) {
        ctx.output.warning({
          code: "DATASET_VALIDATION_WARNINGS",
          message: {
            "en-US": `Dataset validation passed with ${result.warnings.length} warning(s).`,
            "zh-CN": `数据集校验通过，共 ${result.warnings.length} 条警告。`,
          },
          details: { file: filePath, warnings: result.warnings },
        });
      }
    }

    if (settings.dryRun) {
      const resultData1 = {
        action: "dataset.upload",
        file: filePath,
        purpose,
        max_bytes: legacyMaxBytes,
        validate: !flags.noValidate,
        schema: flags.schema ?? "auto",
        refresh_type_config: flags.refreshTypeConfig === true,
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }

    const uploaded = await uploadDataset(ctx.client, {
      filePath,
      purpose,
    });
    const { request_id, ...file } = uploaded;

    {
      const resultData2 = { ...file, request_id };
      ctx.output.result(
        resultData2,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
      );
    }
  },
});
