/**
 * Cause classification: only the model's most frequent error code decides,
 * with URL errors routed by their raw message before the 429 / parameter
 * branches. Parallel guesses are deliberately impossible here.
 */
import {
  ARREARAGE_CODES,
  AUDIO_CODES,
  AUDIO_MARKERS,
  CAUSE_BY_KEY,
  FORMAT_CODES,
  MODALITY_URL_FIELDS,
  MULTIMODAL_CANDIDATE_FIELDS,
  NOT_ACTIVATED_MARKERS,
  PARAM_RULES,
  PERMISSION_CODES,
  QUOTA_EXHAUSTED_MARKERS,
  RATE_OVERLOAD_MARKERS,
  SUMMARY_THRESHOLDS,
  TYPE_TO_MODALITY,
  URL_ENDPOINT_MARKERS,
  URL_FILE_MARKERS,
  type CauseKey,
} from "./rules.ts";
import { httpStatusNumber } from "./normalize.ts";
import type { ErrorCodeRow, LogSampleRow, SummaryLevel } from "./types.ts";

export interface Classification {
  key: CauseKey;
  topError: ErrorCodeRow | null;
  httpStatus: number | null;
  errorCode: string;
  /** 429 without a code: which sub-code family dominates. */
  detail?: "quota_family" | "rate_family" | "no_signal";
  quotaFamilyCount?: number;
  rateFamilyCount?: number;
  /** Candidate URL fields for file-URL errors. */
  urlFields?: string[];
}

export interface ClassifyInput {
  /** null = catalog not fetched; rule 1 is skipped instead of guessed. */
  inCatalog: boolean | null;
  errors: ErrorCodeRow[];
  samples: LogSampleRow[];
  /** Catalog `type` (Text / Audio / Multimodal …) when known. */
  modalityType?: string | null;
}

function includesMarker(message: string, markers: readonly string[]): boolean {
  const lowered = message.toLowerCase();
  return markers.some((marker) => lowered.includes(marker.toLowerCase()));
}

/** Most frequent error row; a rare code must not override the whole model. */
export function topError(rows: ErrorCodeRow[]): ErrorCodeRow | null {
  const counted = rows.filter((row) => (row.callCount ?? 0) > 0);
  if (counted.length === 0) return null;
  return counted.reduce((best, row) => ((row.callCount ?? 0) > (best.callCount ?? 0) ? row : best));
}

/**
 * Raw error text for the top code, taken from the sampled failures. Only
 * samples carrying the same error code qualify: one unrelated sample must not
 * flip the whole model's classification.
 */
export function sampleMessageFor(samples: LogSampleRow[], errorCode: string): string {
  const matching = samples.find(
    (sample) => sample.errorMessage && (sample.errorCode ?? "") === errorCode,
  );
  return matching?.errorMessage ?? "";
}

function isQuotaCode(code: string): boolean {
  return (
    (QUOTA_EXHAUSTED_MARKERS as readonly string[]).includes(code) ||
    code.includes("Token") ||
    code === "insufficient_quota"
  );
}

function isRateCode(code: string): boolean {
  return (RATE_OVERLOAD_MARKERS as readonly string[]).includes(code) || code === "limit_requests";
}

/** URL file errors: lock the field by modality, or list candidates honestly. */
export function urlFieldCandidates(
  modalityType: string | null | undefined,
  requestBody: string | undefined,
): string[] {
  if (!modalityType || modalityType === "Multimodal") {
    return [...MULTIMODAL_CANDIDATE_FIELDS];
  }
  const modality = TYPE_TO_MODALITY[modalityType] ?? "text_only";
  const fields = MODALITY_URL_FIELDS[modality] ?? ["base_url"];
  if (requestBody) {
    try {
      const parsed = JSON.parse(requestBody) as Record<string, unknown>;
      const hit = fields.find((field) => parsed && typeof parsed === "object" && field in parsed);
      if (hit) return [hit];
    } catch {
      // Body is not JSON (e.g. WebSocket frames); keep the candidate list.
    }
  }
  return [...fields];
}

export function classifyModel(input: ClassifyInput): Classification {
  const top = topError(input.errors);
  const code = top?.errorCode ?? "";
  const status = top ? (httpStatusNumber(top) ?? null) : null;
  const message = sampleMessageFor(input.samples, code);
  const base = { topError: top, httpStatus: status, errorCode: code };
  const cause = (key: CauseKey, extra: Partial<Classification> = {}): Classification => ({
    key,
    ...base,
    ...extra,
  });

  // 1 catalog membership (only when the catalog was actually fetched)
  if (input.inCatalog === false) return cause("model_not_found");
  // 2 overdue payment / suspension
  if ((ARREARAGE_CODES as readonly string[]).includes(code)) return cause("arrearage");
  // 3 not activated
  if (includesMarker(message, NOT_ACTIVATED_MARKERS)) return cause("not_activated");
  // 4 permission / API key
  if (
    (PERMISSION_CODES as readonly string[]).includes(code) ||
    code.toLowerCase().includes("permission")
  ) {
    return cause("permission");
  }
  // 5 audio content
  if ((AUDIO_CODES as readonly string[]).includes(code) || includesMarker(message, AUDIO_MARKERS)) {
    return cause("audio_content");
  }
  // 6 file format
  if ((FORMAT_CODES as readonly string[]).includes(code)) return cause("format");
  // URL routing precedes 429 / parameter branches: these often ride InvalidParameter/400.
  if (includesMarker(message, URL_ENDPOINT_MARKERS)) {
    return cause("url_endpoint", { urlFields: ["base_url"] });
  }
  if (includesMarker(message, URL_FILE_MARKERS)) {
    const body = input.samples.find((sample) => sample.request)?.request;
    return cause("url_file", { urlFields: urlFieldCandidates(input.modalityType, body) });
  }
  // 7 throttling family / platform errors
  if (status === 429 || code.startsWith("Throttling") || isRateCode(code) || isQuotaCode(code)) {
    if (code) {
      if (isQuotaCode(code) || includesMarker(message, QUOTA_EXHAUSTED_MARKERS)) {
        return cause("quota_exhausted");
      }
      if (isRateCode(code) || includesMarker(message, RATE_OVERLOAD_MARKERS)) {
        return cause("rate_overload");
      }
      return cause("rate_overload");
    }
    // 429 without a platform error code: the sub-code composition decides.
    const quotaFamilyCount = input.errors
      .filter((row) => row.errorCode && isQuotaCode(row.errorCode))
      .reduce((total, row) => total + (row.callCount ?? 0), 0);
    const rateFamilyCount = input.errors
      .filter((row) => row.errorCode && isRateCode(row.errorCode))
      .reduce((total, row) => total + (row.callCount ?? 0), 0);
    if (quotaFamilyCount > 0 && quotaFamilyCount >= rateFamilyCount) {
      return cause("quota_exhausted", {
        detail: "quota_family",
        quotaFamilyCount,
        rateFamilyCount,
      });
    }
    if (rateFamilyCount > 0) {
      return cause("rate_overload", { detail: "rate_family", quotaFamilyCount, rateFamilyCount });
    }
    return cause("throttling_unspecified", {
      detail: "no_signal",
      quotaFamilyCount,
      rateFamilyCount,
    });
  }
  if (status != null && status >= 500) return cause("platform_error");
  // 8 parameter mismatch
  if (code === "InvalidParameter" || code === "BadRequest") return cause("param_mismatch");
  // 9 no platform detail (400 without a code) and the explicit fallback
  return cause("no_detail");
}

export function severityLevel(failedPercent: number, failedCount: number): SummaryLevel {
  if (
    failedPercent >= SUMMARY_THRESHOLDS.alertPercent ||
    failedCount >= SUMMARY_THRESHOLDS.alertAbs
  ) {
    return "alert";
  }
  if (
    failedPercent >= SUMMARY_THRESHOLDS.warnPercent ||
    failedCount >= SUMMARY_THRESHOLDS.warnAbs
  ) {
    return "warning";
  }
  return "info";
}

export function isSporadic(failedPercent: number, failedCount: number): boolean {
  return (
    failedPercent < SUMMARY_THRESHOLDS.sporadicPercent &&
    failedCount < SUMMARY_THRESHOLDS.sporadicAbs
  );
}

/**
 * Parameter-level diagnosis from a sampled failure. Returns the matched rule
 * index so the report can localize issue/fix; null when no rule matches.
 */
export function diagnoseParam(
  errorCode: string | undefined,
  errorMessage: string | undefined,
  requestBody: string | undefined,
): { ruleIndex: number; parameter: string | null; value: unknown } | null {
  const message = (errorMessage ?? "").toLowerCase();
  for (const [ruleIndex, rule] of PARAM_RULES.entries()) {
    if (rule.code && rule.code !== errorCode) continue;
    if (rule.messageContains && !message.includes(rule.messageContains.toLowerCase())) continue;
    let parameter: string | null = null;
    let value: unknown = null;
    if (typeof rule.parameter === "string") {
      parameter = rule.parameter;
      value = readBodyField(requestBody, rule.parameter);
    } else if (rule.parameter && requestBody) {
      // Localized candidate list: resolve against the body when it is JSON.
      const candidates = ["image_url", "video_url", "audio_url", "file_urls", "base_url"];
      for (const field of candidates) {
        const found = readBodyField(requestBody, field);
        if (found !== undefined) {
          parameter = field;
          value = found;
          break;
        }
      }
    }
    return { ruleIndex, parameter, value: value ?? null };
  }
  return null;
}

function readBodyField(requestBody: string | undefined, field: string): unknown {
  if (!requestBody) return undefined;
  try {
    const parsed = JSON.parse(requestBody) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && field in parsed) return parsed[field];
  } catch {
    return undefined;
  }
  return undefined;
}

export { CAUSE_BY_KEY };
