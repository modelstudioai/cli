import {
  defineCommand,
  BailianError,
  ExitCode,
  CONSOLE_AUTH_FLAGS,
  generateCLIAccessToken,
  resolveCLIAccessTokenTarget,
  validateConsoleAccessToken,
  getModelProfilePreset,
  normalizeModelBaseUrl,
  preOpenApiHostsForSite,
  requirePreConsoleGateway,
  requirePreConsoleOrigin,
  type Settings,
} from "bailian-cli-core";
import { persistApiKey, validateApiKey } from "./login-api-key.ts";
import { runAliyunOAuthLogin } from "./aliyun.ts";
import { ALIYUN_OAUTH_LOGIN_FLAGS } from "./aliyun-flags.ts";
import {
  resolveConsoleLoginTarget,
  runConsoleLogin,
  runConsoleTokenLogin,
} from "./login-console.ts";
import {
  openApiPasteCommand,
  resolveAkskGuideUrl,
  runOpenApiGuide,
} from "./login-openapi-guide.ts";

const LOGIN_MODE_HINT =
  "Choose exactly one login mode: --api-key, --console, --open-api, or --oauth. / 请恰好选择一种登录方式：--api-key、--console、--open-api 或 --oauth。";

function hasValue(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function previewPreLogin(
  settings: Settings,
  mode: "browser" | "token" | "openapi",
  target = resolveConsoleLoginTarget(settings),
) {
  const pre = settings.preControlPlane;
  if (!pre) return undefined;
  const gateway = pre.consoleGateway ? requirePreConsoleGateway(pre, target) : undefined;
  const missing = gateway ? [] : ["BAILIAN_PRE_CONSOLE_GATEWAY"];
  let origin: string | undefined;
  if (mode === "browser") {
    if (pre.consoleOrigin) origin = requirePreConsoleOrigin(pre, target);
    else missing.push("BAILIAN_PRE_CONSOLE_ORIGIN");
  }
  const openApiHost =
    mode === "openapi" ? preOpenApiHostsForSite(target.site).modelstudioHost : undefined;
  const endpoints = {
    ...(origin ? { console_origin: origin } : {}),
    ...(gateway ? { console_gateway: gateway } : {}),
    ...(openApiHost ? { modelstudio_host: openApiHost } : {}),
  };
  const addresses = Object.values(endpoints).join(", ");
  return {
    result: { environment: "pre", endpoints, missing },
    text: {
      "en-US": `Control plane: pre-release. Endpoints: ${addresses || "none configured"}. Missing: ${missing.join(", ") || "none"}.`,
      "zh-CN": `控制面：预发。端点：${addresses || "尚未配置"}。缺少：${missing.join("、") || "无"}。`,
    },
  };
}

export default defineCommand({
  description: {
    "en-US":
      "Authenticate with Aliyun OAuth (recommended), API key, console browser login (compatible), or OpenAPI AK/SK (credentials can coexist)",
    "zh-CN":
      "使用阿里云 OAuth（推荐）、API Key、控制台浏览器登录（兼容）或 OpenAPI AK/SK 进行认证（多种凭证可共存）",
  },
  auth: "none",
  usageArgs:
    "--oauth [--console-site <site>] [--console-region <region>] [--no-browser] | --api-key <key> | --console [--no-browser | --token-stdin --console-region <region>] | --open-api [--no-browser] [--console-site <site>] [--access-key-id <id> --access-key-secret <secret>]",
  flags: {
    apiKey: {
      type: "string",
      valueHint: "<key>",
      description: {
        "en-US": "Model API key to validate and store",
        "zh-CN": "要校验并保存的模型 API Key",
      },
    },
    baseUrl: {
      type: "string",
      valueHint: "<url>",
      description: {
        "en-US": "Model API base URL to validate and store with --api-key",
        "zh-CN": "与 --api-key 一并校验并保存的模型 API Base URL",
      },
    },
    console: {
      type: "switch",
      description: {
        "en-US":
          "Compatible: sign in via console browser callback (China by default; use --console-site international for the international site). Outside pre-release, creates an ordinary API key if needed; subscription plans require --api-key",
        "zh-CN":
          "兼容：通过控制台浏览器回调登录（默认中国站；国际站使用 --console-site international）。非预发环境下按需创建普通 API Key；订阅计划必须使用 --api-key 登录",
      },
    },
    noBrowser: {
      type: "switch",
      description: {
        "en-US":
          "With --console or --open-api (setup guide), print the URL without opening a browser; with --oauth, authorize on another device and paste the full callback URL (no local listener)",
        "zh-CN":
          "与 --console 或 --open-api（配置引导）一起使用，只打印地址，不自动打开浏览器；与 --oauth 一起使用，在其它设备授权后粘贴完整回调 URL，不监听本地端口",
      },
    },
    tokenStdin: {
      type: "switch",
      description: {
        "en-US":
          "With --console, read one raw access token from piped stdin and validate before saving; requires --console-region, no browser or local server",
        "zh-CN":
          "与 --console 一起使用，从管道 stdin 读取原始 access token，校验后保存；必须指定 --console-region，不启动浏览器或本地服务",
      },
    },
    consoleRegion: {
      ...CONSOLE_AUTH_FLAGS.consoleRegion,
      choices: ["cn-beijing", "ap-southeast-1"],
    },
    consoleSite: {
      type: "string",
      valueHint: "<site>",
      choices: ["domestic", "international"],
      description: {
        "en-US": "Console site: domestic, international",
        "zh-CN": "控制台站点：domestic、international",
      },
    },
    openApi: {
      type: "switch",
      description: {
        "en-US":
          "Open the AccessKey setup guide, or save keys when --access-key-id and --access-key-secret are both set",
        "zh-CN":
          "打开 AccessKey 配置引导；同时提供 --access-key-id 与 --access-key-secret 时则校验并保存",
      },
    },
    oauth: {
      type: "switch",
      description: {
        "en-US":
          "Recommended: sign in with Aliyun OAuth (domestic by default; use --console-site international for the international site). Obtains a Console session with automatic renewal and temporary STS credentials for OpenAPI signing",
        "zh-CN":
          "推荐：通过阿里云 OAuth 登录（默认中国站；国际站使用 --console-site international）。换取控制台会话（自动续期），并派生用于 OpenAPI 签名的临时 STS 凭证",
      },
    },
    ...ALIYUN_OAUTH_LOGIN_FLAGS,
    accessKeyId: {
      type: "string",
      valueHint: "<id>",
      description: {
        "en-US": "Alibaba Cloud Access Key ID to store",
        "zh-CN": "要保存的阿里云 Access Key ID",
      },
    },
    accessKeySecret: {
      type: "string",
      valueHint: "<secret>",
      description: {
        "en-US": "Alibaba Cloud Access Key Secret to store",
        "zh-CN": "要保存的阿里云 Access Key Secret",
      },
    },
  },
  exampleArgs: [
    "--oauth",
    "--oauth --console-site international",
    "--oauth --no-browser",
    "--api-key sk-xxxxx",
    "--console",
    "--console --no-browser --console-site international",
    "--console --token-stdin --console-site international --console-region ap-southeast-1",
    "--open-api",
    "--open-api --no-browser --console-site international",
    "--open-api --access-key-id LTAIxxxxx --access-key-secret xxxxx",
    "--open-api --access-key-id LTAIxxxxx --access-key-secret xxxxx --console-site international",
  ],
  notes: [
    {
      "en-US":
        "Choose authentication for the command and execution context; the following options are not sequential setup steps.",
      "zh-CN": "按命令与执行场景选择鉴权方式；下列选项不是必须按顺序完成的安装步骤。",
    },
    {
      "en-US":
        "For first interactive Console or OpenAPI use, prefer --oauth. OAuth provides a Console session and temporary STS credentials for OpenAPI signing, without requiring a long-lived AccessKey.",
      "zh-CN":
        "首次交互式使用 Console 或 OpenAPI 命令时优先 --oauth。OAuth 提供控制台会话，并派生用于 OpenAPI 签名的临时 STS，无需预先配置长期 AccessKey。",
    },
    {
      "en-US":
        "For model calls that need an API Key, OAuth is not a prerequisite and does not replace a suitable model API Key. Reuse an existing valid configuration; use --api-key only when configuration is needed. Token Plan subscription keys are for model consumption, not Token Plan management (seats/members/keys).",
      "zh-CN":
        "需要 API Key 的模型调用不以 OAuth 为前提，也不能用 OAuth 替代适用的模型 API Key。已有有效配置请直接复用；仅在需要配置时使用 --api-key。Token Plan 订阅 Key 用于模型消费，不是席位/成员/密钥等 Token Plan 管理操作。",
    },
    {
      "en-US":
        "If the user already has a static AK/SK pair or explicitly chooses that path, keep --open-api (or env/flags). Do not require migrating to OAuth.",
      "zh-CN":
        "若用户已有静态 AK/SK，或明确选择该路径，继续使用 --open-api（或环境变量/参数），不要强制迁移到 OAuth。",
    },
    {
      "en-US":
        "--console remains a compatible browser-login alternative when the user asks for it or OAuth is unavailable.",
      "zh-CN": "当用户明确要求，或 OAuth 不可用时，--console 仍可作为兼容的浏览器登录路径。",
    },
    {
      "en-US":
        "Command authentication labels describe runtime credential requirements, not login methods. Credentials do not imply full business permissions.",
      "zh-CN":
        "命令上的鉴权标签描述运行时需要的凭证类型，不等于登录方式。有凭证不等于具备全部业务权限。",
    },
    {
      "en-US":
        "International site: add --console-site international. Pre-release needs a configured CLI gateway; any endpoint overrides must match trusted values.",
      "zh-CN":
        "国际站加 --console-site international。预发需配置 CLI 网关；端点覆盖须与可信值一致。",
    },
    {
      "en-US":
        "IAM redirect URI: http://127.0.0.1:12345/oauth/callback (scheme/host/path fixed; loopback port may vary).",
      "zh-CN":
        "IAM 重定向 URI：http://127.0.0.1:12345/oauth/callback（协议/主机/路径固定，回环端口可随机）。",
    },
    {
      "en-US":
        "Unattended CI: set BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET (or ALIBABA_CLOUD_*). For STS, also set the matching Security Token and keep it valid for the job.",
      "zh-CN":
        "无人值守 CI：设置 BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET（或 ALIBABA_CLOUD_*）。STS 还需配套 Security Token，并保证任务运行期间有效。",
    },
    {
      "en-US":
        "--oauth --no-browser: authorize on another device, then paste the full callback URL into this session (interactive; not unattended CI).",
      "zh-CN":
        "--oauth --no-browser：在其它设备授权后，把完整回调 URL 粘回本会话（需人工，非无人值守 CI）。",
    },
    {
      "en-US":
        "With --open-api and no AccessKey flags, the CLI prints the AccessKey setup guide URL (China: /aksk-guide on bailian.console.aliyun.com; international: /aksk-guide on modelstudio.console.alibabacloud.com) and a paste-ready follow-up command. Add --no-browser to print both without opening a browser.",
      "zh-CN":
        "使用 --open-api 且不带 AccessKey 参数时，CLI 会打印 AccessKey 配置引导地址（中国站：bailian.console.aliyun.com/aksk-guide；国际站：modelstudio.console.alibabacloud.com/aksk-guide）以及可粘贴的后续配置命令。加 --no-browser 则只打印、不自动打开浏览器。",
    },
  ],
  validate: (flags) => {
    const apiKeyMode = hasValue(flags.apiKey);
    const consoleMode = flags.console === true;
    const openApiMode = flags.openApi === true;
    const oauthMode = flags.oauth === true;
    const openApiHasId = hasValue(flags.accessKeyId);
    const openApiHasSecret = hasValue(flags.accessKeySecret);
    const openApiPersist = openApiMode && openApiHasId && openApiHasSecret;

    if (flags.tokenStdin && !consoleMode) {
      return "Use --token-stdin only with --console. / --token-stdin 只能与 --console 一起使用。";
    }
    if (hasValue(flags.consoleRegion) && !consoleMode && !oauthMode) {
      return "Use --console-region only with --console or --oauth. / --console-region 只能与 --console 或 --oauth 一起使用。";
    }
    if (flags.noBrowser && !consoleMode && !openApiMode && !oauthMode) {
      return "Use --no-browser with --console, --open-api, or --oauth. / --no-browser 只能与 --console、--open-api 或 --oauth 一起使用。";
    }
    if (flags.noBrowser && flags.tokenStdin) {
      return "Choose either --no-browser or --token-stdin. / --no-browser 与 --token-stdin 不能同时使用。";
    }
    if (flags.tokenStdin && !hasValue(flags.consoleRegion)) {
      return "Provide --console-region with --token-stdin. / 使用 --token-stdin 时必须指定 --console-region。";
    }
    if (!flags.tokenStdin && !oauthMode && hasValue(flags.consoleRegion)) {
      return "Use --console-region only with --console --token-stdin or --oauth. / --console-region 只能与 --console --token-stdin 或 --oauth 一起使用。";
    }

    // Mode-specific options must not imply a login mode by themselves; this keeps
    // `auth login` explicit and avoids silently ignoring flags from another mode.
    if (!apiKeyMode && hasValue(flags.baseUrl)) {
      return "Use --base-url only with --api-key";
    }
    if (hasValue(flags.consoleSite) && !consoleMode && !openApiMode && !oauthMode) {
      return "Use --console-site with --console, --open-api, or --oauth. / --console-site 只能与 --console、--open-api 或 --oauth 一起使用。";
    }
    const oauthOnlyFlags = [
      ["clientId", "--client-id"],
      ["scope", "--scope"],
      ["oauthBaseUrl", "--oauth-base-url"],
      ["authorizationUrl", "--authorization-url"],
      ["modelstudioHost", "--modelstudio-host"],
      ["consoleGateway", "--console-gateway"],
      ["bailiancontrolHost", "--bailiancontrol-host"],
    ] as const;
    for (const [flagName, flagLabel] of oauthOnlyFlags) {
      if (!oauthMode && hasValue(flags[flagName])) {
        return `Use ${flagLabel} only with --oauth. / ${flagLabel} 只能与 --oauth 一起使用。`;
      }
    }
    if (oauthMode && (flags.tokenStdin || hasValue(flags.baseUrl))) {
      return "--oauth cannot be combined with --token-stdin or --base-url. / --oauth 不能与 --token-stdin 或 --base-url 同时使用。";
    }
    if (!openApiMode && (openApiHasId || openApiHasSecret)) {
      return "Use --open-api with --access-key-id and --access-key-secret";
    }
    if (openApiMode && flags.noBrowser && openApiPersist) {
      return "Use --no-browser with --open-api setup guide (omit AK/SK). / --no-browser 只能与 --open-api 配置引导（不带 AK/SK）一起使用。";
    }

    // Login writes one credential domain per invocation. Multi-mode inputs such
    // as `--console --api-key` are rejected instead of partly applying one path.
    const modeCount = [apiKeyMode, consoleMode, openApiMode, oauthMode].filter(Boolean).length;
    if (modeCount !== 1) return LOGIN_MODE_HINT;

    // AK/SK are a credential pair. Persist only what the user typed; guide when neither half is set.
    if (openApiMode && openApiHasId !== openApiHasSecret) {
      return "Provide --access-key-id and --access-key-secret with --open-api";
    }

    return undefined;
  },
  async run(ctx) {
    const { identity, settings, flags } = ctx;
    const pre = settings.preControlPlane;
    const store = ctx.authStore;
    const deps = {
      identity,
      settings,
      authStore: store,
      localize: ctx.localize,
      output: ctx.output,
      debug: (record: Parameters<typeof ctx.output.debug>[0]) => ctx.output.debug(record),
    };
    const finish = (method: string, text: string) =>
      ctx.output.result(
        {
          authenticated: true,
          method,
          config: settings.configName ?? "default",
          config_file: store.path,
        },
        { text },
      );
    const key = flags.apiKey;
    const baseUrl = flags.baseUrl ? normalizeModelBaseUrl(flags.baseUrl) : undefined;

    if (flags.oauth) {
      await runAliyunOAuthLogin(deps, {
        clientId: flags.clientId,
        scope: flags.scope,
        oauthBaseUrl: flags.oauthBaseUrl,
        authorizationUrl: flags.authorizationUrl,
        modelstudioHost: flags.modelstudioHost,
        consoleGateway: flags.consoleGateway,
        bailiancontrolHost: flags.bailiancontrolHost,
        // Explicit Console site wins over the selected Profile; the whole exchange uses it.
        consoleSite: (flags.consoleSite || settings.consoleSite || "domestic") as
          | "domestic"
          | "international",
        consoleRegion: flags.consoleRegion,
        noBrowser: flags.noBrowser,
      });
      return;
    }

    if (flags.console) {
      // Explicit Console site wins over the selected Profile; all requests use this target.
      const consoleSettings: Settings = {
        ...settings,
        consoleSite: (flags.consoleSite || settings.consoleSite || "domestic") as
          | "domestic"
          | "international",
        consoleRegion: flags.consoleRegion ?? settings.consoleRegion,
      };
      const target = resolveConsoleLoginTarget(consoleSettings);
      if (settings.dryRun) {
        const preview = previewPreLogin(settings, flags.tokenStdin ? "token" : "browser", target);
        ctx.output.result(
          {
            action: "auth.login",
            method: "console",
            token_stdin: !!flags.tokenStdin,
            no_browser: !!flags.noBrowser,
            config_file: store.path,
            ...preview?.result,
          },
          {
            text:
              ctx.localize(
                flags.tokenStdin
                  ? {
                      "en-US":
                        "Would read a console token from stdin, validate it and save it without opening a browser or local server.",
                      "zh-CN": "将从 stdin 读取控制台 token，校验后保存，不启动浏览器或本地服务。",
                    }
                  : flags.noBrowser
                    ? {
                        "en-US":
                          "Would bind a free port on 127.0.0.1 and print the console login URL without opening a browser.",
                        "zh-CN":
                          "将在 127.0.0.1 监听空闲端口并打印控制台登录地址，不自动打开浏览器。",
                      }
                    : {
                        "en-US":
                          "Would bind a free port on 127.0.0.1 and open the console login URL in your browser.",
                        "zh-CN": "将在 127.0.0.1 监听空闲端口并在浏览器中打开控制台登录地址。",
                      },
              ) + (preview ? `\n${ctx.localize(preview.text)}` : ""),
          },
        );
        return;
      }
      if (settings.output === "json" && !flags.tokenStdin)
        throw new BailianError(
          ctx.localize({
            "en-US":
              "Browser login requires text output. Use --output text, or --console --token-stdin with --console-region for JSON output.",
            "zh-CN":
              "浏览器登录需要文本输出。请使用 --output text，或通过 --console --token-stdin 和 --console-region 使用 JSON 输出。",
          }),
          ExitCode.USAGE,
        );
      if (flags.tokenStdin) {
        await runConsoleTokenLogin({ ...deps, settings: consoleSettings }, target);
        finish(
          "console",
          ctx.localize({
            "en-US": `Console token validated and saved to ${store.path}`,
            "zh-CN": `控制台 token 已校验并保存至 ${store.path}`,
          }),
        );
        return;
      }
      await runConsoleLogin(
        undefined,
        { ...deps, settings: consoleSettings },
        {
          needApiKey: !pre && !(key || store.stored().apiKey),
          noBrowser: flags.noBrowser,
        },
      );
      finish(
        "console",
        ctx.localize({
          "en-US": `Config saved to ${store.path}`,
          "zh-CN": `配置已保存至 ${store.path}`,
        }),
      );
      return;
    }

    if (flags.openApi) {
      const openApiGuide = !hasValue(flags.accessKeyId) && !hasValue(flags.accessKeySecret);
      const site = flags.consoleSite || settings.consoleSite || "domestic";

      if (openApiGuide) {
        if (pre) {
          throw new BailianError(
            ctx.localize({
              "en-US":
                "The AccessKey browser guide is only available online. In pre-release, provide --access-key-id and --access-key-secret, or use auth login --oauth.",
              "zh-CN":
                "AccessKey 浏览器引导仅支持线上。预发请提供 --access-key-id 和 --access-key-secret，或使用 auth login --oauth。",
            }),
            ExitCode.USAGE,
          );
        }
        const guideUrl = resolveAkskGuideUrl(site);
        // Global `--config` lives in settings, not command flags; recoveryConfigName
        // is set for an explicit flag or an active named profile.
        const pasteConfig = settings.recoveryConfigName?.trim() || undefined;
        const paste = openApiPasteCommand(ctx.identity, { site, config: pasteConfig });
        if (settings.dryRun) {
          ctx.output.result(
            {
              action: "auth.login",
              method: "open-api-guide",
              url: guideUrl,
              paste_command: paste,
              no_browser: !!flags.noBrowser,
              config_file: store.path,
            },
            {
              text: ctx.localize(
                flags.noBrowser
                  ? {
                      "en-US": `Would print the AccessKey setup URL and follow-up command without opening a browser:\n${guideUrl}\n${paste}`,
                      "zh-CN": `将打印 AccessKey 配置地址与后续命令，不自动打开浏览器：\n${guideUrl}\n${paste}`,
                    }
                  : {
                      "en-US": `Would open the AccessKey setup URL in your browser and print the follow-up command:\n${guideUrl}\n${paste}`,
                      "zh-CN": `将在浏览器中打开 AccessKey 配置地址并打印后续命令：\n${guideUrl}\n${paste}`,
                    },
              ),
            },
          );
          return;
        }
        const { url, browserOpened } = await runOpenApiGuide(deps, {
          site,
          config: pasteConfig,
          noBrowser: flags.noBrowser,
        });
        ctx.output.result(
          {
            action: "auth.login",
            method: "open-api-guide",
            url,
            no_browser: !!flags.noBrowser,
            browser_opened: browserOpened,
            config: settings.configName ?? "default",
            config_file: store.path,
          },
          {
            text: ctx.localize(
              flags.noBrowser
                ? {
                    "en-US": "Browser not opened automatically. Open the URL above manually.",
                    "zh-CN": "未自动打开浏览器，请手动打开上方地址。",
                  }
                : browserOpened
                  ? {
                      "en-US": "Opened the setup page in your default browser.",
                      "zh-CN": "已在默认浏览器打开引导页面。",
                    }
                  : {
                      // The warning above already carries the errno reason and the
                      // manual-open instruction, so the status line reports what is
                      // still usable instead of repeating that the browser did not open.
                      "en-US":
                        "Guide URL and follow-up command printed above; paste your AccessKey after finishing the guide.",
                      "zh-CN": "已打印引导地址与后续命令，完成引导后粘贴 AccessKey 即可。",
                    },
            ),
          },
        );
        return;
      }

      const effectiveSettings: Settings = {
        ...settings,
        consoleSite: site as "domestic" | "international",
      };
      if (settings.dryRun) {
        const preview = previewPreLogin(effectiveSettings, "openapi");
        ctx.output.result(
          { action: "auth.login", method: "openapi", config_file: store.path, ...preview?.result },
          {
            text:
              ctx.localize({
                "en-US": "Would save AccessKey credentials and generate a CLI access token.",
                "zh-CN": "将保存 AccessKey 凭证并生成 CLI access token。",
              }) + (preview ? `\n${ctx.localize(preview.text)}` : ""),
          },
        );
        return;
      }
      const resolvedBaseUrl = store.resolveBaseUrl();
      const target = resolveCLIAccessTokenTarget(effectiveSettings, resolvedBaseUrl);
      const gateway = pre ? requirePreConsoleGateway(pre, target) : undefined;
      ctx.output.progress({
        "en-US": "Generating CLI access token...",
        "zh-CN": "正在生成 CLI access token...",
      });
      const resp = await generateCLIAccessToken({
        identity,
        settings: effectiveSettings,
        debug: deps.debug,
        baseUrl: resolvedBaseUrl,
        accessKeyId: flags.accessKeyId!,
        accessKeySecret: flags.accessKeySecret!,
      });
      const accessToken = resp.cliAccessToken;
      await validateConsoleAccessToken(
        { ...target, ...(gateway ? { gateway } : {}), token: accessToken },
        effectiveSettings,
        { debug: deps.debug },
      );
      await store.login({
        access_key_id: flags.accessKeyId,
        access_key_secret: flags.accessKeySecret,
        access_token: accessToken,
        console_region: target.region,
        console_site: target.site,
      });
      finish(
        "openapi",
        ctx.localize({
          "en-US": `OpenAPI credentials saved to ${store.path}`,
          "zh-CN": `OpenAPI 凭证已保存至 ${store.path}`,
        }),
      );
      return;
    }

    // --api-key path; validate() guarantees apiKey on the non-console branch.
    if (!key) return;

    if (settings.dryRun) {
      ctx.output.result(
        { action: "auth.login", method: "api_key", config_file: store.path },
        {
          text: ctx.localize({
            "en-US": "Would validate and save API key.",
            "zh-CN": "将校验并保存 API Key。",
          }),
        },
      );
      return;
    }
    const stored = store.stored();
    const validation = await validateApiKey(deps, key, {
      explicitBaseUrl: baseUrl,
      storedBaseUrl: stored.baseUrl,
      workspaceId: settings.workspaceId,
    });
    const profilePreset = getModelProfilePreset(
      validation.kind === "token-plan" ? "token-plan" : undefined,
    );
    await persistApiKey(deps, key, {
      persistBaseUrl: validation.baseUrl,
      defaultTextModel: profilePreset?.defaultTextModel,
      defaultVideoModel: profilePreset?.defaultVideoModel,
      defaultImageToVideoModel: profilePreset?.defaultImageToVideoModel,
      defaultReferenceToVideoModel: profilePreset?.defaultReferenceToVideoModel,
      defaultImageModel: profilePreset?.defaultImageModel,
      defaultSpeechModel: profilePreset?.defaultSpeechModel,
      defaultSpeechRecognitionModel: profilePreset?.defaultSpeechRecognitionModel,
      apiKeyCapabilities: profilePreset?.apiKeyCapabilities,
    });
    finish(
      "api_key",
      ctx.localize({
        "en-US": `API key validated and saved to ${store.path}`,
        "zh-CN": `API Key 已校验并保存至 ${store.path}`,
      }),
    );
  },
});
