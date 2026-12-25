import {
  defineCommand,
  multimodalGenerationPath,
  ASYNC_FLAG,
  BailianError,
  ExitCode,
  stripUndefined,
  type DashScopeAsyncResponse,
  type FlagsDef,
  type LocalizedText,
  type QwenMtUniRequest,
} from "bailian-cli-core";
import { existsSync, statSync } from "fs";
import { extname } from "path";
import { randomBytes } from "crypto";
import {
  markUnrecoverableTaskFailure,
  pollDashScopeTask,
  taskApiCode,
  taskOutputMessage,
  taskRequestId,
} from "../shared/dashscope-task.ts";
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
import {
  hasNonAscii,
  isHttpUrl,
  parseTermPairs,
  resolveOutputExtension,
} from "../shared/translation.ts";

const DEFAULT_MODEL = "qwen-mt-uni";
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_GLOSSARY_ENTRIES = 100;
const MAX_SENSITIVES = 50;

const SUPPORTED_EXTENSIONS = new Set([
  "pdf",
  "docx",
  "pptx",
  "xlsx",
  "txt",
  "html",
  "htm",
  "md",
  "markdown",
  "mdown",
  "mkd",
  "png",
  "jpg",
  "jpeg",
  "mp3",
  "wav",
]);

const REJECTED_EXTENSIONS = new Set(["doc", "ppt", "mp4", "mov", "avi", "mkv", "webm"]);

const TRANSLATE_FLAGS = {
  file: {
    type: "string",
    valueHint: "<url-or-path>",
    description: {
      "en-US": "Document, image or audio URL/local file",
      "zh-CN": "文档、图片或音频 URL/本地文件",
    },
    required: true,
  },
  targetLang: {
    type: "string",
    valueHint: "<lang>",
    description: {
      "en-US": "Target language code or name",
      "zh-CN": "目标语言代码或名称",
    },
    required: true,
  },
  sourceLang: {
    type: "string",
    valueHint: "<lang>",
    description: {
      "en-US": "Source language (omit to auto-detect; do not send auto)",
      "zh-CN": "源语言（省略则自动检测；不发送 auto）",
    },
  },
  formatHint: {
    type: "string",
    valueHint: "<type>",
    description: {
      "en-US": "Format hint when URL has no extension (e.g. pdf, image)",
      "zh-CN": "URL 无后缀时的格式提示（如 pdf、image）",
    },
  },
  domainHint: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "English domain hint ≤200 words (ext.domainHint)",
      "zh-CN": "英文领域提示，不超过 200 词（ext.domainHint）",
    },
  },
  term: {
    type: "array",
    valueHint: "<source=target>",
    description: {
      "en-US":
        "Glossary pair source=target (repeatable; maps to ext.glossary, max 100; empty target keeps source)",
      "zh-CN":
        "术语对 source=target（可重复；映射为 ext.glossary，最多 100 组；目标为空则保持原文）",
    },
  },
  sensitive: {
    type: "array",
    valueHint: "<text>",
    description: {
      "en-US":
        "Sensitive phrase kept untranslated on exact match (repeatable; maps to ext.sensitives, max 50)",
      "zh-CN": "完全匹配时保留不译的敏感词（可重复；映射为 ext.sensitives，最多 50 个）",
    },
  },
  imageSegment: {
    type: "boolean",
    valueHint: "<bool>",
    description: {
      "en-US": "Skip translating text on image subjects (ext.config.imageSegment; images only)",
      "zh-CN": "跳过图片主体上的文字翻译（ext.config.imageSegment；仅图像生效）",
    },
  },
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Save the translated file to this path (single output only)",
      "zh-CN": "将译后文件保存到该路径（仅限单个产物）",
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

function pathExtension(source: string): string {
  const pathPart = source.split("?")[0]?.split("#")[0] ?? source;
  return extname(pathPart).slice(1).toLowerCase();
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

function assertFileInput(
  file: string,
  formatHint: string | undefined,
  localize: (text: LocalizedText) => string,
): { local: boolean; extension: string | undefined } {
  if (!file) {
    throw new BailianError(
      localize({
        "en-US": "--file must not be empty.",
        "zh-CN": "--file 不能为空。",
      }),
      ExitCode.USAGE,
    );
  }

  if (isHttpUrl(file)) {
    if (hasNonAscii(file)) {
      throw new BailianError(
        localize({
          "en-US": "File URL must not contain non-ASCII characters.",
          "zh-CN": "文件 URL 不能包含非 ASCII 字符。",
        }),
        ExitCode.USAGE,
      );
    }
    const extension = pathExtension(file);
    if (REJECTED_EXTENSIONS.has(extension)) {
      throw new BailianError(
        localize({
          "en-US": `Unsupported file type ".${extension}". Convert Office legacy formats to docx/pptx; video is not supported.`,
          "zh-CN": `不支持的文件类型 ".${extension}"。请将旧版 Office 转为 docx/pptx；不支持视频。`,
        }),
        ExitCode.USAGE,
      );
    }
    if (!extension && !formatHint) {
      throw new BailianError(
        localize({
          "en-US": "URL has no recognizable extension. Pass --format-hint (e.g. pdf, image, mp3).",
          "zh-CN": "URL 无可识别后缀。请传 --format-hint（如 pdf、image、mp3）。",
        }),
        ExitCode.USAGE,
      );
    }
    if (extension && !SUPPORTED_EXTENSIONS.has(extension) && !formatHint) {
      throw new BailianError(
        localize({
          "en-US": `Unsupported file type ".${extension}".`,
          "zh-CN": `不支持的文件类型 ".${extension}"。`,
        }),
        ExitCode.USAGE,
      );
    }
    return { local: false, extension: extension || undefined };
  }

  if (!existsSync(file)) {
    throw new BailianError(
      localize({
        "en-US": `File not found: ${file}`,
        "zh-CN": `文件不存在：${file}`,
      }),
      ExitCode.USAGE,
    );
  }
  const stats = statSync(file);
  if (!stats.isFile()) {
    throw new BailianError(
      localize({
        "en-US": `Not a file: ${file}`,
        "zh-CN": `不是文件：${file}`,
      }),
      ExitCode.USAGE,
    );
  }
  if (stats.size > MAX_FILE_BYTES) {
    throw new BailianError(
      localize({
        "en-US": `File exceeds 100 MB: ${file}`,
        "zh-CN": `文件超过 100 MB：${file}`,
      }),
      ExitCode.USAGE,
    );
  }

  const extension = pathExtension(file);
  if (REJECTED_EXTENSIONS.has(extension)) {
    throw new BailianError(
      localize({
        "en-US": `Unsupported file type ".${extension}". Convert Office legacy formats to docx/pptx; video is not supported.`,
        "zh-CN": `不支持的文件类型 ".${extension}"。请将旧版 Office 转为 docx/pptx；不支持视频。`,
      }),
      ExitCode.USAGE,
    );
  }
  if (!extension && !formatHint) {
    throw new BailianError(
      localize({
        "en-US": "Local file has no extension. Pass --format-hint.",
        "zh-CN": "本地文件无后缀。请传 --format-hint。",
      }),
      ExitCode.USAGE,
    );
  }
  if (extension && !SUPPORTED_EXTENSIONS.has(extension) && !formatHint) {
    throw new BailianError(
      localize({
        "en-US": `Unsupported file type ".${extension}".`,
        "zh-CN": `不支持的文件类型 ".${extension}"。`,
      }),
      ExitCode.USAGE,
    );
  }
  return { local: true, extension: extension || undefined };
}

export default defineCommand({
  description: {
    "en-US": "Translate a document, image or audio file (Qwen-MT-Uni)",
    "zh-CN": "翻译文档、图片或音频文件（Qwen-MT-Uni）",
  },
  auth: "apiKey",
  usageArgs: "--file <url-or-path> --target-lang <lang> [flags]",
  flags: TRANSLATE_FLAGS,
  exampleArgs: [
    {
      "en-US": "--file ./brochure.pdf --target-lang en --dry-run --output json",
      "zh-CN": "--file ./brochure.pdf --target-lang en --dry-run --output json",
    },
    {
      "en-US":
        "--file https://example.com/brochure.pdf --target-lang en --format-hint pdf --async --output json",
      "zh-CN":
        "--file https://example.com/brochure.pdf --target-lang en --format-hint pdf --async --output json",
    },
    {
      "en-US":
        '--file https://example.com/poster.png --target-lang en --term "应用程序接口=API" --sensitive "全场9折" --image-segment true --dry-run --output json',
      "zh-CN":
        '--file https://example.com/poster.png --target-lang en --term "应用程序接口=API" --sensitive "全场9折" --image-segment true --dry-run --output json',
    },
  ],
  notes: [
    {
      "en-US":
        "Always submits asynchronously. Use --async to return the task ID immediately, or --no-download to wait and return the URL. Task SUCCEEDED still requires output.Success=true before download. An existing --out file is not overwritten unless --force is passed. Query or re-download with `task get` / `task download --task-id`. Supported: pdf/docx/pptx/xlsx/txt/html/md/png/jpg/mp3/wav. Video and legacy doc/ppt are rejected. --image-segment only affects image inputs. Wait-mode FAILED, CANCELED, and UNKNOWN items use recovery none. Task download without a URL extension uses Data.FileType, then bin.",
      "zh-CN":
        "始终异步提交。使用 --async 立即返回任务 ID，或使用 --no-download 等待并返回 URL。任务 SUCCEEDED 仍需 output.Success=true 才会下载。已存在的 --out 文件除非加 --force 否则不会覆盖。可用 `task get` / `task download --task-id` 查询或补下载。支持：pdf/docx/pptx/xlsx/txt/html/md/png/jpg/mp3/wav。拒绝视频与旧版 doc/ppt。--image-segment 仅对图像输入生效。等待模式的 FAILED、CANCELED 和 UNKNOWN 项 recovery 为 none。任务下载在 URL 无扩展名时使用 Data.FileType，否则用 bin。",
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
    if (flags.term !== undefined && flags.term.length > MAX_GLOSSARY_ENTRIES) {
      return {
        "en-US": `--term accepts at most ${MAX_GLOSSARY_ENTRIES} pairs.`,
        "zh-CN": `--term 最多 ${MAX_GLOSSARY_ENTRIES} 组。`,
      };
    }
    if (flags.sensitive !== undefined) {
      if (flags.sensitive.length > MAX_SENSITIVES) {
        return {
          "en-US": `--sensitive accepts at most ${MAX_SENSITIVES} values.`,
          "zh-CN": `--sensitive 最多 ${MAX_SENSITIVES} 个。`,
        };
      }
      if (flags.sensitive.some((item) => item.length === 0)) {
        return {
          "en-US": "--sensitive values must not be empty.",
          "zh-CN": "--sensitive 的值不能为空。",
        };
      }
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
    const file = flags.file;
    const targetLang = flags.targetLang;
    const model = DEFAULT_MODEL;

    if (!targetLang) {
      throw new BailianError(
        localize({
          "en-US": "--target-lang must not be empty.",
          "zh-CN": "--target-lang 不能为空。",
        }),
        ExitCode.USAGE,
      );
    }

    const inputInfo = assertFileInput(file, flags.formatHint, localize);

    const previewFileUrl = inputInfo.local ? `<local-file:${file};pending-upload>` : file;
    const ext: NonNullable<QwenMtUniRequest["input"]["ext"]> = {};
    if (flags.formatHint !== undefined) ext.format_hint = flags.formatHint;
    if (flags.domainHint !== undefined) ext.domainHint = flags.domainHint;
    const glossaryPairs = parseTermPairs(flags.term, localize, { allowEmptyTarget: true });
    if (glossaryPairs !== undefined) {
      ext.glossary = glossaryPairs.map((pair) => ({ src: pair.source, tgt: pair.target }));
    }
    if (flags.sensitive !== undefined) ext.sensitives = flags.sensitive;
    if (flags.imageSegment !== undefined) {
      ext.config = { imageSegment: flags.imageSegment };
    }

    const requestInput: QwenMtUniRequest["input"] = stripUndefined({
      fileUrl: previewFileUrl,
      target_lang: targetLang,
      source_lang:
        flags.sourceLang === undefined || flags.sourceLang === "" ? undefined : flags.sourceLang,
      ext: Object.keys(ext).length > 0 ? ext : undefined,
    }) as QwenMtUniRequest["input"];

    const request: QwenMtUniRequest = { model, input: requestInput };
    const endpointPath = multimodalGenerationPath();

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
          subDir: "translations",
          localize,
          ledger,
        });
      }
    }

    const budget = withDeliveryBudget({ timeoutSec: settings.timeout, localize });
    try {
      const fileUrl = inputInfo.local
        ? await ctx.client.uploadFile(file, model, { signal: budget.signal })
        : file;
      const liveRequest: QwenMtUniRequest = {
        ...request,
        input: { ...request.input, fileUrl },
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
          {
            pollInterval: flags.pollInterval ?? 5,
            signal: budget.signal,
            extraCheck: (data) => {
              // SUCCEEDED is terminal: missing / non-true Success is a business failure.
              if (data.output.Success !== true) {
                const message =
                  taskOutputMessage(data.output) ?? "Translation business call failed.";
                throw markUnrecoverableTaskFailure(
                  new BailianError(String(message), ExitCode.GENERAL, undefined, {
                    api: {
                      apiCode: taskApiCode(data.output),
                      requestId: taskRequestId(data),
                    },
                  }),
                );
              }
            },
          },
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

      const translatedUrl =
        typeof taskResponse.output.Data?.TranslatedFileUrl === "string"
          ? taskResponse.output.Data.TranslatedFileUrl.trim()
          : "";
      const extension = resolveOutputExtension(
        taskResponse.output.Data?.FileType,
        inputInfo.extension,
        flags.formatHint,
      );
      if (!translatedUrl) {
        const priorFailure = {
          stage: "poll" as const,
          error: {
            message: localize({
              "en-US": "Task succeeded but output.Data.TranslatedFileUrl is missing.",
              "zh-CN": "任务成功但缺少 output.Data.TranslatedFileUrl。",
            }),
            code: ExitCode.GENERAL,
            ...(taskRequestId(taskResponse) ? { request_id: taskRequestId(taskResponse) } : {}),
          },
        };
        if (noDownload) {
          reportUrlOnlyResult({
            items: [{ index: 0, task_id: taskId, priorFailure }],
            output: ctx.output,
            budget,
          });
        } else {
          await deliverArtifacts({
            ledger,
            items: [{ index: 0, destPath: "", task_id: taskId, priorFailure }],
            output: ctx.output,
            quiet: settings.quiet || settings.output === "json",
            budget,
          });
        }
        return;
      }

      if (noDownload) {
        reportUrlOnlyResult({
          items: [{ index: 0, url: translatedUrl, format: extension, task_id: taskId }],
          output: ctx.output,
          budget,
          legacy: () => ({
            ...taskResponse,
            task_id: taskId,
            translated_file_url: translatedUrl,
          }),
        });
        return;
      }

      // Safe local basename only — never trust remote URL path segments.
      let destPath: string;
      try {
        destPath =
          flags.out ??
          allocateDestPaths({
            count: 1,
            outDir: flags.outDir,
            settings,
            subDir: "translations",
            nameForIndex: () => `omni-translate-${randomBytes(6).toString("hex")}.${extension}`,
          })[0]!;
      } catch (error) {
        await deliverArtifacts({
          ledger,
          items: planFailureSpecs(
            [{ index: 0, url: translatedUrl, format: extension, taskId }],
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
            url: translatedUrl,
            force: force && Boolean(flags.out),
            format: extension,
            taskId,
          }),
        ],
        output: {
          result: (data) =>
            ctx.output.result(data, {
              text:
                settings.output === "text"
                  ? translationTextResult(data, [
                      `translated_file_url: ${translatedUrl}`,
                      `saved: ${destPath}`,
                      taskResponse.output.Data?.FileType
                        ? `file_type: ${taskResponse.output.Data.FileType}`
                        : "",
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
          translated_file_url: translatedUrl,
          saved: destPath,
        }),
      });
    } finally {
      budget.release();
    }
  },
});
