import {
  defineCommand,
  image2ImagePath,
  ASYNC_FLAG,
  BailianError,
  ExitCode,
  stripUndefined,
  type DashScopeAsyncResponse,
  type FlagsDef,
  type ImageTranslationRequest,
  type LocalizedText,
} from "bailian-cli-core";
import { existsSync, statSync } from "fs";
import { randomBytes } from "crypto";
import { pollDashScopeTask, taskRequestId } from "../shared/dashscope-task.ts";
import {
  FORCE_FLAG,
  NO_DOWNLOAD_FLAG,
  OUT_DIR_FLAG,
  allocateDestPaths,
  deliverArtifacts,
  planFailureSpecs,
  createDestinationLedger,
  preflightDeliveryDirectory,
  preflightDestPaths,
  priorOutcomeFromError,
  reportUrlOnlyResult,
  urlArtifactSpec,
  validateDeliveryFlags,
  withDeliveryBudget,
} from "../shared/delivery.ts";
import { hasNonAscii, isHttpUrl, parseTermPairs } from "../shared/translation.ts";

const DEFAULT_MODEL = "qwen-mt-image";
const SUPPORTED_MODELS = new Set(["qwen-mt-image", "qwen-mt-image-2.0"]);

const TRANSLATE_FLAGS = {
  image: {
    type: "string",
    valueHint: "<url-or-path>",
    description: {
      "en-US": "Image URL or local file",
      "zh-CN": "图片 URL 或本地文件",
    },
    required: true,
  },
  sourceLang: {
    type: "string",
    valueHint: "<lang>",
    description: {
      "en-US": "Source language name or code (default: auto)",
      "zh-CN": "源语言名称或编码（默认：auto）",
    },
  },
  targetLang: {
    type: "string",
    valueHint: "<lang>",
    description: {
      "en-US": "Target language name or code",
      "zh-CN": "目标语言名称或编码",
    },
    required: true,
  },
  model: {
    type: "string",
    valueHint: "<model>",
    description: {
      "en-US": "Model ID (default: qwen-mt-image; optional: qwen-mt-image-2.0)",
      "zh-CN": "模型 ID（默认：qwen-mt-image；可选：qwen-mt-image-2.0）",
    },
  },
  domainHint: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "English domain hint (maps to ext.domainHint)",
      "zh-CN": "英文领域提示（映射为 ext.domainHint）",
    },
  },
  term: {
    type: "array",
    valueHint: "<source=target>",
    description: {
      "en-US": "Terminology pair source=target (repeatable; maps to terminologies)",
      "zh-CN": "术语对 source=target（可重复；映射为 terminologies）",
    },
  },
  imageSegment: {
    type: "boolean",
    valueHint: "<bool>",
    description: {
      "en-US": "Skip translating text on image subjects (ext.config.imageSegment)",
      "zh-CN": "跳过图片主体上的文字翻译（ext.config.imageSegment）",
    },
  },
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Save the translated image to this file (single output only)",
      "zh-CN": "将译后图片保存到该文件（仅限单个产物）",
    },
  },
  ...OUT_DIR_FLAG,
  ...FORCE_FLAG,
  ...NO_DOWNLOAD_FLAG,
  ...ASYNC_FLAG,
  pollInterval: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Polling interval when waiting (default: 5)",
      "zh-CN": "等待任务时的轮询间隔（默认：5 秒）",
    },
  },
} satisfies FlagsDef;

function isChineseOrEnglish(lang: string): boolean {
  const normalized = lang.trim().toLowerCase();
  return (
    normalized === "zh" ||
    normalized === "zh-cn" ||
    normalized === "zh-tw" ||
    normalized === "chinese" ||
    normalized === "en" ||
    normalized === "en-us" ||
    normalized === "en-gb" ||
    normalized === "english"
  );
}

/** Keep success text fields, but do not claim saved after a delivery failure. */
function translationTextResult(data: unknown, successLines: string[]): string {
  const artifacts = (
    data as { artifacts?: Array<{ status?: string; error?: { message?: string } }> }
  ).artifacts;
  if (artifacts?.every((artifact) => artifact.status === "saved") === true) {
    return successLines.filter((line) => line.length > 0).join("\n");
  }
  const failed = artifacts?.find((artifact) => artifact.status !== "saved");
  return [successLines[0], failed?.error?.message]
    .filter((line): line is string => Boolean(line))
    .join("\n");
}

function assertImageInput(image: string, localize: (text: LocalizedText) => string): void {
  if (!image) {
    throw new BailianError(
      localize({
        "en-US": "--image must not be empty.",
        "zh-CN": "--image 不能为空。",
      }),
      ExitCode.USAGE,
    );
  }
  if (isHttpUrl(image)) {
    if (hasNonAscii(image)) {
      throw new BailianError(
        localize({
          "en-US": "Image URL must not contain non-ASCII characters.",
          "zh-CN": "图片 URL 不能包含非 ASCII 字符。",
        }),
        ExitCode.USAGE,
      );
    }
    return;
  }
  if (!existsSync(image)) {
    throw new BailianError(
      localize({
        "en-US": `Image file not found: ${image}`,
        "zh-CN": `图片文件不存在：${image}`,
      }),
      ExitCode.USAGE,
    );
  }
  if (!statSync(image).isFile()) {
    throw new BailianError(
      localize({
        "en-US": `Not a file: ${image}`,
        "zh-CN": `不是文件：${image}`,
      }),
      ExitCode.USAGE,
    );
  }
}

function assertLanguagePair(
  model: string,
  sourceLang: string,
  targetLang: string,
  localize: (text: LocalizedText) => string,
): void {
  if (!targetLang) {
    throw new BailianError(
      localize({
        "en-US": "--target-lang must not be empty.",
        "zh-CN": "--target-lang 不能为空。",
      }),
      ExitCode.USAGE,
    );
  }
  if (targetLang.toLowerCase() === "auto") {
    throw new BailianError(
      localize({
        "en-US": "--target-lang cannot be auto.",
        "zh-CN": "--target-lang 不能为 auto。",
      }),
      ExitCode.USAGE,
    );
  }
  if (sourceLang.toLowerCase() === targetLang.toLowerCase()) {
    throw new BailianError(
      localize({
        "en-US": "--source-lang and --target-lang must differ.",
        "zh-CN": "--source-lang 与 --target-lang 不能相同。",
      }),
      ExitCode.USAGE,
    );
  }
  // Legacy model requires Chinese or English on at least one side; auto is allowed.
  if (model === "qwen-mt-image" && sourceLang.toLowerCase() !== "auto") {
    if (!isChineseOrEnglish(sourceLang) && !isChineseOrEnglish(targetLang)) {
      throw new BailianError(
        localize({
          "en-US":
            "qwen-mt-image requires Chinese or English on at least one side of the language pair.",
          "zh-CN": "qwen-mt-image 要求源/目标语言至少一侧为中文或英文。",
        }),
        ExitCode.USAGE,
      );
    }
  }
}

export default defineCommand({
  description: {
    "en-US": "Translate text in an image (Qwen-MT-Image)",
    "zh-CN": "翻译图片中的文字（Qwen-MT-Image）",
  },
  auth: "apiKey",
  usageArgs: "--image <url-or-path> --target-lang <lang> [flags]",
  flags: TRANSLATE_FLAGS,
  exampleArgs: [
    {
      "en-US": "--image ./poster.png --target-lang en --dry-run --output json",
      "zh-CN": "--image ./poster.png --target-lang en --dry-run --output json",
    },
    {
      "en-US":
        "--image https://example.com/poster.png --source-lang zh --target-lang en --async --output json",
      "zh-CN":
        "--image https://example.com/poster.png --source-lang zh --target-lang en --async --output json",
    },
    {
      "en-US":
        '--image https://example.com/poster.png --target-lang en --term "百炼=Bailian" --domain-hint "ecommerce"',
      "zh-CN":
        '--image https://example.com/poster.png --target-lang en --term "百炼=Bailian" --domain-hint "ecommerce"',
    },
  ],
  notes: [
    {
      "en-US":
        "Always submits asynchronously. Use --async to return the task ID immediately, --no-download to wait and return the URL, or wait and download the translated JPG. An existing --out file is not overwritten unless --force is passed. Query or re-download with `task get` / `task download --task-id`. Local files upload to temporary OSS (requires OssResourceResolve). Wait-mode FAILED, CANCELED, and UNKNOWN items use recovery none.",
      "zh-CN":
        "始终异步提交。使用 --async 立即返回任务 ID，使用 --no-download 等待并返回 URL，或等待完成后下载译后 JPG。已存在的 --out 文件除非加 --force 否则不会覆盖。可用 `task get` / `task download --task-id` 查询或补下载。本地文件会上传临时 OSS（需 OssResourceResolve）。等待模式的 FAILED、CANCELED 和 UNKNOWN 项 recovery 为 none。",
    },
  ],
  validate: (flags) => {
    if (
      flags.pollInterval !== undefined &&
      (!(flags.pollInterval > 0) || !Number.isFinite(flags.pollInterval))
    ) {
      return {
        "en-US": "--poll-interval must be a positive number.",
        "zh-CN": "--poll-interval 必须为正数。",
      };
    }
    if (flags.async) {
      if (flags.noDownload) {
        return {
          "en-US": "--no-download cannot be combined with --async.",
          "zh-CN": "--no-download 不能与 --async 同时使用。",
        };
      }
      return undefined;
    }
    return validateDeliveryFlags({
      out: flags.out,
      outDir: flags.outDir,
      force: flags.force,
      noDownload: flags.noDownload,
    });
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    const localize = ctx.localize;
    const image = flags.image;
    const model = flags.model || DEFAULT_MODEL;
    const sourceLang =
      flags.sourceLang === undefined || flags.sourceLang === "" ? "auto" : flags.sourceLang;
    const targetLang = flags.targetLang;

    if (!SUPPORTED_MODELS.has(model)) {
      throw new BailianError(
        localize({
          "en-US": `Unsupported model "${model}". Use qwen-mt-image or qwen-mt-image-2.0.`,
          "zh-CN": `不支持的模型 "${model}"。请使用 qwen-mt-image 或 qwen-mt-image-2.0。`,
        }),
        ExitCode.USAGE,
      );
    }

    assertImageInput(image, localize);
    assertLanguagePair(model, sourceLang, targetLang, localize);

    const localInput = !isHttpUrl(image);
    const previewImageUrl = localInput ? `<local-file:${image};pending-upload>` : image;

    const ext: NonNullable<ImageTranslationRequest["input"]["ext"]> = {};
    if (flags.domainHint !== undefined) ext.domainHint = flags.domainHint;
    const termPairs = parseTermPairs(flags.term, localize);
    if (termPairs !== undefined) {
      ext.terminologies = termPairs.map((pair) => ({ src: pair.source, tgt: pair.target }));
    }
    if (flags.imageSegment !== undefined) {
      ext.config = { imageSegment: flags.imageSegment };
    }

    const request: ImageTranslationRequest = {
      model,
      input: stripUndefined({
        image_url: previewImageUrl,
        source_lang: sourceLang,
        target_lang: targetLang,
        ext: Object.keys(ext).length > 0 ? ext : undefined,
      }) as ImageTranslationRequest["input"],
    };

    const endpointPath = image2ImagePath();

    if (settings.dryRun) {
      ctx.output.result({ endpoint: ctx.client.url(endpointPath), request });
      return;
    }

    const force = flags.force === true;
    const noDownload = flags.noDownload === true;
    const ledger = createDestinationLedger();
    if (!flags.async && !noDownload) {
      if (flags.out) {
        preflightDestPaths([flags.out], { force, localize, ledger });
      } else {
        preflightDeliveryDirectory(settings, {
          outDir: flags.outDir,
          subDir: "images",
          localize,
          ledger,
        });
      }
    }

    const budget = withDeliveryBudget({ timeoutSec: settings.timeout, localize });
    try {
      const imageUrl = localInput
        ? await ctx.client.uploadFile(image, model, { signal: budget.signal })
        : image;
      const liveRequest: ImageTranslationRequest = {
        ...request,
        input: { ...request.input, image_url: imageUrl },
      };
      const submitted = await ctx.client.requestJson<DashScopeAsyncResponse>({
        path: endpointPath,
        method: "POST",
        body: liveRequest,
        async: true,
        signal: budget.signal,
      });

      const taskId = submitted.output.task_id;
      if (flags.async) {
        ctx.output.result({ task_id: taskId, request_id: submitted.request_id });
        return;
      }

      let taskResponse;
      try {
        taskResponse = await pollDashScopeTask(
          { ...ctx, settings: { ...settings, timeout: budget.remainingSec() } },
          taskId,
          { pollInterval: flags.pollInterval ?? 5, signal: budget.signal },
        );
      } catch (error) {
        await deliverArtifacts({
          ledger,
          items: [
            {
              index: 0,
              destPath: "",
              task_id: taskId,
              ...priorOutcomeFromError(error, "poll", budget.signal),
            },
          ],
          output: ctx.output,
          quiet: settings.quiet || settings.output === "json",
          budget,
        });
        return;
      }

      const imageResultUrl =
        typeof taskResponse.output.image_url === "string"
          ? taskResponse.output.image_url.trim()
          : "";
      if (!imageResultUrl) {
        const missing = {
          index: 0,
          destPath: "",
          task_id: taskId,
          priorFailure: {
            stage: "poll" as const,
            error: {
              message: localize({
                "en-US": "Task succeeded but output.image_url is missing.",
                "zh-CN": "任务成功但缺少 output.image_url。",
              }),
              code: ExitCode.GENERAL,
              ...(taskRequestId(taskResponse) ? { request_id: taskRequestId(taskResponse) } : {}),
            },
          },
        };
        if (noDownload) {
          reportUrlOnlyResult({
            items: [{ index: 0, task_id: taskId, priorFailure: missing.priorFailure }],
            output: ctx.output,
            budget,
          });
        } else {
          await deliverArtifacts({
            ledger,
            items: [missing],
            output: ctx.output,
            quiet: settings.quiet || settings.output === "json",
            budget,
          });
        }
        return;
      }

      if (noDownload) {
        reportUrlOnlyResult({
          items: [{ index: 0, url: imageResultUrl, format: "jpg", task_id: taskId }],
          output: ctx.output,
          budget,
          legacy: () => ({
            ...taskResponse,
            task_id: taskId,
            image_url: imageResultUrl,
          }),
        });
        return;
      }

      let destPath: string;
      try {
        destPath =
          flags.out ??
          allocateDestPaths({
            count: 1,
            outDir: flags.outDir,
            settings,
            subDir: "images",
            nameForIndex: () => `image-translate-${randomBytes(6).toString("hex")}.jpg`,
          })[0]!;
      } catch (error) {
        await deliverArtifacts({
          ledger,
          items: planFailureSpecs(
            [{ index: 0, url: imageResultUrl, format: "jpg", taskId }],
            error,
          ),
          output: ctx.output,
          quiet: settings.quiet || settings.output === "json",
          budget,
        });
        return;
      }
      await deliverArtifacts({
        ledger,
        items: [
          urlArtifactSpec({
            index: 0,
            destPath,
            url: imageResultUrl,
            force: force && Boolean(flags.out),
            format: "jpg",
            taskId,
          }),
        ],
        output: {
          result: (data) =>
            ctx.output.result(data, {
              text:
                settings.output === "text"
                  ? translationTextResult(data, [
                      `image_url: ${imageResultUrl}`,
                      `saved: ${destPath}`,
                      taskResponse.output.message ? `message: ${taskResponse.output.message}` : "",
                      taskResponse.request_id ? `request_id: ${taskResponse.request_id}` : "",
                    ])
                  : undefined,
            }),
        },
        quiet: settings.quiet || settings.output === "json",
        budget,
        legacy: () => ({
          ...taskResponse,
          task_id: taskId,
          image_url: imageResultUrl,
          saved: destPath,
        }),
      });
    } finally {
      budget.release();
    }
  },
});
