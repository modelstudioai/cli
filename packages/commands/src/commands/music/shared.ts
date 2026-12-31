import { extname } from "node:path";
import {
  BailianError,
  ExitCode,
  hostnameOf,
  formatCommand,
  isBeijingWorkspaceEndpoint,
  stripUndefined,
  taskPath,
  workspaceMaaSBaseUrl,
  type Client,
  type CommandContext,
  type DashScopeTaskResponse,
  type FlagsDef,
  type LocalizedText,
} from "bailian-cli-core";
import { workspaceApiSite, type WorkspaceApiTarget } from "../shared/workspace.ts";
import { normalizeError } from "bailian-cli-runtime";
import {
  activationNote,
  modelActivationHint,
  taskActivationHint,
} from "../shared/model-activation.ts";
import {
  FORCE_FLAG,
  NO_DOWNLOAD_FLAG,
  OUT_DIR_FLAG,
  allocateDestPaths,
  createDestinationLedger,
  deliverArtifacts,
  type DestinationLedger,
  planFailureSpecs,
  preflightDeliveryDirectory,
  preflightDestPaths,
  priorOutcomeFromError,
  reportUrlOnlyResult,
  resolveExplicitFilePath,
  urlArtifactSpec,
  withDeliveryBudget,
  type DeliveryBudget,
} from "../shared/delivery.ts";
import { publicTaskArtifactUrls } from "../shared/task-artifacts.ts";
import { isTerminalTaskFailure } from "../shared/dashscope-task.ts";

export const MUSIC_MODEL = "happyshrimp-2.0";
export const musicActivationNote = activationNote("HappyShrimp");

export const musicFlags = {
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Save audio to this file (.wav selects WAV, otherwise MP3)",
      "zh-CN": "将音频保存到该文件（.wav 选择 WAV，其他默认 MP3）",
    },
  },
  download: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Alias of --out (kept for compatibility; .wav selects WAV)",
      "zh-CN": "--out 的别名（为兼容保留；.wav 选择 WAV）",
    },
  },
  ...OUT_DIR_FLAG,
  ...FORCE_FLAG,
  ...NO_DOWNLOAD_FLAG,
} satisfies FlagsDef;

export const endpointNote = {
  "en-US":
    "Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.",
  "zh-CN":
    "提交和查询使用同一北京业务空间专属域名，如 --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com。链接有效期 24 小时。",
};

export type MusicDeliveryFlags = {
  out?: string;
  download?: string;
  outDir?: string;
  force?: boolean;
  noDownload?: boolean;
};

type MusicContext = Pick<
  CommandContext,
  "identity" | "client" | "settings" | "localize" | "output"
> & {
  flags: MusicDeliveryFlags & { taskId?: string };
};

function beijingRequired(localize: CommandContext["localize"]) {
  return new BailianError(
    localize({
      "en-US": "HappyShrimp requires a Beijing workspace endpoint.",
      "zh-CN": "HappyShrimp 仅支持北京业务空间专属域名。",
    }),
    ExitCode.USAGE,
    localize(endpointNote),
  );
}

// Check the effective Profile before automatic key creation. The resolved host
// is checked separately because a Console lookup can supply it later.
export const musicAuth = {
  auth: "apiKey",
  requiresModelWorkspace: () => true,
  resolveApiTarget(
    target: Pick<
      WorkspaceApiTarget,
      "localize" | "baseUrl" | "baseUrlIsDefault" | "consoleRegion" | "consoleSite"
    >,
  ) {
    if (workspaceApiSite(target) === "international") throw beijingRequired(target.localize);
    return undefined;
  },
} as const;

export function musicClient(ctx: MusicContext): Client {
  const workspace = ctx.client.modelWorkspaceId;
  const client = ctx.client.withDefaultBaseUrl(() =>
    workspace ? workspaceMaaSBaseUrl(workspace) : undefined,
  );
  const host = hostnameOf(client.baseUrl)?.replace(/\.$/, "") ?? "";
  // Preserve custom proxies, but reject shared, subscription and non-Beijing model hosts.
  if (
    !host ||
    client.usesTokenPlanConnection() ||
    /(?:^|\.)(?:pre-)?dashscope(?:-[\w-]+)?\.aliyuncs\.com$/.test(host) ||
    (/(?:^|\.)(?:pre-)?maas\.aliyuncs\.com$/.test(host) && !isBeijingWorkspaceEndpoint(host))
  ) {
    throw beijingRequired(ctx.localize);
  }
  return client;
}

export function validateDownload(download?: string): LocalizedText | undefined {
  if (download !== undefined && !download.trim())
    return { "en-US": "--download cannot be blank.", "zh-CN": "--download 不能为空。" };
  return undefined;
}

export function validateOut(out?: string): LocalizedText | undefined {
  if (out !== undefined && !out.trim())
    return { "en-US": "--out cannot be blank.", "zh-CN": "--out 不能为空。" };
  return undefined;
}

export function taskError(ctx: MusicContext, taskId: string, cause: unknown): BailianError {
  const error = normalizeError(
    cause,
    formatCommand(ctx.identity),
    ctx.localize,
    ctx.client.modelConfigName,
  );
  const terminal = isTerminalTaskFailure(cause) || isTerminalTaskFailure(error);
  const command = formatCommand(ctx.identity, `task get --task-id ${taskId}`);
  const recovery = ctx.localize(
    terminal
      ? {
          "en-US": `Inspect with task_id ${taskId}.`,
          "zh-CN": `可用 task_id ${taskId} 查询任务。`,
        }
      : {
          "en-US": `Check the existing task with ${command} on the same endpoint and Profile.`,
          "zh-CN": `请在相同域名和 Profile 下使用 ${command} 查询已有任务。`,
        },
  );
  return new BailianError(
    error.message,
    error.exitCode,
    [error.hint, recovery, modelActivationHint(ctx.localize, error.api?.apiCode, MUSIC_MODEL)]
      .filter(Boolean)
      .join(" "),
    {
      api: error.api,
      cause: cause instanceof Error ? cause : error,
      rawResponse: error.rawResponse,
    },
  );
}

export async function readTask(
  ctx: MusicContext,
  client: Client,
  taskId: string,
  signal?: AbortSignal,
): Promise<DashScopeTaskResponse> {
  const result = await client.requestJson<DashScopeTaskResponse>({
    path: taskPath(taskId),
    signal,
  });
  if (!result?.output?.task_status || result.output.task_id !== taskId) {
    throw new BailianError(
      ctx.localize({ "en-US": "Invalid music task response.", "zh-CN": "音乐任务响应无效。" }),
    );
  }
  return result;
}

/** True when the explicit destination asks for the WAV master instead of MP3. */
export function musicWantsWav(flags: MusicDeliveryFlags): boolean {
  return extname(resolveExplicitFilePath(flags) ?? "").toLowerCase() === ".wav";
}

function musicResultFields(
  ctx: MusicContext,
  response: DashScopeTaskResponse,
): Record<string, unknown> {
  const { output, request_id, usage } = response;
  const hint = taskActivationHint(ctx.localize, output, MUSIC_MODEL);
  return { ...output, request_id, usage, ...(hint ? { hint } : {}) };
}

/** Query-only music task result, including collected artifact URLs. */
export function outputMusicTask(ctx: MusicContext, response: DashScopeTaskResponse): void {
  const artifacts = publicTaskArtifactUrls(response.output);
  ctx.output.result(
    stripUndefined({
      ...musicResultFields(ctx, response),
      artifacts: artifacts.length > 0 ? artifacts : undefined,
    }),
  );
}

function selectedMusicArtifact(
  output: DashScopeTaskResponse["output"],
  wav: boolean,
): { url?: string; format: string; index: number } {
  const artifacts = publicTaskArtifactUrls(output);
  const url = wav ? output.raw_audio_url : output.audio_url;
  const format = wav ? "wav" : "mp3";
  const index = url ? (artifacts.findIndex((item) => item.url === url) ?? 0) : 0;
  return { url, format, index: index < 0 ? 0 : index };
}

function musicUrlOnlyItems(output: DashScopeTaskResponse["output"], taskId: string) {
  return publicTaskArtifactUrls(output).map((item, index) => ({
    index,
    url: item.url,
    format: item.format,
    task_id: taskId,
  }));
}

/** Wait-mode music delivery: MP3 by default, WAV when the destination ends with .wav. */
export async function deliverMusic(
  ctx: MusicContext,
  response: DashScopeTaskResponse,
  options: { client: Client; budget: DeliveryBudget; ledger?: DestinationLedger },
): Promise<void> {
  const { settings, flags, localize, output } = ctx;
  const taskId = response.output.task_id;
  const result = musicResultFields(ctx, response);
  const wav = musicWantsWav(flags);
  const selected = selectedMusicArtifact(response.output, wav);
  const recovery = {
    kind: "task_get" as const,
    hint: localize({
      "en-US": `Query or re-download with task_id ${taskId}; do not resubmit.`,
      "zh-CN": `请用 task_id ${taskId} 查询或重新下载，勿重新提交。`,
    }),
  };

  if (flags.noDownload) {
    const items = musicUrlOnlyItems(response.output, taskId);
    if (items.length === 0) {
      reportUrlOnlyResult({
        items: [
          {
            index: 0,
            task_id: taskId,
            priorFailure: {
              stage: "poll",
              error: {
                message: localize({
                  "en-US": "The task returned no download URL for the requested format.",
                  "zh-CN": "任务未返回所选格式的下载链接。",
                }),
                code: ExitCode.GENERAL,
              },
            },
          },
        ],
        output,
        budget: options.budget,
      });
      return;
    }
    reportUrlOnlyResult({
      items,
      output,
      budget: options.budget,
      legacy: () => result,
    });
    return;
  }

  const ledger = options.ledger ?? createDestinationLedger();
  const explicitOut = resolveExplicitFilePath(flags);
  const force = flags.force === true;
  if (!selected.url) {
    await deliverArtifacts({
      ledger,
      items: [
        {
          index: selected.index,
          destPath: explicitOut ?? "",
          task_id: taskId,
          format: selected.format,
          priorFailure: {
            stage: "poll",
            error: {
              message: localize({
                "en-US": "The task returned no download URL for the requested format.",
                "zh-CN": "任务未返回所选格式的下载链接。",
              }),
              code: ExitCode.GENERAL,
            },
            recovery,
          },
        },
      ],
      output,
      quiet: settings.quiet || settings.output === "json",
      budget: options.budget,
    });
    return;
  }

  let destPath: string;
  try {
    destPath =
      explicitOut ??
      allocateDestPaths({
        count: 1,
        outDir: flags.outDir,
        settings,
        subDir: "music",
        nameForIndex: () => `${taskId.replace(/[^\w-]/g, "_")}.${selected.format}`,
      })[0]!;
  } catch (error) {
    await deliverArtifacts({
      ledger,
      items: planFailureSpecs(
        [
          {
            index: selected.index,
            url: selected.url,
            format: selected.format,
            taskId,
            recovery,
          },
        ],
        error,
      ),
      output,
      quiet: settings.quiet || settings.output === "json",
      budget: options.budget,
    });
    return;
  }

  await deliverArtifacts({
    ledger,
    items: [
      urlArtifactSpec({
        index: selected.index,
        destPath,
        url: selected.url,
        force: force && Boolean(explicitOut),
        format: selected.format,
        taskId,
        baseUrl: options.client.baseUrl,
        config: options.client.modelConfigName,
        recovery,
      }),
    ],
    output,
    quiet: settings.quiet || settings.output === "json",
    budget: options.budget,
    legacy: (artifacts) => ({
      ...result,
      saved: artifacts[0]?.path,
      size: artifacts[0]?.size,
    }),
  });
}

export async function reportMusicPollFailure(
  ctx: MusicContext,
  taskId: string,
  error: unknown,
  budget: DeliveryBudget,
): Promise<void> {
  await deliverArtifacts({
    ledger: createDestinationLedger(),
    items: [
      {
        index: 0,
        destPath: "",
        task_id: taskId,
        ...priorOutcomeFromError(error, "poll", budget.signal),
      },
    ],
    output: ctx.output,
    quiet: ctx.settings.quiet || ctx.settings.output === "json",
    budget,
  });
}

export function preflightMusicDelivery(ctx: MusicContext): DestinationLedger {
  const ledger = createDestinationLedger();
  if (ctx.flags.noDownload) return ledger;
  const explicitOut = resolveExplicitFilePath(ctx.flags);
  if (explicitOut) {
    preflightDestPaths([explicitOut], {
      force: ctx.flags.force === true,
      localize: ctx.localize,
      ledger,
    });
    return ledger;
  }
  preflightDeliveryDirectory(ctx.settings, {
    outDir: ctx.flags.outDir,
    subDir: "music",
    localize: ctx.localize,
    ledger,
  });
  return ledger;
}

export function createMusicBudget(ctx: MusicContext): DeliveryBudget {
  return withDeliveryBudget({
    timeoutSec: ctx.settings.timeout,
    localize: ctx.localize,
  });
}
