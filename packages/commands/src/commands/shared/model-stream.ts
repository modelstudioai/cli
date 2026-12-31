import { BailianError, ExitCode } from "bailian-cli-core";

const SUCCESS_STREAM_CODES = new Set(["200", "0", "Success", "SUCCESS"]);

export interface ModelStreamEventFailure {
  message: string;
  apiCode?: string;
  requestId?: string;
  rawResponse: string;
}

function streamCode(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number") {
    const text = String(value).trim();
    return text.length > 0 ? text : undefined;
  }
  return undefined;
}

/** Extract nested SSE failures, error events, and non-success codes. */
export function modelStreamEventFailure(
  event: { event?: string; data: string },
  payload?: Record<string, unknown>,
): ModelStreamEventFailure | undefined {
  if (event.event === "error" && !payload) {
    return {
      message: event.data || "Stream reported an error event.",
      rawResponse: event.data,
    };
  }
  if (!payload) return undefined;
  const nested =
    payload.error !== null && typeof payload.error === "object"
      ? (payload.error as Record<string, unknown>)
      : undefined;
  const code = streamCode(nested?.code ?? payload.code);
  const messageValue = nested?.message ?? payload.message;
  const message = typeof messageValue === "string" ? messageValue.trim() : "";
  const requestId = typeof payload.request_id === "string" ? payload.request_id : undefined;
  const failedCode = code !== undefined && !SUCCESS_STREAM_CODES.has(code);
  if (event.event === "error" || nested || failedCode) {
    return {
      message: message || code || event.data || "Stream reported an error event.",
      ...(code ? { apiCode: code } : {}),
      ...(requestId ? { requestId } : {}),
      rawResponse: event.data,
    };
  }
  return undefined;
}

/** Parse model SSE data while preserving service failures for the runtime error renderer. */
export function parseModelStreamEvent(event: {
  event?: string;
  data: string;
}): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(event.data);
  } catch {
    if (event.event === "error") throw new BailianError(event.data, ExitCode.GENERAL);
    return undefined;
  }
  const payload =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  if (!payload) return undefined;
  const failure = modelStreamEventFailure(event, payload);
  if (failure) {
    throw new BailianError(failure.message, ExitCode.GENERAL, undefined, {
      api: {
        ...(failure.apiCode ? { apiCode: failure.apiCode } : {}),
        ...(failure.requestId ? { requestId: failure.requestId } : {}),
      },
      rawResponse: failure.rawResponse,
    });
  }
  return payload;
}
