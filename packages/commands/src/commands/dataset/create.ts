import { basename } from "node:path";
import {
  BailianError,
  CONSOLE_DATASET_CREATE_API,
  CONSOLE_DATASET_OSS_POLICY_API,
  EVAL_DATASET_SCHEMA_NAMES,
  EVAL_DATASET_SCHEMAS,
  ExitCode,
  validateEvalDataset,
  type EvalDatasetSchema,
  type FlagsDef,
  unwrapConsoleResponse,
} from "bailian-cli-core";
import { defineConsoleWriteCommand, consoleReadTargetPreview } from "../shared/console-read.ts";
import { uploadToOss } from "../../shared/oss-upload.ts";

const SCHEMA_CHOICES = EVAL_DATASET_SCHEMA_NAMES.join("|");
/** Object key prefix the console uses for local dataset uploads. */
const OSS_KEY_PREFIX = "copus-train-";
/** datasetGroupType whose create request also carries a sampleFormat. */
const CHATML_GROUP_TYPE = 17;

const CREATE_FLAGS = {
  name: {
    type: "string",
    valueHint: "<name>",
    required: true,
    description: {
      "en-US": "Dataset group name",
      "zh-CN": "数据集组名称",
    },
  },
  description: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "Dataset group description",
      "zh-CN": "数据集组描述",
    },
  },
  schema: {
    type: "string",
    valueHint: `<${SCHEMA_CHOICES}>`,
    choices: EVAL_DATASET_SCHEMA_NAMES,
    required: true,
    description: {
      "en-US": "Evaluation set format; decides datasetGroupType and the accepted file type",
      "zh-CN": "评测集格式；决定 datasetGroupType 与可接受的文件类型",
    },
  },
  file: {
    type: "string",
    valueHint: "<path>",
    required: true,
    description: {
      "en-US": "Local evaluation set file (.jsonl, .xls/.xlsx or .zip per --schema)",
      "zh-CN": "本地评测集文件（按 --schema 为 .jsonl、.xls/.xlsx 或 .zip）",
    },
  },
  publish: {
    type: "switch",
    description: {
      "en-US":
        "Release the first version right after the import succeeds; without it the version stays a draft until dataset publish",
      "zh-CN": "导入成功后立即发布首个版本；不加则版本保持草稿，直到执行 dataset publish",
    },
  },
  noValidate: {
    type: "switch",
    description: {
      "en-US": "Skip the local format validation before upload",
      "zh-CN": "跳过上传前的本地格式校验",
    },
  },
} satisfies FlagsDef;

/** One create call creates the group, its first version and starts the import. */
export function buildCreateDatasetRequest(options: {
  name: string;
  description?: string;
  schema: EvalDatasetSchema;
  publish: boolean;
  fileName: string;
  fileKey: string;
}) {
  const { datasetGroupType } = EVAL_DATASET_SCHEMAS[options.schema];
  return {
    input: {
      name: options.name,
      ...(options.description !== undefined ? { description: options.description } : {}),
      datasetGroupType,
      releaseAfterImport: options.publish,
      dataSourceType: 0,
      importFileList: [{ fileName: options.fileName, fileKey: options.fileKey }],
      ...(datasetGroupType === CHATML_GROUP_TYPE ? { sampleFormat: "chatml" } : {}),
    },
  };
}

export default defineConsoleWriteCommand({
  auth: "console",
  description: {
    "en-US": "Create an evaluation dataset with its first version from a local file",
    "zh-CN": "用本地文件创建评测集数据集及其首个版本",
  },
  usageArgs:
    "--name <name> --schema <schema> --file <path> [--description <text>] [--publish] [--no-validate]",
  flags: CREATE_FLAGS,
  exampleArgs: [
    `--name qa-evaluation --schema eval-chatml --file ./evaluation.jsonl --publish --output json`,
    `--name image-evaluation-set --schema eval-text-to-image --file ./image-evaluation.zip --publish --output json`,
    "--name draft-set --schema eval-vision --file ./vision.zip",
  ],
  notes: [
    {
      "en-US": `--schema maps to the console datasetGroupType: ${EVAL_DATASET_SCHEMA_NAMES.map((schema) => `${schema} (${EVAL_DATASET_SCHEMAS[schema].datasetGroupType}, ${EVAL_DATASET_SCHEMAS[schema].extensions.join("/")})`).join("; ")}.`,
      "zh-CN": `--schema 对应控制台 datasetGroupType：${EVAL_DATASET_SCHEMA_NAMES.map((schema) => `${schema}（${EVAL_DATASET_SCHEMAS[schema].datasetGroupType}，${EVAL_DATASET_SCHEMAS[schema].extensions.join("/")}）`).join("；")}。`,
    },
    {
      "en-US":
        "The file is validated locally first (same rules as dataset validate --schema) and uploaded through the console OSS post policy; one create call then makes the group, the first version and starts the import. The service payload is printed as returned; pass the version's datasetId to dataset version --dataset-id --follow to wait for the import and release.",
      "zh-CN":
        "文件先按 dataset validate --schema 的同一规则做本地校验，再通过控制台 OSS 上传凭证直传；随后一次 create 调用即创建数据集组、首个版本并启动导入。服务端返回的数据原样输出；将版本的 datasetId 传给 dataset version --dataset-id --follow 可等待导入与发布完成。",
    },
    {
      "en-US":
        "Evaluation tasks only accept published versions. --publish sets releaseAfterImport so the service releases the version after the import; without it run dataset publish --dataset-id.",
      "zh-CN":
        "评测任务只能使用已发布版本。--publish 设置 releaseAfterImport，由服务端在导入后发布；不加则需执行 dataset publish --dataset-id。",
    },
  ],
  validate(flags) {
    if (!flags.name.trim()) {
      return { "en-US": "--name must not be blank.", "zh-CN": "--name 不能为空。" };
    }
    if (flags.description !== undefined && !flags.description.trim()) {
      return { "en-US": "--description must not be blank.", "zh-CN": "--description 不能为空。" };
    }
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const schema = flags.schema as EvalDatasetSchema;
    const fileName = basename(flags.file);
    const build = (fileKey: string) =>
      buildCreateDatasetRequest({
        name: flags.name.trim(),
        ...(flags.description !== undefined ? { description: flags.description.trim() } : {}),
        schema,
        publish: flags.publish,
        fileName,
        fileKey,
      });

    if (settings.dryRun) {
      const preview = {
        action: "dataset.create",
        steps: [
          {
            api: CONSOLE_DATASET_OSS_POLICY_API,
            data: {},
            upload: {
              file: flags.file,
              key: `<policy.dir>${OSS_KEY_PREFIX}<timestamp>-${fileName}`,
            },
            ...consoleReadTargetPreview(settings),
          },
          {
            api: CONSOLE_DATASET_CREATE_API,
            data: build("<fileKey after OSS upload>"),
          },
        ],
      };
      ctx.output.result(preview, { text: JSON.stringify(preview, null, 2) });
      return;
    }

    if (!flags.noValidate) {
      const validation = await validateEvalDataset(flags.file, { schema });
      if (!validation.valid) {
        const first = validation.errors[0];
        throw new BailianError(
          `Local validation failed with ${validation.errors.length} error(s); first: ${first ? `${first.code} ${first.message}` : "unknown"}. Run dataset validate --file ${flags.file} --schema ${schema} for details. / 本地校验失败 ${validation.errors.length} 处；首条：${first ? `${first.code} ${first.message}` : "未知"}。运行 dataset validate --file ${flags.file} --schema ${schema} 查看详情。`,
          ExitCode.GENERAL,
        );
      }
    }

    if (!settings.quiet) {
      ctx.output.info({
        "en-US": `Uploading ${fileName} (${schema}) to OSS...`,
        "zh-CN": `正在上传 ${fileName}（${schema}）到 OSS...`,
      });
    }
    const upload = await uploadToOss(
      ctx.client,
      CONSOLE_DATASET_OSS_POLICY_API,
      {},
      flags.file,
      OSS_KEY_PREFIX,
    );
    if (!settings.quiet) {
      ctx.output.info({
        "en-US": `Uploaded as ${upload.fileKey}; creating the dataset...`,
        "zh-CN": `已上传为 ${upload.fileKey}；正在创建数据集...`,
      });
    }
    const response = await ctx.client.console<unknown>(
      CONSOLE_DATASET_CREATE_API,
      build(upload.fileKey),
    );
    const payload = unwrapConsoleResponse(response);
    ctx.output.result(payload, { text: JSON.stringify(payload, null, 2) });
  },
});
