import {
  ExitCode,
  BailianError,
  CredentialError,
  maskToken,
  hostnameOf,
  type ApiKeyLoginKind,
  type Client,
  type LocalizedText,
} from "bailian-cli-core";

/** Select a non-billable catalog endpoint without changing normal model routes. */
function modelCatalogPath(baseUrl: string, kind: ApiKeyLoginKind): string {
  const host = hostnameOf(baseUrl);
  const compatible =
    kind === "token-plan" ||
    (host !== undefined &&
      (/^[a-z0-9_-]+\.[a-z0-9-]+\.(?:pre-)?maas\.aliyuncs\.com$/i.test(host) ||
        host.endsWith(".maas.aliyuncs.com")));
  return compatible ? "/compatible-mode/v1/models" : "/api/v1/models?page_no=1&page_size=1";
}

/** Only explicit signed-request clock errors warrant a clock suggestion. */
export function openApiTimestampHint(error: unknown) {
  if (!(error instanceof BailianError) || error.api?.source !== "openapi") return undefined;
  const code = error.api.apiCode?.toLowerCase();
  if (code !== "invalidtimestamp.expired" && code !== "requesttimetooskewed") return undefined;
  return {
    "en-US":
      "Check that automatic time synchronization is enabled on this machine, then retry the request.",
    "zh-CN": "请检查本机是否已开启自动校时，待时间同步后重试请求。",
  };
}

/** One non-billable read-only request used to answer "does this identity work?". */
export interface CatalogProbe {
  path: string;
  label: string;
  accepts(value: unknown): boolean;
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

/**
 * Codes that prove the credential itself was refused.
 *
 * Deliberately no bare `unauthorized`: that word names an operation deny
 * (`UnauthorizedOperation`, `AccessDenied.Unauthorized`) far more often than a
 * dead credential, and this list is matched before the permission list, so keeping
 * it turned a pure ACL refusal into `auth` — a red row and exit code 1 on
 * `doctor auth`. A genuinely unauthenticated call still says so with HTTP 401, and
 * the word belongs to {@link PERMISSION_API_CODES} instead.
 *
 * The session family (`SessionExpired`, `InvalidSession`, `NotLogined`, `LoginRequired`)
 * is listed next to the key family because a dead session is the same verdict for a
 * read-only probe, and the Console gateway answers with HTTP 200 plus a business code
 * far more often than with a 401.
 */
const AUTH_API_CODES = new Set([
  "invalidapikey",
  "invalid_api_key",
  "nosuchkey",
  "invalidauthentication",
  "signaturedoesnotmatch",
  "authenticationfail",
  "tokenexpired",
  "expiredtoken",
  "sessionexpired",
  "invalidsession",
  "notlogined",
  "loginrequired",
  "invalidacceskey",
  "invalidaccesskey",
  "invalidaccesskeyid",
]);

/**
 * Codes that mean this read was denied without proving the credential is dead.
 *
 * `unauthorized` lives here on purpose: the Console gateway reports an ACL refusal
 * as HTTP 200 plus a business code, so without this alternative the `status === 403`
 * branch never runs and a pure permission denial degrades to a generic server error
 * instead of the actionable "this read was denied, the credential may be fine".
 */
const PERMISSION_API_CODES = new Set([
  "forbidden",
  "accessdenied",
  "nopermission",
  "notauthorized",
  "unauthorized",
  "unauthorizedoperation",
]);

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

/**
 * Match a service code against one of the credential lists structurally.
 *
 * Codes arrive namespaced (`BailianGateway.Login.NotLogined`), so each dot-separated
 * segment is tested as well as the whole code: the segments are the service's own
 * grouping and an exact-name comparison keeps that decision reproducible. Nothing here
 * reads the message text — a substring or keyword scan would turn any error that
 * happened to mention a token into an auth verdict.
 */
function matchesApiCode(codes: ReadonlySet<string>, apiCode: string): boolean {
  if (!apiCode) return false;
  return apiCode.split(".").some((segment) => segment.length > 0 && codes.has(segment));
}

/** Classify one probe failure without inventing a server-side explanation. */
export function classifyProbeError(error: unknown): ProbeFailureKind {
  if (error instanceof BailianError) {
    // The authenticated client refusing to build a request is a local gap, not
    // a platform verdict: "no credential was injected for this command".
    if (error.exitCode === ExitCode.AUTH && error.api === undefined) return "local";
    // A Console gateway `NotLogined` is a session the platform itself refused.
    // `CredentialError` is CLI-authored text for a server response we hold
    // (`error.api`), so naming it a rejected credential is our own fact to state,
    // not a translation of a server message (AGENTS.md §3). Without a response the
    // same reason stays the local judgement above.
    if (error instanceof CredentialError && error.reason === "expired-console-session")
      return "auth";
    if (error.exitCode === ExitCode.TIMEOUT) return "timeout";
    if (error.exitCode === ExitCode.NETWORK) return "transport";
    const status = error.api?.httpStatus;
    const rawApiCode = error.api?.apiCode;
    const apiCode = typeof rawApiCode === "string" ? rawApiCode.trim().toLowerCase() : "";
    // A rejected timestamp (even HTTP 403) is not evidence of a bad credential.
    if (openApiTimestampHint(error)) return "server";
    if (matchesApiCode(AUTH_API_CODES, apiCode)) return "auth";
    if (matchesApiCode(PERMISSION_API_CODES, apiCode)) return "permission";
    if (status === 401) return "auth";
    if (status === 403) return "permission";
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

/**
 * Keep only the host identity of a URL found inside a service message.
 * A path can itself carry a secret (signed task paths, workspace-qualified
 * routes), a query carries tokens, and a fragment carries keys — the console
 * origin alone tells the reader which endpoint was reached. Same rule as the
 * account target view, which reports origin only for the same reason.
 */
function redactUrlSecrets(urlText: string): string {
  const trailing = urlText.match(/[),.;!?}\]]+$/)?.[0] ?? "";
  const candidate = trailing ? urlText.slice(0, -trailing.length) : urlText;
  try {
    const url = new URL(candidate);
    return `${url.protocol}//${url.host}${trailing}`;
  } catch {
    return `[REDACTED URL]${trailing}`;
  }
}

/** Replace known secrets and URL credentials before evidence is stored. */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let result = text;
  for (const secret of secrets) {
    const value = secret?.trim();
    if (!value || value.length < 4) continue;
    result = result.replaceAll(value, maskToken(value));
  }
  return result
    .replace(/\bhttps?:\/\/[^\s<>"'`]+/gi, redactUrlSecrets)
    .replace(/\bBearer\s+[A-Za-z0-9._\-+=/]+/gi, "Bearer [REDACTED]")
    .replace(/\bSignature[=:][^\s,;]+/gi, "Signature=[REDACTED]");
}

/** Append the machine-readable context unless the verbatim message already carries it. */
function errorContextSuffix(message: string, parts: string[]): string {
  const tuple = parts.join("; ");
  if (!tuple) return "";
  // Console gateway failures already carry this exact tuple inside the verbatim
  // message; repeating it would double the line for no extra information.
  if (message.includes(tuple)) return "";
  return ` (${tuple})`;
}

export function errorText(error: unknown, secrets: readonly string[] = []): string {
  let raw: string;
  if (error instanceof BailianError) {
    // Keep the server's own wording, and append the machine-readable context we
    // already have, so the reader can tell 401 from 500 without guessing. The
    // request id must survive too: it is the only handle support has to find this
    // call in the server logs, and without it a triaged report cannot be traced.
    const status = error.api?.httpStatus;
    const apiCode = error.api?.apiCode;
    const requestId = error.api?.requestId;
    const parts = [
      status !== undefined ? `HTTP ${status}` : "",
      apiCode ? `code=${apiCode}` : "",
      requestId ? `request_id=${requestId}` : "",
    ].filter(Boolean);
    raw = `${error.message}${errorContextSuffix(error.message, parts)}`;
  } else {
    // A non-BailianError can still carry the fields we already have (a wrapped
    // fetch failure, an SDK error), and this is the only place a diagnostic keeps
    // them, so read them defensively instead of dropping the context on the floor.
    const detail = error as {
      message?: unknown;
      httpStatus?: unknown;
      status?: unknown;
      code?: unknown;
      requestId?: unknown;
      request_id?: unknown;
    };
    const status =
      typeof detail?.httpStatus === "number"
        ? detail.httpStatus
        : typeof detail?.status === "number"
          ? detail.status
          : undefined;
    const apiCode = typeof detail?.code === "string" ? detail.code : "";
    const requestId =
      typeof detail?.requestId === "string"
        ? detail.requestId
        : typeof detail?.request_id === "string"
          ? detail.request_id
          : "";
    const message = error instanceof Error && error.message ? error.message : String(error);
    const parts = [
      status !== undefined ? `HTTP ${status}` : "",
      apiCode ? `code=${apiCode}` : "",
      requestId ? `request_id=${requestId}` : "",
    ].filter(Boolean);
    raw = `${message}${errorContextSuffix(message, parts)}`;
  }
  return redactSecrets(raw, secrets);
}

/** How much of an un-authored failure a report is allowed to carry. */
const CACHE_FAILURE_LIMIT = 500;

/**
 * Turn a credential-cache read failure into report text. The message comes from an
 * errno or a store we did not write, so it can name an absolute path under a real
 * home directory, echo a `Bearer` header, or run to a full stack. Reports persist to
 * `~/.bailian/doctor/last-report.json`, so redact first, keep one line, and cap it:
 * the reader needs the reason, not the tail of a stack trace.
 */
export function cacheFailureText(message: string, secrets: readonly string[] = []): string {
  const oneLine = redactSecrets(message, secrets)
    .replace(/\s*(?:[\r\n]+\s*)+/g, " ")
    .trim();
  if (!oneLine) return "unreadable cache entry";
  return oneLine.length > CACHE_FAILURE_LIMIT
    ? `${oneLine.slice(0, CACHE_FAILURE_LIMIT - 1)}…`
    : oneLine;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/**
 * A catalog row is only evidence of a working endpoint if it names a model.
 * Either identifier field counts because the two catalog families differ, and
 * a row with neither is malformed rather than "empty but reachable".
 */
function namesModel(row: unknown): boolean {
  if (!isRecord(row)) return false;
  const id = row.id ?? row.model;
  return typeof id === "string" && id.trim().length > 0;
}

/**
 * Rows must be shaped like models, not merely be an array: `data: [null]` or
 * `models: [{}]` is a malformed page, and accepting it would report the catalog
 * as reachable when the reader got nothing.
 */
function acceptsCompatibleModels(value: unknown): boolean {
  const rows = Array.isArray(value) ? value : isRecord(value) ? value.data : undefined;
  return Array.isArray(rows) && rows.every(namesModel);
}

function acceptsNativeModels(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value.output)) return false;
  const rows = value.output.models;
  return Array.isArray(rows) && rows.every(namesModel);
}

/** Select exactly the catalog endpoint used by API-key login validation. */
export function modelCatalogProbes(
  baseUrl = "",
  apiKeyKind: ApiKeyLoginKind = "unknown",
): CatalogProbe[] {
  const path = modelCatalogPath(baseUrl, apiKeyKind);
  const compatible = path === "/compatible-mode/v1/models";
  return [
    {
      path,
      label: compatible ? "compatible models" : "model catalog",
      accepts: compatible ? acceptsCompatibleModels : acceptsNativeModels,
    },
  ];
}

/** Run {@link modelCatalogProbes} and report the first success. Never throws. */
export async function probeModelCatalog(
  client: Client,
  secrets: readonly string[] = [],
  apiKeyKind: ApiKeyLoginKind = "unknown",
): Promise<CatalogProbeResult> {
  const startedAt = Date.now();
  const attempts: ProbeAttempt[] = [];
  for (const probe of modelCatalogProbes(client.baseUrl, apiKeyKind)) {
    try {
      const response = await client.requestJson<unknown>({ path: probe.path });
      if (!probe.accepts(response)) {
        throw new BailianError(
          "Model catalog response was not interpretable. / 模型目录响应无法解释。",
          ExitCode.GENERAL,
        );
      }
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
  accept: (value: unknown) => boolean,
  secrets: readonly string[] = [],
): Promise<SingleProbeOutcome> {
  const startedAt = Date.now();
  try {
    const response = await run();
    if (!accept(response)) {
      throw new BailianError(
        "Probe response was not interpretable. / 探针响应无法解释。",
        ExitCode.GENERAL,
      );
    }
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
