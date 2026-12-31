import {
  ASYNC_FLAG,
  BailianError,
  resolveWatermark,
  type CommandContext,
  type FlagsDef,
  type ParsedFlags,
  musicGeneratePath,
  taskPath,
  type DashScopeAsyncResponse,
  type DashScopeTaskResponse,
} from "bailian-cli-core";
import { BOOL_FLAG_WATERMARK, poll } from "bailian-cli-runtime";
import { parseReferences, resolveAudio, validateReferences } from "./references.ts";
import { onModelError } from "../shared/model-activation.ts";
import { validateDeliveryFlags } from "../shared/delivery.ts";
import { terminalTaskFailure } from "../shared/dashscope-task.ts";
import {
  createMusicBudget,
  deliverMusic,
  endpointNote,
  MUSIC_MODEL,
  musicActivationNote,
  musicAuth,
  musicClient,
  musicFlags,
  preflightMusicDelivery,
  readTask,
  reportMusicPollFailure,
  taskError,
  validateDownload,
  validateOut,
} from "./shared.ts";

const submissionFlags = {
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
  watermark: {
    type: "boolean",
    valueHint: "<bool>",
    description: BOOL_FLAG_WATERMARK,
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
} satisfies FlagsDef;

const audioFlags = {
  ...submissionFlags,
  audio: {
    type: "array",
    valueHint: "<url-or-path>",
    description: {
      "en-US":
        "MP3/WAV path or URL (repeat up to 3 times in order). Data URIs are subject to shell length limits.",
      "zh-CN": "MP3/WAV 路径或网址（按顺序重复，最多 3 条）。Data URI 受命令行长度限制。",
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
} satisfies FlagsDef;

function musicDeliveryInput(flags: ParsedFlags<typeof submissionFlags>) {
  return {
    out: flags.out,
    download: flags.download,
    outDir: flags.outDir,
    async: flags.async,
    force: flags.force,
    noDownload: flags.noDownload,
  };
}

export const musicSubmission = {
  ...musicAuth,
  flags: submissionFlags,
  notes: [
    musicActivationNote,
    endpointNote,
    {
      "en-US":
        "Waits and saves MP3 under music/ by default. Use --async to return immediately, then query with task get and download with task download on the same Beijing workspace. For long tasks increase --timeout.",
      "zh-CN":
        "默认等待并保存 MP3 到输出目录的 music/ 下。--async 仅提交，之后在同一北京业务空间用 task get 查询、task download 下载。任务耗时较长时可增大 --timeout。",
    },
    {
      "en-US":
        "An existing --out/--download file is not overwritten silently; pass --force to replace a file that already existed at preflight. --out and --out-dir are mutually exclusive. --async cannot be combined with --out/--download/--out-dir/--no-download. Wait-mode results add artifacts[].",
      "zh-CN":
        "已存在的 --out/--download 文件不会被静默覆盖；需加 --force 才能替换预检时已存在的文件。--out 与 --out-dir 互斥。--async 不能与 --out/--download/--out-dir/--no-download 同用。等待模式结果会附加 artifacts[]。",
    },
    {
      "en-US": "The AIGC watermark is audible.",
      "zh-CN": "启用水印后，音频中会包含可听的 AI 生成标识。",
    },
  ],
  validate(flags: ParsedFlags<typeof submissionFlags>) {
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
    if (flags.async && flags.pollInterval !== undefined)
      return {
        "en-US": "--async cannot be used with --poll-interval.",
        "zh-CN": "--async 不能与 --poll-interval 同用。",
      };
    return (
      validateOut(flags.out) ??
      validateDownload(flags.download) ??
      validateDeliveryFlags(musicDeliveryInput(flags))
    );
  },
  async run(ctx: CommandContext<typeof audioFlags>) {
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
      parameters: { enable_aigc_watermark: resolveWatermark(flags.watermark, settings.watermark) },
    };
    const path = musicGeneratePath();
    if (settings.dryRun) {
      output.result({ endpoint: client.url(path), ...body });
      return;
    }
    const ledger = flags.async ? undefined : preflightMusicDelivery(ctx);
    const budget = createMusicBudget(ctx);
    try {
      const created = await client
        .requestJson<DashScopeAsyncResponse>({
          method: "POST",
          path,
          async: true,
          body,
          signal: budget.signal,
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
      let result: DashScopeTaskResponse;
      try {
        result = await poll<DashScopeTaskResponse>(client, {
          output,
          url: client.url(taskPath(taskId)),
          intervalSec: flags.pollInterval ?? 5,
          timeoutSec: budget.remainingSec(),
          signal: budget.signal,
          load: async (signal) => {
            const response = await readTask(ctx, client, taskId, signal);
            const terminal = terminalTaskFailure(response, localize);
            if (terminal) throw terminal;
            return response;
          },
          getStatus: (data) => (data as DashScopeTaskResponse).output.task_status,
          isComplete: (data) => (data as DashScopeTaskResponse).output.task_status === "SUCCEEDED",
          isFailed: () => false,
        });
      } catch (error) {
        await reportMusicPollFailure(ctx, taskId, taskError(ctx, taskId, error), budget);
        return;
      }
      await deliverMusic(ctx, result, { client, budget, ledger });
    } finally {
      budget.release();
    }
  },
};

export const audioSubmission = {
  ...musicSubmission,
  usageArgs: "--prompt <text> (--audio <url-or-path> | --ref-audios <json>) [flags]",
  flags: audioFlags,
  notes: [
    ...musicSubmission.notes,
    {
      "en-US":
        "Use only authorized material. Each MP3/WAV must be 320 KB–25 MB, 10–600 seconds, 16–48 kHz. Refer to inputs as audio 1, audio 2 and audio 3 in order.",
      "zh-CN":
        "请仅使用有权使用的素材。每条 MP3/WAV 为 320 KB～25 MB、10～600 秒、16～48 kHz。提示词中按顺序用音频1、音频2、音频3 指代。",
    },
  ],
  validate(flags: ParsedFlags<typeof audioFlags>) {
    return musicSubmission.validate(flags) ?? validateReferences(flags);
  },
};
