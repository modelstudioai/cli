export type ContextErrorCode =
  | "INVALID_CONFIG"
  | "INVALID_INPUT"
  | "SCOPE_DENIED"
  | "NOT_FOUND"
  | "DAEMON_UNAVAILABLE"
  | "PLUGIN_ERROR"
  | "LLM_ERROR"
  | "BAILIAN_ERROR"
  | "IO_ERROR";

export class ContextError extends Error {
  readonly code: ContextErrorCode;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: ContextErrorCode, message: string, statusCode = 500, details?: unknown) {
    super(message);
    this.name = "ContextError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}
