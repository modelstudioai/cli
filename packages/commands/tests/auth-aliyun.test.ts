import http from "node:http";
import { PassThrough } from "node:stream";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import {
  ALIYUN_AUTHORIZATION_URL,
  ALIYUN_CLI_CLIENT_ID,
  ALIYUN_CLI_SCOPE,
  ALIYUN_OAUTH_BASE_URL,
  INTL_ALIYUN_AUTHORIZATION_URL,
  INTL_ALIYUN_CLI_CLIENT_ID,
  INTL_ALIYUN_OAUTH_BASE_URL,
  PRE_ALIYUN_OAUTH_BASE_URL,
  PRE_INTL_ALIYUN_AUTHORIZATION_URL,
  PRE_INTL_ALIYUN_CLI_CLIENT_ID,
  PRE_INTL_ALIYUN_OAUTH_BASE_URL,
  PRE_INTL_MODEL_STUDIO_HOST,
  PRE_INTL_BAILIAN_CONTROL_HOST,
  PRE_MODEL_STUDIO_HOST,
  PRE_BAILIAN_CONTROL_HOST,
  BailianError,
  ExitCode,
  buildSettings,
  consoleCredentialKey,
  httpTransport,
  type AliyunOAuthProfile,
  type AliyunOAuthSession,
  type Identity,
  type LocalizedText,
  type PreControlPlane,
} from "bailian-cli-core";
import { createOutputReporter } from "bailian-cli-runtime";
import { buildIsolatedCliEnv, enterIsolatedHome, type IsolatedHomeHandle } from "e2e/isolation";
import { afterEach, beforeEach, expect, test, vi, type MockInstance } from "vite-plus/test";
import authLogin from "../src/commands/auth/login.ts";
import {
  runAliyunOAuthLogin,
  type AliyunOAuthLoginDeps,
  type AliyunOAuthLoginOptions,
} from "../src/commands/auth/aliyun.ts";

// Direct module tests: no CLI or browser child process, actual loopback GET, mocked remote transport.
const ENDPOINTS = {
  authorizationUrl: "https://authorize.oauth-test.example/authorize?channel=cli",
  oauthBaseUrl: "https://tokens.oauth-test.example",
  modelstudioHost: "pop.oauth-test.example",
  consoleGateway: "https://console.oauth-test.example",
  bailiancontrolHost: "control.oauth-test.example",
};
const DEFAULT_ENDPOINTS = {
  modelstudioHost: "modelstudio.cn-beijing.aliyuncs.com",
  consoleGateway: "https://bailian-cs.console.aliyun.com",
};
const INTL_DEFAULT_ENDPOINTS = {
  modelstudioHost: "modelstudio.ap-southeast-1.aliyuncs.com",
  consoleGateway: "https://bailian-singapore-cs.alibabacloud.com",
};
const PRE_CONSOLE_GATEWAY = "https://pre-bailian-cs.console.aliyun.com";
const PRE_INTL_CONSOLE_GATEWAY = "https://pre-bailian-singapore-cs.alibabacloud.com";
const SECRETS = {
  code: "test-authorization-code-secret",
  accessToken: "test-oauth-access-token-secret",
  refreshToken: "test-oauth-refresh-token-secret",
  accessKeyId: "test-sts-access-key-id-secret",
  accessKeySecret: "test-sts-access-key-secret-secret",
  securityToken: "test-sts-security-token-secret",
  cliAccessToken: "test-cli-access-token-secret",
};
const STAGES = ["token", "sts", "generate", "gateway"] as const;
type Stage = (typeof STAGES)[number];
const STAGE_PATHS: Record<Stage, string> = {
  token: "/v1/token",
  sts: "/v1/exchange",
  generate: "/modelstudio/cli/generateAccessToken",
  gateway: "/cli/api.json",
};
interface RecordedRequest {
  url: URL;
  init: RequestInit;
}
let isolation: IsolatedHomeHandle;
let requests: RecordedRequest[];
let failStage: Stage | undefined;
let pauseStage:
  | { stage: Stage; hold: (signal: RequestInit["signal"]) => Promise<Response> }
  | undefined;
let revokeFails: boolean;
let stsExpiresAt: number;
let accessTokenIssuedAt: number;
let returnAccount: boolean;
let activeProbes: { controller: AbortController; outcome: Promise<unknown> }[];
let fetchMock: MockInstance<typeof httpTransport.fetch>;
let unexpectedStdout: MockInstance<typeof process.stdout.write>;
let unexpectedStderr: MockInstance<typeof process.stderr.write>;

function deferred<Value>() {
  let resolveValue!: (value: Value) => void;
  const promise = new Promise<Value>((resolve) => {
    resolveValue = resolve;
  });
  return { promise, resolve: resolveValue };
}

function stringBody(body: RequestInit["body"]): string {
  if (typeof body !== "string") throw new Error("Expected a string request body");
  return body;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  isolation = enterIsolatedHome();
  requests = [];
  activeProbes = [];
  failStage = undefined;
  pauseStage = undefined;
  revokeFails = false;
  stsExpiresAt = Date.now() + 3600_000;
  accessTokenIssuedAt = 0;
  returnAccount = false;
  // Injected writers own module output; accidental global writes are a regression.
  unexpectedStdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  unexpectedStderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  fetchMock = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    requests.push({ url, init });
    const isOAuth =
      [
        ENDPOINTS.oauthBaseUrl,
        ALIYUN_OAUTH_BASE_URL,
        INTL_ALIYUN_OAUTH_BASE_URL,
        PRE_ALIYUN_OAUTH_BASE_URL,
        PRE_INTL_ALIYUN_OAUTH_BASE_URL,
      ].includes(url.origin) && !url.search;
    if (isOAuth && url.pathname === "/v1/revoke") {
      return new Response(null, { status: revokeFails ? 503 : 200 });
    }
    let stage: Stage;
    if (isOAuth && url.pathname === "/v1/token") stage = "token";
    else if (isOAuth && url.pathname === "/v1/exchange") stage = "sts";
    else if (
      [
        ENDPOINTS.modelstudioHost,
        DEFAULT_ENDPOINTS.modelstudioHost,
        INTL_DEFAULT_ENDPOINTS.modelstudioHost,
        PRE_MODEL_STUDIO_HOST,
        PRE_INTL_MODEL_STUDIO_HOST,
      ].some((hostname) => url.href === `https://${hostname}/modelstudio/cli/generateAccessToken`)
    )
      stage = "generate";
    else if (
      [
        ENDPOINTS.consoleGateway,
        DEFAULT_ENDPOINTS.consoleGateway,
        INTL_DEFAULT_ENDPOINTS.consoleGateway,
        PRE_CONSOLE_GATEWAY,
        PRE_INTL_CONSOLE_GATEWAY,
      ].includes(url.origin) &&
      url.pathname === "/cli/api.json"
    )
      stage = "gateway";
    else throw new Error(`Unexpected mocked endpoint: ${url.origin}${url.pathname}`);
    if (pauseStage?.stage === stage) return pauseStage.hold(init.signal);
    if (stage === failStage) {
      if (stage === "gateway")
        return jsonResponse({
          data: {
            success: false,
            errorCode: "ValidationDenied",
            errorMsg: `Denied ${SECRETS.cliAccessToken}`,
            requestId: "mock-request-id",
          },
        });
      const tokenForm = stage === "token" ? new URLSearchParams(stringBody(init.body)) : undefined;
      const echoedSecrets = tokenForm
        ? `${tokenForm.get("code")} ${tokenForm.get("code_verifier")}`
        : stage === "sts"
          ? SECRETS.accessToken
          : `${SECRETS.accessKeyId} ${SECRETS.accessKeySecret} ${SECRETS.securityToken}`;
      return jsonResponse(
        { Success: false, Code: "MockDenied", Message: `Denied ${echoedSecrets}` },
        403,
      );
    }
    switch (stage) {
      case "token":
        accessTokenIssuedAt = Date.now();
        return jsonResponse({
          access_token: SECRETS.accessToken,
          refresh_token: SECRETS.refreshToken,
          expires_in: 1800,
          token_type: "Bearer",
          scope: ALIYUN_CLI_SCOPE,
        });
      case "sts":
        return jsonResponse({
          AccessKeyId: SECRETS.accessKeyId,
          AccessKeySecret: SECRETS.accessKeySecret,
          SecurityToken: SECRETS.securityToken,
          Expiration: new Date(stsExpiresAt).toISOString(),
        });
      case "generate":
        return jsonResponse({ cliAccessToken: SECRETS.cliAccessToken });
      case "gateway":
        if (returnAccount)
          return jsonResponse({
            data: {
              success: true,
              DataV2: {
                data: {
                  success: true,
                  data: {
                    loginStatus: "ALIYUN_LOGINED",
                    aliyun: { uid: "193456789012345678", parentUid: "123456789012345678" },
                  },
                },
              },
            },
          });
        return jsonResponse({ data: { success: true } });
    }
  });
});

afterEach(async () => {
  for (const probe of activeProbes) probe.controller.abort();
  await Promise.all(activeProbes.map((probe) => probe.outcome));
  try {
    expect(unexpectedStdout).not.toHaveBeenCalled();
    expect(unexpectedStderr).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    isolation.restore();
  }
});

function localizer(language: "en-US" | "zh-CN") {
  return (text: LocalizedText) => (typeof text === "string" ? text : text[language]);
}

function launch(
  options: AliyunOAuthLoginOptions = {},
  settingsOptions: {
    dryRun?: boolean;
    output?: "text" | "json";
    language?: "en-US" | "zh-CN";
    previous?: AliyunOAuthProfile;
    quiet?: boolean;
    verbose?: boolean;
    omitEndpoints?: boolean;
    preControlPlane?: PreControlPlane;
    stdin?: AliyunOAuthLoginDeps["stdin"];
  } = {},
) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const settings = {
    ...buildSettings({
      flags: {
        output: settingsOptions.output ?? "json",
        dryRun: !!settingsOptions.dryRun,
        quiet: !!settingsOptions.quiet,
        verbose: !!settingsOptions.verbose,
      },
      file: {},
      env: {},
      preControlPlane: settingsOptions.preControlPlane,
    }),
    configName: "oauth-test",
  };
  const localize = localizer(settingsOptions.language ?? "en-US");
  const reporter = createOutputReporter({
    settings,
    localize,
    stdout: { write: (text) => stdout.push(text) },
    stderr: { write: (text) => stderr.push(text) },
  });
  const describe = vi.fn(() =>
    settingsOptions.previous ? { aliyunOAuth: settingsOptions.previous } : {},
  );
  const save = vi
    .fn<
      (
        profile: Omit<AliyunOAuthProfile, "session_ref">,
        session: AliyunOAuthSession,
        accountUid?: string,
      ) => Promise<void>
    >()
    .mockResolvedValue(undefined);
  const controller = new AbortController();
  const url = deferred<string>();
  const browser = vi.fn<(authUrl: string) => void | Promise<void>>().mockResolvedValue(undefined);
  const deps: AliyunOAuthLoginDeps = {
    identity: {
      binName: "bl",
      version: "test",
      clientName: "oauth-test",
      npmPackage: "bailian-cli",
    } as Identity,
    settings,
    localize,
    output: reporter.output,
    writeStderr: (text) => {
      stderr.push(text);
    },
    authStore: { describe, loginAliyun: save },
    onAuthUrl: url.resolve,
    openBrowser: browser,
    stdin: settingsOptions.stdin,
  };
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  const resolvedOptions = {
    ...(settingsOptions.omitEndpoints ? {} : ENDPOINTS),
    callbackTimeoutMs: 1000,
    ...options,
    signal,
  };
  const signalCounts = {
    SIGINT: process.listenerCount("SIGINT"),
    SIGTERM: process.listenerCount("SIGTERM"),
  };
  const outcome = runAliyunOAuthLogin(deps, resolvedOptions).then(
    () => undefined,
    (error: unknown) => error,
  );
  const probe = {
    deps,
    options: resolvedOptions,
    controller,
    browser,
    save,
    describe,
    reporter,
    stdout,
    stderr,
    authUrl: url.promise,
    outcome,
    signalCounts,
  };
  activeProbes.push(probe);
  return probe;
}

function callbackUrl(
  authUrl: string,
  params: Record<string, string> = { code: SECRETS.code },
): URL {
  const authorization = new URL(authUrl);
  const redirectUri = authorization.searchParams.get("redirect_uri");
  if (!redirectUri) throw new Error("Missing redirect_uri");
  const callback = new URL(redirectUri);
  callback.searchParams.set("state", authorization.searchParams.get("state")!);
  for (const [name, value] of Object.entries(params)) callback.searchParams.set(name, value);
  return callback;
}

function localRequest(
  url: URL,
  method = "GET",
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  if (url.hostname !== "127.0.0.1" || url.protocol !== "http:")
    throw new Error("Only actual loopback callbacks are allowed");
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port: Number(url.port),
        path: url.pathname + url.search,
        method,
        agent: false,
        headers: { Connection: "close" },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            headers: response.headers,
          }),
        );
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    request.end();
  });
}

function assertNoSecrets(probe: ReturnType<typeof launch>, extra: string[] = []) {
  const output = [...probe.stdout, ...probe.stderr].join("");
  for (const secret of [...Object.values(SECRETS), ...extra]) expect(output).not.toContain(secret);
}

function assertSignalCleanup(probe: ReturnType<typeof launch>) {
  expect(process.listenerCount("SIGINT")).toBe(probe.signalCounts.SIGINT);
  expect(process.listenerCount("SIGTERM")).toBe(probe.signalCounts.SIGTERM);
}

async function finish(probe: ReturnType<typeof launch>) {
  const authUrl = await probe.authUrl;
  const callback = callbackUrl(authUrl);
  const result = await localRequest(callback);
  expect(result.status).toBe(200);
  const error = await probe.outcome;
  if (error !== undefined) throw error;
  return { authUrl, callback, result };
}

test("login 命令声明 --oauth 开关与双语 flags，站点/地域 choices 覆盖双站点", () => {
  expect(authLogin.auth).toBe("none");
  expect(authLogin.flags!.oauth).toMatchObject({ type: "switch" });
  expect(authLogin.flags!.consoleRegion).toMatchObject({
    choices: ["cn-beijing", "ap-southeast-1"],
  });
  expect(authLogin.flags!.consoleSite).toMatchObject({
    choices: ["domestic", "international"],
  });
  for (const definition of Object.values(authLogin.flags!))
    expect(definition.description).toEqual({
      "en-US": expect.any(String),
      "zh-CN": expect.any(String),
    });
});

test("完整 OAuth→STS→显式 POP→显式网关→保存链路使用 PKCE、随机 loopback 端口且不猜 Console TTL", async () => {
  const listen = vi.spyOn(http.Server.prototype, "listen");
  const createServer = vi.spyOn(http, "createServer");
  const probe = launch({}, { quiet: true, verbose: true });
  const { authUrl, callback, result } = await finish(probe);
  expect(listen).toHaveBeenCalledWith(
    { port: 0, host: "127.0.0.1", exclusive: true },
    expect.any(Function),
  );
  expect(Number(callback.port)).toBeGreaterThan(0);
  expect(callback.pathname).toBe("/oauth/callback");
  expect(new URL(authUrl).origin).toBe(new URL(ENDPOINTS.authorizationUrl).origin);
  const query = new URL(authUrl).searchParams;
  expect(query.get("response_type")).toBe("code");
  expect(query.get("client_id")).toBe(ALIYUN_CLI_CLIENT_ID);
  expect(query.get("scope")).toBe(ALIYUN_CLI_SCOPE);
  expect(query.get("channel")).toBe("cli");
  expect(query.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  expect(query.get("code_challenge_method")).toBe("S256");
  expect(result.headers["cache-control"]).toBe("no-store");
  expect(result.headers["referrer-policy"]).toBe("no-referrer");
  expect(result.body).not.toContain(SECRETS.code);
  expect(requests.map((request) => request.url.pathname)).toEqual([
    "/v1/token",
    "/v1/exchange",
    "/modelstudio/cli/generateAccessToken",
    "/cli/api.json",
  ]);
  for (const request of requests) expect(request.init.method).toBe("POST");
  const token = requests[0]!;
  expect(new Headers(token.init.headers).get("content-type")).toBe(
    "application/x-www-form-urlencoded",
  );
  expect(token.init.redirect).toBe("error");
  const form = new URLSearchParams(stringBody(token.init.body));
  const verifier = form.get("code_verifier")!;
  expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  expect(query.get("code_challenge")).toBe(
    createHash("sha256").update(verifier, "ascii").digest("base64url"),
  );
  expect(Object.fromEntries(form)).toEqual({
    grant_type: "authorization_code",
    client_id: ALIYUN_CLI_CLIENT_ID,
    code: SECRETS.code,
    redirect_uri: `http://127.0.0.1:${callback.port}/oauth/callback`,
    code_verifier: verifier,
  });
  const exchange = requests[1]!;
  expect(new Headers(exchange.init.headers).get("authorization")).toBe(
    `Bearer ${SECRETS.accessToken}`,
  );
  expect(exchange.init.body).toBeUndefined();
  expect(exchange.init.redirect).toBe("error");
  const generate = requests[2]!;
  const generateHeaders = new Headers(generate.init.headers);
  expect(generate.url.host).toBe(ENDPOINTS.modelstudioHost);
  expect(generateHeaders.get("x-acs-action")).toBe("GenerateCLIAccessToken");
  expect(generateHeaders.get("x-acs-version")).toBe("2026-02-10");
  expect(generateHeaders.get("x-acs-security-token")).toBe(SECRETS.securityToken);
  expect(generateHeaders.get("authorization")).toContain(`Credential=${SECRETS.accessKeyId}`);
  expect(generateHeaders.get("authorization")).not.toContain(SECRETS.accessKeySecret);
  expect(generate.init.body).toBeUndefined();
  const gateway = requests[3]!;
  expect(gateway.url.origin).toBe(ENDPOINTS.consoleGateway);
  expect(gateway.url.searchParams.get("api")).toBe(
    "zeldaEasy.cornerstone-portal.cs-console.loginInfo",
  );
  expect(gateway.url.searchParams.get("product")).toBe("sfm_bailian");
  expect(gateway.url.searchParams.get("action")).toBe("BroadScopeAspnGateway");
  expect(gateway.init.redirect).toBe("error");
  expect(new Headers(gateway.init.headers).get("authorization")).toBe(
    `Bearer ${SECRETS.cliAccessToken}`,
  );
  const gatewayForm = new URLSearchParams(stringBody(gateway.init.body));
  expect(gatewayForm.get("region")).toBe("cn-beijing");
  expect(JSON.parse(gatewayForm.get("params")!)).toEqual({
    Api: "zeldaEasy.cornerstone-portal.cs-console.loginInfo",
    V: "1.0",
    Data: {
      cornerstoneParam: {
        protocol: "V2",
        console: "ONE_CONSOLE",
        productCode: "p_efm",
        switchUserType: 3,
        consoleSite: "BAILIAN_ALIYUN",
        cli: { channel: "bailian-cli", tags: { t1: "public", t2: "bl", t3: "test" } },
      },
    },
  });
  expect(probe.save).toHaveBeenCalledTimes(1);
  const [profile, session] = probe.save.mock.calls[0]!;
  expect(profile).toEqual({
    client_id: ALIYUN_CLI_CLIENT_ID,
    scope: ALIYUN_CLI_SCOPE,
    authorization_url: ENDPOINTS.authorizationUrl,
    oauth_base_url: ENDPOINTS.oauthBaseUrl,
    modelstudio_host: ENDPOINTS.modelstudioHost,
    bailiancontrol_host: ENDPOINTS.bailiancontrolHost,
    console_gateway: ENDPOINTS.consoleGateway,
    console_region: "cn-beijing",
    console_enabled: true,
    openapi_enabled: true,
    access_token_expires_at: session.accessTokenExpiresAt,
    sts_expires_at: stsExpiresAt,
  });
  expect(session.accessToken).toBe(SECRETS.accessToken);
  expect(session.refreshToken).toBe(SECRETS.refreshToken);
  expect(session.accessTokenExpiresAt).toBeGreaterThanOrEqual(accessTokenIssuedAt + 1800_000);
  expect(session.accessTokenExpiresAt).toBeLessThanOrEqual(Date.now() + 1800_000);
  expect(session.sts).toEqual({
    accessKeyId: SECRETS.accessKeyId,
    accessKeySecret: SECRETS.accessKeySecret,
    securityToken: SECRETS.securityToken,
    expiresAt: stsExpiresAt,
  });
  expect(session.consoleTokens).toEqual({
    [consoleCredentialKey({
      region: "cn-beijing",
      site: "domestic",
      gateway: ENDPOINTS.consoleGateway,
    })]: { token: SECRETS.cliAccessToken },
  });
  expect(JSON.parse(probe.stdout.join(""))).toEqual({
    authenticated: true,
    method: "aliyun",
    config: "oauth-test",
    console: true,
    openapi: true,
  });
  expect(probe.stderr).toHaveLength(1);
  expect(JSON.parse(probe.stderr[0]!)).toEqual({
    warning: { message: expect.stringContaining(authUrl) },
  });
  expect(probe.stderr[0]).toContain("Waiting for the local OAuth callback");
  assertNoSecrets(probe, [verifier]);
  assertSignalCleanup(probe);
  expect(createServer.mock.results[0]!.value.address()).toBeNull();
  await expect(localRequest(callback)).rejects.toMatchObject({ code: "ECONNREFUSED" });
});

test.each(["text", "json"] as const)(
  "双语成功结果仅含安全状态，登录链接写入对应格式的 stderr (%s)",
  async (output) => {
    const probe = launch({}, { output, language: "zh-CN", quiet: true });
    const { authUrl } = await finish(probe);
    const prompt = `请在本机浏览器中打开以下登录地址：\n${authUrl}\n正在等待本机 OAuth 回调。按 Ctrl+C 取消。`;
    expect(probe.stderr).toHaveLength(1);
    if (output === "text") {
      expect(probe.stderr[0]).toBe(`${prompt}\n`);
      expect(probe.stdout.join("")).toBe(
        "阿里云 OAuth 登录成功（配置：oauth-test；console：true；openapi：true）。\n",
      );
    } else {
      expect(JSON.parse(probe.stderr[0]!)).toEqual({ warning: { message: prompt } });
      expect(JSON.parse(probe.stdout.join("")).authenticated).toBe(true);
    }
    assertNoSecrets(probe);
  },
);

test.each(["en-US", "zh-CN"] as const)(
  "无浏览器模式在其它设备授权后粘回 URL，复用 PKCE 和四段换票且不监听端口 (%s)",
  async (language) => {
    const input = new PassThrough();
    const listen = vi.spyOn(http.Server.prototype, "listen");
    const createServer = vi.spyOn(http, "createServer");
    const probe = launch({ noBrowser: true }, { stdin: input, language });
    const authUrl = await probe.authUrl;
    const callback = callbackUrl(authUrl);
    expect(callback.origin + callback.pathname).toBe("http://127.0.0.1:12345/oauth/callback");
    expect(listen).not.toHaveBeenCalled();
    expect(createServer).not.toHaveBeenCalled();
    expect(probe.browser).not.toHaveBeenCalled();
    input.end(callback.href);
    expect(await probe.outcome).toBeUndefined();
    const form = new URLSearchParams(stringBody(requests[0]!.init.body));
    expect(form.get("redirect_uri")).toBe(callback.origin + callback.pathname);
    expect(form.get("code")).toBe(SECRETS.code);
    expect(new URL(authUrl).searchParams.get("code_challenge")).toBe(
      createHash("sha256").update(form.get("code_verifier")!, "ascii").digest("base64url"),
    );
    expect(requests.map((request) => request.url.pathname)).toEqual(Object.values(STAGE_PATHS));
    expect(probe.save).toHaveBeenCalledTimes(1);
    expect(probe.stderr.map((line) => JSON.parse(line))).toEqual([
      { warning: { message: expect.stringContaining("ssh -t") } },
      { warning: { message: expect.stringContaining(authUrl) } },
      { warning: { message: expect.stringMatching(/Callback URL|回调 URL/u) } },
    ]);
    expect(probe.stderr.join("")).toContain(
      language === "zh-CN" ? "电脑或手机浏览器" : "browser on your computer or phone",
    );
    expect(probe.stderr.join("")).toContain(language === "zh-CN" ? "可能回显" : "may echo");
    expect(probe.stderr.join("")).toContain("ssh -t");
    expect(probe.stderr.join("")).not.toMatch(
      /输入不回显|input hidden|Waiting for the local OAuth callback/u,
    );
    assertNoSecrets(probe, [callback.href, form.get("code_verifier")!]);
    assertSignalCleanup(probe);
    expect(input.listenerCount("data")).toBe(0);
    expect(input.listenerCount("error")).toBe(0);
  },
);

test("粘贴无效回调仅重试本次会话，不换票、不回显原文", async () => {
  const input = new PassThrough();
  const probe = launch({ noBrowser: true }, { stdin: input });
  const authUrl = await probe.authUrl;
  const callback = callbackUrl(authUrl);
  const invalid = [
    "",
    SECRETS.code,
    "not-a-url",
    callback.href + "#",
    ...["%ZZ", "%FF", "%C3", "%00", "%0A", "%C2%85"].map((suffix) => callback.href + suffix),
  ];
  for (const replacement of [
    "https://127.0.0.1:12345/oauth/callback",
    "http://localhost:12345/oauth/callback",
    "http://127.0.0.1:12346/oauth/callback",
    "http://127.0.0.1:12345/cli/callback",
    "http://127.0.0.1:12345/oauth/callback/",
    "http://127.0.0.1:12345/other/../oauth/callback",
    "http://user@127.0.0.1:12345/oauth/callback",
  ])
    invalid.push(callback.href.replace(callback.origin + callback.pathname, replacement));
  const wrongState = new URL(callback);
  wrongState.searchParams.set("state", "wrong-state");
  wrongState.searchParams.set("error", "access_denied");
  invalid.push(wrongState.href);
  for (const key of ["state", "code"]) {
    const absent = new URL(callback);
    absent.searchParams.delete(key);
    invalid.push(absent.href);
    const duplicate = new URL(callback);
    duplicate.searchParams.append(key, duplicate.searchParams.get(key)!);
    invalid.push(duplicate.href);
  }
  const emptyCode = new URL(callback);
  emptyCode.searchParams.set("code", " ");
  invalid.push(emptyCode.href);
  for (const answer of invalid) input.write(answer + "\n");
  expect(probe.stderr.join("").match(/Invalid OAuth callback address/g)).toHaveLength(
    invalid.length,
  );
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
  input.end(callback.href + "\r\n");
  expect(await probe.outcome).toBeUndefined();
  expect(new URLSearchParams(stringBody(requests[0]!.init.body)).get("code")).toBe(SECRETS.code);
  assertNoSecrets(probe, [callback.href]);
});

test("恰好低于 16KB 上限的无效行按无效回调重试，换行重置计数后仍可成功", async () => {
  const input = new PassThrough();
  const probe = launch({ noBrowser: true }, { stdin: input });
  const callback = callbackUrl(await probe.authUrl);
  input.write("x".repeat(16 * 1024 - 1) + "\n");
  expect(probe.stderr.join("")).toContain("Invalid OAuth callback address");
  expect(probe.stderr.join("")).not.toContain("too long");
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
  input.end(callback.href + "\n");
  expect(await probe.outcome).toBeUndefined();
  expect(new URLSearchParams(stringBody(requests[0]!.init.body)).get("code")).toBe(SECRETS.code);
  assertNoSecrets(probe, [callback.href]);
});

test.each(
  ["dumb", "xterm-256color"].flatMap((term) =>
    (process.platform === "win32" ? ["Ctrl+C"] : ["Ctrl+C", "Ctrl+Z"]).map((key) => ({
      term,
      key,
    })),
  ),
)("TTY 输入不回显且 $key 取消并清理 raw mode (TERM=$term)", async ({ term, key }) => {
  vi.stubEnv("TERM", term);
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() });
  const probe = launch({ noBrowser: true }, { stdin: input });
  const callback = callbackUrl(await probe.authUrl);
  expect(probe.stderr.join("")).toContain("input hidden");
  expect(probe.stderr.join("")).not.toContain("may echo");
  expect(input.setRawMode).toHaveBeenCalledWith(true);
  input.write(callback.href);
  expect(fetchMock).not.toHaveBeenCalled();
  input.write(key === "Ctrl+C" ? "\u0003" : "\u001a");
  expect(await probe.outcome).toMatchObject({ exitCode: ExitCode.INTERRUPTED });
  expect(input.setRawMode).toHaveBeenLastCalledWith(false);
  expect(probe.save).not.toHaveBeenCalled();
  assertNoSecrets(probe, [callback.href]);
  assertSignalCleanup(probe);
  expect(input.listenerCount("data")).toBe(0);
  input.destroy();
});

test("非 TTY 的 Ctrl+Z 按无效回调处理，不触发按键取消", async () => {
  const input = new PassThrough();
  const probe = launch({ noBrowser: true }, { stdin: input });
  const callback = callbackUrl(await probe.authUrl);
  input.write("\u001a\n");
  expect(probe.stderr.join("")).toContain("Invalid OAuth callback address");
  input.end(callback.href + "\n");
  expect(await probe.outcome).toBeUndefined();
  assertNoSecrets(probe, [callback.href]);
});

test.each(["EOF", "error", "oversize", "denied"] as const)(
  "手动回调的%s终止而不换票或保存",
  async (kind) => {
    const input = new PassThrough();
    const probe = launch({ noBrowser: true }, { stdin: input });
    const authUrl = await probe.authUrl;
    if (kind === "EOF") input.end();
    else if (kind === "error") input.emit("error", new Error(SECRETS.refreshToken));
    else if (kind === "oversize") {
      input.write("x".repeat(8192));
      input.write("x".repeat(8192));
    } else
      input.write(
        callbackUrl(authUrl, { error: "access_denied", error_description: SECRETS.refreshToken })
          .href + "\n",
      );
    const error = await probe.outcome;
    expect(error).toMatchObject({
      exitCode: kind === "oversize" ? ExitCode.USAGE : ExitCode.GENERAL,
    });
    probe.reporter.error(error);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(probe.save).not.toHaveBeenCalled();
    assertNoSecrets(probe);
    assertSignalCleanup(probe);
    expect(input.listenerCount("data")).toBe(0);
    input.destroy();
  },
);

test.each(["abort", "SIGINT", "SIGTERM", "timeout"] as const)(
  "等待手动回调期间%s清理输入和计时器",
  async (kind) => {
    vi.useFakeTimers();
    const input = new PassThrough();
    const probe = launch({ noBrowser: true, callbackTimeoutMs: 100 }, { stdin: input });
    await probe.authUrl;
    await vi.advanceTimersByTimeAsync(99);
    expect(fetchMock).not.toHaveBeenCalled();
    if (kind === "timeout") await vi.advanceTimersByTimeAsync(1);
    else if (kind === "abort") probe.controller.abort();
    else Reflect.apply(process.listeners(kind).at(-1)!, process, []);
    expect(await probe.outcome).toMatchObject({
      exitCode: kind === "timeout" ? ExitCode.TIMEOUT : ExitCode.INTERRUPTED,
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(input.listenerCount("data")).toBe(0);
    expect(probe.save).not.toHaveBeenCalled();
    assertSignalCleanup(probe);
    input.destroy();
  },
);

// A real product invocation checks flag routing, stdin EOF and exit without a browser or network fixture.
test("产品子进程的手动登录从 stdin 读取，回调无效后遇到 EOF 退出", async () => {
  const environment = buildIsolatedCliEnv({
    overrides: {
      BAILIAN_PRE: "0",
      NODE_OPTIONS: "",
      NODE_NO_WARNINGS: "1",
      DO_NOT_TRACK: "1",
      NO_UPDATE_NOTIFIER: "1",
    },
  });
  try {
    const result = await new Promise<{
      exitCode: number | string | undefined;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [
          "--import",
          import.meta.resolve("tsx"),
          fileURLToPath(new URL("../../cli/src/main.ts", import.meta.url)),
          "auth",
          "login",
          "--oauth",
          "--no-browser",
          "--client-id",
          "test-client",
          "--authorization-url",
          ENDPOINTS.authorizationUrl,
        ],
        { env: environment.env, encoding: "utf8", timeout: 7000, killSignal: "SIGKILL" },
        (error, stdout, stderr) => resolve({ exitCode: error?.code ?? undefined, stdout, stderr }),
      );
      child.stdin!.once("error", reject);
      child.stdin!.end(SECRETS.code + "\n");
    });
    expect(result.exitCode).toBe(ExitCode.GENERAL);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("your terminal may echo the callback URL");
    expect(result.stderr).not.toContain("input hidden");
    expect(result.stderr).toContain("Paste the complete callback URL");
    expect(result.stderr).toContain("Callback input closed before authorization was received");
    expect(result.stderr).not.toContain(SECRETS.code);
  } finally {
    environment.dispose();
  }
}, 10_000);

test("错误或重复 state、缺失或重复 code 均拒绝并继续等待，有效 state 的拒绝不能被错误 state 伪造", async () => {
  const probe = launch();
  const authUrl = await probe.authUrl;
  const callback = callbackUrl(authUrl);
  const malformed: URL[] = [];
  const wrongState = new URL(callback);
  wrongState.searchParams.set("state", "wrong-state");
  wrongState.searchParams.set("error", "access_denied");
  malformed.push(wrongState);
  const absentState = new URL(callback);
  absentState.searchParams.delete("state");
  malformed.push(absentState);
  const duplicateState = new URL(callback);
  duplicateState.searchParams.append("state", duplicateState.searchParams.get("state")!);
  malformed.push(duplicateState);
  const emptyCode = new URL(callback);
  emptyCode.searchParams.set("code", " ");
  malformed.push(emptyCode);
  const duplicateCode = new URL(callback);
  duplicateCode.searchParams.append("code", SECRETS.code);
  malformed.push(duplicateCode);
  for (const invalid of malformed) expect((await localRequest(invalid)).status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
  expect((await localRequest(callback)).status).toBe(200);
  expect(await probe.outcome).toBeUndefined();
  expect(probe.browser).toHaveBeenCalledTimes(1);
  assertNoSecrets(probe);
});

test("回调只接受 /oauth/callback GET，拒绝 POST/OPTIONS 与其它路径而不消费登录", async () => {
  const probe = launch();
  const callback = callbackUrl(await probe.authUrl);
  for (const method of ["POST", "OPTIONS"]) {
    const result = await localRequest(callback, method);
    expect(result.status).toBe(405);
    expect(result.headers.allow).toBe("GET");
  }
  for (const pathname of ["/", "/callback", "/oauth/callback/"]) {
    const otherPath = new URL(callback);
    otherPath.pathname = pathname;
    expect((await localRequest(otherPath)).status).toBe(404);
  }
  expect(fetchMock).not.toHaveBeenCalled();
  await finish(probe);
});

test("国内站 OAuth 成功页展示脱敏账号、身份类型与 Profile，默认中文且不提供语言切换", async () => {
  returnAccount = true;
  const probe = launch({}, { language: "en-US" });
  const { result } = await finish(probe);
  expect(result.status).toBe(200);
  expect(result.headers["content-type"]).toContain("text/html");
  const csp = String(result.headers["content-security-policy"]);
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("img-src data:");
  // The visual loops as a control-free video, so media-src opens one host and no other directive moves.
  expect(csp).toMatch(
    /media-src https:\/\/cloud\.video\.taobao\.com https:\/\/tbexpand\.alicdn\.com/,
  );
  const video = /<video[^>]*>/.exec(result.body)?.[0] ?? "";
  expect(video).toContain("autoplay muted loop playsinline");
  expect(video).toContain('src="https://cloud.video.taobao.com/');
  expect(video).not.toMatch(/controls|on[a-z]+=/);
  expect(result.body).toContain("百炼 CLI 登录成功");
  expect(result.body).toContain("登录成功");
  expect(result.body).toContain('<html lang="zh-CN"');
  // Domestic OAuth success is fixed Chinese: no dropdown and no client-side locale switch.
  expect(result.body).not.toContain('id="language-trigger"');
  expect(result.body).not.toContain('role="listbox"');
  expect(result.body).not.toContain('data-language="');
  // Only the masked owning account is shown; both raw UIDs stay out of the page.
  expect(result.body).toContain("1234****5678");
  expect(result.body).toContain("RAM 用户");
  expect(result.body).toContain("profile oauth-test");
  expect(result.body).toContain("cn-beijing");
  expect(result.body).toContain("默认业务空间");
  expect(result.body).toContain("快速开始");
  // The two cards use the two distinct Figma backgrounds and the design's crop positions.
  const caseThumbnail = /<span class="thumb thumb-case"><img src="([^"]+)"/.exec(result.body)?.[1];
  const docThumbnail = /<span class="thumb thumb-doc"><img src="([^"]+)"/.exec(result.body)?.[1];
  expect(caseThumbnail).toBeTruthy();
  expect(docThumbnail).toBeTruthy();
  expect(caseThumbnail).not.toBe(docThumbnail);
  expect(result.body).toContain("grid-template-columns:repeat(2,minmax(0,1fr))");
  expect(result.body).toContain(
    ".thumb-case img{inset:auto;left:-7.34%;top:-26.95%;width:107.34%;height:auto}",
  );
  expect(result.body).toContain(
    ".thumb-doc img{inset:auto;left:-238.34%;top:-272.9%;width:338.34%;height:auto}",
  );
  expect(result.body).not.toContain("193456789012345678");
  expect(result.body).not.toContain("123456789012345678");
  // The copy button ships exactly one inline script, gated by a per-response CSP nonce.
  const script = /<script nonce="([^"]+)">/.exec(result.body)?.[0];
  expect(script).toBeTruthy();
  expect(result.body.match(/<script/g) ?? []).toHaveLength(1);
  expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9_-]+'; style-src 'unsafe-inline'/);
  expect(result.body).toContain('class="tip"');
  expect(result.body).toContain("帮我拉出百炼cli的能力清单");
  expect(result.body).toContain('class="copy-btn"');
  expect(result.body).toContain('data-fail-en="Copy failed"');
  expect(result.body).toContain('data-fail-zh="复制失败"');
  expect(result.body).toContain("if (copied) flash();");
  // The page is opened on anything from a phone to a 5K display, so it ships a fluid layout.
  expect(result.body).toContain('name="viewport" content="width=device-width');
  expect(result.body).toMatch(/@media \(max-width:\d+px\),\(max-height:\d+px\)/);
  for (const secret of Object.values(SECRETS)) expect(result.body).not.toContain(secret);
});

test("国内站 OAuth 成功页始终中文，不受 CLI 语言影响", async () => {
  returnAccount = true;
  for (const language of ["en-US", "zh-CN"] as const) {
    const { result } = await finish(launch({}, { language }));
    expect(result.body).toContain('<html lang="zh-CN"');
    expect(result.body).toContain("登录成功");
    expect(result.body).toContain("RAM 用户");
    expect(result.body).toContain("默认业务空间");
    expect(result.body).toContain("快速开始");
    expect(result.body).not.toContain('id="language-trigger"');
    expect(result.body).not.toContain('role="listbox"');
    // Only the Console flow offers a site switch: an OAuth session belongs to one Aliyun account.
    expect(result.body).not.toContain("切换到");
  }
});

test("结果页内嵌中英文品牌行，国内站中文、国际站英文，且标语底锚不溢出卡片", async () => {
  returnAccount = true;
  const en = (await finish(launch({ consoleSite: "international" }))).result.body;
  expect(en).toContain('<html lang="en-US"');
  // The English lockup is a PNG that already carries "/ CLI"; the Chinese row uses the SVG + text.
  expect(en).toMatch(
    /<img class="i18n visual-brand-en" data-lang="en-US" src="data:image\/png;base64,[^"]+" alt="">/,
  );
  expect(en).toMatch(
    /<img class="i18n" data-lang="zh-CN" src="data:image\/svg\+xml;base64,[^"]+" alt=""><span class="i18n" data-lang="zh-CN">\/ CLI<\/span>/,
  );
  // Each English line has to stay inside the 596px text column at the design size, otherwise the
  // slogan wraps to four lines and is clipped by the card edge.
  expect(en).toContain("The command line entry for agents");
  expect(en).toContain("One command for all of Model Studio");

  const zh = (await finish(launch({}, { language: "en-US" }))).result.body;
  expect(zh).toContain('<html lang="zh-CN"');
  expect(zh).toMatch(
    /<img class="i18n" data-lang="zh-CN" src="data:image\/svg\+xml;base64,[^"]+" alt=""><span class="i18n" data-lang="zh-CN">\/ CLI<\/span>/,
  );
  expect(zh).toContain("面向 Agent 的命令行入口");
  expect(zh).toContain("阿里云百炼");
  expect(zh).toMatch(
    /<img class="i18n visual-brand-en" data-lang="en-US" src="data:image\/png;base64,/,
  );
  // Bottom anchoring keeps the two-line Chinese slogan at the design y=800/840 while any longer
  // locale grows upward instead of overflowing.
  expect(zh).toMatch(/\.visual-headline\{[^}]*bottom:clamp\(/);
  expect(zh).not.toMatch(/\.visual-headline\{[^}]*translateY/);
});

test("国际站 OAuth 成功页默认英文，右上角提供中英文下拉切换和按语言切换的文档链接", async () => {
  returnAccount = true;
  const probe = launch({ consoleSite: "international" }, { language: "zh-CN" });
  const { result } = await finish(probe);
  expect(result.body).toContain('<html lang="en-US"');
  expect(result.body).toContain('id="language-menu"');
  expect(result.body).toContain('id="language-trigger"');
  expect(result.body).toContain('aria-haspopup="listbox"');
  expect(result.body).toContain('aria-controls="language-options"');
  expect(result.body).toContain('role="listbox"');
  expect(result.body).toContain('data-language="en-US" aria-selected="true">English</button>');
  expect(result.body).toContain('data-language="zh-CN" aria-selected="false">中文</button>');
  expect(result.body.match(/class="language-option"/g) ?? []).toHaveLength(2);
  expect(result.body).not.toContain("Japanese");
  expect(result.body).not.toContain("French");
  expect(result.body).toContain(
    '<span class="i18n" data-lang="zh-CN">中文</span><span class="i18n" data-lang="en-US">English</span>',
  );
  expect(result.body).toContain("width:clamp(160px,calc(200 * var(--u)),400px)");
  expect(result.body).toContain("backdrop-filter:blur(50px)");
  expect(result.body).toContain('.language-option:hover,.language-option[aria-selected="true"]');
  // The navigation overlays the content like the design instead of reserving another row above it.
  expect(result.body).toContain(".topbar{position:absolute;z-index:2;");
  expect(result.body).toContain("--card-w:min(45.833vw,calc((100vh - 2 * var(--pad-y)) * 0.7857))");
  expect(result.body).not.toContain("has-topbar");
  // International pages expose only the DOC card, but keep the two-column grid so it stays half-width.
  expect(result.body).toContain("grid-template-columns:repeat(2,minmax(0,1fr))");
  expect(result.body).toContain('<span class="thumb thumb-doc"><img src="data:image/webp;base64,');
  expect(result.body).not.toContain('<span class="thumb thumb-case"');
  expect(result.body).toContain(
    'href="https://docs.modelstudio.console.alibabacloud.com/en/model-studio/cli/overview"',
  );
  expect(result.body).toContain(
    'data-href-zh="https://docs.modelstudio.console.alibabacloud.com/zh/model-studio/cli/overview"',
  );
  expect(result.body).toContain("root.lang = language");
});

test("有效 state 的 OAuth 拒绝结束失败，error_description 不回显且不请求或保存", async () => {
  const probe = launch();
  const callback = callbackUrl(await probe.authUrl, {
    error: "access_denied",
    error_description: SECRETS.refreshToken,
  });
  const rejection = await localRequest(callback);
  expect(rejection.status).toBe(400);
  expect(rejection.headers["content-type"]).toContain("text/html");
  // The page states the outcome without echoing the query, which can carry secrets.
  expect(rejection.body).toContain("登录未完成");
  expect(rejection.body).not.toContain('id="language-trigger"');
  expect(rejection.body).not.toContain(SECRETS.refreshToken);
  const error = await probe.outcome;
  expect(error).toBeInstanceOf(BailianError);
  expect(error).toMatchObject({ exitCode: ExitCode.GENERAL });
  probe.reporter.error(error);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
  assertNoSecrets(probe);
  assertSignalCleanup(probe);
});

test.each(["hang", "reject", "throw"] as const)(
  "浏览器启动%s不阻止本机回调与清理",
  async (behavior) => {
    const probe = launch();
    probe.browser.mockImplementation(() => {
      if (behavior === "throw") throw new Error(SECRETS.refreshToken);
      if (behavior === "reject") return Promise.reject(new Error(SECRETS.refreshToken));
      return new Promise<void>(() => {});
    });
    await finish(probe);
    expect(probe.browser).toHaveBeenCalledTimes(1);
    if (behavior !== "hang") expect(probe.stderr.join("")).toContain("Open the URL above manually");
    assertNoSecrets(probe);
    assertSignalCleanup(probe);
  },
);

test("打开浏览器时即刻回调不会漏掉完成事件", async () => {
  const probe = launch();
  const browserCallback = deferred<number>();
  probe.browser.mockImplementation(async (authUrl) => {
    browserCallback.resolve((await localRequest(callbackUrl(authUrl))).status);
  });
  expect(await probe.outcome).toBeUndefined();
  expect(await browserCallback.promise).toBe(200);
  expect(probe.save).toHaveBeenCalledTimes(1);
});

test("换票期间重复回调展示处理中状态，不误报凭证未保存", async () => {
  returnAccount = true;
  const started = deferred<void>();
  const released = deferred<void>();
  pauseStage = {
    stage: "generate",
    async hold() {
      started.resolve(undefined);
      await released.promise;
      return jsonResponse({ cliAccessToken: SECRETS.cliAccessToken });
    },
  };
  const probe = launch();
  const callback = callbackUrl(await probe.authUrl);
  const original = localRequest(callback);
  void original.catch(() => {});
  await started.promise;
  const duplicate = await localRequest(callback);
  expect(duplicate.status).toBe(202);
  expect(duplicate.body).toContain("正在完成登录");
  expect(duplicate.body).not.toContain("凭证未保存");
  released.resolve(undefined);
  const completed = await original;
  expect(completed.status).toBe(200);
  expect(await probe.outcome).toBeUndefined();
  expect(probe.save).toHaveBeenCalledTimes(1);
});

test("真实短超时关闭服务器且不产生请求、保存或遗留信号监听器", async () => {
  const probe = launch({ callbackTimeoutMs: 20 });
  const callback = callbackUrl(await probe.authUrl);
  expect(await probe.outcome).toMatchObject({ exitCode: ExitCode.TIMEOUT });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
  assertSignalCleanup(probe);
  await expect(localRequest(callback)).rejects.toMatchObject({ code: "ECONNREFUSED" });
});

test("受控时间推进覆盖超时边界并清除本次定时器", async () => {
  vi.useFakeTimers();
  const probe = launch({ callbackTimeoutMs: 100 });
  await probe.authUrl;
  await vi.advanceTimersByTimeAsync(99);
  expect(probe.save).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await probe.outcome).toMatchObject({ exitCode: ExitCode.TIMEOUT });
  expect(vi.getTimerCount()).toBe(0);
  assertSignalCleanup(probe);
});

test.each(["abort", "SIGINT", "SIGTERM"] as const)(
  "等待回调期间%s取消并清理服务器",
  async (kind) => {
    const probe = launch();
    const callback = callbackUrl(await probe.authUrl);
    if (kind === "abort") probe.controller.abort(new Error(SECRETS.accessToken));
    else {
      // Invoke only this module's new handler; never send a real OS signal to the test worker.
      const handler = process.listeners(kind).at(-1)!;
      Reflect.apply(handler, process, []);
    }
    const error = await probe.outcome;
    expect(error).toMatchObject({ exitCode: ExitCode.INTERRUPTED });
    probe.reporter.error(error);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(probe.save).not.toHaveBeenCalled();
    assertNoSecrets(probe);
    assertSignalCleanup(probe);
    await expect(localRequest(callback)).rejects.toMatchObject({ code: "ECONNREFUSED" });
  },
);

test("预先取消的信号在 proof/监听/浏览器/网络之前失败", async () => {
  const signal = AbortSignal.abort();
  const listen = vi.spyOn(http.Server.prototype, "listen");
  const probe = launch({ signal });
  expect(await probe.outcome).toMatchObject({ exitCode: ExitCode.INTERRUPTED });
  expect(listen).not.toHaveBeenCalled();
  expect(probe.browser).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
  assertSignalCleanup(probe);
});

test.each(STAGES)("%s 请求在途时 Ctrl+C 中止换票，仅撤销已获得的 RT", async (stage) => {
  const started = deferred<RequestInit["signal"]>();
  const released = deferred<void>();
  const timeout = vi.spyOn(AbortSignal, "timeout");
  revokeFails = stage === "gateway";
  pauseStage = {
    stage,
    async hold(signal) {
      const onAbort = () => released.resolve(undefined);
      signal?.addEventListener("abort", onAbort, { once: true });
      started.resolve(signal);
      try {
        await released.promise;
        throw new DOMException(SECRETS.accessToken, "AbortError");
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
  const probe = launch();
  try {
    // The result page is held until the chain settles, so read it after cancelling, not before.
    const callbackResponse = localRequest(callbackUrl(await probe.authUrl));
    void callbackResponse.catch(() => undefined);
    const requestSignal = await Promise.race([
      started.promise,
      probe.outcome.then(() => {
        throw new Error("Login ended before the target request started");
      }),
    ]);
    expect(requestSignal?.aborted).toBe(false);
    expect(timeout).toHaveBeenLastCalledWith(probe.deps.settings.timeout * 1000);
    // Invoke the registered Ctrl+C handler without delivering an OS signal to the test worker.
    Reflect.apply(process.listeners("SIGINT").at(-1)!, process, []);
    expect(requestSignal?.aborted).toBe(true);

    const error = await probe.outcome;
    expect(error).toMatchObject({ exitCode: ExitCode.INTERRUPTED });
    expect(probe.reporter.error(error)).toBe(130);
    expect(probe.save).not.toHaveBeenCalled();
    expect(probe.stdout).toEqual([]);
    // The waiting tab learns the login was cancelled instead of hanging on an empty response.
    const page = await callbackResponse;
    expect(page.status).toBe(500);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.body).toContain("登录未完成");
    expect(page.body).not.toContain('id="language-trigger"');
    expect(page.body).not.toContain(SECRETS.accessToken);
    const expectedPaths = STAGES.slice(0, STAGES.indexOf(stage) + 1).map(
      (requestStage) => STAGE_PATHS[requestStage],
    );
    if (stage !== "token") {
      expectedPaths.push("/v1/revoke");
      const revoke = requests.at(-1)!;
      expect(revoke.init.signal?.aborted).toBe(false);
      expect(timeout).toHaveBeenLastCalledWith(5000);
      expect(new URLSearchParams(stringBody(revoke.init.body)).get("token")).toBe(
        SECRETS.refreshToken,
      );
    }
    expect(requests.map(({ url }) => url.pathname)).toEqual(expectedPaths);
    assertNoSecrets(probe);
    assertSignalCleanup(probe);
  } finally {
    // Unblock after a failed assertion even if a regression dropped cancellation from fetch.
    released.resolve(undefined);
  }
});

test.each(STAGES)("%s下游失败不保存 Profile；已获得 RT 时尽力撤销且不泄漏凭据", async (stage) => {
  failStage = stage;
  const probe = launch();
  const page = await localRequest(callbackUrl(await probe.authUrl));
  // A failed chain never renders the success page, even though the callback was accepted.
  expect(page.status).toBe(500);
  const error = await probe.outcome;
  expect(error).toBeInstanceOf(BailianError);
  expect(error).toMatchObject({ exitCode: ExitCode.GENERAL });
  expect(page.body).toContain("登录未完成");
  expect(page.body).not.toContain('id="language-trigger"');
  expect(page.body).not.toContain(SECRETS.cliAccessToken);
  expect(probe.save).not.toHaveBeenCalled();
  expect(probe.stdout).toEqual([]);
  const revocations = requests.filter((request) => request.url.pathname === "/v1/revoke");
  expect(revocations).toHaveLength(stage === "token" ? 0 : 1);
  if (stage !== "token") {
    expect(Object.fromEntries(new URLSearchParams(stringBody(revocations[0]!.init.body)))).toEqual({
      client_id: ALIYUN_CLI_CLIENT_ID,
      token: SECRETS.refreshToken,
    });
    expect(revocations[0]!.init.redirect).toBe("error");
  }
  if (stage === "gateway")
    expect(error).toMatchObject({
      api: { apiCode: "ValidationDenied", requestId: "mock-request-id" },
    });
  probe.reporter.error(error);
  expect(
    requests
      .filter((request) => request.url.pathname !== "/v1/revoke")
      .map((request) => request.url.pathname),
  ).toEqual(
    STAGES.slice(0, STAGES.indexOf(stage) + 1).map((requestStage) => STAGE_PATHS[requestStage]),
  );
  assertNoSecrets(probe);
  assertSignalCleanup(probe);
});

test.each(["network", "timeout"] as const)(
  "传输%s错误保留 runtime 分类且脱敏 cause",
  async (kind) => {
    const probe = launch();
    const cause = Object.assign(new Error(`lookup ${SECRETS.code}`), { code: "ENOTFOUND" });
    const failure =
      kind === "network"
        ? new TypeError("fetch failed", { cause })
        : Object.assign(new Error(`request timed out ${SECRETS.code}`), { name: "TimeoutError" });
    fetchMock.mockRejectedValueOnce(failure);
    await localRequest(callbackUrl(await probe.authUrl));
    const error = await probe.outcome;
    expect(probe.reporter.error(error)).toBe(
      kind === "network" ? ExitCode.NETWORK : ExitCode.TIMEOUT,
    );
    expect(probe.save).not.toHaveBeenCalled();
    assertNoSecrets(probe);
    assertSignalCleanup(probe);
  },
);

test("保存失败时撤销新 RT，撤销失败不掩盖主错误或打印凭据", async () => {
  revokeFails = true;
  const probe = launch();
  probe.save.mockRejectedValue(
    new BailianError(
      `Store failed ${SECRETS.refreshToken}`,
      ExitCode.GENERAL,
      `Do not expose ${SECRETS.accessKeySecret}`,
      { cause: new Error(SECRETS.securityToken) },
    ),
  );
  const page = await localRequest(callbackUrl(await probe.authUrl));
  const error = await probe.outcome;
  expect(error).toMatchObject({
    message: "Store failed [REDACTED]",
    hint: "Do not expose [REDACTED]",
  });
  expect(String(error)).not.toContain("revocation");
  expect(page.body).toContain("Sign-in failed. Check the terminal for details.");
  expect(page.body).not.toContain("Store failed");
  expect(page.body).not.toContain("Do not expose");
  probe.reporter.error(error);
  expect(probe.stdout).toEqual([]);
  expect(requests.at(-1)!.url.pathname).toBe("/v1/revoke");
  assertNoSecrets(probe);
  assertSignalCleanup(probe);
});

test("下游阶段取消不保存，并撤销已经获得的 RT", async () => {
  const probe = launch();
  fetchMock.mockImplementationOnce(async () => {
    probe.controller.abort();
    return jsonResponse({
      access_token: SECRETS.accessToken,
      refresh_token: SECRETS.refreshToken,
      expires_in: 1800,
    });
  });
  await localRequest(callbackUrl(await probe.authUrl));
  expect(await probe.outcome).toMatchObject({ exitCode: ExitCode.INTERRUPTED });
  expect(probe.save).not.toHaveBeenCalled();
  expect(requests.map((request) => request.url.pathname)).toEqual(["/v1/revoke"]);
  assertSignalCleanup(probe);
});

test("已开始持久化时取消，不撤销成功保存的会话", async () => {
  const probe = launch();
  probe.save.mockImplementation(async () => probe.controller.abort());
  await finish(probe);
  expect(probe.save).toHaveBeenCalledTimes(1);
  expect(requests.map(({ url }) => url.pathname)).not.toContain("/v1/revoke");
  expect(JSON.parse(probe.stdout.join(""))).toMatchObject({ authenticated: true });
  assertNoSecrets(probe);
  assertSignalCleanup(probe);
});

test.each([false, true])(
  "既有 OAuth 端点优先于默认值，显式端点覆盖优先于 Profile (%s)",
  async (overrideEndpoints) => {
    const previous: AliyunOAuthProfile = {
      client_id: "stored-client",
      scope: "openid",
      authorization_url: ENDPOINTS.authorizationUrl,
      oauth_base_url: ENDPOINTS.oauthBaseUrl,
      modelstudio_host: ENDPOINTS.modelstudioHost,
      console_gateway: ENDPOINTS.consoleGateway,
      console_region: "cn-beijing",
      session_ref: "test-session-reference",
      console_enabled: false,
      openapi_enabled: false,
    };
    const probe = launch(
      {
        clientId: "override-client",
        scope: "openid",
        ...(overrideEndpoints ? DEFAULT_ENDPOINTS : {}),
      },
      { previous, omitEndpoints: true },
    );
    const authUrl = await probe.authUrl;
    expect(new URL(authUrl).searchParams.get("client_id")).toBe("override-client");
    expect(new URL(authUrl).searchParams.get("scope")).toBe("openid");
    await finish(probe);
    expect(probe.save.mock.calls[0]![0]).toMatchObject({
      client_id: "override-client",
      scope: "openid",
      modelstudio_host: overrideEndpoints
        ? DEFAULT_ENDPOINTS.modelstudioHost
        : ENDPOINTS.modelstudioHost,
      console_gateway: overrideEndpoints
        ? DEFAULT_ENDPOINTS.consoleGateway
        : ENDPOINTS.consoleGateway,
      console_enabled: true,
      openapi_enabled: true,
    });
    expect(new URLSearchParams(stringBody(requests[0]!.init.body)).get("client_id")).toBe(
      "override-client",
    );
    expect(requests[2]!.url.host).toBe(
      overrideEndpoints ? DEFAULT_ENDPOINTS.modelstudioHost : ENDPOINTS.modelstudioHost,
    );
    expect(requests[3]!.url.origin).toBe(
      overrideEndpoints ? DEFAULT_ENDPOINTS.consoleGateway : ENDPOINTS.consoleGateway,
    );
    expect(probe.describe).toHaveBeenCalledTimes(1);
  },
);

test.each([
  { authorizationUrl: "http://external.example/authorize" },
  { authorizationUrl: "https://user:secret@authorize.example/authorize" },
  { authorizationUrl: "https://authorize.example/authorize#fragment" },
  { authorizationUrl: "not-a-url" },
  { oauthBaseUrl: "http://external.example" },
  { oauthBaseUrl: "https://tokens.example/path" },
  { oauthBaseUrl: "https://tokens.example/?query=1" },
  { consoleGateway: "https://console.example/cli/api.json" },
  { consoleGateway: "http://external.example" },
  { consoleGateway: "" },
  { modelstudioHost: "" },
  { modelstudioHost: "https://pop.example" },
  { modelstudioHost: "pop.example/path" },
  { bailiancontrolHost: "user@control.example" },
  { consoleRegion: " " },
  { clientId: " " },
  { scope: " " },
])("非法 URL/hostname/地域/空覆盖在监听和请求前拒绝：%j", async (options) => {
  const listen = vi.spyOn(http.Server.prototype, "listen");
  const probe = launch(options);
  expect(await probe.outcome).toMatchObject({ exitCode: ExitCode.USAGE });
  expect(listen).not.toHaveBeenCalled();
  expect(probe.browser).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
});

test("线上首次登录零参数使用内置默认端点完成全链路", async () => {
  returnAccount = true;
  const probe = launch({}, { omitEndpoints: true });
  const { authUrl } = await finish(probe);
  const authorization = new URL(authUrl);
  expect(authorization.origin).toBe(new URL(ALIYUN_AUTHORIZATION_URL).origin);
  expect(authorization.searchParams.get("client_id")).toBe(ALIYUN_CLI_CLIENT_ID);
  expect(requests.map(({ url }) => url.origin)).toEqual([
    ALIYUN_OAUTH_BASE_URL,
    ALIYUN_OAUTH_BASE_URL,
    `https://${DEFAULT_ENDPOINTS.modelstudioHost}`,
    DEFAULT_ENDPOINTS.consoleGateway,
  ]);
  expect(probe.save).toHaveBeenCalledWith(
    expect.objectContaining({
      client_id: ALIYUN_CLI_CLIENT_ID,
      authorization_url: ALIYUN_AUTHORIZATION_URL,
      oauth_base_url: ALIYUN_OAUTH_BASE_URL,
      modelstudio_host: DEFAULT_ENDPOINTS.modelstudioHost,
      console_gateway: DEFAULT_ENDPOINTS.consoleGateway,
      console_region: "cn-beijing",
    }),
    expect.any(Object),
    "123456789012345678",
  );
  assertNoSecrets(probe);
  assertSignalCleanup(probe);
});

test.each([
  { modelstudioHost: undefined },
  { consoleGateway: undefined },
  { modelstudioHost: undefined, consoleGateway: undefined },
])("首次登录省略 POP/网关复用既有默认值，单独覆盖仍生效：%j", async (options) => {
  const probe = launch(options);
  await finish(probe);
  const modelstudioHost =
    "modelstudioHost" in options ? DEFAULT_ENDPOINTS.modelstudioHost : ENDPOINTS.modelstudioHost;
  const consoleGateway =
    "consoleGateway" in options ? DEFAULT_ENDPOINTS.consoleGateway : ENDPOINTS.consoleGateway;
  expect(requests.map((request) => request.url.pathname)).toEqual([
    "/v1/token",
    "/v1/exchange",
    "/modelstudio/cli/generateAccessToken",
    "/cli/api.json",
  ]);
  expect(requests[2]!.url.host).toBe(modelstudioHost);
  expect(new Headers(requests[2]!.init.headers).get("x-acs-security-token")).toBe(
    SECRETS.securityToken,
  );
  expect(requests[3]!.url.origin).toBe(consoleGateway);
  expect(new Headers(requests[3]!.init.headers).get("authorization")).toBe(
    `Bearer ${SECRETS.cliAccessToken}`,
  );
  expect(probe.save).toHaveBeenCalledTimes(1);
  const [profile, session] = probe.save.mock.calls[0]!;
  expect(profile).toMatchObject({
    modelstudio_host: modelstudioHost,
    console_gateway: consoleGateway,
  });
  expect(session.consoleTokens).toEqual({
    [consoleCredentialKey({ region: "cn-beijing", site: "domestic", gateway: consoleGateway })]: {
      token: SECRETS.cliAccessToken,
    },
  });
  assertNoSecrets(probe);
  assertSignalCleanup(probe);
});

test.each([true, false])(
  "dry-run 零秘密读取/监听/浏览器/请求/保存，允许缺端点 (%s)",
  async (omitEndpoints) => {
    const listen = vi.spyOn(http.Server.prototype, "listen");
    const input = new PassThrough();
    const probe = launch(
      { noBrowser: omitEndpoints },
      { dryRun: true, omitEndpoints, stdin: input },
    );
    expect(await probe.outcome).toBeUndefined();
    expect(input.listenerCount("data")).toBe(0);
    expect(probe.describe).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(probe.browser).not.toHaveBeenCalled();
    expect(probe.save).not.toHaveBeenCalled();
    expect(probe.stderr).toEqual([]);
    const data = JSON.parse(probe.stdout.join(""));
    expect(data.method).toBe("aliyun");
    expect(data.no_browser).toBe(omitEndpoints);
    expect(data.missing).toEqual([]);
    expect(data.plan.authorization_url).toBe(
      omitEndpoints ? ALIYUN_AUTHORIZATION_URL : ENDPOINTS.authorizationUrl,
    );
    expect(data.plan.modelstudio_host).toBe(
      omitEndpoints ? DEFAULT_ENDPOINTS.modelstudioHost : ENDPOINTS.modelstudioHost,
    );
    expect(data.plan.console_gateway).toBe(
      omitEndpoints ? DEFAULT_ENDPOINTS.consoleGateway : ENDPOINTS.consoleGateway,
    );
    expect(data.plan.client_id).toBe(ALIYUN_CLI_CLIENT_ID);
    expect(data.plan.scope).toBe(ALIYUN_CLI_SCOPE);
    expect(data.plan.oauth_base_url).toBe(
      omitEndpoints ? ALIYUN_OAUTH_BASE_URL : ENDPOINTS.oauthBaseUrl,
    );
    assertNoSecrets(probe);
    assertSignalCleanup(probe);
  },
);

test.each([
  [false, "en-US", "with a random loopback port"],
  [true, "en-US", "by pasting the callback URL without listening on a port"],
  [false, "zh-CN", "通过随机回环端口"],
  [true, "zh-CN", "通过粘贴回调 URL（不监听端口）"],
] as const)("OAuth 文本预览按模式显示回调方式 (%s, %s)", async (noBrowser, language, text) => {
  const probe = launch({ noBrowser }, { dryRun: true, output: "text", language });
  expect(await probe.outcome).toBeUndefined();
  expect(probe.stdout.join("")).toContain(text);
  if (noBrowser) expect(probe.stdout.join("")).not.toMatch(/random loopback port|随机回环端口/u);
  expect(probe.stderr).toEqual([]);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
});

test("预发 OAuth 首次登录预览列出预设端点和未确认的 Console 网关", async () => {
  const probe = launch({}, { dryRun: true, omitEndpoints: true, preControlPlane: {} });
  expect(await probe.outcome).toBeUndefined();
  expect(JSON.parse(probe.stdout.join(""))).toMatchObject({
    environment: "pre",
    missing: ["BAILIAN_PRE_CONSOLE_GATEWAY"],
    plan: {
      oauth_base_url: PRE_ALIYUN_OAUTH_BASE_URL,
      modelstudio_host: PRE_MODEL_STUDIO_HOST,
      bailiancontrol_host: PRE_BAILIAN_CONTROL_HOST,
    },
  });
  expect(probe.describe).not.toHaveBeenCalled();
  expect(probe.browser).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

test("预发 OAuth 登录绑定预设端点，不请求线上网关", async () => {
  const probe = launch(
    {},
    { omitEndpoints: true, preControlPlane: { consoleGateway: PRE_CONSOLE_GATEWAY } },
  );
  await finish(probe);
  expect(requests.map(({ url }) => url.origin)).toEqual([
    PRE_ALIYUN_OAUTH_BASE_URL,
    PRE_ALIYUN_OAUTH_BASE_URL,
    `https://${PRE_MODEL_STUDIO_HOST}`,
    PRE_CONSOLE_GATEWAY,
  ]);
  expect(probe.save).toHaveBeenCalledWith(
    expect.objectContaining({
      modelstudio_host: PRE_MODEL_STUDIO_HOST,
      console_gateway: PRE_CONSOLE_GATEWAY,
      bailiancontrol_host: PRE_BAILIAN_CONTROL_HOST,
    }),
    expect.any(Object),
    undefined,
  );
  assertNoSecrets(probe);
});

test.each([{}, { consoleGateway: PRE_CONSOLE_GATEWAY }])(
  "预发预检拒绝缺失网关或线上 OAuth 覆盖，零请求、零落盘 (%j)",
  async (preControlPlane) => {
    const listen = vi.spyOn(http.Server.prototype, "listen");
    const probe = launch(
      { oauthBaseUrl: ALIYUN_OAUTH_BASE_URL },
      { omitEndpoints: true, preControlPlane },
    );
    expect(await probe.outcome).toMatchObject({ exitCode: ExitCode.USAGE });
    expect(listen).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(probe.save).not.toHaveBeenCalled();
  },
);

test("dry-run 只对 HTTP loopback 端点放行，拒绝外部 HTTP", async () => {
  const probe = launch(
    {
      authorizationUrl: "http://127.0.0.1:43210/authorize",
      oauthBaseUrl: "http://localhost:43211",
      consoleGateway: "http://[::1]:43212",
    },
    { dryRun: true },
  );
  expect(await probe.outcome).toBeUndefined();
  expect(JSON.parse(probe.stdout.join("")).plan).toMatchObject({
    authorization_url: "http://127.0.0.1:43210/authorize",
    oauth_base_url: "http://localhost:43211",
    console_gateway: "http://[::1]:43212",
  });
  const invalid = launch({ consoleGateway: "http://external.example" }, { dryRun: true });
  expect(await invalid.outcome).toMatchObject({ exitCode: ExitCode.USAGE });
  expect(fetchMock).not.toHaveBeenCalled();
});

test("国内线上 dry-run plan 保持既有字段形状（回归基线）", async () => {
  const probe = launch({}, { dryRun: true });
  expect(await probe.outcome).toBeUndefined();
  expect(JSON.parse(probe.stdout.join(""))).toEqual({
    action: "auth.login",
    method: "aliyun",
    config: "oauth-test",
    no_browser: false,
    plan: {
      client_id: ALIYUN_CLI_CLIENT_ID,
      scope: ALIYUN_CLI_SCOPE,
      oauth_base_url: ENDPOINTS.oauthBaseUrl,
      authorization_url: ENDPOINTS.authorizationUrl,
      modelstudio_host: ENDPOINTS.modelstudioHost,
      console_gateway: ENDPOINTS.consoleGateway,
      bailiancontrol_host: ENDPOINTS.bailiancontrolHost,
      console_region: "cn-beijing",
      console_enabled: true,
      openapi_enabled: true,
    },
    missing: [],
  });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
});

test("国际站线上 dry-run 零参数给出内置端点与 ap-southeast-1", async () => {
  const probe = launch({ consoleSite: "international" }, { dryRun: true, omitEndpoints: true });
  expect(await probe.outcome).toBeUndefined();
  const data = JSON.parse(probe.stdout.join(""));
  expect(data.missing).toEqual([]);
  expect(data.plan).toEqual({
    client_id: INTL_ALIYUN_CLI_CLIENT_ID,
    scope: ALIYUN_CLI_SCOPE,
    oauth_base_url: INTL_ALIYUN_OAUTH_BASE_URL,
    authorization_url: INTL_ALIYUN_AUTHORIZATION_URL,
    modelstudio_host: INTL_DEFAULT_ENDPOINTS.modelstudioHost,
    console_gateway: INTL_DEFAULT_ENDPOINTS.consoleGateway,
    console_region: "ap-southeast-1",
    console_site: "international",
    console_enabled: true,
    openapi_enabled: true,
  });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
});

test("国际站线上 OAuth 登录绑定国际线上端点，不请求国内或预发网关", async () => {
  const probe = launch({ consoleSite: "international" }, { omitEndpoints: true });
  const { authUrl } = await finish(probe);
  expect(new URL(authUrl).origin).toBe(new URL(INTL_ALIYUN_AUTHORIZATION_URL).origin);
  expect(new URL(authUrl).searchParams.get("client_id")).toBe(INTL_ALIYUN_CLI_CLIENT_ID);
  expect(requests.map(({ url }) => url.origin)).toEqual([
    INTL_ALIYUN_OAUTH_BASE_URL,
    INTL_ALIYUN_OAUTH_BASE_URL,
    `https://${INTL_DEFAULT_ENDPOINTS.modelstudioHost}`,
    INTL_DEFAULT_ENDPOINTS.consoleGateway,
  ]);
  expect(probe.save).toHaveBeenCalledWith(
    expect.objectContaining({
      client_id: INTL_ALIYUN_CLI_CLIENT_ID,
      authorization_url: INTL_ALIYUN_AUTHORIZATION_URL,
      oauth_base_url: INTL_ALIYUN_OAUTH_BASE_URL,
      console_site: "international",
      console_region: "ap-southeast-1",
      modelstudio_host: INTL_DEFAULT_ENDPOINTS.modelstudioHost,
      console_gateway: INTL_DEFAULT_ENDPOINTS.consoleGateway,
    }),
    expect.any(Object),
    undefined,
  );
  assertNoSecrets(probe);
  assertSignalCleanup(probe);
});

test("国际预发 live 缺网关时阻断，零监听零请求零落盘", async () => {
  const listen = vi.spyOn(http.Server.prototype, "listen");
  const probe = launch(
    { consoleSite: "international" },
    { omitEndpoints: true, preControlPlane: {} },
  );
  expect(await probe.outcome).toMatchObject({
    exitCode: ExitCode.USAGE,
    message: expect.stringContaining(
      "Set BAILIAN_PRE_CONSOLE_GATEWAY to the confirmed international pre-release CLI gateway",
    ),
  });
  expect(listen).not.toHaveBeenCalled();
  expect(probe.browser).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
});

test("国际预发 OAuth 登录绑定国际预设端点，不请求国内或线上网关", async () => {
  const probe = launch(
    { consoleSite: "international" },
    { omitEndpoints: true, preControlPlane: { consoleGateway: PRE_INTL_CONSOLE_GATEWAY } },
  );
  const { authUrl } = await finish(probe);
  expect(new URL(authUrl).origin).toBe(new URL(PRE_INTL_ALIYUN_AUTHORIZATION_URL!).origin);
  expect(requests.map(({ url }) => url.origin)).toEqual([
    PRE_INTL_ALIYUN_OAUTH_BASE_URL,
    PRE_INTL_ALIYUN_OAUTH_BASE_URL,
    `https://${PRE_INTL_MODEL_STUDIO_HOST}`,
    PRE_INTL_CONSOLE_GATEWAY,
  ]);
  expect(probe.save).toHaveBeenCalledWith(
    expect.objectContaining({
      client_id: PRE_INTL_ALIYUN_CLI_CLIENT_ID,
      console_site: "international",
      console_region: "ap-southeast-1",
      modelstudio_host: PRE_INTL_MODEL_STUDIO_HOST,
      console_gateway: PRE_INTL_CONSOLE_GATEWAY,
      bailiancontrol_host: PRE_INTL_BAILIAN_CONTROL_HOST,
    }),
    expect.any(Object),
    undefined,
  );
  assertNoSecrets(probe);
});

test("国际预发 dry-run 离线计入缺失网关，给出内置 clientId 与 ap-southeast-1", async () => {
  const probe = launch(
    { consoleSite: "international" },
    { dryRun: true, omitEndpoints: true, preControlPlane: {} },
  );
  expect(await probe.outcome).toBeUndefined();
  const data = JSON.parse(probe.stdout.join(""));
  expect(data.environment).toBe("pre");
  expect(data.missing).toEqual(["BAILIAN_PRE_CONSOLE_GATEWAY"]);
  expect(data.plan).toMatchObject({
    client_id: PRE_INTL_ALIYUN_CLI_CLIENT_ID,
    scope: ALIYUN_CLI_SCOPE,
    console_region: "ap-southeast-1",
    console_site: "international",
    console_enabled: true,
    openapi_enabled: true,
  });
  expect(data.plan.authorization_url).toBe(PRE_INTL_ALIYUN_AUTHORIZATION_URL);
  expect(data.plan.oauth_base_url).toBe(PRE_INTL_ALIYUN_OAUTH_BASE_URL);
  expect(data.plan.modelstudio_host).toBe(PRE_INTL_MODEL_STUDIO_HOST);
  expect(data.plan.bailiancontrol_host).toBe(PRE_INTL_BAILIAN_CONTROL_HOST);
  expect(data.plan.console_gateway).toBeUndefined();
  expect(probe.describe).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
});

test("国际预发 dry-run 配齐可信网关后 missing 为空", async () => {
  const probe = launch(
    { consoleSite: "international" },
    {
      dryRun: true,
      omitEndpoints: true,
      preControlPlane: { consoleGateway: PRE_INTL_CONSOLE_GATEWAY },
    },
  );
  expect(await probe.outcome).toBeUndefined();
  const data = JSON.parse(probe.stdout.join(""));
  expect(data.missing).toEqual([]);
  expect(data.plan.console_gateway).toBe(PRE_INTL_CONSOLE_GATEWAY);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(probe.save).not.toHaveBeenCalled();
});

test("dry-run 地域缺省按 site 推导，显式覆盖切换默认 POP/网关但不改 OAuth 端点", async () => {
  const domestic = launch({}, { dryRun: true, omitEndpoints: true });
  expect(await domestic.outcome).toBeUndefined();
  const domesticPlan = JSON.parse(domestic.stdout.join("")).plan;
  expect(domesticPlan.console_region).toBe("cn-beijing");
  expect(domesticPlan.modelstudio_host).toBe(DEFAULT_ENDPOINTS.modelstudioHost);
  expect(domesticPlan.console_gateway).toBe(DEFAULT_ENDPOINTS.consoleGateway);

  const overridden = launch(
    { consoleRegion: "ap-southeast-1" },
    { dryRun: true, omitEndpoints: true },
  );
  expect(await overridden.outcome).toBeUndefined();
  const overriddenPlan = JSON.parse(overridden.stdout.join("")).plan;
  expect(overriddenPlan.console_region).toBe("ap-southeast-1");
  expect(overriddenPlan.modelstudio_host).toBe("modelstudio.ap-southeast-1.aliyuncs.com");
  expect(overriddenPlan.console_gateway).toBe("https://modelstudio-cs.console.aliyun.com");
  expect(overriddenPlan.oauth_base_url).toBe(domesticPlan.oauth_base_url);
  expect(overriddenPlan).not.toHaveProperty("console_site");
  expect(fetchMock).not.toHaveBeenCalled();
});

test("线上国内显式地域覆盖落盘与网关路由，OAuth 换票端点不随 region 变化", async () => {
  const probe = launch({ consoleRegion: "ap-southeast-1" });
  await finish(probe);
  expect(requests[0]!.url.origin).toBe(ENDPOINTS.oauthBaseUrl);
  expect(requests[1]!.url.origin).toBe(ENDPOINTS.oauthBaseUrl);
  expect(requests[2]!.url.host).toBe(ENDPOINTS.modelstudioHost);
  const gateway = requests[3]!;
  expect(gateway.url.origin).toBe(ENDPOINTS.consoleGateway);
  expect(gateway.url.searchParams.get("action")).toBe("IntlBroadScopeAspnGateway");
  expect(new URLSearchParams(stringBody(gateway.init.body)).get("region")).toBe("ap-southeast-1");
  const [profile, session] = probe.save.mock.calls[0]!;
  expect(profile.console_region).toBe("ap-southeast-1");
  expect(profile).not.toHaveProperty("console_site");
  expect(session.consoleTokens).toEqual({
    [consoleCredentialKey({
      region: "ap-southeast-1",
      site: "domestic",
      gateway: ENDPOINTS.consoleGateway,
    })]: { token: SECRETS.cliAccessToken },
  });
  assertNoSecrets(probe);
});

test("跨站点重登不复用旧站点 Profile，按全新登录使用内置默认", async () => {
  const previous: AliyunOAuthProfile = {
    client_id: "intl-stored-client",
    scope: "openid",
    authorization_url: "https://intl-authorize.example/authorize",
    oauth_base_url: "https://intl-oauth.example",
    modelstudio_host: "intl-pop.example",
    console_gateway: "https://intl-console.example",
    console_region: "ap-southeast-1",
    console_site: "international",
    session_ref: "test-session-reference",
    console_enabled: true,
    openapi_enabled: true,
  };
  const probe = launch({ consoleSite: "domestic" }, { omitEndpoints: true, previous });
  const { authUrl } = await finish(probe);
  expect(new URL(authUrl).searchParams.get("client_id")).toBe(ALIYUN_CLI_CLIENT_ID);
  expect(probe.describe).toHaveBeenCalledTimes(1);
  const [profile] = probe.save.mock.calls[0]!;
  expect(profile).toMatchObject({
    client_id: ALIYUN_CLI_CLIENT_ID,
    authorization_url: ALIYUN_AUTHORIZATION_URL,
    oauth_base_url: ALIYUN_OAUTH_BASE_URL,
    console_region: "cn-beijing",
  });
  expect(profile).not.toHaveProperty("console_site");
  assertNoSecrets(probe);
});
