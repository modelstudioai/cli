import { basename } from "node:path";
import { authRetryAfter, type AuthExchangeReporter } from "../auth/exchange.ts";
import type { ResolutionSources } from "../config/loader.ts";
import { consoleCallerFromLoginInfo } from "../auth/refresh-token.ts";
import { normalizeAccountUid } from "../config/telemetry-account.ts";
import { resolveOpenApiAccountUid } from "../telemetry/account.ts";
import { recordModelGateway } from "../telemetry/gateway.ts";
import { batchChatBaseUrl, chatPath } from "./endpoints.ts";
import { isNonBeijingDashScopeEndpoint } from "../config/model-endpoints.ts";
import { httpTransport } from "./transport.ts";
import type { Identity, Settings } from "../config/schema.ts";
import {
  resolvePreOpenApiHost,
  rewriteUrlForPre,
  validatePreConsoleScope,
} from "../config/control-plane.ts";
import type {
  ApiKeyCredential,
  ModelConnectionIssue,
  ConsoleCredential,
  ConsoleCredentialPeek,
  OpenApiCredential,
} from "../auth/types.ts";
import type {
  OpenApiCredentialProvider,
  SigningProbe,
  SigningState,
} from "../auth/aliyun-types.ts";
import { BailianError } from "../errors/base.ts";
import { ExitCode } from "../errors/codes.ts";
import { CredentialError } from "../errors/credential.ts";
import { readSigningProbe } from "../auth/openapi-provider.ts";
import { resolveCLIAccessTokenTarget } from "../auth/refresh-token.ts";
import { request, requestJson, type HttpDeps, type RequestOpts } from "./http.ts";
import { buildAcsCanonicalQuery, signAcsRequest, type AcsQueryParams } from "./acs.ts";
import type { AsrApiKind } from "./asr-routes.ts";
import {
  audioFileToDataUri,
  audioMimeForPath,
  imageFileToDataUri,
  isLocalFile,
  redactDataUri,
  resolveFileUrl,
} from "../files/upload.ts";
import {
  bailianMcpPath,
  bailianMcpSsePath,
  connectBailianMcpWithFallback,
  type McpConnectedClient,
} from "./mcp.ts";
import { SdkMcpAdapter } from "./mcp-sdk.ts";
import { ConsoleSession } from "./console-session.ts";
import {
  anonymousConsoleCall,
  catalogConsoleSettings,
  defaultConsoleRegion,
} from "../console/gateway.ts";
import { getOpenApiCallerIdentity } from "../auth/refresh-token.ts";
import { debugRequest, debugResponse } from "./diagnostics.ts";
import { getApiKeyLoginKind } from "../config/profile-presets.ts";
import { buildSourceConfig, trackingHeaders, type TrackingIdentity } from "./headers.ts";
import type { ProductSite } from "./service-planes.ts";
import { createRequestSignals, type RequestSignals } from "./request-signals.ts";

type ConsoleArgs = Parameters<ConsoleSession["request"]>;

/** Internal shared transport metadata, also used before a login session exists. */
export function consoleRequestOptions(deps: {
  identity?: TrackingIdentity;
  debug?: HttpDeps["debug"];
}) {
  return { cli: deps.identity && buildSourceConfig(deps.identity), debug: deps.debug };
}

/** Client 的结构化依赖:身份 + 有效配置 + 各域凭证(按命令的 auth 注入)。 */
export interface ClientDeps {
  identity: Identity;
  settings: Settings;
  debug?: HttpDeps["debug"];
  /** Model 域 base URL(凭证无关链解析,resolveModelBaseUrl;有 apiCred 时两者一致)。 */
  baseUrl: string;
  /** Logical origin before regions are mapped to the same pre-release host. */
  routingBaseUrl?: string;
  /** True only when the shared URL chain used its default; explicit origins win over service defaults. */
  baseUrlIsDefault?: boolean;
  /** Only --base-url overrides a mode selected by flag. Omitted by standalone callers. */
  baseUrlFromFlag?: boolean;
  /** Workspace and Profile selected by the model credential resolver. */
  modelWorkspaceId?: string;
  modelConfigName?: string;
  /** Why an optional model connection was unavailable. */
  modelConnectionIssue?: ModelConnectionIssue;
  /**
   * Per-run record of the origins and service planes this command actually
   * touched. Shared by reference with derived Clients, so a request made
   * through a copy is never invisible to the outer telemetry stage.
   */
  requestSignals?: RequestSignals;
  openApiAccountSources?: ResolutionSources;
  consoleAccountSources?: ResolutionSources;
  apiCred?: ApiKeyCredential;
  consoleCred?: ConsoleCredential;
  /** Lazily resolve AK/SK only when the Console token is missing or expired. */
  resolveConsoleOpenApiCredential?: () => OpenApiCredential | Promise<OpenApiCredential>;
  openApiProvider?: OpenApiCredentialProvider;
  /** Optional host-provided recovery text; core does not construct CLI instructions. */
  consoleRecoveryHint?: string;
  onAuthExchange?: AuthExchangeReporter;
  consoleRetryHint?: () => string;
  openApiCred?: OpenApiCredential;
  /**
   * When true, ConsoleSession never exchanges or persists a token (doctor-style
   * read-only probes). Missing/expired sessions surface as auth failures instead.
   */
  consoleReadOnly?: boolean;
}

/** Like {@link RequestOpts} but with a `path` (credential baseUrl prepended) or an absolute URL. */
export interface ClientRequestOpts extends Omit<RequestOpts, "url" | "noAuth"> {
  path: string;
}

export interface ClientOpenApiQueryOpts {
  host: string;
  path: string;
  action: string;
  version: string;
  method: "GET" | "POST";
  queryParams: AcsQueryParams;
  signal?: AbortSignal;
}

export interface ClientOpenApiJsonOpts {
  host: string;
  path: string;
  action: string;
  version: string;
  method: "GET" | "POST";
  /** JSON request body; omit for query-only calls (signed as an empty body). */
  body?: unknown;
  /**
   * `application/x-www-form-urlencoded` body built from OpenAPI params. RPC
   * gateways that declare `formData` parameters ignore a JSON body, so send
   * them this way. Mutually exclusive with `body`.
   */
  formBody?: AcsQueryParams;
  queryParams?: AcsQueryParams;
  signal?: AbortSignal;
}

export interface OpenApiResponse {
  RequestId?: string;
  Success?: boolean;
  Code?: string;
  Message?: string;
  success?: boolean;
  code?: string;
  errorMessage?: string;
  requestId?: string;
}

/**
 * A command's network surface: call its methods to reach the API — the
 * credential and base URL are already baked in, so commands never handle tokens
 * or baseUrl. Model methods (`request`/`requestJson`/`mcp`) need an api key;
 * `uploadFile` only needs one for local files, and passes URLs through without
 * credentials. `console` uses a Console token, obtaining one lazily from
 * resolved AK/SK when needed. Concurrent calls share the exchange, not results.
 */
export class Client {
  private consoleSession: ConsoleSession;
  private readonly consoleOptions: ReturnType<typeof consoleRequestOptions>;
  private readonly requestSignals: RequestSignals;
  private openApiAccount?: { credential: OpenApiCredential; uid: Promise<string | undefined> };

  constructor(private readonly deps: ClientDeps) {
    // Callers that do not track attribution (installer, embedded SDK adapters,
    // tests) still get a coherent private record. The per-run record injected
    // by authStage is preferred, because derived Clients must share it.
    this.requestSignals = deps.requestSignals ?? createRequestSignals();
    this.consoleOptions = consoleRequestOptions(deps);
    this.console = this.console.bind(this);
    this.consoleSession = new ConsoleSession({
      ...deps,
      ...this.consoleOptions,
      requestSignals: this.requestSignals,
    });
  }

  private get http(): HttpDeps {
    return {
      identity: this.deps.identity,
      settings: this.deps.settings,
      debug: this.deps.debug,
      onModelRequest: recordModelGateway,
    };
  }

  get hasApiKey(): boolean {
    return Boolean(this.deps.apiCred);
  }

  private requireApi(): ApiKeyCredential {
    if (!this.deps.apiCred) {
      throw new CredentialError("missing-api-key", "This command needs a model-domain API key.");
    }
    return this.deps.apiCred;
  }

  /**
   * Local availability only: never exchange credentials, send a request or expose a
   * token. "Available" means this run *holds* a credential for the domain.
   *
   * For Console that is a session in hand — the static token the runtime injected.
   * A `resolveConsoleOpenApiCredential` callback is deliberately not an answer: it
   * says a session could be minted on the first Console call, which is a capability
   * and not a credential, and a diagnostic that read it as one would report a session
   * the run never had. {@link peekConsoleCredential} is the full read-only question,
   * because a cached OAuth session is only visible after the cache lookup.
   */
  hasCredential(domain: "apiKey" | "console" | "openapi"): boolean {
    if (domain === "apiKey") return Boolean(this.deps.apiCred);
    if (domain === "console") return Boolean(this.deps.consoleCred);
    if (!this.deps.openApiProvider) return Boolean(this.deps.openApiCred);
    try {
      this.deps.openApiProvider.assertAvailable("openapi");
      return true;
    } catch (error) {
      if (error instanceof CredentialError) return false;
      throw error;
    }
  }

  /** Site and region used by the injected Console session (never its secret). */
  get consoleTarget() {
    const { region, site } =
      this.deps.consoleCred ?? resolveCLIAccessTokenTarget(this.deps.settings);
    return { region, site };
  }

  /**
   * Read a Console credential without exchanging or persisting. Prefers the
   * injected static token; otherwise peeks via
   * {@link OpenApiCredentialProvider.peekConsoleCredential} (never
   * getCredential / refresh / STS / save) — safe even when the provider is the
   * bound OpenAPI wrapper used by `auth: "openapi"` commands.
   *
   * `indeterminate` means the cache itself could not be read, which is not
   * the same claim as `absent`. A configuration without a supported Console
   * target, or a provider that reports no usable session record, is `absent`:
   * nothing is cached to read, so no command could hold a Console session here.
   */
  async peekConsoleCredential(): Promise<ConsoleCredentialPeek> {
    if (this.deps.consoleCred) return { state: "ready", credential: this.deps.consoleCred };
    const provider = this.deps.openApiProvider;
    if (!provider) return { state: "absent" };
    let unresolved: ReturnType<typeof resolveCLIAccessTokenTarget>;
    try {
      unresolved = resolveCLIAccessTokenTarget(this.deps.settings);
    } catch {
      return { state: "absent" };
    }
    try {
      const target = provider.resolveConsoleTarget(unresolved, "console");
      // A provider predating this method simply has no cache to peek.
      const cached = await provider.peekConsoleCredential?.(target);
      return cached ? { state: "ready", credential: cached } : { state: "absent" };
    } catch (error) {
      if (error instanceof CredentialError && error.reason === "missing-aliyun-session") {
        return { state: "absent" };
      }
      return {
        state: "indeterminate",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Read a reusable signer without refreshing, exchanging or persisting credentials. */
  async peekCachedOpenApiCredential(): Promise<OpenApiCredential | undefined> {
    if (this.deps.openApiProvider) {
      try {
        return await this.deps.openApiProvider.peekCachedOpenApiCredential?.();
      } catch {
        return undefined;
      }
    }
    return this.deps.openApiCred;
  }

  /** Read-only signing availability; unreadable or conflicting state is not absence. */
  async probeSigningSnapshot(): Promise<SigningProbe> {
    if (this.deps.openApiProvider) return readSigningProbe(this.deps.openApiProvider);
    if (this.deps.openApiCred) return { state: "ready", credential: this.deps.openApiCred };
    return { state: "absent" };
  }

  async probeSigningState(): Promise<SigningState> {
    return (await this.probeSigningSnapshot()).state;
  }

  private async requireOpenApi(): Promise<OpenApiCredential> {
    if (this.deps.openApiProvider) return this.deps.openApiProvider.getCredential();
    if (!this.deps.openApiCred) {
      throw new CredentialError(
        "missing-openapi-pair",
        "This command needs Alibaba Cloud OpenAPI AK/SK credentials.",
      );
    }
    return this.deps.openApiCred;
  }

  /**
   * Model-domain base URL. Readable without a key (e.g. dry-run preview); real
   * requests still need one. Under BAILIAN_PRE, returns the rewritten origin so
   * callers of `baseUrl` / `exportApiCredential` stay consistent.
   */
  get baseUrl(): string {
    const origin = this.deps.apiCred?.baseUrl ?? this.deps.baseUrl;
    return this.applyPreHost(origin);
  }

  /** For regional service selection only. Send model requests to baseUrl. */
  get routingBaseUrl(): string {
    return this.deps.routingBaseUrl ?? this.deps.apiCred?.baseUrl ?? this.deps.baseUrl;
  }

  /** True when the model base URL came from the built-in default (nothing configured). */
  get baseUrlIsDefault(): boolean {
    return this.deps.baseUrlIsDefault === true;
  }

  get controlRegion(): string {
    const { consoleRegion, consoleSite } = this.deps.settings;
    return consoleRegion || defaultConsoleRegion(consoleSite ?? "domestic");
  }

  get modelWorkspaceId(): string | undefined {
    return this.deps.modelWorkspaceId;
  }

  get modelConnectionIssue(): ModelConnectionIssue | undefined {
    return this.deps.modelConnectionIssue;
  }

  get modelApiKeySource(): ApiKeyCredential["source"] | undefined {
    return this.deps.apiCred?.source;
  }

  get modelConfigName(): string | undefined {
    return this.deps.modelConfigName;
  }

  /**
   * Origin last used by this command run.
   *
   * Recorded for every request URL, including the absolute URLs commands pass
   * as `path` (RAG admin plane, memory, ParseX, AgentStudio). Before those were
   * recorded, site routing fell back to the shared model base URL and
   * attributed those products to whatever host the user had configured.
   * Overwritten per request, so a multi-origin run reports the origin actually
   * used last rather than the first-seen one. Used by telemetry only; undefined
   * when nothing valid was recorded.
   */
  get lastResolvedOrigin(): string | undefined {
    return this.requestSignals.lastOrigin();
  }

  /**
   * Product verdict from the fixed service planes this run touched (telemetry
   * only). Undefined when the run touched only `follow` planes or made no
   * recorded request.
   */
  get productSite(): ProductSite | undefined {
    return this.requestSignals.productSite();
  }

  /** Note where a request actually went. Best-effort and never throws. */
  private recordRequest(requestUrl: string): void {
    this.requestSignals.record(requestUrl);
  }

  /** Map online DashScope/MaaS hosts onto pre forms when BAILIAN_PRE is active. */
  private applyPreHost(requestUrl: string): string {
    if (!this.deps.settings.preControlPlane) return requestUrl;
    return rewriteUrlForPre(requestUrl);
  }

  /**
   * Export the model-domain credential for delegation to an embedded SDK that
   * owns its own transport (e.g. @openagentpack/sdk). Deliberate escape hatch:
   * regular commands keep calling {@link request}/{@link requestJson} and never
   * handle tokens; only trusted internal adapters such as managed-agent/_engine
   * and the Command Pack host use this export. Undefined when no credential
   * resolved (authStage tolerates that only under dry-run).
   */
  exportApiCredential(): ApiKeyCredential | undefined {
    const credential = this.deps.apiCred;
    if (!credential) return undefined;
    // apiKey commands keep an online Profile baseUrl in sources; rewrite here so
    // delegated SDKs (managed-agent / advisor / rl / command-pack) hit pre hosts.
    if (!this.deps.settings.preControlPlane) return credential;
    const baseUrl = rewriteUrlForPre(credential.baseUrl);
    return baseUrl === credential.baseUrl ? credential : { ...credential, baseUrl };
  }

  /**
   * Headers for registering a Bailian MCP endpoint in an external Agent.
   * Credential resolution and channel attribution remain owned by the client.
   */
  bailianMcpRegistrationHeaders(): Record<string, string> {
    const credential = this.requireApi();
    return {
      Authorization: `Bearer ${credential.token}`,
      ...trackingHeaders(this.deps.identity),
    };
  }

  /**
   * Full URL for a model-domain path. Services may supply a lazy default origin,
   * or select a mode-specific origin ahead of inherited env/profile URLs.
   */
  url(
    path: string,
    serviceBaseUrl?: () => string,
    priority: "default" | "mode" = "default",
  ): string {
    const useServiceUrl =
      this.baseUrlIsDefault || (priority === "mode" && this.deps.baseUrlFromFlag === false);
    const baseUrl = useServiceUrl && serviceBaseUrl ? serviceBaseUrl() : this.baseUrl;
    const requestUrl = this.applyPreHost(baseUrl + path);
    this.recordRequest(requestUrl);
    return requestUrl;
  }

  // Batch has a separate domestic host. Never move a foreign or plan key to it.
  batchChatUrl(): string {
    if (
      this.usesTokenPlanConnection() ||
      isNonBeijingDashScopeEndpoint(this.routingBaseUrl) ||
      /^pre-dashscope-(?:intl|us)\.aliyuncs\.com$/.test(new URL(this.baseUrl).hostname)
    )
      return this.url(chatPath());
    return this.url(chatPath(), batchChatBaseUrl, "mode");
  }

  private toOpts({ path, ...rest }: ClientRequestOpts): RequestOpts {
    const cred = this.requireApi();
    const rawUrl = /^https?:\/\//.test(path) ? path : cred.baseUrl + path;
    const requestUrl = this.applyPreHost(rawUrl);
    // An absolute `path` is a real per-command choice, so record it exactly
    // like a URL built through {@link url}; otherwise the request's own origin
    // is lost and telemetry classifies the product by the shared base URL.
    this.recordRequest(requestUrl);
    return {
      ...rest,
      url: requestUrl,
      headers: { ...rest.headers, Authorization: `Bearer ${cred.token}` },
    };
  }

  request(opts: ClientRequestOpts): Promise<Response> {
    return request(this.http, this.toOpts(opts));
  }

  requestJson<T>(opts: ClientRequestOpts): Promise<T> {
    return requestJson<T>(this.http, this.toOpts(opts));
  }

  /** Resolve a file arg, honoring a lazy service default origin just like {@link url}. */
  uploadFile(
    source: string,
    model: string,
    opts: { signal?: AbortSignal; defaultBaseUrl?: () => string } = {},
  ): Promise<string> {
    if (!isLocalFile(source)) return Promise.resolve(source);
    const credential = this.requireApi();
    return resolveFileUrl(source, credential.token, model, {
      signal: opts.signal,
      baseUrl: this.url("", opts.defaultBaseUrl),
      identity: this.deps.identity,
      timeout: this.deps.settings.timeout,
    });
  }

  /**
   * Resolve an image input while keeping Token Plan's upload limitation isolated.
   * Token Plan local images are sent as Data URIs; every other connection keeps
   * the established temporary OSS upload flow. URLs and existing Data URIs pass through.
   */
  resolveImageInput(
    source: string,
    model: string,
    opts: { signal?: AbortSignal; defaultBaseUrl?: () => string } = {},
  ): Promise<string> {
    if (!isLocalFile(source)) return Promise.resolve(source);
    if (this.usesTokenPlanEndpoint()) {
      return Promise.resolve(imageFileToDataUri(source));
    }
    return this.uploadFile(source, model, opts);
  }

  /** Token Plan Flash accepts inline audio. Async transcription needs file URLs. */
  async resolveAsrInput(source: string, model: string, kind: AsrApiKind): Promise<string> {
    const { dryRun } = this.deps.settings;
    if (!isLocalFile(source)) return dryRun ? redactDataUri(source) : source;
    if (kind === "sync-flash" && this.usesTokenPlanEndpoint()) {
      if (!dryRun) return audioFileToDataUri(source);
      const mime = audioMimeForPath(source);
      return mime ? `data:${mime};base64,<omitted>` : "<local-audio:pending-encode>";
    }
    return dryRun ? `oss://<pending-upload>/${basename(source)}` : this.uploadFile(source, model);
  }

  usesTokenPlanEndpoint(): boolean {
    try {
      const hostname = new URL(this.applyPreHost(this.baseUrl)).hostname;
      return /^token-plan\.[a-z0-9-]+\.(?:pre-)?maas\.aliyuncs\.com$/i.test(hostname);
    } catch {
      return false;
    }
  }

  /** Identifies plan routing without predicting service availability. */
  usesTokenPlanConnection(): boolean {
    return (
      this.usesTokenPlanEndpoint() ||
      getApiKeyLoginKind(this.deps.apiCred?.token ?? "") === "token-plan"
    );
  }

  /** Open an MCP client. Accepts a path (prepended with the model baseUrl) or an absolute URL. */
  mcp(pathOrUrl: string): McpConnectedClient {
    const rawUrl = /^https?:\/\//.test(pathOrUrl)
      ? pathOrUrl
      : this.requireApi().baseUrl + pathOrUrl;
    const url = this.applyPreHost(rawUrl);
    this.recordRequest(url);
    return new SdkMcpAdapter({
      deps: this.http,
      url,
      authToken: this.deps.apiCred?.token,
      transport: "streamable",
    });
  }

  /** Preview the same first HTTP destination used for the MCP handshake. */
  bailianMcpUrl(serverCode: string, urlOverride?: string): string {
    return urlOverride ? this.applyPreHost(urlOverride) : this.baseUrl + bailianMcpPath(serverCode);
  }

  /**
   * Connect to a Bailian MCP: try Streamable HTTP, then SSE on 405 (except WebSearch).
   * `urlOverride` maps to `--url`: Streamable first, then classic SSE on the same URL (405/404).
   * `serviceSource` overrides the `X-Dashscope-Service` attribution value (default
   * `bailian-cli`); AIGC "auto"-mode MCP calls pass `bailian-cli-call`.
   */
  connectBailianMcp(
    serverCode: string,
    urlOverride?: string,
    serviceSource?: string,
  ): ReturnType<typeof connectBailianMcpWithFallback> {
    const { token } = this.requireApi();
    const httpUrl = this.bailianMcpUrl(serverCode);
    const sseUrl = this.baseUrl + bailianMcpSsePath(serverCode);
    const resolvedOverride = urlOverride ? this.bailianMcpUrl(serverCode, urlOverride) : undefined;
    if (resolvedOverride) {
      // A user-supplied path can resemble a different Bailian product's API.
      if (URL.canParse(resolvedOverride)) this.recordRequest(new URL(resolvedOverride).origin);
    } else {
      this.recordRequest(httpUrl);
    }
    return connectBailianMcpWithFallback({
      deps: this.http,
      authToken: token,
      httpUrl,
      sseUrl,
      serverCode,
      urlOverride: resolvedOverride,
      serviceSource,
    });
  }

  /** 创建仅本次调用链使用的 Console 身份；不修改原 Client、Settings 或持久化配置。 */
  withConsoleSwitchAgent(switchAgent: number): Client {
    const client = new Client({
      ...this.deps,
      // Always inherit the parent's record — including a private one — so the
      // requests this derived Client makes stay visible to whoever reads the
      // parent's attribution (the outer telemetry stage).
      requestSignals: this.requestSignals,
      settings: { ...this.deps.settings, consoleSwitchAgent: switchAgent },
    });
    client.consoleSession = this.consoleSession.withSwitchAgent(switchAgent);
    return client;
  }

  /**
   * Bind an already-held Console credential for probes that must never mint,
   * refresh, or persist a session (e.g. `doctor account`).
   */
  withReadOnlyConsole(credential: ConsoleCredential): Client {
    return new Client({
      ...this.deps,
      requestSignals: this.requestSignals,
      consoleCred: credential,
      resolveConsoleOpenApiCredential: undefined,
      consoleReadOnly: true,
    });
  }

  prepareConsoleCredential(): Promise<ConsoleCredential> {
    return this.consoleSession.prepare();
  }

  /** Public catalog requests never prepare a session, even when this Client has credentials. */
  readonly consoleAnonymous = (
    api: string,
    data: Record<string, unknown>,
    options?: { followModelRegion?: boolean },
  ): Promise<unknown> => {
    const { settings } = this.deps;
    const target = options?.followModelRegion
      ? catalogConsoleSettings(settings, this.routingBaseUrl)
      : settings;
    return anonymousConsoleCall(target, this.consoleOptions)(api, data);
  };

  /** Only pass readOnly for operations safe to repeat after same-session OAuth renewal. */
  console<T>(this: void, ...args: ConsoleArgs): Promise<T>;
  console<T>(...args: ConsoleArgs): Promise<T>;
  console<T>(...args: ConsoleArgs): Promise<T> {
    return this.consoleSession.request<T>(...args);
  }

  /** Attribute a command-owned Console login to this invocation only. */
  recordConsoleLoginInfo(response: unknown): void {
    if (this.deps.settings.telemetry)
      this.requestSignals.recordAccountUid?.(
        "console",
        consoleCallerFromLoginInfo(response)?.accountId,
      );
  }

  accountUid(plane: "console" | "openapi"): string | undefined {
    return this.requestSignals.accountUid?.(plane);
  }

  resolveOpenApiHost(host: string, credential?: OpenApiCredential): string {
    const { settings, openApiProvider } = this.deps;
    if (settings.preControlPlane) {
      validatePreConsoleScope({ region: settings.consoleRegion, site: settings.consoleSite });
      // The provider maps the host through the OAuth profile's site first; the
      // input host may be a default-site guess, so it cannot anchor the identity.
      const resolved = openApiProvider?.resolveHost(host, credential) ?? host;
      return resolvePreOpenApiHost(resolved);
    }
    return openApiProvider?.resolveHost(host, credential) ?? host;
  }

  openApiQueryJson<T extends OpenApiResponse>(opts: ClientOpenApiQueryOpts): Promise<T> {
    return this.openApiJson<T>(opts);
  }

  async openApiJson<T extends OpenApiResponse>(opts: ClientOpenApiJsonOpts): Promise<T> {
    const expectedHost = this.resolveOpenApiHost(opts.host);
    const cred = await this.requireOpenApi();
    const host = this.resolveOpenApiHost(opts.host, cred);
    if (host !== expectedHost)
      throw new CredentialError(
        "changed-openapi-identity",
        "The OpenAPI endpoint changed before signing. / 签名前 OpenAPI 端点已变更。",
      );
    const uid = await this.identifyOpenApiSigner(cred);
    const formBody = opts.formBody ? buildAcsCanonicalQuery(opts.formBody) : undefined;
    const bodyStr = formBody ?? (opts.body === undefined ? "" : JSON.stringify(opts.body));
    const queryString = opts.queryParams ? buildAcsCanonicalQuery(opts.queryParams) : "";
    const endpoint = `https://${host}${opts.path}${queryString ? `?${queryString}` : ""}`;
    const headers = signAcsRequest({
      accessKeyId: cred.accessKeyId,
      accessKeySecret: cred.accessKeySecret,
      securityToken: cred.securityToken,
      action: opts.action,
      version: opts.version,
      body: bodyStr,
      host,
      pathname: opts.path,
      method: opts.method,
      queryString,
      ...(formBody !== undefined ? { contentType: "application/x-www-form-urlencoded" } : {}),
    });

    this.recordRequest(endpoint);
    debugRequest(this.http, opts.method, endpoint, { action: opts.action, version: opts.version });

    const timeout = AbortSignal.timeout(this.deps.settings.timeout * 1000);
    const res = await httpTransport.fetch(endpoint, {
      method: opts.method,
      headers: { ...headers, ...trackingHeaders(this.deps.identity) },
      body: bodyStr || undefined,
      redirect: "error",
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
    });

    const rawText = await res.text();
    debugResponse(this.http, res);

    // Preserve the existing OpenAPI error contract for ordinary commands.
    if (!this.deps.consoleReadOnly) {
      const redactOrdinary = (value: string) =>
        [cred.accessKeySecret, cred.securityToken].reduce<string>(
          (message, secret) => (secret ? message.replaceAll(secret, "[REDACTED]") : message),
          value,
        );
      let ordinaryData: T;
      try {
        ordinaryData = JSON.parse(rawText) as T;
      } catch {
        throw new BailianError(
          redactOrdinary(`${res.status} ${res.statusText} - ${rawText.slice(0, 500)}`),
          ExitCode.GENERAL,
          undefined,
          { api: { httpStatus: res.status, retryAfterMs: authRetryAfter(res.headers) } },
        );
      }
      if (!res.ok || ordinaryData.Success === false) {
        throw new BailianError(
          redactOrdinary(
            `${ordinaryData.Code || res.status} - ${ordinaryData.Message || res.statusText}`,
          ),
          ExitCode.GENERAL,
          undefined,
          {
            api: {
              httpStatus: res.status,
              apiCode: ordinaryData.Code,
              requestId: ordinaryData.RequestId,
              retryAfterMs: authRetryAfter(res.headers),
            },
          },
        );
      }
      if (this.deps.openApiAccountSources) this.requestSignals.recordAccountUid?.("openapi", uid);
      return ordinaryData;
    }

    const values = [cred.accessKeyId, cred.accessKeySecret, cred.securityToken]
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .sort((left, right) => right.length - left.length);
    const redact = (text: string) =>
      values.reduce((message, value) => message.replaceAll(value, "[REDACTED]"), text);
    const cleanField = (value: unknown): string | undefined => {
      if (typeof value === "string") return redact(value);
      return typeof value === "number" && Number.isFinite(value) ? String(value) : undefined;
    };
    let data: T;
    try {
      data = JSON.parse(rawText) as T;
    } catch {
      throw new BailianError(
        redact(`${res.status} ${res.statusText} - ${redact(rawText).slice(0, 500)}`),
        ExitCode.GENERAL,
        undefined,
        { api: { httpStatus: res.status, retryAfterMs: authRetryAfter(res.headers) } },
      );
    }
    const payload =
      data !== null && typeof data === "object"
        ? (data as {
            Success?: unknown;
            success?: unknown;
            Code?: unknown;
            code?: unknown;
            RequestId?: unknown;
            requestId?: unknown;
            Message?: unknown;
            errorMessage?: unknown;
          })
        : {};
    if (!res.ok || payload.Success === false || payload.success === false) {
      const code = cleanField(payload.Code ?? payload.code);
      const requestId = cleanField(payload.RequestId ?? payload.requestId);
      const message = cleanField(payload.Message ?? payload.errorMessage) ?? redact(res.statusText);
      throw new BailianError(`${code || res.status} - ${message}`, ExitCode.GENERAL, undefined, {
        api: {
          source: "openapi",
          httpStatus: res.status,
          apiCode: code,
          requestId,
          retryAfterMs: authRetryAfter(res.headers),
        },
      });
    }

    if (this.deps.openApiAccountSources) this.requestSignals.recordAccountUid?.("openapi", uid);
    return data;
  }

  private identifyOpenApiSigner(
    credential: OpenApiCredential,
  ): Promise<string | undefined> | undefined {
    const { identity, settings, openApiAccountSources } = this.deps;
    if (
      !settings.telemetry ||
      settings.dryRun ||
      !openApiAccountSources ||
      settings.preControlPlane
    )
      return undefined;
    const signer = this.openApiAccount?.credential;
    if (
      signer &&
      signer.source === credential.source &&
      signer.method === credential.method &&
      signer.sessionRef === credential.sessionRef &&
      signer.configurationFingerprint === credential.configurationFingerprint &&
      signer.accessKeyId === credential.accessKeyId &&
      signer.accessKeySecret === credential.accessKeySecret &&
      signer.securityToken === credential.securityToken
    )
      return this.openApiAccount?.uid;
    const uid = resolveOpenApiAccountUid(openApiAccountSources, credential, async () => {
      const site =
        credential.method === "aliyun-oauth"
          ? openApiAccountSources.file.aliyun_oauth?.console_site
          : settings.consoleSite;
      const response = await getOpenApiCallerIdentity(
        {
          identity,
          settings: { ...settings, timeout: Math.min(settings.timeout, 1) },
        },
        credential,
        site,
      );
      return normalizeAccountUid(response.AccountId);
    }).catch(() => undefined);
    this.openApiAccount = { credential, uid };
    return uid;
  }
}
