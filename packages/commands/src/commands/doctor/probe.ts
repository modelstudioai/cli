import {
  ExitCode,
  modelsLimitsPath,
  BailianError,
  maskToken,
  openApiTimestampHint,
  type Client,
  type LocalizedText,
} from "bailian-cli-core";

/** One non-billable read-only request used to answer "does this identity work?". */
export interface CatalogProbe {
  path: string;
  label: string;
}

/**
 * What a failed probe actually means. The CLI may only explain the classes it
 * owns (transport, timeouts, missing local credentials); a server response is
 * reported as a server response and never re-labelled. See AGENTS.md: server
 * errors pass through verbatim.
 *
 * `permission` means the identity was accepted enough to authorize the call but
 * this specific read was refused — that is not proof the credential is invalid.
 */
export type ProbeFailureKind =
  | "auth"
  | "permission"
  | "timeout"
  | "transport"
  | "server"
  | "local"
  | "unknown";

export interface ProbeAttempt {
  label: string;
  kind: ProbeFailureKind;
  /** Verbatim message from the error; never rewritten here. */
  message: string;
}

export interface CatalogProbeResult {
  ok: boolean;
  /** Label of the probe that succeeded; absent when none did. */
  probe?: string;
  elapsedMs: number;
  attempts: ProbeAttempt[];
  /**
   * Overall reading of the failures, resolved by precedence: an explicit
   * rejection outranks everything, then the "we could not ask" classes, then a
   * server error, then whatever is left.
   */
  kind?: ProbeFailureKind;
}

const TRANSPORT_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENOTCONN",
  "EADDRINUSE",
  "ERR_INVALID_URL",
]);

const TIMEOUT_CODES = new Set([
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "AbortError",
  "TimeoutError",
]);

/** Codes that prove the credential itself was refused. */
const AUTH_API_CODE =
  /(invalidapikey|invalid_api_key|nosuchkey|unauthorized|invalidauthentication|signaturedoesnotmatch|authenticationfail|tokenexpired|expiredtoken|invalidacceskey|invalidaccesskey)/i;

/** Codes that mean this read was denied without proving the credential is dead. */
const PERMISSION_API_CODE = /(forbidden|accessdenied|nopermission|notauthorized)/i;

function causeCode(error: unknown): string | undefined {
  const chain: unknown[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth++) {
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  for (const entry of chain) {
    const code = (entry as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
    const name = (entry as { name?: unknown }).name;
    if (typeof name === "string" && TIMEOUT_CODES.has(name)) return name;
  }
  return undefined;
}

function isTimeoutError(error: unknown): boolean {
  const chain: unknown[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth++) {
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return chain.some((entry) => {
    if (!(entry instanceof Error)) return false;
    return entry.name === "TimeoutError" || entry.name === "AbortError";
  });
}

/** Classify one probe failure without inventing a server-side explanation. */
export function classifyProbeError(error: unknown): ProbeFailureKind {
  if (error instanceof BailianError) {
    // The authenticated client refusing to build a request is a local gap, not
    // a platform verdict: "no credential was injected for this command".
    if (error.exitCode === ExitCode.AUTH && error.api === undefined) return "local";
    if (error.exitCode === ExitCode.TIMEOUT) return "timeout";
    if (error.exitCode === ExitCode.NETWORK) return "transport";
    const status = error.api?.httpStatus;
    const apiCode = error.api?.apiCode ?? "";
    // A rejected timestamp (even HTTP 403) is not evidence of a bad credential.
    if (openApiTimestampHint(error)) return "server";
    if (status === 401) return "auth";
    if (AUTH_API_CODE.test(apiCode)) return "auth";
    if (status === 403 || PERMISSION_API_CODE.test(apiCode)) return "permission";
    // Any other HTTP/business answer is the server's own error: we report that
    // it answered, not what it meant.
    if (typeof status === "number") return "server";
    return "unknown";
  }
  const code = causeCode(error);
  if (code && TIMEOUT_CODES.has(code)) return "timeout";
  if (isTimeoutError(error)) return "timeout";
  if (code && TRANSPORT_CODES.has(code)) return "transport";
  if (
    error instanceof TypeError &&
    /fetch failed|invalid url|failed to fetch/i.test(error.message)
  ) {
    return "transport";
  }
  return "unknown";
}

/** auth > permission > timeout > transport > server > local > unknown. */
const KIND_PRECEDENCE: ProbeFailureKind[] = [
  "auth",
  "permission",
  "timeout",
  "transport",
  "server",
  "local",
  "unknown",
];

export function overallProbeKind(attempts: ProbeAttempt[]): ProbeFailureKind {
  for (const candidate of KIND_PRECEDENCE) {
    if (attempts.some((attempt) => attempt.kind === candidate)) return candidate;
  }
  return "unknown";
}

/** Replace known secrets and Bearer/signature blobs before evidence is stored. */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let result = text;
  for (const secret of secrets) {
    const value = secret?.trim();
    if (!value || value.length < 4) continue;
    result = result.replaceAll(value, maskToken(value));
  }
  return result
    .replace(/\bBearer\s+[A-Za-z0-9._\-+=/]+/gi, "Bearer [REDACTED]")
    .replace(/\bSignature[=:][^\s,;]+/gi, "Signature=[REDACTED]");
}

export function errorText(error: unknown, secrets: readonly string[] = []): string {
  let raw: string;
  if (error instanceof BailianError) {
    // Keep the server's own wording, and append the machine-readable context we
    // already have, so the reader can tell 401 from 500 without guessing.
    const status = error.api?.httpStatus;
    const apiCode = error.api?.apiCode;
    const suffix =
      status === undefined
        ? apiCode
          ? ` (${apiCode})`
          : ""
        : ` (HTTP ${status}${apiCode ? ` ${apiCode}` : ""})`;
    raw = `${error.message}${suffix}`;
  } else {
    raw = error instanceof Error && error.message ? error.message : String(error);
  }
  return redactSecrets(raw, secrets);
}

/**
 * Two probes, tried in order, because the key kind decides which data plane
 * answers: token-plan / maas hosts serve the OpenAI-compatible model list, the
 * ordinary DashScope host answers the model-limits list. Either success is
 * enough to call the connection alive.
 */
export function modelCatalogProbes(): CatalogProbe[] {
  return [
    // Labels stay path-free for user-facing failure evidence; paths live in request only.
    { path: "/compatible-mode/v1/models", label: "compatible models" },
    { path: `${modelsLimitsPath()}?page_no=1&page_size=1`, label: "model limits" },
  ];
}

/** Run {@link modelCatalogProbes} and report the first success. Never throws. */
export async function probeModelCatalog(
  client: Client,
  secrets: readonly string[] = [],
): Promise<CatalogProbeResult> {
  const startedAt = Date.now();
  const attempts: ProbeAttempt[] = [];
  for (const probe of modelCatalogProbes()) {
    try {
      await client.requestJson<unknown>({ path: probe.path });
      return { ok: true, probe: probe.label, elapsedMs: Date.now() - startedAt, attempts };
    } catch (error) {
      attempts.push({
        label: probe.label,
        kind: classifyProbeError(error),
        message: errorText(error, secrets),
      });
    }
  }
  return {
    ok: false,
    elapsedMs: Date.now() - startedAt,
    attempts,
    kind: overallProbeKind(attempts),
  };
}

/**
 * Whether a probe failure says something about the credential itself.
 *
 * Only an explicit credential rejection (or a local gap that blocked the ask)
 * may point the user at re-authentication. Permission denials on one read-only
 * path are not proof the key or session is dead.
 */
export function implicatesCredential(kind: ProbeFailureKind): boolean {
  return kind === "auth" || kind === "local";
}

export interface SingleProbeOutcome {
  ok: boolean;
  elapsedMs: number;
  kind: ProbeFailureKind;
  message?: string;
  recovery?: LocalizedText;
}

/** One request, classified the same way as the catalog probes. Never throws. */
export async function probeOnce(
  label: string,
  run: () => Promise<unknown>,
  secrets: readonly string[] = [],
): Promise<SingleProbeOutcome> {
  const startedAt = Date.now();
  try {
    await run();
    return { ok: true, elapsedMs: Date.now() - startedAt, kind: "unknown" };
  } catch (error) {
    return {
      ok: false,
      elapsedMs: Date.now() - startedAt,
      kind: classifyProbeError(error),
      message: `${label}: ${errorText(error, secrets)}`,
      recovery: openApiTimestampHint(error),
    };
  }
}
