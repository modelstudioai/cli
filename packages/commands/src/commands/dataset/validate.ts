import {
  defineCommand,
  validateDataset,
  validateEvalDataset,
  parseDatasetSchemaFlag,
  resolveDatasetMaxBytesForFile,
  isEvalDatasetSchema,
  EVAL_DATASET_SCHEMA_NAMES,
  BailianError,
  ExitCode,
  type FlagsDef,
} from "bailian-cli-core";

const EVAL_SCHEMA_CHOICES = EVAL_DATASET_SCHEMA_NAMES.join("|");

const VALIDATE_FLAGS = {
  file: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Local dataset file (.jsonl or .zip)",
      "zh-CN": "本地数据集文件（.jsonl 或 .zip）",
    },
    required: true,
  },
  fullValidate: {
    type: "switch",
    description: {
      "en-US": "JSON.parse every line instead of sampling (slower)",
      "zh-CN": "使用 JSON.parse 检查每一行，而不是抽样检查（速度较慢）",
    },
  },
  schema: {
    type: "string",
    valueHint: "<s>",
    description: {
      "en-US": `Record schema: "chatml" (SFT), "dpo" (chosen/rejected), "cpt" (raw text), "decision" (state/questions), "tts" (audio), "tts-eval" (qwen-audio-tts evaluation set), "image" (image generation), "video" (video generation), or an evaluation set format: ${EVAL_SCHEMA_CHOICES}. Default auto-detects per record (training formats only).`,
      "zh-CN": `记录 Schema："chatml"（SFT）、"dpo"（chosen/rejected）、"cpt"（原始文本）、"decision"（state/questions 决策数据）、"tts"（音频）、"tts-eval"（qwen-audio-tts 评测集）、"image"（图片生成）、"video"（视频生成），或评测集格式：${EVAL_SCHEMA_CHOICES}。默认逐条自动识别（仅训练格式）。`,
    },
  },
} satisfies FlagsDef;

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Locally validate a dataset file (.jsonl or .zip) without uploading",
    "zh-CN": "在本地验证数据集文件（.jsonl 或 .zip），不执行上传",
  },
  // 纯本地校验，不触网、不需 API key（与 `pipeline validate` 一致）。
  auth: "none",
  usageArgs: `--file <path> [--full-validate] [--schema <chatml|dpo|cpt|decision|tts|tts-eval|image|video|${EVAL_SCHEMA_CHOICES}>]`,
  flags: VALIDATE_FLAGS,
  exampleArgs: [
    "--file train.jsonl",
    "--file dpo.jsonl --schema dpo",
    "--file cpt.jsonl --schema cpt",
    "--file decision.jsonl --schema decision",
    "--file audio.zip --schema tts",
    "--file tts-eval.jsonl --schema tts-eval",
    "--file wan-i2v-training-dataset.zip --schema video",
    "--file eval.jsonl --full-validate",
    "--file train.jsonl --output json",
    "--file evaluation.jsonl --schema eval-chatml --full-validate",
    "--file vision-evaluation.zip --schema eval-vision",
  ],
  notes: [
    {
      "en-US":
        "Default scan: every line gets a structural check, then ~160 lines (front 50, evenly spaced 100, last 10) are JSON.parsed against the active schema.",
      "zh-CN":
        "默认扫描：先对每一行进行结构检查，再抽取约 160 行（前 50 行、均匀抽取 100 行、最后 10 行），使用 JSON.parse 按当前 Schema 验证。",
    },
    {
      "en-US":
        'Schemas: chatml = {messages:[...]}; dpo = {messages:[...], chosen, rejected}; cpt = {text:"..."}; decision = {state:{content}, questions:{...}}; tts = {wav_fn:"train/xxx.wav", text:"..."}; tts-eval = {"text": "...", "language": "..."} — the qwen-audio-tts evaluation set (at most 100 records, explicit --schema only); image = {img_path:"..."}; video = {first_frame_path:"...", video_path:"..."}.',
      "zh-CN":
        'Schema：chatml = {messages:[...]}；dpo = {messages:[...], chosen, rejected}；cpt = {text:"..."}；decision = {state:{content}, questions:{...}}；tts = {wav_fn:"train/xxx.wav", text:"..."}；tts-eval = {"text": "...", "language": "..."}——qwen-audio-tts 评测集（最多 100 条，仅显式 --schema 启用）；image = {img_path:"..."}；video = {first_frame_path:"...", video_path:"..."}。',
    },
    {
      "en-US":
        "With no --schema, state/questions is validated as decision data, wav_fn as TTS, img_path as image, first_frame_path/video_path as video, chosen/rejected as DPO, text (no messages) as CPT, otherwise ChatML.",
      "zh-CN":
        "未指定 --schema 时，state/questions 记录按 decision 验证，包含 wav_fn 的按 TTS 验证，包含 img_path 的按 image 验证，包含 first_frame_path/video_path 的按 video 验证，包含 chosen/rejected 的按 DPO 验证，仅含 text（无 messages）的按 CPT 验证，其他记录按 ChatML 验证。",
    },
    {
      "en-US":
        "ZIP archives (.zip) are validated structurally (data.jsonl present, media references resolve) in addition to per-record content checks. For the tts schema the archive may follow the qwen-audio-tts layout (everything wrapped in user_data/), speaker is checked to be all-or-none across data.jsonl, an optional speakers.jsonl is cross-checked against it, and WAV durations are estimated from headers to flag the 30-minute-per-speaker requirement (an error for qwen-audio-tts models, a warning otherwise). Use --full-validate to JSON.parse every line.",
      "zh-CN":
        "ZIP 归档（.zip）除逐条检查记录内容外，还会执行结构验证（存在 data.jsonl、媒体引用可解析）。tts schema 下，归档可以采用 qwen-audio-tts 官方布局（整体包裹在 user_data/ 内），会检查 data.jsonl 中 speaker 字段全有或全无、可选的 speakers.jsonl 与之保持一致，并通过 WAV 头估算总时长以提示单说话人 30 分钟的要求（qwen-audio-tts 模型报错，其他情况仅警告）。使用 --full-validate 对每一行执行 JSON.parse。",
    },
    {
      "en-US":
        "Size cap follows --schema, same as dataset upload: 300MB for text, CPT, decision and TTS data; 1GB for image/video ZIPs. Without --schema, ZIP archives are sniffed from their first data.jsonl record so image/video ZIPs get 1GB automatically.",
      "zh-CN":
        "大小上限与 dataset upload 一致，随 --schema 而定：文本、CPT、决策与 TTS 数据 300MB；图像/视频 ZIP 1GB。未指定 --schema 时会读取 ZIP 内 data.jsonl 的首条记录自动识别，图像/视频 ZIP 自动适用 1GB。",
    },
    {
      "en-US": `Evaluation set schemas (${EVAL_SCHEMA_CHOICES}) are validated for dataset create: eval-chatml requires JSONL {messages} with an assistant reference answer; multimodal ZIPs require a root data.jsonl and every referenced media file; XLS/XLSX only checks the extension and size. Size caps: 20MB prompt-completion, 200MB chatml, 2GB multimodal ZIP.`,
      "zh-CN": `评测集 schema（${EVAL_SCHEMA_CHOICES}）按 dataset create 的要求校验：eval-chatml 要求 JSONL {messages} 且末条为参考答案 assistant；多模态 ZIP 要求根目录有 data.jsonl 且引用的媒体文件齐全；XLS/XLSX 仅校验扩展名和大小。大小上限：prompt-completion 20MB、chatml 200MB、多模态 ZIP 2GB。`,
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const filePath = flags.file;
    const evalSchema = isEvalDatasetSchema(flags.schema) ? flags.schema : undefined;
    const schema = evalSchema ? undefined : parseDatasetSchemaFlag(flags.schema);
    if (settings.dryRun) {
      const resultData1 = {
        action: "dataset.validate",
        file: filePath,
        full: flags.fullValidate,
        schema: schema ?? evalSchema ?? "auto",
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }

    const result = evalSchema
      ? await validateEvalDataset(filePath, {
          fullValidate: flags.fullValidate,
          schema: evalSchema,
        })
      : await validateDataset(filePath, {
          fullValidate: flags.fullValidate,
          schema,
          // Shares the limit resolution with dataset upload so both commands agree on the same file.
          maxBytes: await resolveDatasetMaxBytesForFile(schema, filePath),
        });

    ctx.output.result(
      result,
      ctx.settings.output === "text" ? { text: JSON.stringify(result, null, 2) } : undefined,
    );

    if (!result.valid) {
      // Match the upload command's exit-code convention; details already printed.
      throw new BailianError(
        `Dataset validation failed: ${result.errors.length} error(s).`,
        ExitCode.GENERAL,
      );
    }
  },
});
