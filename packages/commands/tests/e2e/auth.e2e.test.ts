import { httpTransport } from "bailian-cli-core";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { createServer, type Server } from "http";
import { tmpdir } from "os";
import { join } from "path";
import { Readable } from "node:stream";
import { execFile, type ExecFileException } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { readConfigFile, readConfigProfiles, writeConfigFile } from "bailian-cli-core";
import { buildIsolatedCliEnv, withIsolatedHome } from "e2e/isolation";
import {
  isDashScopeE2EReady,
  isOpenApiE2EReady,
  makeE2eOutputDir,
  parseStdoutJson,
  runCommandHelp,
  runCommandE2e,
  runCommandInProcess,
} from "./helpers.ts";
import { AUTH_ROUTES, TEXT_CHAT_ROUTES } from "./topic-routes.ts";
import { E2E_HARNESS_IDENTITY } from "./harness/identity.ts";

/** Auth E2E：本地参数/持久化契约默认执行；真实鉴权请求按对应 readiness gate 执行。 */

let modelsServer: Server;
let modelsOrigin: string;

beforeAll(async () => {
  modelsServer = createServer((request, response) => {
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    const isNativeModels =
      requestUrl.pathname === "/api/v1/models" &&
      requestUrl.searchParams.get("page_no") === "1" &&
      requestUrl.searchParams.get("page_size") === "1";
    const isCompatibleModels =
      requestUrl.pathname === "/compatible-mode/v1/models" && requestUrl.search === "";
    if (request.method !== "GET" || (!isNativeModels && !isCompatibleModels)) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: "NotFound", message: "models route required" }));
      return;
    }
    if (request.headers.authorization === "Bearer sk-rejected-placeholder") {
      response.writeHead(401, {
        "content-type": "application/json",
        "x-request-id": "req-auth-rejected",
      });
      response.end(JSON.stringify({ code: "InvalidApiKey", message: "invalid key" }));
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ model: "qwen-plus" }] }));
  });
  await new Promise<void>((resolveListen) => modelsServer.listen(0, "127.0.0.1", resolveListen));
  const address = modelsServer.address();
  if (!address || typeof address === "string") throw new Error("models server did not start");
  modelsOrigin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolveClose) => modelsServer.close(() => resolveClose()));
});

describe("e2e: auth", () => {
  test("auth 分组帮助保留既有子命令且不再暴露旧 aliyun 根入口", async () => {
    const result = await runCommandHelp(AUTH_ROUTES, ["auth", "--help"]);
    expect(result.exitCode, result.stderr).toBe(0);
    for (const command of ["auth login", "auth status", "auth logout"])
      expect(result.stderr).toContain(command);
    expect(result.stderr).not.toContain("--login");
  });

  test("旧入口 auth --login aliyun 已移除，按用法错误退出", async () => {
    const result = await runCommandE2e(AUTH_ROUTES, ["auth", "--login", "aliyun"]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
  });

  test("aliyun dry-run 零参数返回内置线上计划", async () => {
    const result = await runCommandInProcess(AUTH_ROUTES, [
      "auth",
      "login",
      "--oauth",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      method: string;
      plan: {
        client_id: string;
        scope: string;
        authorization_url: string;
        oauth_base_url: string;
        modelstudio_host: string;
        console_gateway: string;
      };
      missing: string[];
    }>(result.stdout);
    expect(data.method).toBe("aliyun");
    expect(data.plan.client_id).toBe("4001958595402383681");
    expect(data.plan.scope).toBe("openid /internal/bailian/cli");
    expect(data.plan.authorization_url).toBe("https://signin.aliyun.com/oauth2/v1/auth");
    expect(data.plan.oauth_base_url).toBe("https://oauth.aliyun.com");
    expect(data.plan.modelstudio_host).toBe("modelstudio.cn-beijing.aliyuncs.com");
    expect(data.plan.console_gateway).toBe("https://bailian-cs.console.aliyun.com");
    expect(data.missing).toEqual([]);
  });

  test("aliyun dry-run 显式授权地址与客户端 ID 覆盖内置默认", async () => {
    const result = await runCommandInProcess(AUTH_ROUTES, [
      "auth",
      "login",
      "--oauth",
      "--client-id",
      "override-client",
      "--authorization-url",
      "https://signin.example/oauth2/v1/auth",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      plan: { client_id: string; authorization_url: string };
      missing: string[];
    }>(result.stdout);
    expect(data.plan.client_id).toBe("override-client");
    expect(data.plan.authorization_url).toBe("https://signin.example/oauth2/v1/auth");
    expect(data.missing).toEqual([]);
  });

  test("auth login --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(AUTH_ROUTES, ["auth", "login", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/login|api-key/i);
    expect(stderr).toMatch(/--console-site.*ordinary API key/i);
    expect(stderr).toMatch(/subscription plans.*--api-key/i);
    expect(stderr).toMatch(/--open-api/);
    expect(stderr).toContain("--no-browser");
    expect(stderr).toContain("--token-stdin");
    expect(stderr).toContain("--console-region");
    expect(stderr).toContain("bl auth login --oauth\n");
    expect(stderr).not.toContain("bl auth login --oauth --console-site domestic");
    expect(stderr).toContain("bl auth login --console\n");
    expect(stderr).not.toContain("bl auth login --console --console-site domestic");
  });

  test("auth login 一次只能选择一种登录模式", async () => {
    const { stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "login",
      "--console",
      "--api-key",
      "sk-e2e-placeholder",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Choose exactly one login mode/);
  });

  test.each([["--api-key", "sk-e2e-placeholder"], ["--console"], ["--open-api"]])(
    "auth login --oauth 与其它模式互斥 (%s)",
    async (...extra) => {
      const { stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
        "auth",
        "login",
        "--oauth",
        ...extra,
      ]);
      expect(exitCode).toBe(2);
      expect(stderr).toMatch(/Choose exactly one login mode/);
    },
  );

  test.each([
    ["--client-id", "test-client"],
    ["--scope", "openid"],
    ["--oauth-base-url", "https://oauth.example"],
    ["--authorization-url", "https://signin.example/oauth2/v1/auth"],
    ["--modelstudio-host", "modelstudio.example"],
    ["--console-gateway", "https://console.example"],
    ["--bailiancontrol-host", "control.example"],
  ])("OAuth 专属参数脱离 --oauth 报用法错误 (%s)", async (...extra) => {
    const { stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, ["auth", "login", ...extra]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/only with --oauth/);
  });

  test("auth login --oauth 允许 --console-region 与 --console-site，dry-run 按显式地域落计划", async () => {
    const result = await runCommandInProcess(AUTH_ROUTES, [
      "auth",
      "login",
      "--oauth",
      "--console-region",
      "ap-southeast-1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      plan: { console_region: string; modelstudio_host: string; console_gateway: string };
    }>(result.stdout);
    expect(data.plan.console_region).toBe("ap-southeast-1");
    expect(data.plan.modelstudio_host).toBe("modelstudio.ap-southeast-1.aliyuncs.com");
    expect(data.plan.console_gateway).toBe("https://modelstudio-cs.console.aliyun.com");
  });

  test("国际站线上 OAuth：--oauth --console-site international dry-run 给出内置线上端点", async () => {
    const result = await runCommandInProcess(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--oauth",
        "--console-site",
        "international",
        "--dry-run",
        "--output",
        "json",
      ],
      { BAILIAN_PRE: "0" },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      plan: {
        client_id: string;
        console_region: string;
        console_site: string;
        authorization_url: string;
        oauth_base_url: string;
        modelstudio_host: string;
        console_gateway: string;
      };
      missing: string[];
    }>(result.stdout);
    expect(data.plan.client_id).toBe("4102369295402391842");
    expect(data.plan.console_region).toBe("ap-southeast-1");
    expect(data.plan.console_site).toBe("international");
    expect(data.plan.authorization_url).toBe("https://signin.alibabacloud.com/oauth2/v1/auth");
    expect(data.plan.oauth_base_url).toBe("https://oauth.alibabacloud.com");
    expect(data.plan.modelstudio_host).toBe("modelstudio.ap-southeast-1.aliyuncs.com");
    expect(data.plan.console_gateway).toBe("https://bailian-singapore-cs.alibabacloud.com");
    expect(data.missing).toEqual([]);
  });

  test("国际预发：缺网关 live 阻断，dry-run 离线列出缺失项，配齐网关后 missing 为空", async () => {
    const live = await runCommandInProcess(
      AUTH_ROUTES,
      ["auth", "login", "--oauth", "--console-site", "international", "--output", "json"],
      { BAILIAN_PRE: "1" },
    );
    expect(live.exitCode).toBe(2);
    expect(live.stderr).toContain(
      "Set BAILIAN_PRE_CONSOLE_GATEWAY to the confirmed international pre-release CLI gateway",
    );

    const dryRunArgs = [
      "auth",
      "login",
      "--oauth",
      "--console-site",
      "international",
      "--dry-run",
      "--output",
      "json",
    ];
    const dryRun = await runCommandInProcess(AUTH_ROUTES, dryRunArgs, { BAILIAN_PRE: "1" });
    expect(dryRun.exitCode, dryRun.stderr).toBe(0);
    const data = parseStdoutJson<{
      environment: string;
      plan: {
        client_id: string;
        console_region: string;
        console_site: string;
        authorization_url: string;
        oauth_base_url: string;
        modelstudio_host: string;
        bailiancontrol_host: string;
        console_gateway?: string;
      };
      missing: string[];
    }>(dryRun.stdout);
    expect(data.environment).toBe("pre");
    expect(data.plan.client_id).toBe("4102369295402391842");
    expect(data.plan.console_region).toBe("ap-southeast-1");
    expect(data.plan.console_site).toBe("international");
    expect(data.plan.authorization_url).toBe("https://signin.alibabacloud.com/oauth2/v1/auth");
    expect(data.plan.oauth_base_url).toBe("https://pre-ims-oauth-intl-share.aliyun-inc.com");
    expect(data.plan.modelstudio_host).toBe("modelstudio-pre.ap-southeast-1.aliyuncs.com");
    expect(data.plan.bailiancontrol_host).toBe("bailiancontrol-pre.ap-southeast-1.aliyuncs.com");
    expect(data.plan.console_gateway).toBeUndefined();
    expect(data.missing).toEqual(["BAILIAN_PRE_CONSOLE_GATEWAY"]);

    const complete = await runCommandInProcess(AUTH_ROUTES, dryRunArgs, {
      BAILIAN_PRE: "1",
      BAILIAN_PRE_CONSOLE_GATEWAY: "https://pre-bailian-singapore-cs.alibabacloud.com",
    });
    expect(complete.exitCode, complete.stderr).toBe(0);
    const completeData = parseStdoutJson<{
      plan: { console_gateway: string };
      missing: string[];
    }>(complete.stdout);
    expect(completeData.plan.console_gateway).toBe(
      "https://pre-bailian-singapore-cs.alibabacloud.com",
    );
    expect(completeData.missing).toEqual([]);
  });

  test("国际预发：--open-api dry-run 预览按站点展示国际预发 OpenAPI host", async () => {
    const result = await runCommandInProcess(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--open-api",
        "--access-key-id",
        "fixture-ak",
        "--access-key-secret",
        "fixture-sk",
        "--console-site",
        "international",
        "--dry-run",
        "--output",
        "json",
      ],
      { BAILIAN_PRE: "1" },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      environment: string;
      endpoints: { modelstudio_host?: string };
      missing: string[];
    }>(result.stdout);
    expect(data.environment).toBe("pre");
    expect(data.endpoints.modelstudio_host).toBe("modelstudio-pre.ap-southeast-1.aliyuncs.com");
    expect(data.missing).toEqual(["BAILIAN_PRE_CONSOLE_GATEWAY"]);
  });

  test("预发 dry-run 缺网关时显式 --console-gateway 标未校验而非拒绝", async () => {
    const result = await runCommandInProcess(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--oauth",
        "--console-gateway",
        "https://pre-bailian-cs.console.aliyun.com",
        "--dry-run",
        "--output",
        "json",
      ],
      { BAILIAN_PRE: "1" },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      plan: { console_gateway?: string };
      missing: string[];
      unverified?: string[];
    }>(result.stdout);
    expect(data.plan.console_gateway).toBeUndefined();
    expect(data.missing).toEqual(["BAILIAN_PRE_CONSOLE_GATEWAY"]);
    expect(data.unverified).toEqual(["--console-gateway"]);
  });

  test("预发 dry-run 配齐网关后显式 --console-gateway 仍须匹配可信值", async () => {
    const result = await runCommandInProcess(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--oauth",
        "--console-gateway",
        "https://evil.example.com",
        "--dry-run",
        "--output",
        "json",
      ],
      {
        BAILIAN_PRE: "1",
        BAILIAN_PRE_CONSOLE_GATEWAY: "https://pre-bailian-cs.console.aliyun.com",
      },
    );
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--console-gateway");
  });

  test("auth login 模式专属参数不能脱离对应模式", async () => {
    const openApiFlagOnly = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "login",
      "--access-key-id",
      "LTAI-e2e",
    ]);
    expect(openApiFlagOnly.exitCode).toBe(2);
    expect(openApiFlagOnly.stderr).toMatch(/Use --open-api with --access-key-id/);

    const baseUrlWithoutApiKey = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "login",
      "--console",
      "--base-url",
      "https://dashscope.aliyuncs.com",
    ]);
    expect(baseUrlWithoutApiKey.exitCode).toBe(2);
    expect(baseUrlWithoutApiKey.stderr).toMatch(/Use --base-url only with --api-key/);

    const consoleSiteWithoutConsole = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "login",
      "--api-key",
      "sk-e2e-placeholder",
      "--console-site",
      "international",
    ]);
    expect(consoleSiteWithoutConsole.exitCode).toBe(2);
    expect(consoleSiteWithoutConsole.stderr).toMatch(
      /Use --console-site with --console, --open-api, or --oauth/,
    );
  });

  test("auth login --open-api 要求 AK/SK 成对输入", async () => {
    const { stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "login",
      "--open-api",
      "--access-key-id",
      "LTAI-e2e",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Provide --access-key-id and --access-key-secret with --open-api/);
  });

  test("auth login --open-api 无 AK/SK 时走浏览器引导（--no-browser / --dry-run）", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-auth-openapi-guide-"));
    try {
      const dryRun = await runCommandE2e(
        AUTH_ROUTES,
        ["auth", "login", "--open-api", "--dry-run"],
        { BAILIAN_CONFIG_DIR: configDir },
      );
      expect(dryRun.exitCode, dryRun.stderr).toBe(0);
      expect(dryRun.stdout).toMatch(/aksk-guide/);
      expect(dryRun.stdout).toMatch(/Would open the AccessKey setup URL/);
      expect(existsSync(join(configDir, "config.json"))).toBe(false);

      const noBrowser = await runCommandE2e(
        AUTH_ROUTES,
        [
          "auth",
          "login",
          "--open-api",
          "--no-browser",
          "--console-site",
          "international",
          "--config",
          "release-review",
        ],
        { BAILIAN_CONFIG_DIR: configDir },
      );
      expect(noBrowser.exitCode, noBrowser.stderr).toBe(0);
      expect(noBrowser.stdout + noBrowser.stderr).toMatch(
        /modelstudio\.console\.alibabacloud\.com\/aksk-guide/,
      );
      expect(noBrowser.stdout + noBrowser.stderr).toMatch(
        /auth login --open-api --access-key-id <id> --access-key-secret <secret> --console-site international --config release-review/,
      );
      expect(existsSync(join(configDir, "config.json"))).toBe(false);

      const persistWithSite = await runCommandE2e(
        AUTH_ROUTES,
        [
          "auth",
          "login",
          "--open-api",
          "--access-key-id",
          "LTAI-e2e",
          "--access-key-secret",
          "secret-e2e",
          "--console-site",
          "international",
          // Mirror the full echoed paste command, `--config` included, so the
          // guide output stays something the user can paste back verbatim.
          "--config",
          "release-review",
          "--dry-run",
        ],
        { BAILIAN_CONFIG_DIR: configDir },
      );
      expect(persistWithSite.exitCode, persistWithSite.stderr).toBe(0);
      expect(persistWithSite.stdout).toMatch(/Would validate and save AccessKey credentials/);

      const noBrowserWithKeys = await runCommandE2e(AUTH_ROUTES, [
        "auth",
        "login",
        "--open-api",
        "--no-browser",
        "--access-key-id",
        "LTAI-e2e",
        "--access-key-secret",
        "secret-e2e",
      ]);
      expect(noBrowserWithKeys.exitCode).toBe(2);
      expect(noBrowserWithKeys.stderr).toMatch(
        /Use --no-browser with --open-api setup guide \(omit AK\/SK\)/,
      );
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("auth login --open-api --dry-run 使用 placeholder 时不请求服务端、不写配置", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "bl-auth-openapi-dry-run-"));
    try {
      const { stdout, stderr, exitCode } = await runCommandE2e(
        AUTH_ROUTES,
        [
          "auth",
          "login",
          "--open-api",
          "--access-key-id",
          "LTAI-e2e-placeholder",
          "--access-key-secret",
          "secret-e2e-placeholder",
          "--dry-run",
        ],
        {
          BAILIAN_CONFIG_DIR: configDir,
          BAILIAN_ACCESS_KEY_ID: "",
          BAILIAN_ACCESS_KEY_SECRET: "",
          BAILIAN_SECURITY_TOKEN: "",
          ALIBABA_CLOUD_ACCESS_KEY_ID: "",
          ALIBABA_CLOUD_ACCESS_KEY_SECRET: "",
        },
      );
      expect(exitCode, stderr).toBe(0);
      expect(stdout).toContain("Would validate and save AccessKey credentials");
      expect(existsSync(join(configDir, "config.json"))).toBe(false);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test.each(["success", "denied", "network", "invalid-response", "missing-account"])(
    "auth login --open-api 校验 %s 后才写入并激活 Profile",
    async (outcome) => {
      await withIsolatedHome(async (home, configDir) => {
        await writeConfigFile({ access_token: "default-token" });
        const previous = {
          access_token: "browser-token",
          access_key_id: "old-ak",
          access_key_secret: "old-secret",
          base_url: "https://token-plan.ap-southeast-1.maas.aliyuncs.com",
          console_site: "international" as const,
          console_switch_agent: 123,
        };
        await writeConfigFile(previous, "token-plan");
        const originalFetch = httpTransport.fetch;
        const requests: string[] = [];
        httpTransport.fetch = async (input, init) => {
          const endpoint = new URL(input instanceof Request ? input.url : input);
          requests.push(endpoint.hostname);
          expect(readConfigFile("token-plan")).toEqual(previous);
          expect(readConfigProfiles().active).toBe("default");
          expect(new Headers(init?.headers).get("x-acs-action")).toBe("GetCallerIdentity");
          expect(new Headers(init?.headers).get("authorization")).toContain("Credential=mock-ak");
          if (outcome === "network") throw new TypeError("fetch failed");
          if (outcome === "denied")
            return Response.json({ Code: "Forbidden", Message: "denied" }, { status: 403 });
          if (outcome === "invalid-response") return new Response("invalid");
          return Response.json(
            outcome === "success" ? { AccountId: "123456789", IdentityType: "Account" } : {},
          );
        };
        try {
          const result = await runCommandInProcess(
            AUTH_ROUTES,
            [
              "auth",
              "login",
              "--open-api",
              "--access-key-id",
              "mock-ak",
              "--access-key-secret",
              "mock-secret",
              "--config",
              "token-plan",
            ],
            {
              HOME: home,
              BAILIAN_CONFIG_DIR: configDir,
              DASHSCOPE_BASE_URL: "",
              NODE_OPTIONS: "",
              HTTP_PROXY: "",
              HTTPS_PROXY: "",
              http_proxy: "",
              https_proxy: "",
            },
          );
          if (outcome === "success") {
            expect(result.exitCode, result.stderr).toBe(0);
            expect(readConfigFile("token-plan")).toMatchObject({
              ...previous,
              access_key_id: "mock-ak",
              access_key_secret: "mock-secret",
              console_region: "ap-southeast-1",
            });
            expect(readConfigProfiles().active).toBe("token-plan");
          } else {
            expect(result.exitCode, result.stderr).not.toBe(0);
            expect(readConfigFile("token-plan")).toEqual(previous);
            expect(readConfigProfiles().active).toBe("default");
          }
          expect(readConfigFile().access_token).toBe("default-token");
          expect(requests).toEqual(["sts.ap-southeast-1.aliyuncs.com"]);
        } finally {
          httpTransport.fetch = originalFetch;
        }
      });
    },
  );

  test.each([
    ["--no-browser"],
    ["--token-stdin"],
    ["--console", "--token-stdin"],
    ["--console", "--token-stdin", "--console-region", "unknown-region"],
    ["--console", "--console-region", "ap-southeast-1"],
    ["--console", "--token-stdin", "--no-browser", "--console-region", "ap-southeast-1"],
  ])("Console 兜底参数组合 %j 返回用法错误", async (...flags) => {
    const result = await runCommandInProcess(AUTH_ROUTES, ["auth", "login", ...flags, "--dry-run"]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stderr).not.toContain("Unknown flag");
  });

  test.each(["--no-browser", "--token-stdin"])(
    "Console %s dry-run 不读 stdin、不打开浏览器、不写配置",
    async (flag) => {
      await withIsolatedHome(async (home, configDir) => {
        const extra = flag === "--token-stdin" ? ["--console-region", "ap-southeast-1"] : [];
        const previous = readFileSync(join(configDir, "config.json"), "utf8");
        const result = await runCommandE2e(
          AUTH_ROUTES,
          ["auth", "login", "--console", flag, ...extra, "--dry-run"],
          { HOME: home, BAILIAN_CONFIG_DIR: configDir },
        );
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toContain(
          flag === "--token-stdin" ? "stdin" : "without opening a browser",
        );
        expect(readFileSync(join(configDir, "config.json"), "utf8")).toBe(previous);
      });
    },
  );

  test("Console stdin 子进程读取真实管道并拒绝非原始 token，不回显或写配置", async () => {
    await withIsolatedHome(async (home, configDir) => {
      const previous = readFileSync(join(configDir, "config.json"), "utf8");
      const isolated = buildIsolatedCliEnv({
        overrides: {
          HOME: home,
          BAILIAN_CONFIG_DIR: configDir,
          DO_NOT_TRACK: "1",
          NODE_NO_WARNINGS: "1",
          NODE_OPTIONS: "",
          BAILIAN_E2E_ROUTES: JSON.stringify(
            Object.entries(AUTH_ROUTES).map(([path, exportName]) => ({ path, export: exportName })),
          ),
        },
      });
      try {
        const result = await new Promise<{ code: ExecFileException["code"]; output: string }>(
          (resolve) => {
            const child = execFile(
              process.execPath,
              [
                "--import",
                import.meta.resolve("tsx"),
                fileURLToPath(new URL("./harness/main.ts", import.meta.url)),
                "auth",
                "login",
                "--console",
                "--token-stdin",
                "--console-region",
                "ap-southeast-1",
                "--console-site",
                "international",
              ],
              { env: isolated.env, timeout: 10_000 },
              (error, stdout, stderr) => {
                resolve({ code: error?.code, output: stdout + stderr });
              },
            );
            child.stdin!.on("error", () => {});
            child.stdin!.end("Bearer pipe-secret-placeholder\n");
          },
        );
        expect(result.code, result.output).toBe(2);
        expect(result.output).toContain("stdin must contain one raw console access token");
        expect(result.output).not.toContain("pipe-secret-placeholder");
        expect(readFileSync(join(configDir, "config.json"), "utf8")).toBe(previous);
      } finally {
        isolated.dispose();
      }
    });
  });

  test.each(["success", "rejected", "network", "empty", "oversized"])(
    "Console stdin 导入 %s：验证成功才保存并激活 Profile",
    async (outcome) => {
      await withIsolatedHome(async (home, configDir) => {
        await writeConfigFile({ access_token: "default-token" });
        const previous = { access_token: "old-token", api_key: "sk-kept", access_key_id: "old-ak" };
        await writeConfigFile(previous, "imported");
        const input = Readable.from([
          outcome === "empty"
            ? " \n"
            : outcome === "oversized"
              ? "x".repeat(65537)
              : " pasted-console-token\n",
        ]);
        const stdin = vi
          .spyOn(process, "stdin", "get")
          .mockReturnValue(input as typeof process.stdin);
        const originalFetch = httpTransport.fetch;
        let validations = 0;
        httpTransport.fetch = async (url, init) => {
          const endpoint = new URL(url instanceof Request ? url.url : url);
          expect(endpoint.hostname).toBe("bailian-singapore-cs.alibabacloud.com");
          expect(endpoint.searchParams.get("api")).toBe(
            "zeldaEasy.cornerstone-portal.cs-console.loginInfo",
          );
          expect(new Headers(init?.headers).get("authorization")).toBe(
            "Bearer pasted-console-token",
          );
          const payload = JSON.parse(new URLSearchParams(init?.body as string).get("params")!);
          expect(payload.Data.cornerstoneParam.cli).toEqual({
            channel: "bailian-cli",
            tags: { t1: "public", t2: "bl", t3: E2E_HARNESS_IDENTITY.version },
          });
          expect(readConfigFile("imported")).toEqual(previous);
          expect(readConfigProfiles().active).toBe("default");
          validations++;
          if (outcome === "network") throw new TypeError("fetch failed");
          return new Response(
            JSON.stringify({
              data:
                outcome === "rejected"
                  ? { success: false, errorCode: "BailianGateway.Login.NotLogined" }
                  : { success: true },
            }),
          );
        };
        try {
          const result = await runCommandInProcess(
            AUTH_ROUTES,
            [
              "auth",
              "login",
              "--console",
              "--token-stdin",
              "--console-site",
              "international",
              "--console-region",
              "ap-southeast-1",
              "--config",
              "imported",
              "--verbose",
            ],
            {
              HOME: home,
              BAILIAN_CONFIG_DIR: configDir,
              NODE_OPTIONS: "",
              HTTP_PROXY: "",
              HTTPS_PROXY: "",
              http_proxy: "",
              https_proxy: "",
            },
          );
          expect(result.stdout + result.stderr).not.toContain("pasted-console-token");
          expect(validations).toBe(["empty", "oversized"].includes(outcome) ? 0 : 1);
          if (outcome === "success") {
            expect(result.exitCode, result.stderr).toBe(0);
            expect(readConfigFile("imported")).toMatchObject({
              ...previous,
              access_token: "pasted-console-token",
              console_site: "international",
              console_region: "ap-southeast-1",
            });
            expect(readConfigProfiles().active).toBe("imported");
          } else {
            expect(result.exitCode, result.stderr).not.toBe(0);
            expect(readConfigFile("imported")).toEqual(previous);
            expect(readConfigProfiles().active).toBe("default");
          }
          expect(readConfigFile().access_token).toBe("default-token");
        } finally {
          stdin.mockRestore();
          input.destroy();
          httpTransport.fetch = originalFetch;
        }
      });
    },
  );

  test("auth logout --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(AUTH_ROUTES, ["auth", "logout", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/logout|dry-run|yes/i);
  });

  test("auth status --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(AUTH_ROUTES, ["auth", "status", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/status|output/i);
  });

  test("auth login 缺少 --api-key 时报用法错误并退出 (2)", async () => {
    const { stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, ["auth", "login", "--quiet"]);
    expect(exitCode, stderr).toBe(2);
    expect(stderr).toMatch(/Choose exactly one login mode/);
  });

  test("auth login --dry-run --api-key 不发起落盘", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "login",
      "--dry-run",
      "--api-key",
      "sk-e2e-dry-run-placeholder",
      "--base-url",
      "https://api.example.org",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain("Would validate and save API key.");
  });

  test("auth login --dry-run 仍校验显式 Base URL", async () => {
    const { stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "login",
      "--dry-run",
      "--api-key",
      "sk-e2e-dry-run-placeholder",
      "--base-url",
      "ftp://example.com/models",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Invalid model base URL/);
  });

  test("auth login --api-key 通过 /models 校验后原子保存凭证和 Base URL", async () => {
    const configDir = makeE2eOutputDir("auth-api-key-login");
    const login = await runCommandE2e(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--api-key",
        "sk-e2e-placeholder",
        "--base-url",
        `${modelsOrigin}/compatible-mode/v1/?source=login#fragment`,
      ],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: "",
      },
    );
    expect(login.exitCode, login.stderr).toBe(0);
    expect(login.stdout).toMatch(/API key validated and saved to/);

    const config = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(config.api_key).toBe("sk-e2e-placeholder");
    expect(config.base_url).toBe(modelsOrigin);
  });

  test.each([
    [false, undefined],
    [true, undefined],
    [true, "https://dashscope.aliyuncs.com"],
  ] as const)(
    "manual Key login rejects a missing --base-url before contacting Console or the gateway (console=%s, saved default=%s)",
    async (hasConsole, base_url) => {
      await withIsolatedHome(async (home, configDir) => {
        const workspaceId = "ws_example";
        await writeConfigFile({
          workspace_id: workspaceId,
          access_token: hasConsole ? "fixture-console" : undefined,
          base_url,
        });
        const requests: string[] = [];
        const original = httpTransport.fetch;
        const before = readConfigFile();
        httpTransport.fetch = async (input) => {
          requests.push(input instanceof Request ? input.url : input.toString());
          throw new Error("unexpected request");
        };
        try {
          const result = await runCommandInProcess(
            AUTH_ROUTES,
            ["auth", "login", "--api-key", "sk-ws-manual"],
            {
              HOME: home,
              BAILIAN_CONFIG_DIR: configDir,
              DO_NOT_TRACK: "1",
              DASHSCOPE_API_KEY: "",
              DASHSCOPE_BASE_URL: "",
            },
          );
          expect(result.exitCode, result.stderr).toBe(2);
          expect(result.stderr).toContain("--base-url");
          expect(requests).toEqual([]);
          expect(readConfigFile()).toEqual(before);
        } finally {
          httpTransport.fetch = original;
        }
      });
    },
  );

  test("auth login sk-ws Key 使用显式 Workspace MaaS Compatible /models", async () => {
    await withIsolatedHome(async (home, configDir) => {
      const workspaceOrigin = "https://ws-explicit.ap-southeast-1.maas.aliyuncs.com";
      const originalFetch = httpTransport.fetch;
      const requests: string[] = [];
      httpTransport.fetch = async (input) => {
        const endpoint = new URL(input instanceof Request ? input.url : input);
        requests.push(endpoint.toString());
        if (endpoint.toString() === `${workspaceOrigin}/compatible-mode/v1/models`) {
          return new Response(JSON.stringify({ object: "list", data: [] }), {
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ code: "NotFound", message: "route not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      };

      try {
        const login = await runCommandInProcess(
          AUTH_ROUTES,
          [
            "auth",
            "login",
            "--api-key",
            "sk-ws-explicit-placeholder",
            "--base-url",
            workspaceOrigin,
          ],
          {
            HOME: home,
            BAILIAN_CONFIG_DIR: configDir,
            DASHSCOPE_API_KEY: "",
            DASHSCOPE_BASE_URL: "",
            NODE_OPTIONS: "",
            HTTP_PROXY: "",
            HTTPS_PROXY: "",
            http_proxy: "",
            https_proxy: "",
          },
        );
        expect(login.exitCode, login.stderr).toBe(0);
        expect(requests).toEqual([`${workspaceOrigin}/compatible-mode/v1/models`]);
        expect(readConfigFile()).toMatchObject({
          api_key: "sk-ws-explicit-placeholder",
          base_url: workspaceOrigin,
        });
      } finally {
        httpTransport.fetch = originalFetch;
      }
    });
  });

  test("auth login sk-ws Key 重用已保存的 Workspace MaaS Compatible /models", async () => {
    await withIsolatedHome(async (home, configDir) => {
      const workspaceOrigin = "https://ws-stored.ap-southeast-1.maas.aliyuncs.com";
      await writeConfigFile({ base_url: workspaceOrigin });
      const originalFetch = httpTransport.fetch;
      const requests: string[] = [];
      httpTransport.fetch = async (input) => {
        const endpoint = new URL(input instanceof Request ? input.url : input);
        requests.push(endpoint.toString());
        if (endpoint.toString() === `${workspaceOrigin}/compatible-mode/v1/models`) {
          return new Response(JSON.stringify({ object: "list", data: [] }), {
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({ code: "InvalidApiKey", message: "invalid key for this endpoint" }),
          {
            status: 401,
            headers: { "content-type": "application/json" },
          },
        );
      };

      try {
        const login = await runCommandInProcess(
          AUTH_ROUTES,
          ["auth", "login", "--api-key", "sk-ws-stored-placeholder", "--base-url", workspaceOrigin],
          {
            HOME: home,
            BAILIAN_CONFIG_DIR: configDir,
            DASHSCOPE_API_KEY: "",
            DASHSCOPE_BASE_URL: "",
            NODE_OPTIONS: "",
            HTTP_PROXY: "",
            HTTPS_PROXY: "",
            http_proxy: "",
            https_proxy: "",
          },
        );
        expect(login.exitCode, login.stderr).toBe(0);
        expect(requests).toContain(`${workspaceOrigin}/compatible-mode/v1/models`);
        expect(requests).not.toContain(`${workspaceOrigin}/api/v1/models?page_no=1&page_size=1`);
        expect(readConfigFile()).toMatchObject({
          api_key: "sk-ws-stored-placeholder",
          base_url: workspaceOrigin,
        });
      } finally {
        httpTransport.fetch = originalFetch;
      }
    });
  });

  test("auth login --config token-plan 接受 Anthropic SDK Base URL", async () => {
    const configDir = makeE2eOutputDir("auth-token-plan-anthropic-base-url");
    const login = await runCommandE2e(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--config",
        "token-plan",
        "--api-key",
        "sk-sp-e2e-placeholder",
        "--base-url",
        `${modelsOrigin}/apps/anthropic?source=sdk#fragment`,
      ],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: "",
      },
    );
    expect(login.exitCode, login.stderr).toBe(0);

    const config = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(config["token-plan"]).toMatchObject({
      api_key: "sk-sp-e2e-placeholder",
      base_url: modelsOrigin,
      default_text_model: "qwen4-max",
      default_video_model: "happywan",
      default_image_to_video_model: "happywan",
      default_reference_to_video_model: "happywan",
      default_image_model: "wan2.7-image",
      default_speech_model: "qwen-audio-3.0-tts-plus",
      default_speech_recognition_model: "qwen-audio-3.0-asr-flash",
      api_key_capabilities: [
        "text.chat",
        "vision.describe",
        "image.generate",
        "image.edit",
        "speech.recognize",
        "speech.synthesize",
        "video.generate",
        "video.ref",
        "video.task.get",
        "video.download",
      ],
    });
  });

  test("auth login --config token-plan 追加新版 capability preset 且不删除已有能力", async () => {
    const configDir = makeE2eOutputDir("auth-token-plan-preset-login");
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify(
        {
          "token-plan": {
            default_text_model: "custom-text-model",
            default_video_model: "custom-video-model",
            default_image_to_video_model: "custom-image-to-video-model",
            default_reference_to_video_model: "custom-reference-to-video-model",
            default_image_model: "custom-image-model",
            api_key_capabilities: ["text.chat", "custom.command"],
          },
        },
        null,
        2,
      ) + "\n",
    );

    const login = await runCommandE2e(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--config",
        "token-plan",
        "--api-key",
        "sk-sp-e2e-placeholder",
        "--base-url",
        modelsOrigin,
      ],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "sk-env-must-not-be-persisted",
        DASHSCOPE_BASE_URL: "https://env-must-not-override-preset.example.test",
      },
    );
    expect(login.exitCode, login.stderr).toBe(0);

    const config = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(config.api_key).toBeUndefined();
    expect(config.active_config).toBe("token-plan");
    expect(config["token-plan"]).toMatchObject({
      api_key: "sk-sp-e2e-placeholder",
      base_url: modelsOrigin,
      default_text_model: "qwen4-max",
      default_video_model: "happywan",
      default_image_to_video_model: "happywan",
      default_reference_to_video_model: "happywan",
      default_image_model: "wan2.7-image",
      default_speech_model: "qwen-audio-3.0-tts-plus",
      default_speech_recognition_model: "qwen-audio-3.0-asr-flash",
      api_key_capabilities: [
        "text.chat",
        "custom.command",
        "vision.describe",
        "image.generate",
        "image.edit",
        "speech.recognize",
        "speech.synthesize",
        "video.generate",
        "video.ref",
        "video.task.get",
        "video.download",
      ],
    });
    expect((config["token-plan"] as Record<string, unknown>).base_url).not.toBe(
      "https://env-must-not-override-preset.example.test",
    );
    expect((config["token-plan"] as Record<string, unknown>).api_key).not.toBe(
      "sk-env-must-not-be-persisted",
    );
  });

  test("auth login 回执跟随实际激活的 Profile，状态展示生效的 Base URL", async () => {
    const configDir = makeE2eOutputDir("auth-login-profile-receipt");
    const env = {
      BAILIAN_CONFIG_DIR: configDir,
      DASHSCOPE_API_KEY: undefined,
      DASHSCOPE_BASE_URL: undefined,
    };
    for (const [key, profile] of [
      ["sk-sp-e2e-plan", "token-plan"],
      ["sk-e2e-ordinary", "default"],
    ]) {
      const login = await runCommandInProcess(
        AUTH_ROUTES,
        ["auth", "login", "--api-key", key, "--base-url", modelsOrigin, "--output", "json"],
        env,
      );
      expect(login.exitCode, login.stderr).toBe(0);
      expect(parseStdoutJson(login.stdout)).toMatchObject({ authenticated: true, config: profile });
      const saved = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8"));
      expect(saved.active_config ?? "default").toBe(profile);
      const status = await runCommandInProcess(
        AUTH_ROUTES,
        ["auth", "status", "--output", "text"],
        env,
      );
      expect(status.stdout).toContain(modelsOrigin);
      expect(status.stdout + login.stdout).not.toContain(key);
    }
  });

  test("auth login 和 status 提示未配对的环境变量覆盖了已保存的 Key", async () => {
    const configDir = makeE2eOutputDir("auth-login-unpaired-env");
    const env = {
      BAILIAN_CONFIG_DIR: configDir,
      DASHSCOPE_API_KEY: "sk-env-old-key",
      DASHSCOPE_BASE_URL: undefined,
    };
    const login = await runCommandInProcess(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--api-key",
        "sk-new-saved",
        "--base-url",
        modelsOrigin,
        "--output",
        "json",
      ],
      env,
    );
    expect(login.exitCode, login.stderr).toBe(0);
    expect(parseStdoutJson(login.stdout)).toMatchObject({
      authenticated: true,
      hint: expect.stringContaining("DASHSCOPE_BASE_URL"),
    });
    expect(readConfigFile(undefined, join(configDir, "config.json"))).toMatchObject({
      api_key: "sk-new-saved",
      base_url: modelsOrigin,
    });
    for (const output of ["text", "json"]) {
      const status = await runCommandInProcess(
        AUTH_ROUTES,
        ["auth", "status", "--output", output],
        env,
      );
      expect(status.stdout).toContain("DASHSCOPE_API_KEY");
      expect(status.stdout).toContain("DASHSCOPE_BASE_URL");
      expect(status.stdout + login.stdout).not.toMatch(
        /sk-env-old-key|sk-new-saved|No model API key|尚未配置模型 API Key|Not authenticated|未认证/,
      );
    }
  });

  test("auth login 根据 sk-sp 前缀自动写入并激活 Token Plan Profile", async () => {
    const configDir = makeE2eOutputDir("auth-token-plan-key-inference");
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify(
        {
          active_config: "dev",
          dev: { base_url: "https://dev-profile.example.test" },
        },
        null,
        2,
      ) + "\n",
    );

    const login = await runCommandE2e(
      AUTH_ROUTES,
      ["auth", "login", "--api-key", "sk-sp-e2e-inferred", "--base-url", modelsOrigin],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: "",
      },
    );
    expect(login.exitCode, login.stderr).toBe(0);

    const config = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(config.active_config).toBe("token-plan");
    expect(config.api_key).toBeUndefined();
    expect(config.dev).toEqual({ base_url: "https://dev-profile.example.test" });
    expect(config["token-plan"]).toMatchObject({
      api_key: "sk-sp-e2e-inferred",
      base_url: modelsOrigin,
      default_text_model: "qwen4-max",
      api_key_capabilities: [
        "text.chat",
        "vision.describe",
        "image.generate",
        "image.edit",
        "speech.recognize",
        "speech.synthesize",
        "video.generate",
        "video.ref",
        "video.task.get",
        "video.download",
      ],
    });
  });

  test("auth login 显式 Profile 和 Base URL 优先且保留 sk-sp 的 Token Plan 预设", async () => {
    const configDir = makeE2eOutputDir("auth-explicit-profile-precedence");
    const login = await runCommandE2e(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--config",
        "custom-plan",
        "--api-key",
        "sk-sp-e2e-explicit",
        "--base-url",
        `${modelsOrigin}/compatible-mode/v1`,
      ],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: "",
      },
    );
    expect(login.exitCode, login.stderr).toBe(0);

    const config = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(config.active_config).toBe("custom-plan");
    expect(config["custom-plan"]).toMatchObject({
      api_key: "sk-sp-e2e-explicit",
      base_url: modelsOrigin,
      default_text_model: "qwen4-max",
      api_key_capabilities: [
        "text.chat",
        "vision.describe",
        "image.generate",
        "image.edit",
        "speech.recognize",
        "speech.synthesize",
        "video.generate",
        "video.ref",
        "video.task.get",
        "video.download",
      ],
    });
    expect(config["token-plan"]).toBeUndefined();
  });

  test("auth login --config token-plan 为显式空白名单追加 capability preset", async () => {
    const configDir = makeE2eOutputDir("auth-token-plan-empty-capabilities-login");
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify(
        {
          "token-plan": {
            api_key_capabilities: [],
          },
        },
        null,
        2,
      ) + "\n",
    );

    const login = await runCommandE2e(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--config",
        "token-plan",
        "--api-key",
        "sk-sp-e2e-placeholder",
        "--base-url",
        modelsOrigin,
      ],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: "https://env-ignored-for-persist.example.test",
      },
    );
    expect(login.exitCode, login.stderr).toBe(0);

    const config = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(config["token-plan"]).toMatchObject({
      api_key_capabilities: [
        "text.chat",
        "vision.describe",
        "image.generate",
        "image.edit",
        "speech.recognize",
        "speech.synthesize",
        "video.generate",
        "video.ref",
        "video.task.get",
        "video.download",
      ],
    });
  });

  test("auth login 普通 Key 保留当前激活的非 Token Plan Profile", async () => {
    const configDir = makeE2eOutputDir("auth-active-profile-login");
    const storedBaseUrl = modelsOrigin;
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify(
        {
          active_config: "dev",
          dev: { base_url: storedBaseUrl },
        },
        null,
        2,
      ) + "\n",
    );

    const env = {
      BAILIAN_CONFIG_DIR: configDir,
      DASHSCOPE_API_KEY: "",
      DASHSCOPE_BASE_URL: "",
    };
    const activeLogin = await runCommandE2e(
      AUTH_ROUTES,
      ["auth", "login", "--api-key", "sk-active-placeholder", "--base-url", storedBaseUrl],
      env,
    );
    expect(activeLogin.exitCode, activeLogin.stderr).toBe(0);

    const config = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(config.api_key).toBeUndefined();
    expect(config.active_config).toBe("dev");
    expect(config.dev).toEqual({
      api_key: "sk-active-placeholder",
      base_url: storedBaseUrl,
    });
  });

  test("auth login 普通 Key 校验成功后为新 Profile 保存匹配的 Base URL", async () => {
    const configDir = makeE2eOutputDir("auth-standard-key-without-base-url");
    const login = await runCommandE2e(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--config",
        "standard",
        "--api-key",
        "sk-standard-placeholder",
        "--base-url",
        modelsOrigin,
      ],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: "",
      },
    );
    expect(login.exitCode, login.stderr).toBe(0);

    const config = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(config.active_config).toBe("standard");
    expect(config["standard"]).toEqual({
      _profile_id: expect.stringMatching(/^[a-f0-9-]{36}$/),
      api_key: "sk-standard-placeholder",
      base_url: modelsOrigin,
    });
  });

  test("auth login /models 拒绝 Key 时不写配置、不激活 Profile", async () => {
    const configDir = makeE2eOutputDir("auth-api-key-validation-rejected");
    const login = await runCommandE2e(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--config",
        "rejected",
        "--api-key",
        "sk-rejected-placeholder",
        "--base-url",
        modelsOrigin,
      ],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: "",
      },
    );
    expect(login.exitCode).toBe(1);
    expect(login.stderr).toMatch(/invalid key/);
    expect(login.stderr).toMatch(/Status:\s+HTTP 401 \(InvalidApiKey\)/);
    expect(login.stderr).toMatch(/Request ID:\s+req-auth-rejected/);
    expect(existsSync(join(configDir, "config.json"))).toBe(false);
  });

  test("auth login --api-key 非法 Base URL 失败时不留下半配置", async () => {
    const configDir = makeE2eOutputDir("auth-api-key-login-failure");
    const login = await runCommandE2e(
      AUTH_ROUTES,
      [
        "auth",
        "login",
        "--config",
        "failed-profile",
        "--api-key",
        "sk-invalid",
        "--base-url",
        "ftp://example.com/models",
      ],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: "",
      },
    );
    expect(login.exitCode).not.toBe(0);
    expect(login.stderr).toMatch(/Invalid model base URL/);
    expect(existsSync(join(configDir, "config.json"))).toBe(false);
  });

  test("auth login --dry-run 覆盖全局参数 --output json --timeout", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "login",
      "--dry-run",
      "--api-key",
      "sk-e2e-dry-run-placeholder",
      "--base-url",
      "https://api.example.org",
      "--output",
      "json",
      "--timeout",
      "120",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({ action: "auth.login", method: "api_key" });
  });

  test("auth login 缺少密钥且 --output json 时报用法错误并退出 (2)", async () => {
    const { stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "login",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(2);
    const err = JSON.parse(stderr.trim()) as { error?: { code?: number; message?: string } };
    expect(err.error?.code).toBe(2);
    expect(err.error?.message).toMatch(/Choose exactly one login mode/);
  });

  test("auth logout --dry-run 不写入配置", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "logout",
      "--dry-run",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain("No changes made.");
    expect(stderr).not.toContain("Cleared api_key");
  });

  test("auth logout --dry-run --quiet", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "logout",
      "--dry-run",
      "--quiet",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain("No changes made.");
  });

  test("auth logout --dry-run --output json（不清除密钥）", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "logout",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "auth.logout",
      scope: "all",
      would_clear: false,
    });
    expect(stderr).not.toContain("Cleared api_key");
  });

  test("auth status 指出模型地址无效，不误报缺 Key 或泄露原值", async () => {
    const configDir = makeE2eOutputDir("auth-status-invalid-url");
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({
        language: "zh-CN",
        access_token: "console-test-token",
        api_key: "sk-model-fixture",
        base_url: "bad?private=secret-raw",
      }),
    );
    for (const output of ["json", "text"]) {
      const result = await runCommandInProcess(
        AUTH_ROUTES,
        ["auth", "status", "--output", output],
        {
          BAILIAN_CONFIG_DIR: configDir,
          DASHSCOPE_API_KEY: undefined,
          DASHSCOPE_BASE_URL: undefined,
        },
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain("Base URL 无效");
      expect(result.stdout + result.stderr).not.toMatch(
        /尚未配置模型 API Key|sk-model-fixture|secret-raw|自动创建/,
      );
      if (output === "json")
        expect(parseStdoutJson(result.stdout)).toMatchObject({ authenticated: true });
    }
  });

  test.each(["config", "env"])(
    "auth status 只有 %s 地址时提示补齐 Key，不承诺自动创建",
    async (source) => {
      const directory = makeE2eOutputDir("auth-status-url-only-" + source);
      const baseUrl = "https://ws-test.cn-beijing.maas.aliyuncs.com";
      writeFileSync(
        join(directory, "config.json"),
        JSON.stringify({
          language: "zh-CN",
          access_token: "console-fixture",
          base_url: source === "config" ? baseUrl : undefined,
        }),
      );
      for (const output of ["json", "text"]) {
        const result = await runCommandInProcess(
          AUTH_ROUTES,
          ["auth", "status", "--output", output],
          {
            BAILIAN_CONFIG_DIR: directory,
            DASHSCOPE_API_KEY: undefined,
            DASHSCOPE_BASE_URL: source === "env" ? baseUrl : undefined,
          },
        );
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toContain("请补充对应的 API Key");
        expect(result.stdout).not.toMatch(/可创建普通 Key|自动创建|console-fixture/);
      }
    },
  );

  test("auth status 在只有控制台会话时标明模型 API Key 仍未配置", async () => {
    const configDir = makeE2eOutputDir("auth-status-console-only");
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({
        language: "zh-CN",
        access_token: "console-token-placeholder",
        console_region: "cn-beijing",
        console_site: "domestic",
      }),
    );
    const env = {
      BAILIAN_CONFIG_DIR: configDir,
      DASHSCOPE_API_KEY: undefined,
      DASHSCOPE_BASE_URL: undefined,
      BAILIAN_ACCESS_KEY_ID: undefined,
      BAILIAN_ACCESS_KEY_SECRET: undefined,
      BAILIAN_SECURITY_TOKEN: undefined,
      ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
      ALIBABA_CLOUD_SECURITY_TOKEN: undefined,
    };

    const json = await runCommandE2e(AUTH_ROUTES, ["auth", "status", "--output", "json"], env);
    expect(json.exitCode, json.stderr).toBe(0);
    const data = parseStdoutJson<{
      authenticated?: boolean;
      api_key?: unknown;
      console?: { region?: string };
      hint?: string;
    }>(json.stdout);
    expect(data.authenticated).toBe(true);
    expect(data.api_key).toBeUndefined();
    expect(data.console?.region).toBe("cn-beijing");
    expect(data.hint).toContain("尚未配置模型 API Key");
    expect(data.hint).toContain("可用已保存的凭证创建普通 Key");
    expect(data.hint).toContain("bl auth login --api-key <your-key>");
    expect(data.hint).toContain("https://bailian.console.aliyun.com/cn-beijing/?tab=app#/api-key");
    expect(data.hint).toContain("浏览器");
    expect(data.hint).toContain("OpenAPI（AK/SK）未配置");
    expect(data.hint).toContain("bl auth login --oauth");
    expect(data.hint).toContain("bl auth login --open-api");
    expect(json.stdout).not.toContain("console-token-placeholder");

    const text = await runCommandE2e(AUTH_ROUTES, ["auth", "status", "--output", "text"], env);
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).toContain("配置：default");
    expect(text.stdout).toContain("认证状态：");
    expect(text.stdout).toContain("模型 API Key：  未配置");
    expect(text.stdout).toContain("尚未配置模型 API Key");
    expect(text.stdout).toContain("控制台网关：");
    expect(text.stdout).toContain("OpenAPI（AK/SK）：  未配置");
    expect(text.stdout).toContain("OpenAPI（AK/SK）未配置");
    expect(text.stdout).toContain("bl auth login --oauth");
    expect(text.stdout).toContain("bl auth login --open-api");
    // 标签和值必须一起跟随 Profile 语言，半本地化会在这里暴露。
    expect(text.stdout).not.toContain("Authentication Status:");
    expect(text.stdout).not.toContain("API key (model):");
    expect(text.stdout).not.toContain("Console gateway:");
    expect(text.stdout).not.toContain("OpenAPI (AK/SK):");
    expect(text.stdout).not.toContain("not configured");

    const englishDir = makeE2eOutputDir("auth-status-console-only-en");
    writeFileSync(
      join(englishDir, "config.json"),
      JSON.stringify({
        language: "en-US",
        access_token: "console-token-placeholder",
        console_region: "cn-beijing",
        console_site: "domestic",
      }),
    );
    const english = await runCommandE2e(AUTH_ROUTES, ["auth", "status", "--output", "text"], {
      ...env,
      BAILIAN_CONFIG_DIR: englishDir,
    });
    expect(english.exitCode, english.stderr).toBe(0);
    expect(english.stdout).toContain("Config: default");
    expect(english.stdout).toContain("Authentication Status:");
    expect(english.stdout).toContain("API key (model):  not configured");
    expect(english.stdout).toContain("Console gateway:  config");
    expect(english.stdout).toContain("OpenAPI (AK/SK):  not configured");
    expect(english.stdout).toContain("bl auth login --oauth");
    expect(english.stdout).toContain("browser");
    expect(english.stdout).toContain(
      "https://bailian.console.aliyun.com/cn-beijing/?tab=app#/api-key",
    );
    expect(english.stdout).toContain("bl auth login --open-api");
    expect(english.stdout).not.toContain("认证状态：");
  });

  test("auth logout 清除当前 Config 的全部凭证和 Base URL，保留普通配置", async () => {
    const configDir = makeE2eOutputDir("auth-logout-all");
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify(
        {
          api_key: "sk-e2e-placeholder",
          base_url: "https://model.example.com",
          access_token: "console-token-placeholder",
          access_key_id: "LTAI-e2e-placeholder",
          access_key_secret: "secret-e2e-placeholder",
          security_token: "sts-e2e-placeholder",
          output: "json",
        },
        null,
        2,
      ) + "\n",
    );

    const { stdout, stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, ["auth", "logout"], {
      BAILIAN_CONFIG_DIR: configDir,
    });
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "auth.logout",
      scope: "all",
      cleared: true,
    });

    const config = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(config).toEqual({ output: "json" });
  });

  test.skipIf(!isDashScopeE2EReady())("auth status 文本输出", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "status",
      "--output",
      "text",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toMatch(
      /Authentication Status|API key:|Console token:|DashScope API:|Console gateway:/,
    );
  });

  test.skipIf(!isDashScopeE2EReady())("auth status --output json", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "status",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      authenticated?: boolean;
      api_key?: { source?: string; masked?: string; base_url?: string };
    }>(stdout);
    expect(data.authenticated).toBe(true);
    expect(data.api_key?.source).toBeDefined();
  });

  test.skipIf(!isDashScopeE2EReady())(
    "auth status --output json --quiet(base_url 经 env 指定;凭证域 flag 对 status 不可见)",
    async () => {
      const { stdout, stderr, exitCode } = await runCommandE2e(
        AUTH_ROUTES,
        ["auth", "status", "--output", "json", "--quiet"],
        { DASHSCOPE_BASE_URL: "https://dashscope.aliyuncs.com" },
      );
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{ authenticated?: boolean; api_key?: unknown }>(stdout);
      expect(data.authenticated).toBe(true);
      expect(data.api_key).toBeDefined();
    },
  );

  test("auth status 不接受凭证域覆盖 flag(--base-url 报 Unknown flag)", async () => {
    const { stderr, exitCode } = await runCommandE2e(AUTH_ROUTES, [
      "auth",
      "status",
      "--base-url",
      "https://x.test",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/(?:Unknown flag|未知参数).*--base-url/);
  });

  test("auth status 展示 env OpenAPI AK/SK 且不接受 OpenAPI flag 覆盖", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(
      AUTH_ROUTES,
      ["auth", "status", "--output", "json"],
      {
        ALIBABA_CLOUD_ACCESS_KEY_ID: "LTAI-e2e-placeholder",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: "secret-e2e-placeholder",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      authenticated?: boolean;
      openapi?: { source?: string; access_key_id?: string; access_key_secret?: string };
    }>(stdout);
    expect(data.authenticated).toBe(true);
    expect(data.openapi?.source).toBe("env");
    expect(data.openapi?.access_key_id).not.toBe("LTAI-e2e-placeholder");
    expect(data.openapi?.access_key_secret).not.toBe("secret-e2e-placeholder");

    const denied = await runCommandE2e(AUTH_ROUTES, ["auth", "status", "--access-key-id", "ak"]);
    expect(denied.exitCode).toBe(2);
    expect(denied.stderr).toMatch(/(?:Unknown flag|未知参数).*--access-key-id/);
  });

  test.skipIf(!isOpenApiE2EReady())(
    "auth login --open-api 使用环境中的真实 AK/SK，持久化后支持单独 logout",
    async () => {
      const accessKeyId = process.env.ALIBABA_CLOUD_ACCESS_KEY_ID!.trim();
      const accessKeySecret = process.env.ALIBABA_CLOUD_ACCESS_KEY_SECRET!.trim();
      const configDir = mkdtempSync(join(tmpdir(), "bl-auth-openapi-login-"));
      const env = {
        BAILIAN_CONFIG_DIR: configDir,
        BAILIAN_ACCESS_KEY_ID: "",
        BAILIAN_ACCESS_KEY_SECRET: "",
        BAILIAN_SECURITY_TOKEN: "",
        ALIBABA_CLOUD_ACCESS_KEY_ID: "",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: "",
      };

      try {
        const login = await runCommandE2e(
          AUTH_ROUTES,
          [
            "auth",
            "login",
            "--open-api",
            "--access-key-id",
            accessKeyId,
            "--access-key-secret",
            accessKeySecret,
          ],
          env,
        );
        expect(login.exitCode, login.stderr).toBe(0);
        expect(login.stdout).toMatch(/OpenAPI credentials saved/);

        const config = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")) as Record<
          string,
          unknown
        >;
        // 只断言布尔结果，避免失败 diff 把真实凭证打印到测试日志。
        expect(config.access_key_id === accessKeyId).toBe(true);
        expect(config.access_key_secret === accessKeySecret).toBe(true);
        expect(config.openapi_access_key_id).toBeUndefined();
        expect(config.openapi_access_key_secret).toBeUndefined();

        const status = await runCommandE2e(
          AUTH_ROUTES,
          ["auth", "status", "--output", "json"],
          env,
        );
        expect(status.exitCode, status.stderr).toBe(0);
        const data = parseStdoutJson<{
          authenticated?: boolean;
          openapi?: { source?: string; access_key_id?: string; access_key_secret?: string };
        }>(status.stdout);
        expect(data.authenticated).toBe(true);
        expect(data.openapi?.source).toBe("config");
        expect(data.openapi?.access_key_id === accessKeyId).toBe(false);
        expect(data.openapi?.access_key_secret === accessKeySecret).toBe(false);

        const logout = await runCommandE2e(AUTH_ROUTES, ["auth", "logout", "--open-api"], env);
        expect(logout.exitCode, logout.stderr).toBe(0);
        expect(logout.stdout).toMatch(/Cleared access_key_id/);

        const after = await runCommandE2e(AUTH_ROUTES, ["auth", "status", "--output", "json"], env);
        expect(after.exitCode, after.stderr).toBe(0);
        const afterData = parseStdoutJson<{ authenticated?: boolean; openapi?: unknown }>(
          after.stdout,
        );
        expect(afterData.openapi).toBeUndefined();
      } finally {
        rmSync(configDir, { recursive: true, force: true });
      }
    },
  );
});

test("auth browser login JSON fails once before starting an interactive session", async () => {
  const result = await runCommandE2e(AUTH_ROUTES, [
    "auth",
    "login",
    "--console",
    "--output",
    "json",
    "--quiet",
  ]);
  expect(result.exitCode, result.stderr).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr.trim().split("\n")).toHaveLength(1);
  expect(JSON.parse(result.stderr)).toMatchObject({
    error: { code: 2, message: expect.stringContaining("Browser login requires text output") },
  });
});

describe("model address from login through inference", () => {
  test.each(["explicit", "public-only", "plan-to-default", "batch", "preview"] as const)(
    "%s",
    async (mode) => {
      await withIsolatedHome(async (home, configDir) => {
        const endpoint = "z-assigned.cn-beijing.maas.aliyuncs.com";
        const otherEndpoint = "z-other.cn-beijing.maas.aliyuncs.com";
        const shared = "dashscope.aliyuncs.com";
        const ws = "ws_abc";
        const file = {
          workspace_id: ws,
          access_token: "fixture-console",
          api_key: "sk-before",
          ...(mode === "plan-to-default"
            ? { active_config: "token-plan", "token-plan": { api_key: "sk-sp-existing" } }
            : {}),
        };
        writeFileSync(join(configDir, "config.json"), JSON.stringify(file));
        const env = {
          HOME: home,
          BAILIAN_CONFIG_DIR: configDir,
          DO_NOT_TRACK: "1",
          DASHSCOPE_API_KEY: "",
          DASHSCOPE_BASE_URL: "",
          BAILIAN_WORKSPACE_ID: "",
        };
        const calls: string[] = [];
        const transport = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
          const url = new URL(input instanceof Request ? input.url : input);
          calls.push(url.hostname);
          if (url.searchParams.get("api")?.endsWith(".listMyWorkSpaces"))
            return Response.json({
              data: {
                success: true,
                data: {
                  list: [
                    { workspaceId: ws, tenantId: 17, endpoint },
                    { workspaceId: "ws_other", tenantId: 18, endpoint: otherEndpoint },
                  ],
                  total: 2,
                },
              },
            });
          if (url.pathname.endsWith("/models")) {
            const valid =
              mode === "plan-to-default" ? url.hostname === endpoint : url.hostname === shared;
            return valid
              ? Response.json({ data: [] })
              : Response.json({ message: "wrong scope" }, { status: 401 });
          }
          return Response.json({
            choices: [
              { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
            ],
          });
        });
        try {
          if (mode !== "batch" && mode !== "preview") {
            const result = await runCommandInProcess(
              AUTH_ROUTES,
              [
                "auth",
                "login",
                "--api-key",
                "sk-fixture",
                "--base-url",
                "https://" + (mode === "plan-to-default" ? endpoint : shared),
              ],
              env,
            );
            expect(result.exitCode, result.stderr).toBe(0);
            expect(readConfigFile().api_key).toBe("sk-fixture");
            calls.length = 0;
          }
          const params =
            mode === "batch"
              ? ["--batch", "--timeout", "60"]
              : mode === "preview"
                ? ["--prime", "--dry-run"]
                : [];
          const spaces =
            mode === "public-only" || mode === "explicit"
              ? [ws, ws, "ws_other", "ws_other", ws]
              : [ws, ws];
          for (const workspace of spaces) {
            const chat = await runCommandInProcess(
              TEXT_CHAT_ROUTES,
              [
                "text",
                "chat",
                "--model",
                "qwen-plus",
                "--message",
                "hello",
                "--output",
                "json",
                "--no-stream",
                ...params,
              ],
              { ...env, BAILIAN_WORKSPACE_ID: workspace },
              { modelKeyProvisioning: true },
            );
            expect(chat.exitCode, chat.stderr).toBe(0);
            if (mode === "preview") {
              expect(chat.stdout).toContain("ws_abc.cn-beijing.maas.aliyuncs.com");
              expect(chat.stderr).toContain("LEGACY_WORKSPACE_ENDPOINT");
            }
          }
          const host =
            mode === "batch"
              ? "batch.dashscope.aliyuncs.com"
              : mode === "plan-to-default"
                ? endpoint
                : shared;
          expect(calls).toEqual(mode === "preview" ? [] : spaces.map(() => host));
        } finally {
          transport.mockRestore();
        }
      });
    },
  );
});
