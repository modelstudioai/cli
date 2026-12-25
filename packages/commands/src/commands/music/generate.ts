import {
  ASYNC_FLAG,
  BailianError,
  ExitCode,
  defineCommand,
  musicGeneratePath,
  taskPath,
  type DashScopeAsyncResponse,
  type DashScopeTaskResponse,
} from "bailian-cli-core";
import { poll } from "bailian-cli-runtime";
import { parseReferences, resolveAudio, validateReferences } from "./references.ts";
import { onModelError } from "../shared/model-activation.ts";
import {
  endpointNote,
  MUSIC_MODEL,
  musicActivationNote,
  musicClient,
  musicFlags,
  outputMusic,
  taskError,
  readTask,
  validateDownload,
} from "./shared.ts";

export default defineCommand({
  auth: "apiKey",
  requiresModelWorkspace: () => true,
  description: {
    "en-US": "Generate or edit music with HappyShrimp 2.0",
    "zh-CN": "使用 HappyShrimp 2.0 生成或编辑音乐",
  },
  usageArgs: "--prompt <text> [--lyrics <text>] [--audio <url-or-path>] [flags]",
  flags: {
    model: {
      type: "string",
      valueHint: "<model>",
      choices: [MUSIC_MODEL] as const,
      description: {
        "en-US": "Music model (default: happyshrimp-2.0)",
        "zh-CN": "音乐模型（默认 happyshrimp-2.0）",
      },
    },
    prompt: {
      type: "string",
      valueHint: "<text>",
      required: true,
      description: {
        "en-US": "Describe the music or edits (up to 5000 characters)",
        "zh-CN": "音乐创作或编辑要求（最多 5000 字符）",
      },
    },
    lyrics: {
      type: "string",
      valueHint: "<text>",
      description: {
        "en-US": "Custom lyrics (up to 5000 characters, automatic if omitted)",
        "zh-CN": "自定义歌词（最多 5000 字符，省略时由模型创作）",
      },
    },
    title: {
      type: "string",
      valueHint: "<text>",
      description: { "en-US": "Song title (up to 50 characters)", "zh-CN": "歌名（最多 50 字符）" },
    },
    audio: {
      type: "array",
      valueHint: "<url-or-path>",
      description: {
        "en-US": "Reference MP3/WAV URL, local path or Data URI (repeat up to 3 times in order)",
        "zh-CN": "参考 MP3/WAV 的网址、本地路径或 Data URI（按顺序重复，最多 3 条）",
      },
    },
    refAudios: {
      type: "string",
      valueHint: "<json>",
      description: {
        "en-US":
          "Alternative to --audio: JSON array with url, optional tags and paired start_ms/end_ms",
        "zh-CN": "与 --audio 二选一，传 JSON 数组，每项含 url，可选 tags 和成对的 start_ms、end_ms",
      },
    },
    watermark: {
      type: "boolean",
      valueHint: "<bool>",
      description: {
        "en-US": "Audible AIGC watermark (service default: true)",
        "zh-CN": "可听 AIGC 水印（服务默认开启）",
      },
    },
    pollInterval: {
      type: "number",
      valueHint: "<seconds>",
      description: {
        "en-US": "Polling interval in seconds (default: 5)",
        "zh-CN": "轮询间隔秒数（默认 5）",
      },
    },
    ...musicFlags,
    ...ASYNC_FLAG,
  },
  notes: [
    musicActivationNote,
    endpointNote,
    {
      "en-US":
        "Waits and saves MP3 under music/ by default. Use --async to return immediately, then music task get with the same workspace. For long tasks increase --timeout.",
      "zh-CN":
        "默认等待并保存 MP3 到输出目录的 music/ 下。--async 仅提交，之后用同一业务空间执行 music task get。任务耗时较长时可增大 --timeout。",
    },
    {
      "en-US":
        "Use only authorized material. Each MP3/WAV must be 320 KB–25 MB, 10–600 seconds, 16–48 kHz. Refer to inputs as audio 1, audio 2 and audio 3 in order.",
      "zh-CN":
        "请仅使用有权使用的素材。每条 MP3/WAV 为 320 KB～25 MB、10～600 秒、16～48 kHz。提示词中按顺序用音频1、音频2、音频3 指代。",
    },
  ],
  exampleArgs: [
    {
      "en-US": '--workspace-id <id> --prompt "Quiet instrumental music" --timeout 900',
      "zh-CN": '--workspace-id <id> --prompt "安静的纯音乐" --timeout 900',
    },
    {
      "en-US": '--workspace-id <id> --prompt "Rearrange audio 1" --audio ./demo.wav --async',
      "zh-CN": '--workspace-id <id> --prompt "重新编排音频1" --audio ./demo.wav --async',
    },
  ],
  validate(flags) {
    for (const name of ["prompt", "lyrics", "title"] as const) {
      const value = flags[name];
      const limit = name === "title" ? 50 : 5000;
      if (value !== undefined && (!value.trim() || Array.from(value).length > limit)) {
        return {
          "en-US": `--${name} must be nonblank and at most ${limit} characters.`,
          "zh-CN": `--${name} 不能为空且不能超过 ${limit} 字符。`,
        };
      }
    }
    if (
      flags.pollInterval !== undefined &&
      (!Number.isInteger(flags.pollInterval) || flags.pollInterval <= 0)
    )
      return {
        "en-US": "--poll-interval must be a positive integer.",
        "zh-CN": "--poll-interval 必须为正整数。",
      };
    if (flags.async && (flags.download !== undefined || flags.pollInterval !== undefined))
      return {
        "en-US": "--async cannot be used with --download or --poll-interval.",
        "zh-CN": "--async 不能与 --download 或 --poll-interval 同用。",
      };
    return validateDownload(flags.download) ?? validateReferences(flags);
  },
  async run(ctx) {
    const { flags, settings, localize, output } = ctx;
    const client = musicClient(ctx);
    const references = parseReferences(flags)!.map((reference) => ({
      ...reference,
      url: resolveAudio(reference.url, settings.dryRun === true, localize),
    }));
    const body = {
      model: flags.model ?? MUSIC_MODEL,
      input: {
        prompt: flags.prompt,
        lyrics: flags.lyrics,
        title: flags.title,
        ref_audios: references.length ? references : undefined,
      },
      parameters:
        flags.watermark === undefined ? undefined : { enable_aigc_watermark: flags.watermark },
    };
    const path = musicGeneratePath();
    if (settings.dryRun) {
      output.result({ endpoint: client.url(path), ...body });
      return;
    }
    const created = await client
      .requestJson<DashScopeAsyncResponse>({
        method: "POST",
        path,
        async: true,
        body,
      })
      .catch(onModelError(localize, body.model));
    const taskId = created.output?.task_id;
    if (!taskId)
      throw new BailianError(
        localize({
          "en-US": "Music submission returned no task ID.",
          "zh-CN": "音乐提交响应缺少任务 ID。",
        }),
      );
    if (flags.async) {
      output.result({
        task_id: taskId,
        base_url: client.baseUrl,
        config: client.modelConfigName,
        request_id: created.request_id,
        task_status: created.output.task_status,
      });
      return;
    }
    output.info({ "en-US": `Music task: ${taskId}`, "zh-CN": `音乐任务：${taskId}` });
    try {
      const result = await poll<DashScopeTaskResponse>(client, {
        output,
        url: client.url(taskPath(taskId)),
        intervalSec: flags.pollInterval ?? 5,
        timeoutSec: settings.timeout,
        load: async () => {
          const response = await readTask(ctx, client, taskId);
          const task = response.output;
          if (["FAILED", "UNKNOWN", "CANCELED"].includes(task.task_status)) {
            // Preserve the original server message, including on HTTP 200.
            throw new BailianError(
              task.message || task.code || task.task_status,
              ExitCode.GENERAL,
              undefined,
              { api: { apiCode: task.code, requestId: response.request_id } },
            );
          }
          return response;
        },
        getStatus: (data) => (data as DashScopeTaskResponse).output.task_status,
        isComplete: (data) => (data as DashScopeTaskResponse).output.task_status === "SUCCEEDED",
        isFailed: () => false,
      });
      await outputMusic(ctx, result, true);
    } catch (error) {
      throw taskError(ctx, taskId, error);
    }
  },
});
