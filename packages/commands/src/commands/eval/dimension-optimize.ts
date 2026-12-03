import { DIMENSION_GRADER_TYPES, resolveTextOption } from "./dimension-config.ts";
import {
  GRADER_API,
  GRADER_ASYNC_DEFAULTS,
  GRADER_ASYNC_POLL_FLAGS,
  defineEvalCommand,
  emitJson,
  evalPreview,
  graderRequest,
  validatePollFlags,
  waitForAsyncTask,
} from "./shared.ts";

const OPTIMIZE_TYPE_CHOICES = ["llm-score", "llm-classify"] as const;

export default defineEvalCommand({
  description: {
    "en-US": "Optimize a rough judge prompt into a complete executable prompt (async)",
    "zh-CN": "把简易裁判 Prompt 优化为可直接执行的完整 Prompt（异步）",
  },
  usageArgs:
    "--type <type> (--prompt <text> | --prompt-file <path>) [--interval <s>] [--poll-timeout <s>]",
  flags: {
    type: {
      type: "string",
      valueHint: "<type>",
      choices: OPTIMIZE_TYPE_CHOICES,
      required: true,
      description: {
        "en-US": "Dimension type the prompt is written for",
        "zh-CN": "Prompt 所属的维度类型",
      },
    },
    prompt: {
      type: "string",
      valueHint: "<text>",
      description: {
        "en-US": "Rough prompt to optimize; mutually exclusive with --prompt-file",
        "zh-CN": "待优化的简易 Prompt；与 --prompt-file 互斥",
      },
    },
    promptFile: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US": "Read the prompt from a file; mutually exclusive with --prompt",
        "zh-CN": "从文件读取 Prompt；与 --prompt 互斥",
      },
    },
    ...GRADER_ASYNC_POLL_FLAGS,
  },
  exampleArgs: [
    '--type llm-score --prompt "给回答的实用性打分"',
    "--type llm-classify --prompt-file ./rough-prompt.txt",
  ],
  notes: [
    {
      "en-US":
        "Nothing is saved: the optimized prompt is only printed in optimizedPrompt; write it into a file and pass it to dimension create --prompt-file.",
      "zh-CN":
        "本命令不保存任何内容：优化结果只在 optimizedPrompt 中输出；请写入文件后通过 dimension create --prompt-file 使用。",
    },
  ],
  validate(flags) {
    if (flags.prompt !== undefined && flags.promptFile !== undefined) {
      return {
        "en-US": "--prompt and --prompt-file are mutually exclusive.",
        "zh-CN": "--prompt 与 --prompt-file 互斥。",
      };
    }
    if (flags.prompt === undefined && flags.promptFile === undefined) {
      return {
        "en-US": "--prompt or --prompt-file is required.",
        "zh-CN": "必须提供 --prompt 或 --prompt-file。",
      };
    }
    return validatePollFlags(flags);
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const prompt = resolveTextOption("--prompt", flags.prompt, flags.promptFile);
    const data = graderRequest(settings.workspaceId, {
      reqDTO: {
        graderType: DIMENSION_GRADER_TYPES[flags.type],
        prompt,
        enableAsync: true,
      },
    });
    const intervalSeconds = flags.interval ?? GRADER_ASYNC_DEFAULTS.interval;
    const pollTimeoutSeconds = flags.pollTimeout ?? GRADER_ASYNC_DEFAULTS.pollTimeout;
    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          evalPreview(settings, GRADER_API.optimizePrompt, data),
          evalPreview(
            settings,
            GRADER_API.optimizePrompt,
            graderRequest(settings.workspaceId, {
              reqDTO: { asyncTaskId: "<asyncTaskId of the first response>" },
            }),
          ),
        ],
        interval: intervalSeconds,
        pollTimeout: pollTimeoutSeconds,
      });
      return;
    }
    const first = await ctx.client.console(GRADER_API.optimizePrompt, data);
    emitJson(
      ctx,
      await waitForAsyncTask(ctx.client, settings.workspaceId, GRADER_API.optimizePrompt, first, {
        intervalSeconds,
        pollTimeoutSeconds,
        timeoutMessage:
          "Prompt optimization did not complete within --poll-timeout. / Prompt 优化未在 --poll-timeout 内完成。",
      }),
    );
  },
});
