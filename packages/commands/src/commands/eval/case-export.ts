import { existsSync } from "fs";
import { basename, extname } from "path";
import { BailianError, ExitCode } from "bailian-cli-core";
import {
  EVAL_TARGET_CODE_FLAG,
  TASK_API,
  TASK_ID_FLAG,
  defineEvalCommand,
  emitJson,
  evalPreview,
  validatePollFlags,
  withInterrupt,
} from "./shared.ts";
import {
  BUCKET_FLAGS,
  EXPORT_DEFAULTS,
  EXPORT_POLL_FLAGS,
  K_FLAG,
  VIEW_FLAG,
  buildBucketScope,
  defaultOutPath,
  exportExtensionOf,
  loadTaskRef,
  requireAggregatable,
  requireExportable,
  saveDownload,
  validateBucketFlags,
  waitForDownload,
} from "./report-shared.ts";

export const FORMAT_FLAG = {
  format: {
    type: "string",
    valueHint: "<xlsx|jsonl>",
    choices: ["xlsx", "jsonl"] as const,
    description: {
      "en-US": "File format (default: xlsx)",
      "zh-CN": "文件格式（默认：xlsx）",
    },
  },
} as const;

export const OUT_FLAG = {
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Output file; defaults to <task-id>.<format> in the current directory",
      "zh-CN": "输出文件；默认为当前目录下的 <task-id>.<format>",
    },
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "Export evaluation cases to a local XLSX or JSONL file",
    "zh-CN": "导出评测 Case 到本地 XLSX 或 JSONL 文件",
  },
  usageArgs:
    "--task-id <id> [--out <path>] [--format xlsx|jsonl] [--eval-target-code <code>] [--view sample|aggregate] [--k <n>] [--bucket-config-code <code> --bucket-codes <c,c>] [--interval <s>] [--poll-timeout <s>]",
  flags: {
    ...TASK_ID_FLAG,
    ...EVAL_TARGET_CODE_FLAG,
    ...OUT_FLAG,
    ...FORMAT_FLAG,
    ...VIEW_FLAG,
    ...K_FLAG,
    ...BUCKET_FLAGS,
    ...EXPORT_POLL_FLAGS,
  },
  exampleArgs: [
    "--task-id 123 --format xlsx --out ./result.xlsx",
    "--task-id 123 --format jsonl --bucket-config-code <code> --bucket-codes <bucket-code> --out ./hard.jsonl",
    "--task-id 123 --view aggregate --k 3",
  ],
  notes: [
    {
      "en-US":
        "Export runs as a server-side async task polled every 3 seconds. The output is {path, size, sizeText, result} where result is the final download payload. Refused for WAITING and legacy baseline tasks.",
      "zh-CN":
        "导出为服务端异步任务，每 3 秒轮询。输出 {path, size, sizeText, result}，result 为最终下载载荷。WAITING 与旧版基线任务不可导出。",
    },
    {
      "en-US":
        "Baseline tasks (GRADER_BENCHMARK) are always produced as XLSX by the service; --format jsonl is refused once the download name is known instead of saving an XLSX file under a .jsonl path.",
      "zh-CN":
        "基线任务（GRADER_BENCHMARK）服务端固定生成 XLSX；拿到下载文件名后若与 --format jsonl 不符会直接报错，而不是把 XLSX 存成 .jsonl 文件。",
    },
  ],
  validate(flags) {
    const pollError = validatePollFlags(flags);
    if (pollError) return pollError;
    const bucketError = validateBucketFlags(flags);
    if (bucketError) return bucketError;
    if (flags.out !== undefined && !/\.xlsx$/i.test(flags.out) && !/\.jsonl$/i.test(flags.out)) {
      return {
        "en-US": "--out must end with .xlsx or .jsonl.",
        "zh-CN": "--out 必须以 .xlsx 或 .jsonl 结尾。",
      };
    }
    if (
      flags.out !== undefined &&
      flags.format !== undefined &&
      exportExtensionOf(flags.format) !== basename(flags.out).split(".").pop()?.toLowerCase()
    ) {
      return {
        "en-US": "--out extension must match --format.",
        "zh-CN": "--out 扩展名必须与 --format 一致。",
      };
    }
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const scope = buildBucketScope(flags);
    const format = flags.format ?? "xlsx";
    const out = defaultOutPath(flags.out, flags.taskId, exportExtensionOf(format));
    const base = { taskId: flags.taskId };
    const request = {
      ...base,
      evalTargetCode: flags.evalTargetCode ?? "<evalTargetCode from task detail>",
      viewType: scope.viewType,
      exportMode: scope.exportMode,
      exportDestination: "LOCAL",
      exportFormat: format.toUpperCase(),
      enableAsync: true,
      ...(scope.aggregateMetricType ? { aggregateMetricType: scope.aggregateMetricType } : {}),
      ...(scope.metricK !== undefined ? { metricK: scope.metricK } : {}),
      ...(scope.bucketConfigCode !== undefined ? { bucketConfigCode: scope.bucketConfigCode } : {}),
      ...(scope.bucketCodes ? { bucketCodes: scope.bucketCodes } : {}),
    };

    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          evalPreview(settings, TASK_API.get, { reqDTO: { id: flags.taskId } }),
          evalPreview(settings, TASK_API.download, { reqDTO: request }),
        ],
        out,
      });
      return;
    }
    if (existsSync(out)) {
      throw new BailianError(
        `--out already exists: ${out}. / 输出文件已存在：${out}。`,
        ExitCode.USAGE,
      );
    }
    const ref = await loadTaskRef(
      ctx.client,
      settings.workspaceId,
      flags.taskId,
      flags.evalTargetCode,
    );
    requireExportable(ref.task);
    requireAggregatable(ref.task, scope);
    const first = await ctx.client.console(TASK_API.download, {
      reqDTO: { ...request, evalTargetCode: ref.evalTargetCode },
    });
    const result = await withInterrupt((signal) =>
      waitForDownload(
        ctx.client,
        first,
        { ...base, evalTargetCode: ref.evalTargetCode },
        {
          intervalSeconds: flags.interval ?? EXPORT_DEFAULTS.interval,
          pollTimeoutSeconds: flags.pollTimeout ?? EXPORT_DEFAULTS.pollTimeout,
          signal,
        },
      ),
    );
    if (result === undefined) return;
    const downloadUrl = result.downloadUrl;
    if (typeof downloadUrl !== "string" || !downloadUrl) {
      throw new BailianError(
        "Export finished without a download URL. / 导出完成但未返回下载地址。",
        ExitCode.GENERAL,
      );
    }
    // GRADER_BENCHMARK tasks ignore exportFormat and always produce XLSX; detect it by the download
    // name so the file is not saved under a misleading --out extension.
    const servedExtension = extname(downloadUrl.split(/[?#]/, 1)[0] ?? "")
      .toLowerCase()
      .slice(1);
    if (servedExtension && servedExtension !== exportExtensionOf(format)) {
      const servedFormat = servedExtension === "jsonl" ? "jsonl" : "xlsx";
      throw new BailianError(
        `The service produced a .${servedExtension} file for this task although --format ${format} was requested; re-run with --format ${servedFormat}. / 服务端对该任务生成的是 .${servedExtension} 文件，与 --format ${format} 不符；请改用 --format ${servedFormat} 重跑。`,
        ExitCode.GENERAL,
      );
    }
    emitJson(ctx, { ...(await saveDownload(downloadUrl, out, settings.quiet)), result });
  },
});
