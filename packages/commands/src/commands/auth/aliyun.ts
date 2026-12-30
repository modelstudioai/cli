import http from "node:http";
import { createInterface, type Key } from "node:readline";
import { PassThrough, type Readable } from "node:stream";
import {
  ALIYUN_AUTHORIZATION_URL,
  ALIYUN_CLI_CLIENT_ID,
  ALIYUN_CLI_SCOPE,
  ALIYUN_OAUTH_BASE_URL,
  BailianError,
  ExitCode,
  INTL_ALIYUN_AUTHORIZATION_URL,
  INTL_ALIYUN_CLI_CLIENT_ID,
  INTL_ALIYUN_OAUTH_BASE_URL,
  PRE_ALIYUN_AUTHORIZATION_URL,
  PRE_ALIYUN_OAUTH_BASE_URL,
  PRE_BAILIAN_CONTROL_HOST,
  PRE_INTL_ALIYUN_AUTHORIZATION_URL,
  PRE_INTL_ALIYUN_OAUTH_BASE_URL,
  PRE_INTL_BAILIAN_CONTROL_HOST,
  PRE_INTL_MODEL_STUDIO_HOST,
  PRE_MODEL_STUDIO_HOST,
  UsageError,
  aliyunAuthorizationUrl,
  consoleCredentialKey,
  createOAuthProofKey,
  defaultConsoleRegion,
  exchangeAliyunCode,
  exchangeAliyunSts,
  generateCLIAccessToken,
  intlPreEndpointsConfirmed,
  normalizeOAuthUrl,
  normalizeOpenApiHost,
  parseAliyunCallback,
  profileSite,
  requirePreConsoleGateway,
  resolveConsoleGatewayOrigin,
  resolveModelStudioHost,
  revokeAliyunTokens,
  unconfirmedIntlPreError,
  validateConsoleLoginCaller,
  validatePreConsoleRegion,
  type AliyunOAuthProfile,
  type AliyunOAuthSession,
  type AuthStore,
  type CommandOutput,
  type ConsoleSite,
  type Identity,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import { registerInterruptHandler } from "bailian-cli-runtime";
import { listenLocalServer, openInBrowser } from "../shared/local-server.ts";
import { renderLoginPage, type LoginHttpResponse, type LoginIdentity } from "./login-page.ts";

export interface AliyunOAuthLoginDeps {
  identity: Identity;
  settings: Settings;
  authStore: Pick<AuthStore, "describe" | "loginAliyun">;
  output: Pick<CommandOutput, "result" | "warning">;
  localize?: (text: LocalizedText) => string;
  writeStderr?: (text: string) => void;
  openBrowser?: (url: string) => void | Promise<void>;
  onAuthUrl?: (url: string) => void | Promise<void>;
  /**
   * Fires once the login flow is ready to accept credentials: local callback
   * port bound (browser flow) or paste prompt ready (--no-browser). Config UI
   * waits for this before reporting started.
   */
  onListening?: () => void | Promise<void>;
  stdin?: Readable & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown };
}

export interface AliyunOAuthLoginOptions {
  clientId?: string;
  scope?: string;
  oauthBaseUrl?: string;
  authorizationUrl?: string;
  modelstudioHost?: string;
  consoleGateway?: string;
  bailiancontrolHost?: string;
  consoleSite?: ConsoleSite;
  consoleRegion?: string;
  noBrowser?: boolean;
  callbackTimeoutMs?: number;
  signal?: AbortSignal;
}

type LoginProfile = Omit<AliyunOAuthProfile, "session_ref">;
const CALLBACK_TIMEOUT_MS = 15 * 60 * 1000;
const OAUTH_CALLBACK_PATH = "/oauth/callback";
const DEFAULT_MODEL_STUDIO_HOST = resolveModelStudioHost("cn-beijing")!;

function localize(deps: AliyunOAuthLoginDeps, text: LocalizedText): string {
  return deps.localize ? deps.localize(text) : typeof text === "string" ? text : text["en-US"];
}

function nonempty(value: string, flag: string): string {
  if (!value.trim()) throw new UsageError(`${flag} must not be empty. / ${flag} 不能为空。`);
  return value.trim();
}

function trustedPreEndpoint(
  explicit: string | undefined,
  stored: string | undefined,
  trusted: string | undefined,
  flag: string,
  normalize: (value: string) => string,
): void {
  // Check stored metadata independently: an explicit override must not hide a mismatched profile.
  if ([explicit, stored].some((value) => value !== undefined && normalize(value) !== trusted)) {
    throw new UsageError(
      `${flag} must match the trusted pre-release endpoint in both flags and saved OAuth metadata. / 参数及已保存的 OAuth 配置中，${flag} 必须与可信预发端点一致。`,
    );
  }
}

function loginPlan(
  settings: Settings,
  options: AliyunOAuthLoginOptions,
  previous?: AliyunOAuthProfile,
) {
  const pre = settings.preControlPlane;
  const site: ConsoleSite =
    options.consoleSite ?? previous?.console_site ?? settings.consoleSite ?? "domestic";
  // Saved metadata only applies to the same site; switching sites starts fresh.
  const saved = previous && profileSite(previous) === site ? previous : undefined;
  const clientId =
    options.clientId ??
    saved?.client_id ??
    (site === "international" ? INTL_ALIYUN_CLI_CLIENT_ID : ALIYUN_CLI_CLIENT_ID);
  const scope = nonempty(options.scope ?? saved?.scope ?? ALIYUN_CLI_SCOPE, "--scope");
  const region = nonempty(
    options.consoleRegion ??
      (pre && settings.consoleRegion) ??
      saved?.console_region ??
      defaultConsoleRegion(site),
    "--console-region",
  );
  const normalizedClientId = nonempty(clientId, "--client-id");
  const domains = {
    console_region: region,
    ...(site === "international" ? { console_site: site } : {}),
    console_enabled: true,
    openapi_enabled: true,
  };
  if (pre) {
    validatePreConsoleRegion({ region, site });
    if (saved) validatePreConsoleRegion({ region: saved.console_region, site });
    const intlPending = site === "international" && !intlPreEndpointsConfirmed();
    // Live login must stop until the server side confirms the intl endpoints;
    // dry-run stays offline and reports them as missing instead.
    if (intlPending && !settings.dryRun) throw unconfirmedIntlPreError();
    const trusted =
      site === "international"
        ? {
            authorizationUrl: PRE_INTL_ALIYUN_AUTHORIZATION_URL,
            oauthBaseUrl: PRE_INTL_ALIYUN_OAUTH_BASE_URL,
            modelstudioHost: PRE_INTL_MODEL_STUDIO_HOST,
            bailiancontrolHost: PRE_INTL_BAILIAN_CONTROL_HOST,
          }
        : {
            authorizationUrl: PRE_ALIYUN_AUTHORIZATION_URL,
            oauthBaseUrl: PRE_ALIYUN_OAUTH_BASE_URL,
            modelstudioHost: PRE_MODEL_STUDIO_HOST,
            bailiancontrolHost: PRE_BAILIAN_CONTROL_HOST,
          };
    const target = { region, site };
    const gateway =
      intlPending || (settings.dryRun && !pre.consoleGateway)
        ? undefined
        : requirePreConsoleGateway(pre, target);
    const normalizeOrigin = (value: string) => normalizeOAuthUrl(value, true);
    trustedPreEndpoint(
      options.authorizationUrl,
      saved?.authorization_url,
      trusted.authorizationUrl,
      "--authorization-url",
      normalizeOAuthUrl,
    );
    trustedPreEndpoint(
      options.oauthBaseUrl,
      saved?.oauth_base_url,
      trusted.oauthBaseUrl,
      "--oauth-base-url",
      normalizeOrigin,
    );
    trustedPreEndpoint(
      options.modelstudioHost,
      saved?.modelstudio_host,
      trusted.modelstudioHost,
      "--modelstudio-host",
      normalizeOpenApiHost,
    );
    trustedPreEndpoint(
      options.bailiancontrolHost,
      saved?.bailiancontrol_host,
      trusted.bailiancontrolHost,
      "--bailiancontrol-host",
      normalizeOpenApiHost,
    );
    // Without the env gateway (dry-run only), there is no trusted value to
    // check against; the preview reports the explicit flag as unverified
    // instead of rejecting every value against undefined.
    if (gateway !== undefined)
      trustedPreEndpoint(
        options.consoleGateway,
        saved?.console_gateway,
        gateway,
        "--console-gateway",
        normalizeOrigin,
      );
    return {
      client_id: normalizedClientId,
      scope,
      oauth_base_url: trusted.oauthBaseUrl,
      authorization_url: trusted.authorizationUrl,
      modelstudio_host: trusted.modelstudioHost,
      console_gateway: gateway,
      bailiancontrol_host: trusted.bailiancontrolHost,
      ...domains,
    };
  }
  const authorizationUrl =
    options.authorizationUrl ??
    saved?.authorization_url ??
    (site === "international" ? INTL_ALIYUN_AUTHORIZATION_URL : ALIYUN_AUTHORIZATION_URL);
  const modelstudioHost =
    options.modelstudioHost ??
    saved?.modelstudio_host ??
    resolveModelStudioHost(region) ??
    DEFAULT_MODEL_STUDIO_HOST;
  const consoleGateway =
    options.consoleGateway ?? saved?.console_gateway ?? resolveConsoleGatewayOrigin(region, site);
  const bailiancontrolHost = options.bailiancontrolHost ?? saved?.bailiancontrol_host;
  return {
    client_id: normalizedClientId,
    scope,
    oauth_base_url: normalizeOAuthUrl(
      options.oauthBaseUrl ??
        saved?.oauth_base_url ??
        (site === "international" ? INTL_ALIYUN_OAUTH_BASE_URL : ALIYUN_OAUTH_BASE_URL),
      true,
    ),
    authorization_url: normalizeOAuthUrl(authorizationUrl),
    modelstudio_host: normalizeOpenApiHost(modelstudioHost),
    console_gateway: normalizeOAuthUrl(consoleGateway, true),
    ...(bailiancontrolHost === undefined
      ? {}
      : { bailiancontrol_host: normalizeOpenApiHost(bailiancontrolHost) }),
    ...domains,
  };
}

function interrupted(deps: AliyunOAuthLoginDeps): BailianError {
  return new BailianError(
    localize(deps, {
      "en-US": "Aliyun OAuth login was cancelled.",
      "zh-CN": "阿里云 OAuth 登录已取消。",
    }),
    ExitCode.INTERRUPTED,
  );
}

function assertActive(signal: AbortSignal, deps: AliyunOAuthLoginDeps): void {
  if (signal.aborted) throw interrupted(deps);
}

function loginPromptWriter(deps: AliyunOAuthLoginDeps): (text: string) => void {
  if (deps.settings.output === "json") {
    return (text) => {
      const message = text.trim();
      if (message) deps.output.warning(message);
    };
  }
  return deps.writeStderr ?? ((text) => process.stderr.write(text));
}

/**
 * The loopback callback response is held open while the CLI swaps the code for
 * credentials, so the browser page can show the account it actually signed in to.
 */
type LoginHandoff = {
  code: string;
  redirectUri: string;
  /** Writes the result page into the still-open callback response, then releases the server. */
  close?: (page?: LoginHttpResponse) => Promise<void>;
};

/** What the page can state before the credential chain resolves the identity. */
function localLoginIdentity(deps: AliyunOAuthLoginDeps, profile: LoginProfile): LoginIdentity {
  return {
    profileName: deps.settings.configName ?? "default",
    region: profile.console_region,
    site: profileSite(profile),
    workspaceId: deps.settings.workspaceId,
  };
}

async function receiveManualCode(
  deps: AliyunOAuthLoginDeps,
  profile: LoginProfile,
  proof: ReturnType<typeof createOAuthProofKey>,
  options: AliyunOAuthLoginOptions,
  signal: AbortSignal,
): Promise<LoginHandoff> {
  const input = deps.stdin ?? process.stdin;
  const closedInput = () =>
    new BailianError(
      localize(deps, {
        "en-US": "Callback input closed before authorization was received.",
        "zh-CN": "尚未收到授权回调，输入已关闭。",
      }),
      ExitCode.GENERAL,
    );
  if (input.destroyed || input.readableEnded) throw closedInput();
  const redirectUri = `http://127.0.0.1:12345${OAUTH_CALLBACK_PATH}`;
  const authUrl = aliyunAuthorizationUrl(profile, redirectUri, proof);
  const writeStderr = loginPromptWriter(deps);
  const hiddenInput = !!input.isTTY && typeof input.setRawMode === "function";
  const prompt = () =>
    writeStderr(
      localize(
        deps,
        hiddenInput
          ? {
              "en-US": "Callback URL (input hidden; Ctrl+C to cancel): ",
              "zh-CN": "回调 URL（输入不回显；按 Ctrl+C 取消）：",
            }
          : {
              "en-US": "Callback URL (Ctrl+C to cancel): ",
              "zh-CN": "回调 URL（按 Ctrl+C 取消）：",
            },
      ),
    );
  // Bound input before readline can buffer it, and keep its TTY decoder off shared stdin.
  const callbackInput = Object.assign(new PassThrough(), {
    setRawMode: (mode: boolean) => input.setRawMode?.(mode),
  });
  const reader = createInterface({
    input: callbackInput,
    terminal: hiddenInput,
    historySize: 0,
    crlfDelay: Infinity,
  });
  let finished = false;
  let resolveCode!: (code: string) => void;
  let rejectCode!: (error: unknown) => void;
  const completion = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  void completion.catch(() => {});
  const settle = (code?: string, error?: BailianError) => {
    if (finished) return;
    finished = true;
    if (error) rejectCode(error);
    else resolveCode(code!);
  };
  const onLine = (answer: string) => {
    if (finished) return;
    const raw = answer.trim();
    if (raw.startsWith(`${redirectUri}?`) && !/[\p{Cc}\s#]/u.test(raw)) {
      try {
        const decodedQuery = decodeURIComponent(raw.slice(redirectUri.length + 1));
        if (!/\p{Cc}/u.test(decodedQuery)) {
          settle(parseAliyunCallback(new URL(raw), proof.state));
          return;
        }
      } catch (error) {
        if (error instanceof BailianError && !(error instanceof UsageError)) {
          settle(undefined, error);
          return;
        }
      }
    }
    writeStderr(
      `\n${localize(deps, {
        "en-US": "Invalid OAuth callback address. Paste the complete callback URL for this login.",
        "zh-CN": "OAuth 回调地址无效，请粘贴本次登录的完整回调 URL。",
      })}\n`,
    );
    prompt();
  };
  let pendingBytes = 0;
  const onData = (chunk: Buffer | string) => {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    let start = 0;
    for (const [offset, byte] of bytes.entries()) {
      if (finished) return;
      if (byte === 10 || byte === 13) {
        pendingBytes = 0;
        callbackInput.write(bytes.subarray(start, offset + 1));
        start = offset + 1;
      } else if (++pendingBytes >= 16 * 1024) {
        settle(
          undefined,
          new UsageError("OAuth callback URL is too long. / OAuth 回调 URL 过长。"),
        );
        return;
      }
    }
    if (!finished && start < bytes.length) callbackInput.write(bytes.subarray(start));
  };
  const onAbort = () => settle(undefined, interrupted(deps));
  const onClose = () => settle(undefined, closedInput());
  const onEnd = () => callbackInput.end();
  reader.on("line", onLine);
  reader.on("SIGINT", onAbort);
  // Readline would restore echo before trying to suspend, even if the shell cannot suspend us.
  reader.on("SIGTSTP", onAbort);
  // TERM=dumb still emits keypress but readline omits SIGTSTP. Listen only
  // on this prompt's private stream, never on shared stdin or piped input.
  const onKeypress = (_text: string, key: Key) => {
    if (!finished && key.ctrl && key.name === "z") onAbort();
  };
  if (hiddenInput && process.platform !== "win32") callbackInput.on("keypress", onKeypress);
  reader.on("close", onClose);
  input.on("error", onClose);
  input.on("end", onEnd);
  input.on("close", onEnd);
  input.on("data", onData);
  signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(
    () =>
      settle(
        undefined,
        new BailianError(
          localize(deps, {
            "en-US": "Aliyun OAuth login timed out waiting for the pasted callback URL.",
            "zh-CN": "阿里云 OAuth 登录等待粘贴回调 URL 超时。",
          }),
          ExitCode.TIMEOUT,
        ),
      ),
    options.callbackTimeoutMs ?? CALLBACK_TIMEOUT_MS,
  );
  try {
    assertActive(signal, deps);
    if (!hiddenInput)
      writeStderr(
        `${localize(deps, {
          "en-US":
            "Warning: your terminal may echo the callback URL. To hide input in an interactive SSH or container session, allocate a TTY (ssh -t or docker exec -it).",
          "zh-CN":
            "警告：终端可能回显回调 URL。如需隐藏交互输入，请为 SSH 或容器会话分配 TTY（ssh -t 或 docker exec -it）。",
        })}\n\n`,
      );
    writeStderr(
      `${localize(deps, {
        "en-US": "Open this login URL in a browser on your computer or phone:",
        "zh-CN": "请在电脑或手机浏览器中打开以下登录地址：",
      })}\n${authUrl}\n\n${localize(deps, {
        "en-US": `After authorizing, the browser redirects to ${redirectUri}. The page may fail to load; this is expected. Copy the entire URL from the address bar, including code and state, and paste it only into this terminal.`,
        "zh-CN": `授权后浏览器会跳转到 ${redirectUri}。页面打不开是正常现象；请复制地址栏中的完整 URL（含 code 和 state），只粘贴到此终端。`,
      })}\n`,
    );
    prompt();
    if (deps.onAuthUrl)
      void Promise.resolve()
        .then(() => deps.onAuthUrl!(authUrl))
        .catch(onClose);
    if (deps.onListening) await deps.onListening();
    // No loopback page exists in paste mode: the redirect never reaches this process.
    const pastedCode = await completion;
    return { code: pastedCode, redirectUri };
  } finally {
    finished = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    input.off("data", onData);
    input.off("end", onEnd);
    input.off("close", onEnd);
    input.off("error", onClose);
    input.pause();
    callbackInput.off("keypress", onKeypress);
    reader.close();
    callbackInput.destroy();
    writeStderr("\n");
  }
}

/** Only this process's callback server and listeners are owned by this function. */
async function receiveCode(
  deps: AliyunOAuthLoginDeps,
  profile: LoginProfile,
  proof: ReturnType<typeof createOAuthProofKey>,
  options: AliyunOAuthLoginOptions,
  signal: AbortSignal,
): Promise<LoginHandoff> {
  assertActive(signal, deps);
  if (options.noBrowser) return receiveManualCode(deps, profile, proof, options, signal);
  let finished = false;
  let processing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolveCode!: (code: string) => void;
  let rejectCode!: (error: unknown) => void;
  const completion = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  // Binding and announcing the URL are asynchronous; rejection must already be observed.
  void completion.catch(() => {});
  /** The callback response kept open until the credential chain can fill the page. */
  let held: http.ServerResponse | undefined;
  const settle = (code?: string, error?: unknown) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (error !== undefined) rejectCode(error);
    else resolveCode(code!);
  };
  const loginPage = (
    status: "processing" | "unavailable" = "unavailable",
    detail?: string,
  ): LoginHttpResponse =>
    renderLoginPage(
      {
        kind: "oauth",
        status,
        identity: localLoginIdentity(deps, profile),
        ...(detail ? { detail } : {}),
      },
      (text) => localize(deps, text),
    );
  const sendPage = (page: LoginHttpResponse, target: http.ServerResponse) => {
    try {
      target.writeHead(page.statusCode, page.headers);
      target.end(page.body);
    } catch {
      // The tab can close mid-write; that says nothing about the login result.
    }
  };
  const sendFailurePage = (
    statusCode: number,
    detail: LocalizedText,
    target: http.ServerResponse,
  ) => sendPage({ ...loginPage("unavailable", localize(deps, detail)), statusCode }, target);
  /** Every response must flush before the server force-closes connections after a large HTML page. */
  const pendingResponses = new Set<Promise<void>>();
  const trackResponse = (response: http.ServerResponse) => {
    if (response.destroyed || response.writableFinished) return;
    let resolveSettled!: () => void;
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    pendingResponses.add(settled);
    const done = () => {
      pendingResponses.delete(settled);
      resolveSettled();
    };
    response.once("finish", done);
    response.once("close", done);
  };
  const waitForResponseFlush = async () => {
    const deadline = Date.now() + 2000;
    while (pendingResponses.size > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      let flushTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all(pendingResponses),
        new Promise<void>((resolve) => {
          flushTimer = setTimeout(resolve, remaining);
          flushTimer.unref?.();
        }),
      ]);
      if (flushTimer) clearTimeout(flushTimer);
    }
  };
  const server = http.createServer((request, response) => {
    trackResponse(response);
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (request.method !== "GET") {
      response.writeHead(405, { Allow: "GET" });
      response.end(
        localize(deps, { "en-US": "Only GET is allowed.\n", "zh-CN": "仅允许 GET 请求。\n" }),
      );
      return;
    }
    let callback: URL;
    try {
      callback = new URL(request.url ?? "/", "http://127.0.0.1");
    } catch {
      response.writeHead(400);
      response.end(localize(deps, { "en-US": "Invalid callback.\n", "zh-CN": "无效的回调。\n" }));
      return;
    }
    if (callback.pathname !== OAUTH_CALLBACK_PATH) {
      response.writeHead(404);
      response.end(localize(deps, { "en-US": "Not found.\n", "zh-CN": "路径不存在。\n" }));
      return;
    }
    if (finished) {
      if (processing) {
        sendPage(loginPage("processing"), response);
      } else {
        sendFailurePage(
          409,
          {
            "en-US": "This login is no longer waiting for a callback. Return to the terminal.",
            "zh-CN": "本次登录已结束等待回调，请返回终端查看结果。",
          },
          response,
        );
      }
      return;
    }
    let code: string;
    try {
      code = parseAliyunCallback(callback, proof.state);
    } catch (error) {
      // Invalid state/code must not consume the pending login; a valid-state denial does.
      const denied =
        callback.searchParams.getAll("state").length === 1 &&
        callback.searchParams.get("state") === proof.state &&
        callback.searchParams.has("error");
      if (denied) {
        sendFailurePage(
          400,
          {
            "en-US": "The browser declined this authorization request. No credentials were saved.",
            "zh-CN": "浏览器中拒绝了本次授权请求，凭证未保存。",
          },
          response,
        );
        settle(undefined, error);
      } else {
        response.writeHead(400);
        response.end(
          localize(deps, {
            "en-US": "OAuth callback rejected.\n",
            "zh-CN": "OAuth 回调被拒绝。\n",
          }),
        );
      }
      return;
    }
    // The response stays open so the page can show the account and Profile the exchange yields.
    // A browser that disconnects here must not lose the code, so the handoff tolerates a dead tab.
    held = response;
    response.once("close", () => {
      if (held === response) held = undefined;
    });
    processing = true;
    settle(code);
  });
  const onError = (error: Error) => settle(undefined, error);
  const onAbort = () => settle(undefined, interrupted(deps));
  server.on("error", onError);
  signal.addEventListener("abort", onAbort, { once: true });
  const shutdown = async () => {
    finished = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    server.off("error", onError);
    await waitForResponseFlush();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  };
  const close = async (page?: LoginHttpResponse) => {
    const response = held;
    held = undefined;
    if (response && !response.writableEnded && !response.destroyed)
      sendPage(page ?? loginPage(), response);
    await shutdown();
  };
  const writeStderr = loginPromptWriter(deps);
  try {
    const port = await listenLocalServer(server, 0);
    assertActive(signal, deps);
    const redirectUri = normalizeOAuthUrl(`http://127.0.0.1:${port}${OAUTH_CALLBACK_PATH}`);
    const authUrl = normalizeOAuthUrl(aliyunAuthorizationUrl(profile, redirectUri, proof));
    timer = setTimeout(
      () =>
        settle(
          undefined,
          new BailianError(
            localize(deps, {
              "en-US": "Aliyun OAuth login timed out waiting for the local callback.",
              "zh-CN": "阿里云 OAuth 登录等待本机回调超时。",
            }),
            ExitCode.TIMEOUT,
          ),
        ),
      options.callbackTimeoutMs ?? CALLBACK_TIMEOUT_MS,
    );
    writeStderr(
      `${localize(deps, {
        "en-US": "Open this login URL in a browser on this machine:",
        "zh-CN": "请在本机浏览器中打开以下登录地址：",
      })}\n${authUrl}\n${localize(deps, {
        "en-US": "Waiting for the local OAuth callback. Press Ctrl+C to cancel.",
        "zh-CN": "正在等待本机 OAuth 回调。按 Ctrl+C 取消。",
      })}\n`,
    );
    if (deps.onAuthUrl)
      void Promise.resolve()
        .then(() => deps.onAuthUrl!(authUrl))
        .catch(onError);
    // Never await browser launch: it can fail, hang, or deliver an immediate callback.
    void Promise.resolve()
      .then(() => (deps.openBrowser ?? openInBrowser)(authUrl))
      .catch(() => {
        if (!finished)
          writeStderr(
            `${localize(deps, {
              "en-US": "Could not open the browser. Open the URL above manually.",
              "zh-CN": "无法自动打开浏览器，请手动打开上方地址。",
            })}\n`,
          );
      });
    // Port is bound; config UI may report started. Still awaiting the callback below.
    if (deps.onListening) await deps.onListening();
    const code = await completion;
    return { code, redirectUri, close };
  } catch (error) {
    // Nothing was received, or the wait ended: release the port instead of holding it open.
    await close();
    throw error;
  }
}

/** Preserve the primary failure and its API context, but never expose known login secrets. */
function safeLoginError(error: unknown, secrets: string[]): unknown {
  const scrub = (value: string | undefined) => {
    if (value === undefined) return undefined;
    for (const secret of secrets) if (secret) value = value.replaceAll(secret, "[REDACTED]");
    return value;
  };
  if (!(error instanceof Error)) return new BailianError(scrub(String(error))!, ExitCode.GENERAL);
  const original = error instanceof BailianError ? error : undefined;
  const cause =
    error.cause instanceof Error
      ? {
          message: scrub(error.cause.message),
          code: scrub((error.cause as NodeJS.ErrnoException).code),
        }
      : typeof error.cause === "string"
        ? scrub(error.cause)
        : undefined;
  if (!original) {
    // Keep runtime's transport/timeout/errno classification without retaining secret-bearing stacks.
    const sanitized =
      error instanceof TypeError
        ? new TypeError(scrub(error.message), { cause })
        : new Error(scrub(error.message), { cause });
    sanitized.name = scrub(error.name)!;
    const code = (error as NodeJS.ErrnoException).code;
    if (typeof code === "string") (sanitized as NodeJS.ErrnoException).code = scrub(code);
    return sanitized;
  }
  return new BailianError(
    scrub(error.message)!,
    original?.exitCode ?? ExitCode.GENERAL,
    scrub(original?.hint),
    {
      ...(original?.api
        ? {
            api: {
              ...original.api,
              apiCode: scrub(original.api.apiCode),
              requestId: scrub(original.api.requestId),
            },
          }
        : {}),
      rawResponse: scrub(original?.rawResponse),
      cause,
    },
  );
}

export async function runAliyunOAuthLogin(
  deps: AliyunOAuthLoginDeps,
  options: AliyunOAuthLoginOptions = {},
): Promise<void> {
  // Static dry-run never describes existing credentials, generates proof, binds, or reads secrets.
  const { dryRun, preControlPlane } = deps.settings;
  const plan = loginPlan(
    deps.settings,
    options,
    dryRun ? undefined : deps.authStore.describe().aliyunOAuth,
  );
  const missing = [
    ...(!plan.authorization_url ? ["--authorization-url"] : []),
    ...(!plan.console_gateway ? ["BAILIAN_PRE_CONSOLE_GATEWAY"] : []),
  ];
  const config = deps.settings.configName ?? "default";
  if (dryRun) {
    const unverifiedGateway = !!options.consoleGateway && !plan.console_gateway;
    const unverifiedNote = unverifiedGateway
      ? localize(deps, {
          "en-US": " Explicit --console-gateway is unverified without BAILIAN_PRE_CONSOLE_GATEWAY.",
          "zh-CN": "缺少 BAILIAN_PRE_CONSOLE_GATEWAY，显式 --console-gateway 未校验。",
        })
      : "";
    const preEndpoints = preControlPlane
      ? `\n${localize(deps, { "en-US": "Pre-release endpoints", "zh-CN": "预发端点" })}: ${[
          plan.authorization_url,
          plan.oauth_base_url,
          plan.modelstudio_host,
          plan.bailiancontrol_host,
          plan.console_gateway,
        ]
          .filter(Boolean)
          .join(", ")}`
      : "";
    deps.output.result(
      {
        action: "auth.login",
        method: "aliyun",
        config,
        no_browser: !!options.noBrowser,
        ...(preControlPlane ? { environment: "pre" } : {}),
        plan,
        missing,
        ...(unverifiedGateway ? { unverified: ["--console-gateway"] } : {}),
      },
      {
        text: localize(deps, {
          "en-US": `Would authorize Aliyun OAuth ${options.noBrowser ? "by pasting the callback URL without listening on a port" : "with a random loopback port"}, exchange STS, validate Console access and save the session. Missing endpoints: ${missing.join(", ") || "none"}.${preEndpoints}${unverifiedNote}`,
          "zh-CN": `将${options.noBrowser ? "通过粘贴回调 URL（不监听端口）" : "通过随机回环端口"}完成阿里云 OAuth 授权、置换 STS、校验控制台并保存会话。缺少端点：${missing.join("、") || "无"}。${preEndpoints}${unverifiedNote}`,
        }),
      },
    );
    return;
  }
  if (
    options.callbackTimeoutMs !== undefined &&
    (!Number.isFinite(options.callbackTimeoutMs) || options.callbackTimeoutMs <= 0)
  ) {
    throw new UsageError("callbackTimeoutMs must be positive. / callbackTimeoutMs 必须为正数。");
  }
  const profile: LoginProfile = {
    ...plan,
    client_id: plan.client_id,
    authorization_url: plan.authorization_url!,
    // Live preflight above requires confirmed endpoints and a configured gateway;
    // only dry-run may omit them.
    oauth_base_url: plan.oauth_base_url!,
    modelstudio_host: plan.modelstudio_host!,
    console_gateway: plan.console_gateway!,
  };
  const cancellation = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, cancellation.signal])
    : cancellation.signal;
  const onSignal = () => cancellation.abort();
  const releaseInterrupt = registerInterruptHandler(onSignal);
  process.once("SIGTERM", onSignal);
  const oauthDeps = { identity: deps.identity, timeout: deps.settings.timeout, signal };
  const secrets: string[] = [];
  let session: AliyunOAuthSession | undefined;
  let saved = false;
  let handoff: LoginHandoff | undefined;
  let pageStatus: "success" | "unavailable" = "unavailable";
  let pageDetail: string | undefined;
  let pageIdentity: LoginIdentity = { profileName: config };
  try {
    assertActive(signal, deps);
    const proof = createOAuthProofKey();
    secrets.push(proof.verifier);
    const received = await receiveCode(deps, profile, proof, options, signal);
    handoff = received;
    pageIdentity = localLoginIdentity(deps, profile);
    const { code, redirectUri } = received;
    secrets.push(code);
    assertActive(signal, deps);
    session = await exchangeAliyunCode(profile, code, proof.verifier, redirectUri, oauthDeps);
    secrets.push(session.accessToken, session.refreshToken);
    assertActive(signal, deps);
    session.sts = await exchangeAliyunSts(profile, session.accessToken, oauthDeps);
    secrets.push(session.sts.accessKeyId, session.sts.accessKeySecret, session.sts.securityToken);
    assertActive(signal, deps);
    const settings: Settings = {
      ...deps.settings,
      consoleRegion: profile.console_region,
      consoleSite: profileSite(profile),
      consoleSwitchAgent: undefined,
    };
    const { cliAccessToken } = await generateCLIAccessToken({
      identity: deps.identity,
      settings,
      baseUrl: normalizeOAuthUrl(`https://${profile.modelstudio_host}`, true),
      modelStudioHost: profile.modelstudio_host,
      accessKeyId: session.sts.accessKeyId,
      accessKeySecret: session.sts.accessKeySecret,
      securityToken: session.sts.securityToken,
      signal,
    });
    secrets.push(cliAccessToken);
    assertActive(signal, deps);
    const target = {
      region: profile.console_region,
      site: profileSite(profile),
      gateway: profile.console_gateway,
    };
    const caller = await validateConsoleLoginCaller(
      { ...target, token: cliAccessToken },
      settings,
      { identity: deps.identity, signal },
    );
    pageIdentity = {
      ...pageIdentity,
      accountUid: caller?.accountId,
      userId: caller?.userId,
      parentUidVerified: caller?.parentUidVerified,
    };
    const accountUid = caller?.accountId;
    assertActive(signal, deps);
    // Console TTL is intentionally absent: GenerateCLIAccessToken has no confirmed TTL field.
    session.consoleTokens = { [consoleCredentialKey(target)]: { token: cliAccessToken } };
    profile.access_token_expires_at = session.accessTokenExpiresAt;
    profile.sts_expires_at = session.sts.expiresAt;
    await deps.authStore.loginAliyun(profile, session, settings.telemetry ? accountUid : undefined);
    saved = true;
    pageStatus = "success";
    deps.output.result(
      { authenticated: true, method: "aliyun", config, console: true, openapi: true },
      {
        text: localize(deps, {
          "en-US": `Authenticated with Aliyun OAuth (config: ${config}; console: true; openapi: true).`,
          "zh-CN": `阿里云 OAuth 登录成功（配置：${config}；console：true；openapi：true）。`,
        }),
      },
    );
  } catch (error) {
    const cancelled = !saved && signal.aborted;
    // Keep detailed diagnostics in the terminal; the browser only shows a safe summary.
    const safeError = cancelled ? interrupted(deps) : safeLoginError(error, secrets);
    pageDetail = localize(
      deps,
      cancelled
        ? {
            "en-US": "Sign-in was cancelled. Check the terminal for details.",
            "zh-CN": "登录已取消，请返回终端查看详情。",
          }
        : {
            "en-US": "Sign-in failed. Check the terminal for details.",
            "zh-CN": "登录失败，请返回终端查看详情。",
          },
    );
    if (!saved && session?.refreshToken) {
      // Revoke only a known RT, with its own deadline. Never replay an uncertain code exchange.
      await revokeAliyunTokens(profile, session.refreshToken, {
        identity: oauthDeps.identity,
        timeout: Math.min(oauthDeps.timeout, 5),
      }).catch(() => {});
    }
    // Cleanup must not replace the primary failure or expose the abort reason.
    throw safeError;
  } finally {
    releaseInterrupt();
    process.off("SIGTERM", onSignal);
    // Release the held callback response last: the browser waits for the real result.
    if (handoff?.close) {
      await handoff.close(
        renderLoginPage(
          {
            kind: "oauth",
            status: pageStatus,
            identity: pageIdentity,
            ...(pageDetail ? { detail: pageDetail } : {}),
          },
          (text) => localize(deps, text),
        ),
      );
    }
  }
}
