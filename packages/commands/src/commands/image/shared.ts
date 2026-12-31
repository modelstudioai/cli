import {
  DEFAULT_IMAGE_MODEL,
  imageParameterError,
  UsageError,
  type FlagsDef,
  type ImageOptions,
  resolveImageSizeProfile,
  type LocalizedText,
} from "bailian-cli-core";

import { resolveImageSize } from "bailian-cli-runtime";

export const IMAGE_MODEL_FLAGS = {
  model: {
    type: "string",
    valueHint: "<model>",
    description: {
      "en-US": `Model ID (default: ${DEFAULT_IMAGE_MODEL})`,
      "zh-CN": `模型 ID（默认：${DEFAULT_IMAGE_MODEL}）`,
    },
  },
  forceRgba: {
    type: "boolean",
    implicitValue: true,
    valueHint: "[true|false]",
    description: {
      "en-US": "Force RGBA output (3.5 only). Cannot be enabled with consistent editing.",
      "zh-CN": "强制输出带透明通道的 RGBA 图片（仅 3.5），与持续编辑互斥。",
    },
  },
  promptExtendMode: {
    type: "string",
    choices: ["direct", "agent"],
    valueHint: "<direct|agent>",
    description: {
      "en-US": "Prompt rewrite mode (3.5, default: agent). Requires prompt extension.",
      "zh-CN": "提示词改写模式（3.5 默认 agent），需要开启提示词改写。",
    },
  },
  enableThinking: {
    type: "boolean",
    valueHint: "<true|false>",
    description: {
      "en-US": "Enable thinking during prompt rewriting (3.5, default: true).",
      "zh-CN": "在提示词改写时开启思考（3.5 默认开启）。",
    },
  },
  responseFormat: {
    type: "string",
    choices: ["url", "b64_json"],
    valueHint: "<url|b64_json>",
    description: {
      "en-US": "3.5 output (default: url). b64_json returns a data URL for one synchronous image.",
      "zh-CN": "3.5 输出格式（默认 url）。b64_json 返回 Data URL，仅限同步单张输出。",
    },
  },
  negativePrompt: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US":
        "Negative prompt. Use --model qwen-image-3.0 for this option with Qwen-Image. The 3.5 default does not support it.",
      "zh-CN":
        "负向提示词。默认的 qwen-image-3.5 不支持此参数，需要时请指定 --model qwen-image-3.0。",
    },
  },
} satisfies FlagsDef;

export function resolveImageModel(
  flags: ImageOptions & { model?: string },
  profileModel: string | undefined,
  localize: (text: LocalizedText) => string,
): string {
  const model = flags.model || profileModel || DEFAULT_IMAGE_MODEL;
  const error = imageParameterError(model, {
    ...flags,
    size: resolveImageSize(flags.size, resolveImageSizeProfile(model)),
  });
  if (error) throw new UsageError(localize(error));
  return model;
}
