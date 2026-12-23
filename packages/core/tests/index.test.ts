import { httpTransport } from "../src/client/transport.ts";
import { expect, expectTypeOf, test } from "vite-plus/test";
import type { BailianControlAuth, Identity, Settings } from "../src/index.ts";
import {
  BailianError,
  Client,
  ExitCode,
  callConsoleGateway,
  anonymousConsoleCall,
  mapApiError,
  request,
  sourceConfig,
  sandboxEndpoint,
  sandboxInstanceActionPath,
  sandboxInstancePath,
  sandboxTemplateBuildStatusPath,
  sandboxTemplatePath,
} from "../src/index.ts";
import { parseConfigFile } from "../src/config/schema.ts";
import { enterIsolatedHome } from "./helpers/isolation.ts";
import {
  parseBooleanValue,
  resolveBooleanFlag,
  resolveWatermark,
} from "../src/utils/boolean-flag.ts";

function testDeps(identity: Partial<Identity> = {}): {
  identity: Identity;
  settings: Settings;
} {
  return {
    identity: {
      binName: "bl",
      version: "0.0.0-test",
      npmPackage: "bailian-cli",
      clientName: "bailian-cli",
      ...identity,
    },
    settings: {
      output: "json",
      outputExplicit: true,
      timeout: 30,
      watermark: true,
      verbose: false,
      quiet: true,
      dryRun: false,
      telemetry: true,
    },
  };
}

test("BailianControlAuth keeps the SDK connection fields required", () => {
  expectTypeOf<BailianControlAuth>().toExtend<{
    identity: Identity;
    settings: Settings;
    baseUrl: string;
  }>();
});

test("BailianError carries exitCode and hint", () => {
  const err = new BailianError("nope", ExitCode.AUTH, "do this");
  expect(err.name).toBe("BailianError");
  expect(err.exitCode).toBe(ExitCode.AUTH);
  expect(err.hint).toBe("do this");
  expect(err.toJSON()).toEqual({
    error: { code: ExitCode.AUTH, message: "nope", hint: "do this" },
  });
});

test("mapApiError keeps server message verbatim and surfaces metadata via err.api", () => {
  const err = mapApiError(401, { error: { message: "bad key" } });
  expect(err).toBeInstanceOf(BailianError);
  expect(err.exitCode).toBe(ExitCode.GENERAL);
  expect(err.message).toBe("bad key");
  expect(err.api?.httpStatus).toBe(401);
  expect(err.api?.apiCode).toBeUndefined();
  expect(err.api?.requestId).toBeUndefined();
});

test("mapApiError captures apiCode and request_id when present", () => {
  const err = mapApiError(429, {
    error: { message: "too many", type: "Throttling" },
    request_id: "req-abc-123",
  });
  expect(err.exitCode).toBe(ExitCode.GENERAL);
  expect(err.message).toBe("too many");
  expect(err.api).toEqual({
    httpStatus: 429,
    apiCode: "Throttling",
    requestId: "req-abc-123",
  });
});

test("mapApiError captures Sandbox numeric code and requestID", () => {
  const err = mapApiError(400, {
    code: 100004,
    message: "参数缺失",
    requestID: "sandbox-request-id",
  });
  expect(err.message).toBe("参数缺失");
  expect(err.api).toEqual({
    httpStatus: 400,
    apiCode: "100004",
    requestId: "sandbox-request-id",
  });
});

test("mapApiError preserves AgentStudio nested error codes and server messages", () => {
  for (const apiCode of ["11800016", 11800016]) {
    const error = mapApiError(400, {
      error: { code: apiCode, message: "invalid webhook request" },
      request_id: "webhook-request-id",
    });
    expect(error.exitCode).toBe(ExitCode.GENERAL);
    expect(error.message).toBe("invalid webhook request");
    expect(error.api).toEqual({
      httpStatus: 400,
      apiCode: "11800016",
      requestId: "webhook-request-id",
    });
  }
});

test("Sandbox endpoint builders fix cn-beijing and encode path identifiers", () => {
  expect(sandboxEndpoint("ws-test", "/sandboxes")).toBe(
    "https://ws-test.cn-beijing.maas.aliyuncs.com/api/v1/agentstudio/sandbox/sandboxes",
  );
  expect(sandboxInstancePath("sandbox/a b")).toBe("/sandboxes/sandbox%2Fa%20b");
  expect(sandboxInstanceActionPath("sandbox/a b", "connect")).toBe(
    "/sandboxes/sandbox%2Fa%20b/connect",
  );
  expect(sandboxTemplatePath("template/a b")).toBe("/templates/template%2Fa%20b");
  expect(sandboxTemplateBuildStatusPath("template/a", "build b")).toBe(
    "/templates/template%2Fa/builds/build%20b/status",
  );
});

test("Client sends Sandbox REST requests with Bearer auth and no E2B API key", async () => {
  const originalFetch = httpTransport.fetch;
  let requestHeaders: RequestInit["headers"];
  httpTransport.fetch = async (_input, init) => {
    requestHeaders = init?.headers;
    return new Response(JSON.stringify({ sandboxID: "sandbox-test" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const deps = testDeps();
    const client = new Client({
      ...deps,
      baseUrl: "https://dashscope.aliyuncs.com",
      apiCred: {
        token: "bailian-api-key",
        baseUrl: "https://dashscope.aliyuncs.com",
        source: "flag",
      },
    });
    await client.requestJson({
      path: sandboxEndpoint("ws-test", "/sandboxes/sandbox-test"),
      method: "GET",
    });

    const headers = new Headers(requestHeaders);
    expect(headers.get("Authorization")).toBe("Bearer bailian-api-key");
    expect(headers.has("X-API-Key")).toBe(false);
  } finally {
    httpTransport.fetch = originalFetch;
  }
});

test("Client.url evaluates a service default only when the shared origin was not configured", () => {
  const deps = testDeps();
  const defaultClient = new Client({
    ...deps,
    baseUrl: "https://dashscope.aliyuncs.com",
    baseUrlIsDefault: true,
  });
  const configuredClient = new Client({
    ...deps,
    baseUrl: "https://dashscope.aliyuncs.com",
    baseUrlIsDefault: false,
  });
  expect(defaultClient.url("/service")).toBe("https://dashscope.aliyuncs.com/service");
  expect(defaultClient.url("/service", () => "https://workspace.example.test")).toBe(
    "https://workspace.example.test/service",
  );
  expect(
    configuredClient.url("/service", () => {
      throw new Error("A configured origin must not require a workspace default.");
    }),
  ).toBe("https://dashscope.aliyuncs.com/service");
});

test("BailianError propagates cause via options-bag and exposes it in toJSON", () => {
  const root = Object.assign(new Error("getaddrinfo ENOTFOUND example.invalid"), {
    code: "ENOTFOUND",
  });
  const err = new BailianError("Network request failed: ENOTFOUND", ExitCode.NETWORK, "hint", {
    cause: root,
  });
  expect(err.cause).toBe(root);
  expect(err.toJSON()).toEqual({
    error: {
      code: ExitCode.NETWORK,
      message: "Network request failed: ENOTFOUND",
      hint: "hint",
      cause: { message: root.message, code: "ENOTFOUND" },
    },
  });
});

test("toJSON splits service-error metadata into structured fields", () => {
  const err = mapApiError(404, {
    error: {
      message: "The model `qwen3.7` does not exist",
      type: "invalid_request_error",
    },
    request_id: "c55e1acc",
  });
  expect(err.toJSON()).toEqual({
    error: {
      code: ExitCode.GENERAL,
      message: "The model `qwen3.7` does not exist",
      http_status: 404,
      api_code: "invalid_request_error",
      request_id: "c55e1acc",
    },
  });
});

test.each(["bl", "kscli"])("Console sends the Dash source object for %s", async (binName) => {
  const isolated = enterIsolatedHome();
  const { identity, settings } = testDeps({ binName, version: "2.4.1-beta.3" });
  const originalFetch = httpTransport.fetch;
  const requests: RequestInit[] = [];
  httpTransport.fetch = async (_url, init) => {
    requests.push(init!);
    return Response.json({ data: { success: true } });
  };
  try {
    const client = new Client({
      identity,
      settings,
      baseUrl: "https://dashscope-intl.aliyuncs.com",
      consoleCred: {
        token: "private",
        source: "flag",
        region: "cn-beijing",
        site: "domestic",
        switchAgent: 123,
      },
    });
    const authenticated = client.console;
    await authenticated("test.api", { cornerstoneParam: { custom: "value", cli: "stale" } });
    const catalog = client.consoleAnonymous;
    await catalog("test.catalog", {});
    await catalog("test.train", {}, { followModelRegion: true });
  } finally {
    httpTransport.fetch = originalFetch;
    isolated.restore();
  }
  expect(requests).toHaveLength(3);
  expect(new Headers(requests[0]!.headers).get("authorization")).toBe("Bearer private");
  expect(
    requests.slice(1).map((req) => new URLSearchParams(req.body as string).get("region")),
  ).toEqual(["cn-beijing", "ap-southeast-1"]);
  for (const request of requests.slice(1)) {
    expect(new Headers(request.headers).has("authorization")).toBe(false);
  }
  const parameters = requests.map((request) => {
    expect(new Headers(request.headers).has("x-dashscope-source-config")).toBe(false);
    return JSON.parse(new URLSearchParams(request.body as string).get("params")!).Data
      .cornerstoneParam;
  });
  expect(parameters[0]).toMatchObject({ switchAgent: 123, custom: "value" });
  for (const param of parameters) {
    expect(param.cli).toEqual(JSON.parse(sourceConfig(identity)));
  }
});

test("callConsoleGateway emits injected diagnostics without printing request payload", async () => {
  const originalFetch = httpTransport.fetch;
  const originalWrite = process.stderr.write.bind(process.stderr);
  let stderr = "";
  let requestBody: string | undefined;
  const diagnostics: unknown[] = [];

  httpTransport.fetch = async (_url, init) => {
    requestBody = init?.body as string | undefined;
    return new Response(JSON.stringify({ data: { success: true, value: "response-body" } }), {
      status: 200,
      statusText: "OK",
      headers: { "Content-Type": "application/json" },
    });
  };
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;

  try {
    await callConsoleGateway(
      {
        region: "ap-southeast-1",
        site: "international",
        switchAgent: 123,
        token: "token",
      },
      30,
      {
        api: "test.api",
        data: { workspaceId: "ws-1", cornerstoneParam: { custom: "value" } },
      },
      { debug: (diagnostic) => diagnostics.push(diagnostic) },
    );
  } finally {
    httpTransport.fetch = originalFetch;
    process.stderr.write = originalWrite;
  }

  expect(requestBody).toBeDefined();
  const params = new URLSearchParams(requestBody).get("params");
  expect(params).toContain('"workspaceId":"ws-1"');
  expect(params).toContain('"switchAgent":123');
  expect(params).toContain('"custom":"value"');
  expect(stderr).toBe("");
  expect(diagnostics).toMatchObject([
    { details: { method: "POST", api: "test.api" } },
    { details: { status: 200 } },
  ]);
  expect(JSON.stringify(diagnostics)).not.toContain("response-body");
});

test("anonymousConsoleCall forwards injected diagnostics to the gateway", async () => {
  const originalFetch = httpTransport.fetch;
  const diagnostics: unknown[] = [];

  httpTransport.fetch = async () =>
    new Response(JSON.stringify({ data: { success: true } }), {
      status: 200,
      statusText: "OK",
    });

  try {
    const settings = testDeps().settings;
    await anonymousConsoleCall(settings, {
      debug: (diagnostic) => diagnostics.push(diagnostic),
    })("test.api", {});
  } finally {
    httpTransport.fetch = originalFetch;
  }

  expect(diagnostics).toHaveLength(2);
  expect(diagnostics).toMatchObject([
    { details: { method: "POST", api: "test.api" } },
    { details: { status: 200 } },
  ]);
  expect(JSON.stringify(diagnostics)).not.toContain("params");
});

test("callConsoleGateway keeps readable message and raw gateway response separately", async () => {
  const originalFetch = httpTransport.fetch;
  const originalWrite = process.stderr.write.bind(process.stderr);
  const responseBody = {
    data: {
      success: false,
      errorCode: "BailianGateway.Team.NotAuthorised",
      errorMsg: "team not authorised",
      requestId: "inner-request-fixture",
    },
  };

  httpTransport.fetch = async () =>
    new Response(JSON.stringify(responseBody), {
      status: 200,
      statusText: "OK",
      headers: { "Content-Type": "application/json" },
    });

  process.stderr.write = (() => true) as typeof process.stderr.write;

  try {
    await expect(
      callConsoleGateway({ region: "cn-beijing", site: "domestic", token: "token" }, 30, {
        api: "test.api",
        data: {},
      }),
    ).rejects.toMatchObject({
      message: "team not authorised (HTTP 200; code=BailianGateway.Team.NotAuthorised)",
      api: {
        httpStatus: 200,
        apiCode: "BailianGateway.Team.NotAuthorised",
        requestId: "inner-request-fixture",
      },
      rawResponse: JSON.stringify(responseBody),
      exitCode: ExitCode.GENERAL,
    });
  } finally {
    httpTransport.fetch = originalFetch;
    process.stderr.write = originalWrite;
  }
});

test("request uses injected client identity for User-Agent", async () => {
  const originalFetch = httpTransport.fetch;
  let userAgent: string | undefined;

  httpTransport.fetch = async (_url, init) => {
    const headers = init?.headers as Record<string, string> | undefined;
    userAgent = headers?.["User-Agent"];
    return new Response("{}", { status: 200 });
  };

  try {
    await request(testDeps({ clientName: "test-client", version: "9.8.7" }), {
      url: "https://example.test",
    });
  } finally {
    httpTransport.fetch = originalFetch;
  }

  expect(userAgent).toBe("test-client/9.8.7");
});

test("request propagates caller AbortSignal to fetch", async () => {
  const originalFetch = httpTransport.fetch;
  const controller = new AbortController();
  let fetchSignal: AbortSignal | undefined;
  let resolveFetch: ((response: Response) => void) | undefined;
  const fetchStarted = new Promise<void>((resolve) => {
    httpTransport.fetch = async (_url, init) => {
      fetchSignal = init?.signal as AbortSignal | undefined;
      resolve();
      return await new Promise<Response>((resolveResponse) => {
        resolveFetch = resolveResponse;
      });
    };
  });

  const requestPromise = request(testDeps(), {
    url: "https://example.test",
    signal: controller.signal,
  });
  try {
    await fetchStarted;
    expect(fetchSignal).toBeDefined();
    expect(fetchSignal?.aborted).toBe(false);
    controller.abort();
    expect(fetchSignal?.aborted).toBe(true);
    resolveFetch?.(new Response("{}", { status: 200 }));
    await requestPromise;
  } finally {
    httpTransport.fetch = originalFetch;
  }
});

test("resolveWatermark uses flag or defaults to true", () => {
  expect(resolveWatermark("false")).toBe(false);
  expect(resolveWatermark("true")).toBe(true);
  expect(resolveWatermark(undefined)).toBe(true);
  expect(resolveWatermark(undefined, false)).toBe(false);
  expect(resolveWatermark("true", false)).toBe(true);
  expect(resolveWatermark("false", true)).toBe(false);
});

test("resolveBooleanFlag uses flag or defaultWhenUnset", () => {
  expect(resolveBooleanFlag("false", true, "prompt-extend")).toBe(false);
  expect(resolveBooleanFlag(undefined, true, "prompt-extend")).toBe(true);
  expect(resolveBooleanFlag(undefined, undefined, "prompt-extend")).toBeUndefined();
});

test("parseBooleanValue accepts only true and false strings (case-insensitive)", () => {
  expect(parseBooleanValue("true")).toBe(true);
  expect(parseBooleanValue("FALSE")).toBe(false);
  expect(() => parseBooleanValue("1")).toThrow(BailianError);
  expect(() => parseBooleanValue("yes")).toThrow(BailianError);
  expect(() => parseBooleanValue("maybe")).toThrow(BailianError);
});

test("parseConfigFile ignores obsolete region field", () => {
  const f = parseConfigFile({ region: "intl" });
  expect("region" in f).toBe(false);
});

test("parseConfigFile accepts only supported languages", () => {
  expect(parseConfigFile({ language: "zh-CN" }).language).toBe("zh-CN");
  expect(parseConfigFile({ language: "fr-FR" }).language).toBeUndefined();
});

test("parseConfigFile accepts only well-formed http(s) base_url", () => {
  expect(parseConfigFile({ base_url: "https://dashscope.aliyuncs.com" }).base_url).toBe(
    "https://dashscope.aliyuncs.com",
  );
  expect(parseConfigFile({ base_url: "http://localhost:8080" }).base_url).toBe(
    "http://localhost:8080",
  );
  expect(
    parseConfigFile({ base_url: "https://proxy.example.com/team/compatible-mode/v1?x=1#y" })
      .base_url,
  ).toBe("https://proxy.example.com");
  // Previously accepted because the value merely "starts with http".
  expect(parseConfigFile({ base_url: "httpfoo://evil" }).base_url).toBeUndefined();
  expect(parseConfigFile({ base_url: "not a url" }).base_url).toBeUndefined();
});
