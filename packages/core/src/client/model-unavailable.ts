import type { BailianError } from "../errors/base.ts";

const MODEL_UNAVAILABLE_API_CODES = new Set(["modelnotfound", "model_not_found", "invalidmodel"]);

/** Prefer apiCode; fall back to model-unavailable phrasing in the message. */
export function looksLikeModelUnavailable(error: BailianError): boolean {
  const apiCode = error.api?.apiCode?.trim().toLowerCase() ?? "";
  if (apiCode && MODEL_UNAVAILABLE_API_CODES.has(apiCode)) return true;
  // Message fallback for servers that omit / rename codes. Avoid permission-only matches.
  return /invalid[_ ]?model|model[\s\S]{0,80}not[\s\S]{0,20}(exist|found|available)|模型[\s\S]{0,40}(不存在|不可用|未找到)|(不存在|不可用|未找到)[\s\S]{0,40}模型/i.test(
    error.message,
  );
}
