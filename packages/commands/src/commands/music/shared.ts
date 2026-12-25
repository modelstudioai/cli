import { extname, join } from "node:path";
import {
  BailianError,
  ExitCode,
  hostnameOf,
  formatCommand,
  isBeijingWorkspaceEndpoint,
  taskPath,
  resolveOutputDir,
  workspaceMaaSBaseUrl,
  type Client,
  type CommandContext,
  type DashScopeTaskResponse,
  type FlagsDef,
  type LocalizedText,
} from "bailian-cli-core";
import { workspaceApiSite, type WorkspaceApiTarget } from "../shared/workspace.ts";
import { downloadFile, normalizeError } from "bailian-cli-runtime";
import {
  activationNote,
  modelActivationHint,
  taskActivationHint,
} from "../shared/model-activation.ts";

export const MUSIC_MODEL = "happyshrimp-2.0";
export const musicActivationNote = activationNote("HappyShrimp");

export const musicFlags = {
  download: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Save audio to this path (.wav selects WAV, otherwise MP3)",
      "zh-CN": "保存音频到指定路径（.wav 选择 WAV，其他默认 MP3）",
    },
  },
} satisfies FlagsDef;

export const endpointNote = {
  "en-US":
    "Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.",
  "zh-CN":
    "提交和查询使用同一北京业务空间专属域名，如 --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com。链接有效期 24 小时。",
};

type MusicContext = Pick<
  CommandContext,
  "identity" | "client" | "settings" | "localize" | "output"
> & {
  flags: { download?: string };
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

export function taskError(ctx: MusicContext, taskId: string, cause: unknown): BailianError {
  const error = normalizeError(
    cause,
    formatCommand(ctx.identity),
    ctx.localize,
    ctx.client.modelConfigName,
  );
  const command = formatCommand(ctx.identity, `music task get --task-id ${taskId}`);
  const recovery = ctx.localize({
    "en-US": `Check the existing task with ${command} on the same endpoint and Profile.`,
    "zh-CN": `请在相同域名和 Profile 下使用 ${command} 查询已有任务。`,
  });
  return new BailianError(
    error.message,
    error.exitCode,
    [error.hint, recovery, modelActivationHint(ctx.localize, error.api?.apiCode, MUSIC_MODEL)]
      .filter(Boolean)
      .join(" "),
    { api: error.api, cause: error.cause, rawResponse: error.rawResponse },
  );
}

export async function readTask(
  ctx: MusicContext,
  client: Client,
  taskId: string,
): Promise<DashScopeTaskResponse> {
  const result = await client.requestJson<DashScopeTaskResponse>({ path: taskPath(taskId) });
  if (!result?.output?.task_status || result.output.task_id !== taskId) {
    throw new BailianError(
      ctx.localize({ "en-US": "Invalid music task response.", "zh-CN": "音乐任务响应无效。" }),
    );
  }
  return result;
}

export async function outputMusic(
  ctx: MusicContext,
  response: DashScopeTaskResponse,
  autoSave: boolean,
) {
  const { output, request_id, usage } = response;
  const hint = taskActivationHint(ctx.localize, output, MUSIC_MODEL);
  const result = { ...output, request_id, usage, ...(hint ? { hint } : {}) };
  if ((!autoSave && !ctx.flags.download) || output.task_status !== "SUCCEEDED") {
    ctx.output.result(result);
    return;
  }
  const wav = extname(ctx.flags.download ?? "").toLowerCase() === ".wav";
  const url = wav ? output.raw_audio_url : output.audio_url;
  if (!url) {
    throw new BailianError(
      ctx.localize({
        "en-US": "The task returned no download URL for the requested format.",
        "zh-CN": "任务未返回所选格式的下载链接。",
      }),
      ExitCode.GENERAL,
    );
  }
  const saved =
    ctx.flags.download ??
    join(
      resolveOutputDir(ctx.settings, { subDir: "music" }),
      output.task_id.replace(/[^\w-]/g, "_") + ".mp3",
    );
  const { size } = await downloadFile(url, saved, {
    quiet: ctx.settings.quiet || ctx.settings.output === "json",
    requireComplete: true,
  });
  ctx.output.result({ ...result, saved, size });
}
