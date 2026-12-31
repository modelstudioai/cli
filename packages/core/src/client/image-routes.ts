import { image2ImagePath, imagePath, imageSyncPath, imageText2ImagePath } from "./endpoints.ts";

/**
 * DashScope image APIs differ by model family:
 *
 * qwen-image-3.5 uses async image-generation for both actions when --async is explicit.
 * Generate (T2I):
 * - sync multimodal + messages: qwen-image*, wan2.7-image*, z-image*
 * - async image-generation + messages: wan2.6-t2i*, wan2.6-image*
 *   (wan2.6-image sync multimodal requires 1–4 images, so pure T2I must be async)
 * - async text2image + prompt: wan2.5/2.2/2.1-t2i*, wanx*-t2i*
 *
 * Edit (I2I):
 * - sync multimodal + messages(+images): qwen-image-3.5, qwen-image-3.0*, qwen-image-2.0*, qwen-image-edit*, wan2.6-image*, wan2.7-image*
 *   (pure T2I models such as z-image / qwen-image-plus / qwen-image-max are NOT edit models)
 * - async image2image + prompt/images: wan2.5-i2i*
 * - async image2image + function/base_image_url: *imageedit* (e.g. wanx2.1-imageedit)
 * - async image-generation + messages(+images): other async fallbacks
 */

export type ImageApiKind =
  | "sync-multimodal"
  | "async-image-generation"
  | "async-text2image"
  | "async-image2image";

/** Model-family size presets — not inferred from sync/async. */
export type ImageSizeProfile =
  | "qwen-image-2.0"
  | "qwen-image-fixed"
  | "wan27"
  | "z-image"
  | "wan26"
  | "wan-legacy"
  | "wanx-v1"
  | "wan25-i2i";

export type ImageInputStyle = "messages" | "prompt" | "prompt-images" | "function-base-image";

export interface ImageApiRoute {
  kind: ImageApiKind;
  path: string;
  /** True when the call is synchronous (no X-DashScope-Async / task poll). */
  useSync: boolean;
  /** How to shape `input` in the request body. */
  inputStyle: ImageInputStyle;
  /** Ratio → pixel map family for `--size`. */
  sizeProfile: ImageSizeProfile;
  /**
   * CLI default when `--prompt-extend` is omitted.
   * `undefined` means omit the parameter (leave to DashScope default).
   */
  promptExtendDefault?: boolean;
}

/** Models that accept text-only sync multimodal for generate. */
const SYNC_GENERATE_PREFIXES = ["qwen-image", "wan2.7-image", "z-image"] as const;

const QWEN_IMAGE_35 = "qwen-image-3.5";

/** Qwen models that share synchronous editing, high-resolution sizes and prompt rewriting. */
function isUnifiedQwenImage(model: string): boolean {
  return (
    model === QWEN_IMAGE_35 ||
    model.startsWith("qwen-image-3.0") ||
    model.startsWith("qwen-image-2.0")
  );
}

const SYNC_EDIT_PREFIXES = ["qwen-image-edit", "wan2.7-image", "wan2.6-image"] as const;

function startsWithAny(model: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => model.startsWith(prefix));
}

/** True when the model family can use sync multimodal for generate. */
export function isSyncMultimodalImageModel(model: string): boolean {
  return startsWithAny(model, SYNC_GENERATE_PREFIXES) || model.startsWith("wan2.6-image");
}

function isSyncGenerateModel(model: string): boolean {
  return startsWithAny(model, SYNC_GENERATE_PREFIXES);
}

function isSyncEditModel(model: string): boolean {
  return isUnifiedQwenImage(model) || startsWithAny(model, SYNC_EDIT_PREFIXES);
}

export interface ImageOptions {
  image?: string[];
  negativePrompt?: string;
  consistentEdit?: boolean;
  function?: string;
  n?: number;
  size?: string;
  seed?: number;
  async?: boolean;
  forceRgba?: boolean;
  promptExtend?: boolean;
  promptExtendMode?: string;
  enableThinking?: boolean;
  responseFormat?: string;
}

/** Only explicit choices go on the wire, including false. */
export function imageOptionsToParameters(options: ImageOptions) {
  return {
    ...(options.consistentEdit !== undefined && { consistent_edit: options.consistentEdit }),
    ...(options.forceRgba !== undefined && { force_rgba: options.forceRgba }),
    ...(options.promptExtendMode !== undefined && { prompt_extend_mode: options.promptExtendMode }),
    ...(options.enableThinking !== undefined && { enable_thinking: options.enableThinking }),
    ...(options.responseFormat !== undefined && { response_format: options.responseFormat }),
  };
}

/** Size is the resolved pixel pair, after CLI ratio expansion. */
export function imageParameterError(model: string, options: ImageOptions) {
  if (model !== QWEN_IMAGE_35) {
    const unsupported = [
      ["--consistent-edit", options.consistentEdit],
      ["--force-rgba", options.forceRgba],
      ["--prompt-extend-mode", options.promptExtendMode],
      ["--enable-thinking", options.enableThinking],
      ["--response-format", options.responseFormat],
    ].find(([, value]) => value !== undefined);
    if (unsupported) {
      return {
        "en-US": `${unsupported[0]} requires --model qwen-image-3.5.`,
        "zh-CN": `${unsupported[0]} 仅支持 --model qwen-image-3.5。`,
      };
    }
    return undefined;
  }
  if (options.function !== undefined) {
    return {
      "en-US": "--function is for wanx image editing. Remove it for qwen-image-3.5.",
      "zh-CN": "--function 适用于 wanx 图片编辑，使用 qwen-image-3.5 时请移除。",
    };
  }
  if (options.consistentEdit && options.forceRgba) {
    return {
      "en-US": "--consistent-edit and --force-rgba cannot both be enabled.",
      "zh-CN": "--consistent-edit 与 --force-rgba 不能同时开启。",
    };
  }
  if (
    options.promptExtend === false &&
    (options.promptExtendMode !== undefined || options.enableThinking !== undefined)
  ) {
    return {
      "en-US": "--prompt-extend-mode and --enable-thinking require --prompt-extend true.",
      "zh-CN": "--prompt-extend-mode 和 --enable-thinking 要求开启 --prompt-extend。",
    };
  }
  if (
    options.promptExtendMode !== undefined &&
    !["direct", "agent"].includes(options.promptExtendMode)
  ) {
    return {
      "en-US": "--prompt-extend-mode must be direct or agent.",
      "zh-CN": "--prompt-extend-mode 必须为 direct 或 agent。",
    };
  }
  if (
    options.responseFormat !== undefined &&
    !["url", "b64_json"].includes(options.responseFormat)
  ) {
    return {
      "en-US": "--response-format must be url or b64_json.",
      "zh-CN": "--response-format 必须为 url 或 b64_json。",
    };
  }
  if (options.responseFormat === "b64_json" && (options.async || (options.n ?? 1) !== 1)) {
    return {
      "en-US": "--response-format b64_json requires --n 1 and cannot be used with --async.",
      "zh-CN": "--response-format b64_json 要求 --n 1，且不能使用 --async。",
    };
  }
  if (
    options.seed !== undefined &&
    (!Number.isInteger(options.seed) || options.seed < 0 || options.seed > 2147483647)
  ) {
    return {
      "en-US": "--seed must be an integer from 0 to 2147483647.",
      "zh-CN": "--seed 必须为 0 至 2147483647 之间的整数。",
    };
  }
  if (options.size !== undefined) {
    const pixels = /^(\d+)\*(\d+)$/.exec(options.size);
    const width = Number(pixels?.[1]);
    const height = Number(pixels?.[2]);
    if (
      !pixels ||
      width * height < 512 ** 2 ||
      width * height > 2048 ** 2 ||
      width > height * 8 ||
      height > width * 8
    ) {
      return {
        "en-US":
          "Use a supported --size ratio or W*H with 512²–2048² pixels and an aspect ratio from 1:8 to 8:1.",
        "zh-CN": "--size 需为支持的比例或宽*高，像素总数为 512² 至 2048²，宽高比为 1:8 至 8:1。",
      };
    }
  }
  if (options.negativePrompt !== undefined) {
    return {
      "en-US":
        "qwen-image-3.5 does not support --negative-prompt. Remove it or use --model qwen-image-3.0.",
      "zh-CN":
        "qwen-image-3.5 不支持 --negative-prompt。请移除此参数或使用 --model qwen-image-3.0。",
    };
  }
  if (
    options.image &&
    (options.image.length < 1 ||
      options.image.length > 10 ||
      options.image.some((image) => typeof image !== "string" || !image.trim()))
  ) {
    return {
      "en-US": "qwen-image-3.5 editing requires 1–10 non-empty reference images.",
      "zh-CN": "qwen-image-3.5 编辑需要 1 至 10 张参考图，图片地址不能为空。",
    };
  }
  if (options.n !== undefined && (!Number.isInteger(options.n) || options.n < 1 || options.n > 6)) {
    return {
      "en-US": "qwen-image-3.5 requires --n to be an integer from 1 to 6.",
      "zh-CN": "qwen-image-3.5 的 --n 必须是 1 至 6 之间的整数。",
    };
  }
  return undefined;
}

/** wanx-v1 and dated aliases (e.g. wanx-v1-0521) use the legacy text2image API. */
function isWanxV1Model(model: string): boolean {
  return /^wanx-v1(?:-|$)/i.test(model);
}

/** wan2.5 / wan2.2 / wan2.1 / wanx text-to-image models use the legacy prompt API. */
export function isLegacyText2ImageModel(model: string): boolean {
  if (model.startsWith("wan2.6-t2i") || model.startsWith("wan2.6-image")) return false;
  if (isSyncGenerateModel(model)) return false;
  if (/^wan2\.[0-5][^-]*-t2i/i.test(model)) return true;
  if (isWanxV1Model(model)) return true;
  if (/^wanx/i.test(model) && /t2i|text2image/i.test(model)) return true;
  return false;
}

/** wan2.5-i2i uses the legacy image2image prompt+images API. */
export function isLegacyImage2ImageModel(model: string): boolean {
  return /wan2\.5-i2i/i.test(model);
}

/** wanx*-imageedit uses function + base_image_url (not prompt+images). */
export function isWanxFunctionImageEditModel(model: string): boolean {
  return /imageedit/i.test(model);
}

export function resolveImageSizeProfile(model: string): ImageSizeProfile {
  if (isUnifiedQwenImage(model) || model.startsWith("qwen-image-edit")) {
    return "qwen-image-2.0";
  }
  // Remaining qwen-image* (plus / max / bare qwen-image) share the fixed table.
  if (model.startsWith("qwen-image")) {
    return "qwen-image-fixed";
  }
  if (model.startsWith("wan2.7-image")) return "wan27";
  if (model.startsWith("z-image")) return "z-image";
  if (
    model.startsWith("wan2.6-t2i") ||
    model.startsWith("wan2.6-image") ||
    model.startsWith("wan2.5-t2i")
  ) {
    return "wan26";
  }
  if (isWanxV1Model(model)) return "wanx-v1";
  if (/wan2\.5-i2i/i.test(model)) return "wan25-i2i";
  if (isLegacyText2ImageModel(model)) return "wan-legacy";
  return "wan26";
}

/** Official / CLI defaults for prompt_extend when the flag is omitted. */
export function resolvePromptExtendDefault(model: string): boolean | undefined {
  if (isUnifiedQwenImage(model) || model.startsWith("qwen-image-max")) {
    return true;
  }
  // Z-Image docs default prompt_extend to false.
  if (model.startsWith("z-image")) return false;
  return undefined;
}

function buildRoute(
  partial: Omit<ImageApiRoute, "sizeProfile" | "promptExtendDefault">,
  model: string,
): ImageApiRoute {
  return {
    ...partial,
    sizeProfile: resolveImageSizeProfile(model),
    promptExtendDefault: resolvePromptExtendDefault(model),
  };
}

export function resolveImageGenerateApi(model: string, asyncRequested = false): ImageApiRoute {
  if (isSyncGenerateModel(model) && !(asyncRequested && model === QWEN_IMAGE_35)) {
    return buildRoute(
      {
        kind: "sync-multimodal",
        path: imageSyncPath(),
        useSync: true,
        inputStyle: "messages",
      },
      model,
    );
  }
  if (isLegacyText2ImageModel(model)) {
    return buildRoute(
      {
        kind: "async-text2image",
        path: imageText2ImagePath(),
        useSync: false,
        inputStyle: "prompt",
      },
      model,
    );
  }
  // Includes wan2.6-t2i* and wan2.6-image* (text-only generate).
  return buildRoute(
    {
      kind: "async-image-generation",
      path: imagePath(),
      useSync: false,
      inputStyle: "messages",
    },
    model,
  );
}

export function resolveImageEditApi(model: string, asyncRequested = false): ImageApiRoute {
  if (isSyncEditModel(model) && !(asyncRequested && model === QWEN_IMAGE_35)) {
    return buildRoute(
      {
        kind: "sync-multimodal",
        path: imageSyncPath(),
        useSync: true,
        inputStyle: "messages",
      },
      model,
    );
  }
  if (isWanxFunctionImageEditModel(model)) {
    return buildRoute(
      {
        kind: "async-image2image",
        path: image2ImagePath(),
        useSync: false,
        inputStyle: "function-base-image",
      },
      model,
    );
  }
  if (isLegacyImage2ImageModel(model)) {
    return buildRoute(
      {
        kind: "async-image2image",
        path: image2ImagePath(),
        useSync: false,
        inputStyle: "prompt-images",
      },
      model,
    );
  }
  return buildRoute(
    {
      kind: "async-image-generation",
      path: imagePath(),
      useSync: false,
      inputStyle: "messages",
    },
    model,
  );
}
