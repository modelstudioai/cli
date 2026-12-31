import { randomBytes } from "node:crypto";
import http from "node:http";

import {
  formatCommand,
  BailianError,
  ExitCode,
  effectiveConsoleGatewayConfig,
  requirePreConsoleGateway,
  requirePreConsoleOrigin,
  identifyConsoleLoginCaller,
  validateConsoleAccessToken,
  validateConsoleLoginCaller,
  type ConsoleGatewayTarget,
  type ConsoleLoginCaller,
  type CommandOutput,
  type AuthPersistPatch,
  type AuthStore,
  type Identity,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import { listenLocalServer, openInBrowser } from "../shared/local-server.ts";
import { BAILIAN_CONSOLE_ROOT, INTERNATIONAL_CONSOLE_ROOT } from "bailian-cli-runtime";
import { persistApiKey } from "./login-api-key.ts";
import {
  renderLoginPage,
  type LoginHttpResponse,
  type LoginIdentity,
  type LoginSite,
} from "./login-page.ts";

/** 登录流程的能力面:身份(UA)、有效配置(timeout 等)、auth 域落盘。 */
export interface LoginDeps {
  identity: Identity;
  settings: Settings;
  authStore: AuthStore;
  output: Pick<CommandOutput, "info" | "warning" | "debug">;
  /** 缺省时用户可见新文案回退到 en-US。 */
  localize?: (text: LocalizedText) => string;
}

function localizeLogin(deps: LoginDeps, text: LocalizedText): string {
  if (typeof text === "string") return text;
  return deps.localize ? deps.localize(text) : text["en-US"];
}

const CALLBACK_SAVE_FAILED: LocalizedText = {
  "en-US": "Could not save credentials. Check the terminal for details.",
  "zh-CN": "保存凭证失败，请返回终端查看详情。",
};

const CONSOLE_LOGIN_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_AUTH_CALLBACK_BODY = 65536;
// Regex for double newline (\r\n\r\n or \n\n); built via RegExp to avoid
// literal multi-line splitting in source.
const REGEX_DOUBLE_NEWLINE = new RegExp("\r\n\r\n|\n\n");

const CONSOLE_ORIGINS: Record<string, string> = {
  domestic: BAILIAN_CONSOLE_ROOT,
  international: INTERNATIONAL_CONSOLE_ROOT,
};

export function resolveConsoleOrigin(site?: string): string {
  return (site && CONSOLE_ORIGINS[site]) || CONSOLE_ORIGINS.domestic!;
}

/** The alternate public Console site, offered as a switch target on the result page. */
function otherSite(site?: LoginSite): LoginSite {
  return site === "international" ? "domestic" : "international";
}

function withPersistedLoginIdentity(
  identity: LoginIdentity,
  lastLogin: AuthStore["lastLogin"],
): LoginIdentity {
  if (lastLogin?.kind !== "console") return identity;
  return {
    ...identity,
    profileName: lastLogin.configName,
    site: lastLogin.site,
    workspaceId: lastLogin.workspaceId,
  };
}

type ConsoleLoginTarget = Omit<ConsoleGatewayTarget, "token">;

/** Pre-release Console defaults are independent of the model Base URL. */
export function resolveConsoleLoginTarget(settings: Settings): ConsoleLoginTarget {
  const { consoleRegion, consoleSite, consoleSwitchAgent } =
    effectiveConsoleGatewayConfig(settings);
  return { region: consoleRegion, site: consoleSite, switchAgent: consoleSwitchAgent };
}

function readBodyBounded(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_AUTH_CALLBACK_BODY) {
        reject(new Error("payload too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function requestContentType(req: http.IncomingMessage): string {
  const h = req.headers["content-type"];
  if (Array.isArray(h)) return h[0] ?? "";
  return typeof h === "string" ? h : "";
}

function multipartBoundary(contentType: string): string | null {
  const parts = contentType.split(";");
  for (const p of parts) {
    const s = p.trim();
    if (!s.toLowerCase().startsWith("boundary=")) continue;
    let b = s.slice("boundary=".length).trim();
    if ((b.startsWith('"') && b.endsWith('"')) || (b.startsWith("'") && b.endsWith("'"))) {
      b = b.slice(1, -1);
    }
    return b.length > 0 ? b : null;
  }
  return null;
}

function parseAccessTokenFromMultipart(raw: string, boundaryValue: string): string | null {
  const delim = `--${boundaryValue}`;
  const segments = raw.split(delim);
  for (let i = 1; i < segments.length; i++) {
    const part = segments[i]!;
    if (!/name\s*=\s*["'](?:access_token|accessToken)["']/i.test(part)) continue;
    const sep = part.match(REGEX_DOUBLE_NEWLINE);
    if (!sep || sep.index === undefined) continue;
    let value = part.slice(sep.index + sep[0].length);
    value = value
      .replace(/(?:\r\n)+$/g, "")
      .replace(/\n+$/g, "")
      .trim();
    if (value) return value;
  }
  return null;
}

function tokenFieldFromRecord(o: Record<string, unknown>): string | null {
  for (const k of ["access_token", "accessToken"]) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function apiKeyFieldFromRecord(o: Record<string, unknown>): string | null {
  for (const k of ["api_key", "apiKey"]) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function parseAccessTokenFromJsonText(text: string): string | null {
  let t = text.trim();
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  if (!t) return null;
  let j: unknown;
  try {
    j = JSON.parse(t);
  } catch {
    return null;
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  const direct = tokenFieldFromRecord(o);
  if (direct) return direct;
  const data = o.data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const inner = tokenFieldFromRecord(data as Record<string, unknown>);
    if (inner) return inner;
  }
  return null;
}

function parseAccessTokenFromRawBody(raw: string, contentType: string): string | null {
  const ct = contentType.toLowerCase();
  if (!raw.trim()) return null;

  if (ct.includes("multipart/form-data")) {
    const b = multipartBoundary(contentType);
    if (b) {
      const tok = parseAccessTokenFromMultipart(raw, b);
      if (tok) return tok;
    }
  }

  if (ct.includes("application/json") || ct.includes("text/json")) {
    const t = parseAccessTokenFromJsonText(raw);
    if (t) return t;
  }

  if (ct.includes("application/x-www-form-urlencoded")) {
    try {
      const params = new URLSearchParams(raw.trim());
      const v = params.get("access_token") ?? params.get("accessToken");
      if (v?.trim()) return v.trim();
    } catch {
      /* */
    }
  }

  // Fallbacks when Content-Type is missing or nonstandard (many fetch() callers omit it).
  const jsonTok = parseAccessTokenFromJsonText(raw);
  if (jsonTok) return jsonTok;
  try {
    const params = new URLSearchParams(raw.trim());
    const v = params.get("access_token") ?? params.get("accessToken");
    if (v?.trim()) return v.trim();
  } catch {
    /* */
  }
  const b = multipartBoundary(contentType);
  if (b) {
    const tok = parseAccessTokenFromMultipart(raw, b);
    if (tok) return tok;
  }
  return null;
}

function parseApiKeyFromJsonText(text: string): string | null {
  let t = text.trim();
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  if (!t) return null;
  let j: unknown;
  try {
    j = JSON.parse(t);
  } catch {
    return null;
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  const direct = apiKeyFieldFromRecord(o);
  if (direct) return direct;
  const data = o.data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const inner = apiKeyFieldFromRecord(data as Record<string, unknown>);
    if (inner) return inner;
  }
  return null;
}

function parseApiKeyFromRawBody(raw: string, contentType: string): string | null {
  const ct = contentType.toLowerCase();
  if (!raw.trim()) return null;

  if (ct.includes("application/json") || ct.includes("text/json")) {
    const t = parseApiKeyFromJsonText(raw);
    if (t) return t;
  }

  if (ct.includes("application/x-www-form-urlencoded")) {
    try {
      const params = new URLSearchParams(raw.trim());
      const v = params.get("api_key") ?? params.get("apiKey");
      if (v?.trim()) return v.trim();
    } catch {
      /* */
    }
  }

  const jsonTok = parseApiKeyFromJsonText(raw);
  if (jsonTok) return jsonTok;
  try {
    const params = new URLSearchParams(raw.trim());
    const v = params.get("api_key") ?? params.get("apiKey");
    if (v?.trim()) return v.trim();
  } catch {
    /* */
  }
  return null;
}

type CallbackExtras = Pick<
  CallbackCredentials,
  "baseUrl" | "consoleSite" | "consoleRegion" | "consoleSwitchAgent" | "workspaceId"
>;

function stringField(o: Record<string, unknown>, ...keys: string[]): string | null {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function parseExtrasFromRawBody(raw: string, contentType: string): CallbackExtras {
  const empty: CallbackExtras = {
    baseUrl: null,
    consoleSite: null,
    consoleRegion: null,
    consoleSwitchAgent: null,
    workspaceId: null,
  };
  if (!raw.trim()) return empty;

  let obj: Record<string, unknown> | null = null;

  const ct = contentType.toLowerCase();
  if (ct.includes("application/json") || ct.includes("text/json")) {
    try {
      const parsed = JSON.parse(raw.trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) obj = parsed;
    } catch {
      /* */
    }
  }
  if (!obj && ct.includes("application/x-www-form-urlencoded")) {
    try {
      const params = new URLSearchParams(raw.trim());
      obj = Object.fromEntries(params);
    } catch {
      /* */
    }
  }
  if (!obj) {
    try {
      const parsed = JSON.parse(raw.trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) obj = parsed;
    } catch {
      /* */
    }
  }

  if (!obj) return empty;

  return {
    baseUrl: stringField(obj, "base_url", "baseUrl"),
    consoleSite: stringField(obj, "console_site", "consoleSite"),
    consoleRegion: stringField(obj, "console_region", "consoleRegion"),
    consoleSwitchAgent: stringField(obj, "console_switch_agent", "consoleSwitchAgent"),
    workspaceId: stringField(obj, "workspace_id", "workspaceId"),
  };
}

interface CallbackCredentials {
  accessToken: string | null;
  apiKey: string | null;
  baseUrl: string | null;
  consoleSite: string | null;
  consoleRegion: string | null;
  consoleSwitchAgent: string | null;
  workspaceId: string | null;
}

async function extractCredentialsFromRequest(
  req: http.IncomingMessage,
): Promise<CallbackCredentials> {
  const u = new URL(req.url ?? "/", "http://127.0.0.1");
  const accessTokenFromQuery =
    u.searchParams.get("access_token") ?? u.searchParams.get("accessToken");
  const apiKeyFromQuery = u.searchParams.get("api_key") ?? u.searchParams.get("apiKey");
  const baseUrlFromQuery = u.searchParams.get("base_url") ?? u.searchParams.get("baseUrl");
  const consoleSiteFromQuery =
    u.searchParams.get("console_site") ?? u.searchParams.get("consoleSite");
  const consoleRegionFromQuery =
    u.searchParams.get("console_region") ?? u.searchParams.get("consoleRegion");
  const consoleSwitchAgentFromQuery =
    u.searchParams.get("console_switch_agent") ?? u.searchParams.get("consoleSwitchAgent");
  const workspaceIdFromQuery =
    u.searchParams.get("workspace_id") ?? u.searchParams.get("workspaceId");

  const extras = {
    baseUrl: baseUrlFromQuery?.trim() || null,
    consoleSite: consoleSiteFromQuery?.trim() || null,
    consoleRegion: consoleRegionFromQuery?.trim() || null,
    consoleSwitchAgent: consoleSwitchAgentFromQuery?.trim() || null,
    workspaceId: workspaceIdFromQuery?.trim() || null,
  };

  const m = req.method ?? "GET";
  if (m !== "POST" && m !== "PUT" && m !== "PATCH") {
    return {
      accessToken: accessTokenFromQuery?.trim() || null,
      apiKey: apiKeyFromQuery?.trim() || null,
      ...extras,
    };
  }

  const contentType = requestContentType(req);
  let raw: string;
  try {
    raw = await readBodyBounded(req);
  } catch {
    return {
      accessToken: accessTokenFromQuery?.trim() || null,
      apiKey: apiKeyFromQuery?.trim() || null,
      ...extras,
    };
  }

  const accessToken = accessTokenFromQuery?.trim() || parseAccessTokenFromRawBody(raw, contentType);
  const apiKey = apiKeyFromQuery?.trim() || parseApiKeyFromRawBody(raw, contentType);

  const bodyExtras = parseExtrasFromRawBody(raw, contentType);

  return {
    accessToken,
    apiKey,
    baseUrl: extras.baseUrl || bodyExtras.baseUrl,
    consoleSite: extras.consoleSite || bodyExtras.consoleSite,
    consoleRegion: extras.consoleRegion || bodyExtras.consoleRegion,
    consoleSwitchAgent: extras.consoleSwitchAgent || bodyExtras.consoleSwitchAgent,
    workspaceId: extras.workspaceId || bodyExtras.workspaceId,
  };
}

function listenServerOnFreeLocalPort(server: http.Server): Promise<number> {
  return listenLocalServer(server);
}

/** 人工导入只接受管道中的原始 token，不把凭证放进 argv 或终端回显。 */
export async function runConsoleTokenLogin(
  deps: LoginDeps,
  target: ConsoleLoginTarget,
): Promise<void> {
  const pre = deps.settings.preControlPlane;
  const validationTarget = pre
    ? { ...target, gateway: requirePreConsoleGateway(pre, target) }
    : target;
  const input = process.stdin;
  if (input.isTTY) {
    throw new BailianError(
      localizeLogin(deps, {
        "en-US":
          "Pipe a raw console access token to --token-stdin; interactive input is disabled to avoid echoing secrets.",
        "zh-CN":
          "请通过管道向 --token-stdin 输入原始控制台 access token；为避免凭证回显，不接受交互式输入。",
      }),
      ExitCode.USAGE,
    );
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > MAX_AUTH_CALLBACK_BODY) {
      throw new BailianError(
        localizeLogin(deps, {
          "en-US": "Console token input exceeds 64 KiB.",
          "zh-CN": "控制台 token 输入超过 64 KiB。",
        }),
        ExitCode.USAGE,
      );
    }
    chunks.push(bytes);
  }
  const token = Buffer.concat(chunks).toString("utf8").trim();
  if (!token || /[\s\p{Cc}]/u.test(token) || token.startsWith("{") || token.startsWith("[")) {
    throw new BailianError(
      localizeLogin(deps, {
        "en-US":
          "stdin must contain one raw console access token, without JSON or a Bearer prefix.",
        "zh-CN": "stdin 必须包含一个原始控制台 access token，不接受 JSON 或 Bearer 前缀。",
      }),
      ExitCode.USAGE,
    );
  }
  const accountUid = await validateConsoleAccessToken(
    { ...validationTarget, token },
    deps.settings,
    {
      identity: deps.identity,
      debug: deps.output.debug,
    },
  );
  await deps.authStore.login({
    access_token: token,
    console_site: target.site,
    console_region: target.region,
    console_switch_agent: target.switchAgent,
    accountUid: deps.settings.telemetry ? accountUid : undefined,
    accountScope: target,
  });
}

type ConsoleBrowserOptions = {
  needApiKey?: boolean;
  noBrowser?: boolean;
  /**
   * Fires after the local callback port is bound. Config UI waits for this
   * before reporting login as started.
   */
  onListening?: () => void | Promise<void>;
};

export function runConsoleLogin(
  consoleOrigin: string | undefined,
  deps: LoginDeps,
  opts?: ConsoleBrowserOptions,
): Promise<void> {
  const pre = deps.settings.preControlPlane;
  if (!pre) {
    return waitForConsoleLogin(
      consoleOrigin ?? resolveConsoleOrigin(deps.settings.consoleSite),
      deps,
      opts,
    );
  }
  const target = resolveConsoleLoginTarget(deps.settings);
  const origin = requirePreConsoleOrigin(pre, target);
  const gateway = requirePreConsoleGateway(pre, target);
  return waitForConsoleLogin(origin, deps, opts, { ...target, gateway });
}

async function waitForConsoleLogin(
  consoleOrigin: string,
  deps: LoginDeps,
  opts?: ConsoleBrowserOptions,
  preTarget?: ConsoleLoginTarget,
): Promise<void> {
  const needApiKey = !preTarget && opts?.needApiKey;
  const state = randomBytes(16).toString("hex");
  let callbackError: unknown;
  const initialSite: LoginSite =
    preTarget?.site ??
    (consoleOrigin === CONSOLE_ORIGINS.international ? "international" : "domestic");
  let pageIdentity: LoginIdentity = {
    profileName: deps.settings.configName ?? "default",
    site: initialSite,
  };
  let savedSessionWithoutApiKey = false;
  let savedCredentials = false;
  let savingCredentials = false;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loginPage = (status: "success" | "processing" | "unavailable", detail?: string) =>
    renderLoginPage(
      {
        kind: "console",
        status,
        identity: pageIdentity,
        ...(detail ? { detail } : {}),
        // Pre-release logins stay on their own origin, so no alternate site is offered.
        ...(preTarget ? {} : { switchHref: resolveConsoleOrigin(otherSite(pageIdentity.site)) }),
      },
      (text) => localizeLogin(deps, text),
    );
  const server = http.createServer(async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Vary", "Origin, Access-Control-Request-Private-Network");
      const sendPage = (statusCode: number, page: LoginHttpResponse) => {
        res.writeHead(statusCode, page.headers);
        res.end(page.body);
      };
      const sendFailure = (statusCode: number, detail: LocalizedText) =>
        sendPage(statusCode, loginPage("unavailable", localizeLogin(deps, detail)));
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== consoleOrigin) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(
          localizeLogin(deps, { "en-US": "Origin not allowed\n", "zh-CN": "不允许的来源\n" }),
        );
        return;
      }
      if (origin === consoleOrigin) res.setHeader("Access-Control-Allow-Origin", consoleOrigin);
      if (req.method === "OPTIONS") {
        if (
          origin === consoleOrigin &&
          req.headers["access-control-request-private-network"] === "true"
        ) {
          res.setHeader("Access-Control-Allow-Private-Network", "true");
        }
        res.writeHead(204, {
          "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        });
        res.end();
        return;
      }

      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.searchParams.get("state") !== state) {
        sendFailure(400, {
          "en-US": "Invalid login state: this callback does not belong to the pending CLI login.",
          "zh-CN": "无效的 state：该回调不属于正在等待的 CLI 登录。",
        });
        return;
      }

      const {
        accessToken,
        apiKey,
        baseUrl,
        consoleSite,
        consoleRegion,
        consoleSwitchAgent,
        workspaceId,
      } = await extractCredentialsFromRequest(req);

      if (savingCredentials) {
        sendPage(202, loginPage("processing"));
        return;
      }
      if (finished) {
        sendFailure(409, {
          "en-US": "Login is no longer waiting for credentials.",
          "zh-CN": "登录已不再等待凭证。",
        });
        return;
      }
      if (!accessToken) {
        sendFailure(400, {
          "en-US": "The callback did not carry an access_token.",
          "zh-CN": "回调未携带 access_token。",
        });
        return;
      }

      if (
        preTarget &&
        ((consoleSite && consoleSite !== preTarget.site) ||
          (consoleRegion && consoleRegion !== preTarget.region))
      ) {
        sendFailure(400, {
          "en-US": "Callback does not match the pre-release Console login target.",
          "zh-CN": "回调与预发控制台登录目标不匹配。",
        });
        return;
      }

      savingCredentials = true;
      clearTimeout(timer);
      try {
        if (preTarget) {
          const caller = await validateConsoleLoginCaller(
            { ...preTarget, token: accessToken },
            deps.settings,
            {
              identity: deps.identity,
              debug: deps.output.debug,
            },
          );
          pageIdentity = {
            ...pageIdentity,
            accountUid: caller?.accountId,
            userId: caller?.userId,
            parentUidVerified: caller?.parentUidVerified,
            region: preTarget.region,
            site: preTarget.site,
            workspaceId: workspaceId || undefined,
          };
          // The browser cannot move the credential off the original Console target or set model config.
          await deps.authStore.login({
            access_token: accessToken,
            console_site: preTarget.site,
            console_region: preTarget.region,
            console_switch_agent: preTarget.switchAgent,
            workspace_id: workspaceId || undefined,
            accountUid: deps.settings.telemetry ? caller?.accountId : undefined,
            accountScope: preTarget,
          });
          pageIdentity = withPersistedLoginIdentity(pageIdentity, deps.authStore.lastLogin);
        } else {
          const target = resolveConsoleLoginTarget(deps.settings);
          const accountScope: ConsoleLoginTarget = {
            region: consoleRegion || target.region,
            site:
              consoleSite === "international" || consoleSite === "domestic"
                ? consoleSite
                : target.site,
            switchAgent: consoleSwitchAgent ? Number(consoleSwitchAgent) : target.switchAgent,
          };
          const callbackPatch: AuthPersistPatch = {
            access_token: accessToken,
            console_site: accountScope.site,
            console_region: accountScope.region,
            console_switch_agent: consoleSwitchAgent ? Number(consoleSwitchAgent) : undefined,
            workspace_id: workspaceId || undefined,
            accountScope,
          };
          // Identity lookup is an extra request, so it follows the telemetry switch.
          let caller: ConsoleLoginCaller | undefined;
          if (deps.settings.telemetry) {
            caller = await identifyConsoleLoginCaller(
              { ...accountScope, token: accessToken },
              deps.settings,
              { identity: deps.identity },
            );
            callbackPatch.accountUid = caller?.accountId;
          }
          pageIdentity = {
            ...pageIdentity,
            accountUid: caller?.accountId,
            userId: caller?.userId,
            parentUidVerified: caller?.parentUidVerified,
            region: accountScope.region,
            site: accountScope.site,
            workspaceId: workspaceId || undefined,
          };
          if (apiKey) {
            await persistApiKey(deps, apiKey, {
              persistBaseUrl: baseUrl || undefined,
              persistPatch: callbackPatch,
            });
          } else {
            await deps.authStore.login({
              ...callbackPatch,
              base_url: baseUrl || undefined,
            });
            savedSessionWithoutApiKey = true;
          }
          pageIdentity = withPersistedLoginIdentity(pageIdentity, deps.authStore.lastLogin);
        }
        savedCredentials = true;
      } catch (error: unknown) {
        callbackError = error;
      }
      finished = true;
      server.close();
      if (res.destroyed) {
        server.closeAllConnections();
        return;
      }
      res.once("finish", () => server.closeAllConnections());
      res.once("close", () => server.closeAllConnections());
      const page = loginPage(
        callbackError ? "unavailable" : "success",
        callbackError ? localizeLogin(deps, CALLBACK_SAVE_FAILED) : undefined,
      );
      res.writeHead(page.statusCode, page.headers);
      res.end(page.body);
    } catch {
      res.statusCode = 500;
      res.end();
    }
  });

  let port: number;
  try {
    port = await listenServerOnFreeLocalPort(server);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new BailianError(
      localizeLogin(deps, {
        "en-US": `Could not bind to 127.0.0.1 (no free port or permission denied): ${message}`,
        "zh-CN": `无法监听 127.0.0.1（无可用端口或权限被拒绝）：${message}`,
      }),
      ExitCode.USAGE,
    );
  }
  // Port is bound; config UI may report started. Still awaiting the callback below.
  if (opts?.onListening) await opts.onListening();

  // profile：控制台结果卡展示 CLI 的 config 名；state 仍嵌在 notice 值里透传，勿改动既有拼接顺序。
  const loginUrl =
    `${consoleOrigin}/console-login?notice=127.0.0.1:${port}?state=${encodeURIComponent(state)}` +
    `&profile=${encodeURIComponent(deps.settings.configName ?? "default")}`;

  // 先注册完成事件，再打开浏览器，避免快速回调或打开程序挂起造成漏报。
  const completion = new Promise<void>((resolve, reject) => {
    server.once("close", resolve);
    server.once("error", reject);
    timer = setTimeout(() => {
      finished = true;
      callbackError = new BailianError(
        localizeLogin(deps, {
          "en-US": "Console login timed out: no credentials were received from the browser.",
          "zh-CN": "控制台登录超时：未收到浏览器回传的凭证。",
        }),
        ExitCode.TIMEOUT,
        localizeLogin(deps, {
          "en-US":
            "Check the site's local network permission, retry with --console --no-browser and open the URL in Firefox, or import a token with --console --token-stdin --console-region <region>.",
          "zh-CN":
            "请检查站点的本地网络权限，使用 --console --no-browser 重试并在 Firefox 打开地址，或使用 --console --token-stdin --console-region <region> 导入 token。",
        }),
      );
      server.close();
      server.closeAllConnections();
    }, CONSOLE_LOGIN_TIMEOUT_MS);
  });
  // Native login prompt: the URL must remain visible in quiet text sessions.
  // The command rejects browser login in JSON before starting this server.
  process.stderr.write(
    `${localizeLogin(deps, { "en-US": "Open this login URL in a browser on this machine:", "zh-CN": "请在本机浏览器中打开以下登录地址：" })}\n${loginUrl}\n${localizeLogin(deps, { "en-US": "Waiting up to 15 minutes for credentials. If blocked, check local network permission or open the same URL in Firefox. Press Ctrl+C to cancel.", "zh-CN": "最多等待 15 分钟接收凭证。如被拦截，请检查本地网络权限或在 Firefox 打开同一地址。按 Ctrl+C 取消。" })}\n`,
  );
  if (!opts?.noBrowser) {
    void openInBrowser(loginUrl).then(
      () => {
        if (!finished)
          deps.output.info({
            "en-US": "Opened the login page in your default browser.",
            "zh-CN": "已在默认浏览器打开登录页面。",
          });
      },
      () => {
        if (!finished)
          deps.output.info({
            "en-US": "Could not open the default browser. Open the URL above manually.",
            "zh-CN": "无法打开默认浏览器，请手动打开上方地址。",
          });
      },
    );
  }
  try {
    await completion;
  } finally {
    finished = true;
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
  if (callbackError) throw callbackError;
  if (!savedCredentials) {
    throw new BailianError(
      localizeLogin(deps, {
        "en-US": "Console login ended without saving credentials.",
        "zh-CN": "控制台登录已结束，但未保存凭证。",
      }),
      ExitCode.GENERAL,
    );
  }

  if (needApiKey && savedSessionWithoutApiKey) {
    deps.output.warning({
      message: {
        "en-US": `Saved the Console session. The first model command can create an ordinary API key, or import one with ${formatCommand(deps.identity, "auth login --api-key <key>")}`,
        "zh-CN": `已保存控制台会话。首次调用模型时可创建普通 API Key，也可以手动导入：${formatCommand(deps.identity, "auth login --api-key <key>")}`,
      },
      code: "MODEL_API_KEY_MISSING",
    });
  }
}
