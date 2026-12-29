import { extname, join } from "node:path";
import {
  BailianError,
  ExitCode,
  formatCommand,
  taskPath,
  resolveOutputDir,
  type Client,
  type CommandContext,
  type DashScopeTaskResponse,
  type FlagsDef,
  type LocalizedText,
} from "bailian-cli-core";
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
    "Submit and query with the same endpoint. For Beijing, use --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.",
  "zh-CN":
    "提交和查询请使用同一地址。北京工作空间示例为 --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com。链接有效期 24 小时。",
};

type MusicContext = Pick<
  CommandContext,
  "identity" | "client" | "settings" | "localize" | "output"
> & {
  flags: { download?: string };
};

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
