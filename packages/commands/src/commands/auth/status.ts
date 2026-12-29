import {
  defineCommand,
  detectOutputFormat,
  formatCommand,
  formatText,
  maskToken,
  profileSite,
} from "bailian-cli-core";
import { credentialGuidance, isTokenPlanProfile } from "bailian-cli-runtime";
import { invalidModelBaseUrlHint, unpairedEnvKeyHint } from "../shared/model-base-url.ts";

export default defineCommand({
  description: {
    "en-US": "Show current authentication state",
    "zh-CN": "显示当前认证状态",
  },
  auth: "none",
  exampleArgs: ["", "--output json"],
  notes: [
    {
      "en-US":
        "Shows credentials resolved locally for this profile (including OAuth session info). It does not call the server to check validity or permissions.",
      "zh-CN":
        "显示当前 Profile 本地解析到的凭证（含 OAuth 会话信息）。不会请求服务端校验是否有效或是否有权限。",
    },
    {
      "en-US":
        "Commands need API Key, Console, or OpenAPI credentials. OAuth is a login method that can provide Console and OpenAPI — not a separate fourth credential type.",
      "zh-CN":
        "命令实际只用三类凭证：API Key、Console、OpenAPI。OAuth 是登录方式，可以同时提供后两类，不是第四类凭证。",
    },
    {
      "en-US":
        "`Configured` or `OAuth managed` only describes local state. To confirm access, run the business command the user authorized.",
      "zh-CN":
        "显示已配置或 `OAuth 托管`，只说明本地状态。要确认能否访问，请执行用户授权的那条业务命令。",
    },
  ],
  async run(ctx) {
    const { identity, settings, localize } = ctx;
    const format = detectOutputFormat(settings.output);
    const auth = ctx.authStore.describe();
    const aliyunOAuth = auth.aliyunOAuth
      ? {
          client_id: auth.aliyunOAuth.client_id,
          scope: auth.aliyunOAuth.scope,
          console_enabled: auth.aliyunOAuth.console_enabled,
          openapi_enabled: auth.aliyunOAuth.openapi_enabled,
          access_token_expires_at: auth.aliyunOAuth.access_token_expires_at,
          sts_expires_at: auth.aliyunOAuth.sts_expires_at,
        }
      : undefined;

    const apiKey = auth.apiKey
      ? {
          source: auth.apiKey.source,
          masked: maskToken(auth.apiKey.token),
          base_url: auth.apiKey.baseUrl,
        }
      : undefined;
    const consoleCred = auth.console
      ? {
          source: auth.console.source,
          masked: maskToken(auth.console.token),
          region: auth.console.region,
          site: auth.console.site,
        }
      : auth.aliyunOAuth?.console_enabled
        ? {
            source: "config",
            method: "aliyun",
            region: auth.aliyunOAuth.console_region,
            site: profileSite(auth.aliyunOAuth),
          }
        : undefined;
    const openapi = auth.openapi
      ? {
          source: auth.openapi.source,
          access_key_id: maskToken(auth.openapi.accessKeyId),
          access_key_secret: maskToken(auth.openapi.accessKeySecret),
        }
      : auth.aliyunOAuth?.openapi_enabled
        ? { source: "config", method: "aliyun" }
        : undefined;

    const authenticated = !!(apiKey || consoleCred || openapi);
    const configName = settings.configName ?? "default";
    const configFile = ctx.authStore.path;
    const pre = settings.preControlPlane !== undefined;
    const controlPlane = pre ? { environment: "pre" } : {};
    const environmentLine = pre
      ? localize({ "en-US": "Control plane: pre-release", "zh-CN": "控制面：预发" })
      : undefined;
    const prefix = formatCommand(identity);
    const options = {
      configName: settings.recoveryConfigName,
      preControlPlane: pre,
      hasCommand: ctx.hasCommand,
      consoleSite: settings.consoleSite ?? auth.aliyunOAuth?.console_site,
      consoleRegion: settings.consoleRegion ?? auth.aliyunOAuth?.console_region,
      baseUrl: ctx.client.baseUrlIsDefault ? undefined : ctx.client.baseUrl,
    };
    const connectionHint = auth.invalidModelBaseUrlSource
      ? localize(invalidModelBaseUrlHint(auth.invalidModelBaseUrlSource))
      : auth.missingModelBaseUrlSource === "env"
        ? localize(unpairedEnvKeyHint)
        : undefined;
    const modelKeyHint =
      connectionHint ??
      (apiKey
        ? undefined
        : [
            localize(
              !pre && consoleCred && !isTokenPlanProfile(options)
                ? {
                    "en-US":
                      "No model API key is configured. With a saved Console login, the first model command can create an ordinary key.",
                    "zh-CN":
                      "尚未配置模型 API Key。已保存控制台登录时，首次调用模型可创建普通 Key。",
                  }
                : {
                    "en-US": "No model API key is configured.",
                    "zh-CN": "尚未配置模型 API Key。",
                  },
            ),
            credentialGuidance("apiKey", prefix, localize, options),
          ].join(" "));
    // Missing Console sessions are actionable on Console commands. The OpenAPI
    // hint already suggests OAuth when no control-plane credential is configured.
    const openApiHint = openapi
      ? undefined
      : [
          localize({
            "en-US": "OpenAPI (AK/SK) is not configured.",
            "zh-CN": "OpenAPI（AK/SK）未配置。",
          }),
          credentialGuidance("openapi", prefix, localize, options),
        ].join(" ");
    const statusHint = [modelKeyHint, openApiHint].filter(Boolean).join("\n") || undefined;

    if (!authenticated) {
      const result = {
        authenticated: false,
        ...(aliyunOAuth ? { aliyun_oauth: aliyunOAuth } : {}),
        config: configName,
        config_file: configFile,
        message: connectionHint
          ? localize({
              "en-US": "Model credentials are unusable.",
              "zh-CN": "当前模型凭证不可用。",
            })
          : localize({ "en-US": "Not authenticated.", "zh-CN": "未认证。" }),
        hint: statusHint,
      };
      if (environmentLine) {
        ctx.output.result(
          { ...result, ...controlPlane },
          { text: `${environmentLine}\n${formatText(result)}` },
        );
      } else {
        ctx.output.result(result);
      }
      return;
    }

    if (format !== "text") {
      ctx.output.result({
        authenticated: true,
        config: configName,
        config_file: configFile,
        ...controlPlane,
        api_key: apiKey,
        console: consoleCred,
        openapi,
        ...(aliyunOAuth ? { aliyun_oauth: aliyunOAuth } : {}),
        ...(statusHint ? { hint: statusHint } : {}),
      });
      return;
    }

    const configLine = localize({
      "en-US": `Config: ${configName}`,
      "zh-CN": `配置：${configName}`,
    });
    const lines = environmentLine ? [environmentLine, configLine] : [configLine];
    lines.push(
      localize({ "en-US": `Config file: ${configFile}`, "zh-CN": `配置文件：${configFile}` }),
    );
    lines.push(localize({ "en-US": "Authentication Status:", "zh-CN": "认证状态：" }));
    if (aliyunOAuth)
      lines.push(
        localize({
          "en-US": `  Aliyun OAuth: configured; scope=${aliyunOAuth.scope}`,
          "zh-CN": `  阿里云 OAuth：已配置；scope=${aliyunOAuth.scope}`,
        }),
      );
    if (apiKey) {
      lines.push(
        localize({
          "en-US": `  API key (model):  ${apiKey.source}  ${apiKey.masked}`,
          "zh-CN": `  模型 API Key：  ${apiKey.source}  ${apiKey.masked}`,
        }),
        localize({
          "en-US": `  Base URL (model):  ${apiKey.base_url}`,
          "zh-CN": `  模型 Base URL：  ${apiKey.base_url}`,
        }),
      );
    } else if (connectionHint) {
      lines.push(`  ${modelKeyHint}`);
    } else {
      lines.push(
        localize({
          "en-US": "  API key (model):  not configured",
          "zh-CN": "  模型 API Key：  未配置",
        }),
      );
      if (modelKeyHint) lines.push(`  ${modelKeyHint}`);
    }
    if (consoleCred) {
      lines.push(
        localize({
          "en-US": `  Console gateway:  ${consoleCred.source}  ${consoleCred.masked ?? "OAuth managed"}  (${consoleCred.region}, ${consoleCred.site})`,
          "zh-CN": `  控制台网关：  ${consoleCred.source}  ${consoleCred.masked ?? "OAuth 托管"}  (${consoleCred.region}, ${consoleCred.site})`,
        }),
      );
    } else {
      lines.push(
        localize({
          "en-US": "  Console gateway:  not configured",
          "zh-CN": "  控制台网关：  未配置",
        }),
      );
    }
    if (openapi) {
      lines.push(
        localize({
          "en-US": `  OpenAPI (AK/SK):  ${openapi.source}  ${openapi.access_key_id ?? "OAuth managed"}`,
          "zh-CN": `  OpenAPI（AK/SK）：  ${openapi.source}  ${openapi.access_key_id ?? "OAuth 托管"}`,
        }),
      );
    } else {
      lines.push(
        localize({
          "en-US": "  OpenAPI (AK/SK):  not configured",
          "zh-CN": "  OpenAPI（AK/SK）：  未配置",
        }),
      );
      if (openApiHint) lines.push(`  ${openApiHint}`);
    }
    ctx.output.result(
      {
        authenticated: true,
        config: configName,
        config_file: configFile,
        ...controlPlane,
        api_key: apiKey,
        console: consoleCred,
        openapi,
        ...(aliyunOAuth ? { aliyun_oauth: aliyunOAuth } : {}),
        ...(statusHint ? { hint: statusHint } : {}),
      },
      { text: lines.join("\n") },
    );
  },
});
