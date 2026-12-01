import { BailianError } from "../errors/base.ts";
import { isNonBeijingDashScopeEndpoint } from "../config/model-endpoints.ts";
import type { LocalizedText } from "../types/command.ts";
import {
  DEFAULT_MULTIMODAL_EMBEDDING_MODEL,
  INTL_MULTIMODAL_EMBEDDING_MODEL,
} from "./embedding-routes.ts";
import { looksLikeModelUnavailable } from "./model-unavailable.ts";

/** @deprecated Prefer looksLikeModelUnavailable. */
export const looksLikeEmbeddingModelUnavailable = looksLikeModelUnavailable;

export function shouldAttachQwen3VlIntlHint(options: {
  model: string;
  endpoint: string;
  error: BailianError;
}): boolean {
  if (options.error.hint) return false;
  if (options.model !== DEFAULT_MULTIMODAL_EMBEDDING_MODEL) return false;
  if (!isNonBeijingDashScopeEndpoint(options.endpoint)) return false;
  return looksLikeModelUnavailable(options.error);
}

export function qwen3VlIntlHint(localize: (text: LocalizedText) => string): string {
  return localize({
    "en-US": `${DEFAULT_MULTIMODAL_EMBEDDING_MODEL} is currently Beijing-only. On international endpoints, retry with --model ${INTL_MULTIMODAL_EMBEDDING_MODEL}.`,
    "zh-CN": `${DEFAULT_MULTIMODAL_EMBEDDING_MODEL} 目前仅北京地域可用。国际站请改用 --model ${INTL_MULTIMODAL_EMBEDDING_MODEL} 重试。`,
  });
}

/** Keep server message; append intl fallback hint when applicable. */
export function rethrowWithQwen3VlRegionHint(
  error: unknown,
  options: {
    model: string;
    endpoint: string;
    localize: (text: LocalizedText) => string;
  },
): never {
  if (!(error instanceof BailianError)) throw error;
  if (
    !shouldAttachQwen3VlIntlHint({
      model: options.model,
      endpoint: options.endpoint,
      error,
    })
  ) {
    throw error;
  }
  throw new BailianError(error.message, error.exitCode, qwen3VlIntlHint(options.localize), {
    cause: error,
    api: error.api,
    rawResponse: error.rawResponse,
  });
}
