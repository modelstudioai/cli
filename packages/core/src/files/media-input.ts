import { existsSync, statSync } from "node:fs";
import { BailianError } from "../errors/base.ts";
import { ExitCode } from "../errors/codes.ts";
import type { LocalizedText } from "../types/command.ts";
import { imageFileToDataUri, redactDataUri } from "./upload.ts";

/** Dry-run placeholder for a local image that has not been encoded yet. */
export const LOCAL_IMAGE_PENDING_ENCODE = "<local-image:pending-encode>";

export type LocalizeText = (text: LocalizedText) => string;

export function throwUsage(localize: LocalizeText, text: LocalizedText): never {
  throw new BailianError(localize(text), ExitCode.USAGE);
}

/** Check every reference before an edit starts any temporary uploads. */
export function assertImageInputs(images: string[], model: string, localize: LocalizeText): void {
  for (const image of images) {
    if (isLocalMediaPath(image)) {
      assertLocalImageReadable(image, model === "qwen-image-3.5" ? 10 * 1024 * 1024 : 0, localize);
    }
  }
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

export function isDataUri(value: string): boolean {
  return /^data:/i.test(value);
}

/** True when the value should be treated as a local filesystem path. */
export function isLocalMediaPath(value: string): boolean {
  if (isHttpUrl(value) || isDataUri(value) || value.startsWith("oss://")) return false;
  return true;
}

/** Validate a local image exists, is a file, and is within the byte limit. */
export function assertLocalImageReadable(
  image: string,
  maxImageBytes: number,
  localize: LocalizeText,
): void {
  if (!existsSync(image)) {
    throwUsage(localize, {
      "en-US": `Image file not found: ${image}`,
      "zh-CN": `找不到图片文件：${image}`,
    });
  }
  const stats = statSync(image);
  if (!stats.isFile()) {
    throwUsage(localize, {
      "en-US": `Not a file: ${image}`,
      "zh-CN": `不是文件：${image}`,
    });
  }
  if (maxImageBytes > 0 && stats.size > maxImageBytes) {
    throwUsage(localize, {
      "en-US": `Local image exceeds the ${Math.round(maxImageBytes / (1024 * 1024))} MB limit (${image}). Prefer a public HTTP(S) URL for large images.`,
      "zh-CN": `本地图片超过 ${Math.round(maxImageBytes / (1024 * 1024))} MB 上限（${image}）。大图请优先使用公网 HTTP(S) URL。`,
    });
  }
}

/**
 * Resolve an image input for embedding/rerank style APIs.
 * Local paths are size-checked even in dry-run; encoding is skipped then.
 */
export function resolveImageMediaInput(
  image: string,
  options: {
    maxImageBytes: number;
    dryRun: boolean;
    localize: LocalizeText;
    ossUnsupported: LocalizedText;
  },
): string {
  if (isDataUri(image)) return options.dryRun ? redactDataUri(image) : image;
  if (isHttpUrl(image)) return image;
  if (image.startsWith("oss://")) {
    throwUsage(options.localize, options.ossUnsupported);
  }
  assertLocalImageReadable(image, options.maxImageBytes, options.localize);
  if (options.dryRun) return LOCAL_IMAGE_PENDING_ENCODE;
  return imageFileToDataUri(image);
}

/** Require a public HTTP(S) URL; local paths and other schemes are rejected. */
export function assertPublicHttpUrl(
  value: string,
  localize: LocalizeText,
  error: LocalizedText,
): string {
  if (isHttpUrl(value)) return value;
  throwUsage(localize, error);
}
