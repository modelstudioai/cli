import { existsSync, statSync } from "fs";
import { basename } from "path";
import {
  BailianError,
  ExitCode,
  imageFileToDataUri,
  isLocalFile,
  redactDataUri,
  type ChatMessage,
  type Client,
  type LocalizedText,
  type ResponsesInputContent,
  type ResponsesInputMessage,
} from "bailian-cli-core";

export const LOCAL_DATA_URI_MAX_BYTES = 5 * 1024 * 1024;

export const IMAGE_REQUIRES_RESPONSES: LocalizedText = {
  "en-US":
    "--image is only supported with --api responses. Use `vision describe` for Chat Completions vision, or pass --api responses.",
  "zh-CN":
    "--image 仅支持 --api responses。Chat Completions 视觉请用 `vision describe`，或改用 --api responses。",
};

export const IMAGE_SOURCE_CONFLICT: LocalizedText = {
  "en-US":
    "--image cannot be combined with image content (input_image or image_url) on the last user message. Use one image source.",
  "zh-CN":
    "--image 不能与最后一条 user 消息中已有的图片内容（input_image 或 image_url）同用。请只保留一种图片来源。",
};

export type ResponsesInputItem = ChatMessage | ResponsesInputMessage;

export interface BuildResponsesInputParams {
  messages: ChatMessage[];
  images?: string[];
  /** When true, large local files stay as pending-upload placeholders (dry-run). */
  previewOnly: boolean;
  client: Client;
  model: string;
  localize: (text: LocalizedText) => string;
}

export interface BuildResponsesInputResult {
  input: ResponsesInputItem[];
  pendingLocalUploads: Array<{ messageIndex: number; contentIndex: number; path: string }>;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function isDataUri(value: string): boolean {
  return /^data:/i.test(value);
}

function partType(part: unknown): string | undefined {
  if (typeof part !== "object" || part === null || !("type" in part)) return undefined;
  const type = (part as { type?: unknown }).type;
  return typeof type === "string" ? type : undefined;
}

/** True when content already carries any image-shaped part. */
function contentHasImagePart(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some((part) => {
    const type = partType(part);
    return type === "input_image" || type === "image_url";
  });
}

export function messagesContainInputImage(messages: ChatMessage[]): boolean {
  return messages.some((message) => {
    if (!Array.isArray(message.content)) return false;
    return message.content.some((part) => partType(part) === "input_image");
  });
}

function findLastUserIndex(messages: Array<{ role?: string }>): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "user") return index;
  }
  return -1;
}

export function validateResponsesImageFlags(params: {
  api: "chat" | "responses";
  images?: string[];
  messages: ChatMessage[];
}): LocalizedText | undefined {
  const images = params.images ?? [];
  if (images.length === 0) return undefined;

  if (params.api !== "responses") {
    return IMAGE_REQUIRES_RESPONSES;
  }

  const lastUserIndex = findLastUserIndex(params.messages);
  if (lastUserIndex >= 0 && contentHasImagePart(params.messages[lastUserIndex]?.content)) {
    return IMAGE_SOURCE_CONFLICT;
  }

  return undefined;
}

async function resolveImageSource(
  source: string,
  opts: {
    previewOnly: boolean;
    client: Client;
    model: string;
    localize: (text: LocalizedText) => string;
  },
): Promise<{ imageUrl: string; pendingPath?: string }> {
  if (isHttpUrl(source) || isDataUri(source) || source.startsWith("oss://")) {
    return { imageUrl: source };
  }

  if (!existsSync(source)) {
    throw new BailianError(
      opts.localize({
        "en-US": `Image not found: ${source}`,
        "zh-CN": `图片不存在：${source}`,
      }),
      ExitCode.USAGE,
    );
  }

  if (!isLocalFile(source)) {
    throw new BailianError(
      opts.localize({
        "en-US": `Unsupported image input: ${source}. Use an HTTP(S) URL, Data URI, or local file path.`,
        "zh-CN": `不支持的图片输入：${source}。请使用 HTTP(S) URL、Data URI 或本地文件路径。`,
      }),
      ExitCode.USAGE,
    );
  }

  const fileSize = statSync(source).size;
  if (fileSize > LOCAL_DATA_URI_MAX_BYTES) {
    if (opts.previewOnly) {
      return {
        imageUrl: `<local-file:${basename(source)};pending-upload>`,
        pendingPath: source,
      };
    }
    const uploaded = await opts.client.resolveImageInput(source, opts.model);
    return { imageUrl: uploaded };
  }

  return { imageUrl: imageFileToDataUri(source) };
}

function isTextShapedPart(part: unknown): part is { type: string; text: string } {
  const type = partType(part);
  if (type !== "text" && type !== "input_text") return false;
  if (typeof part !== "object" || part === null || !("text" in part)) return false;
  return typeof (part as { text?: unknown }).text === "string";
}

/**
 * Build Responses `input` from chat messages and optional --image values.
 * Large local images are placeholder-marked in previewOnly mode; call
 * `resolvePendingImageUploads` after dry-run returns.
 */
export async function buildResponsesInput(
  params: BuildResponsesInputParams,
): Promise<BuildResponsesInputResult> {
  const images = params.images ?? [];
  const input: ResponsesInputItem[] = params.messages.map((message) => ({ ...message }));
  const pendingLocalUploads: BuildResponsesInputResult["pendingLocalUploads"] = [];

  if (images.length === 0) {
    return { input, pendingLocalUploads };
  }

  const lastUserIndex = findLastUserIndex(input);
  if (lastUserIndex < 0) {
    throw new BailianError(
      params.localize({
        "en-US": "--image requires at least one user message (--message or --messages-file).",
        "zh-CN": "--image 需要至少一条 user 消息（--message 或 --messages-file）。",
      }),
      ExitCode.USAGE,
    );
  }

  const lastUser = input[lastUserIndex]!;
  if (contentHasImagePart(lastUser.content)) {
    throw new BailianError(params.localize(IMAGE_SOURCE_CONFLICT), ExitCode.USAGE);
  }

  const content: unknown[] = [];
  if (typeof lastUser.content === "string") {
    if (lastUser.content) content.push({ type: "input_text", text: lastUser.content });
  } else if (Array.isArray(lastUser.content)) {
    for (const part of lastUser.content) {
      if (isTextShapedPart(part)) {
        const type = partType(part) === "text" ? "input_text" : (partType(part) ?? "input_text");
        // Keep extra fields on the content item (e.g. prompt_cache_breakpoint).
        content.push({ ...part, type, text: part.text });
        continue;
      }
      // Preserve unrecognized non-image parts (audio, files, etc.).
      content.push(part);
    }
  }

  for (const imageSource of images) {
    const resolved = await resolveImageSource(imageSource, {
      previewOnly: params.previewOnly,
      client: params.client,
      model: params.model,
      localize: params.localize,
    });
    content.push({ type: "input_image", image_url: resolved.imageUrl });
    if (resolved.pendingPath) {
      pendingLocalUploads.push({
        messageIndex: lastUserIndex,
        contentIndex: content.length - 1,
        path: resolved.pendingPath,
      });
    }
  }

  input[lastUserIndex] = {
    ...lastUser,
    role: "user",
    content: content as ResponsesInputContent[],
  };
  return { input, pendingLocalUploads };
}

export async function resolvePendingImageUploads(
  input: ResponsesInputItem[],
  pending: BuildResponsesInputResult["pendingLocalUploads"],
  client: Client,
  model: string,
  localize: (text: LocalizedText) => string,
): Promise<void> {
  for (const item of pending) {
    const message = input[item.messageIndex];
    if (!message || typeof message.content === "string" || !Array.isArray(message.content)) {
      throw new BailianError(
        localize({
          "en-US": `Failed to resolve pending image upload for ${item.path}: message content missing.`,
          "zh-CN": `无法解析待上传图片 ${item.path}：消息内容缺失。`,
        }),
        ExitCode.GENERAL,
      );
    }
    const part = message.content[item.contentIndex] as
      | { type?: string; image_url?: string }
      | undefined;
    if (!part || part.type !== "input_image") {
      throw new BailianError(
        localize({
          "en-US": `Failed to resolve pending image upload for ${item.path}: expected input_image placeholder.`,
          "zh-CN": `无法解析待上传图片 ${item.path}：未找到 input_image 占位符。`,
        }),
        ExitCode.GENERAL,
      );
    }
    part.image_url = await client.resolveImageInput(item.path, model);
  }
}

function redactContentPart(part: unknown): unknown {
  if (typeof part !== "object" || part === null) return part;
  const type = partType(part);
  if (type === "input_image" && "image_url" in part) {
    const imageUrl = (part as { image_url?: unknown }).image_url;
    return {
      ...part,
      image_url: typeof imageUrl === "string" ? redactDataUri(imageUrl) : imageUrl,
    };
  }
  if ((type === "input_text" || type === "text") && "text" in part) {
    const text = (part as { text?: unknown }).text;
    return {
      ...part,
      text: typeof text === "string" ? redactDataUri(text) : text,
    };
  }
  if (type === "image_url" && "image_url" in part) {
    const imageUrlValue = (part as { image_url?: unknown }).image_url;
    if (typeof imageUrlValue === "string") {
      return { ...part, image_url: redactDataUri(imageUrlValue) };
    }
    if (typeof imageUrlValue === "object" && imageUrlValue !== null && "url" in imageUrlValue) {
      const url = (imageUrlValue as { url?: unknown }).url;
      return {
        ...part,
        image_url: {
          ...imageUrlValue,
          url: typeof url === "string" ? redactDataUri(url) : url,
        },
      };
    }
  }
  // Preserve unknown parts as-is so dry-run matches the wire body shape.
  return part;
}

/** Redact Data URIs inside Responses input for dry-run output. */
export function redactResponsesInput(input: ResponsesInputItem[]): ResponsesInputItem[] {
  return input.map((item): ResponsesInputItem => {
    // Preserve non-message items (function_call, function_call_output, …).
    if (!("content" in item) || item.content === undefined) {
      return item;
    }
    if (typeof item.content === "string") {
      return { ...item, content: redactDataUri(item.content) };
    }
    if (!Array.isArray(item.content)) {
      return item;
    }

    return {
      ...item,
      content: item.content.map((part) => redactContentPart(part)) as ResponsesInputContent[],
    };
  });
}

export function assertImageSearchHasImage(params: {
  requiresImage: boolean;
  images?: string[];
  messages: ChatMessage[];
  localize: (text: LocalizedText) => string;
}): void {
  if (!params.requiresImage) return;
  if ((params.images?.length ?? 0) > 0) return;
  // image_search needs Responses input_image; chat-style image_url alone is not enough.
  if (messagesContainInputImage(params.messages)) return;
  throw new BailianError(
    params.localize({
      "en-US":
        "--builtin-tool image_search requires --image or a --messages-file that already contains input_image.",
      "zh-CN":
        "--builtin-tool image_search 需要 --image，或在 --messages-file 中提供含 input_image 的消息。",
    }),
    ExitCode.USAGE,
  );
}
