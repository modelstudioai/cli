import { BailianError } from "../errors/base.ts";
import type { LocalizedText } from "../types/command.ts";
import { looksLikeModelUnavailable } from "./model-unavailable.ts";
import { MULTIMODAL_RERANK_MODEL, TEXT_RERANK_FALLBACK_MODEL } from "./rerank-routes.ts";

export function shouldAttachQwen3VlRerankUnavailableHint(options: {
  model: string;
  error: BailianError;
}): boolean {
  if (options.error.hint) return false;
  if (options.model !== MULTIMODAL_RERANK_MODEL) return false;
  return looksLikeModelUnavailable(options.error);
}

export function qwen3VlRerankUnavailableHint(localize: (text: LocalizedText) => string): string {
  return localize({
    "en-US": `This endpoint currently does not provide ${MULTIMODAL_RERANK_MODEL} (model missing or not activated). For text rerank, retry with --model ${TEXT_RERANK_FALLBACK_MODEL}.`,
    "zh-CN": `该端点当前未提供 ${MULTIMODAL_RERANK_MODEL}（模型不存在或未开通）；文本重排可改用 --model ${TEXT_RERANK_FALLBACK_MODEL}。`,
  });
}

/** Keep server message; append endpoint-scoped text-rerank hint when applicable. */
export function rethrowWithQwen3VlRerankUnavailableHint(
  error: unknown,
  options: {
    model: string;
    localize: (text: LocalizedText) => string;
  },
): never {
  if (!(error instanceof BailianError)) throw error;
  if (
    !shouldAttachQwen3VlRerankUnavailableHint({
      model: options.model,
      error,
    })
  ) {
    throw error;
  }
  throw new BailianError(
    error.message,
    error.exitCode,
    qwen3VlRerankUnavailableHint(options.localize),
    {
      cause: error,
      api: error.api,
      rawResponse: error.rawResponse,
    },
  );
}
