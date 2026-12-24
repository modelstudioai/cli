import {
  defineCommand,
  detectOutputFormat,
  formatCommand,
  formatText,
  maskToken,
  profileSite,
} from "bailian-cli-core";
import { API_KEY_PAGE } from "bailian-cli-runtime";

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
    const oauthLogin = formatCommand(identity, "auth login --oauth");
    const apiKeyLogin = formatCommand(identity, "auth login --api-key <key> --base-url <url>");
    const consoleLogin = formatCommand(identity, "auth login --console");
    const openApiGuide = formatCommand(identity, "auth login --open-api");
    const openApiLogin = `${openApiGuide} --access-key-id <id> --access-key-secret <secret>`;
    const modelKeyHint = apiKey
      ? undefined
      : localize(
          pre
            ? {
                "en-US": `Model commands use separate credentials. To configure a model API key, run ${apiKeyLogin}`,
                "zh-CN": `模型命令使用独立凭证。要配置模型 API Key，请运行 ${apiKeyLogin}`,
              }
            : {
                "en-US": `No model API key is configured. With a saved Console login, the first model command can create an ordinary key. To import a key, run ${apiKeyLogin}.`,
                "zh-CN": `尚未配置模型 API Key。已保存控制台登录时，首次调用模型可创建普通 Key。要导入 Key，请运行 ${apiKeyLogin}。`,
              },
        );
    const openApiHint = openapi
      ? undefined
      : localize(
          pre
            ? {
                "en-US": `OpenAPI (AK/SK) is not configured. Recommended: ${oauthLogin}. To save pre-release AccessKey credentials, run: ${openApiLogin}`,
                "zh-CN": `OpenAPI（AK/SK）未配置。推荐：${oauthLogin}。要保存预发 AccessKey 凭证，请运行：${openApiLogin}`,
              }
            : {
                "en-US": `OpenAPI (AK/SK) is not configured. Recommended: ${oauthLogin}. Or run the AccessKey browser guide: ${openApiGuide}`,
                "zh-CN": `OpenAPI（AK/SK）未配置。推荐：${oauthLogin}。或运行 AccessKey 浏览器引导：${openApiGuide}`,
              },
        );
    const statusHint = [modelKeyHint, openApiHint].filter(Boolean).join("\n") || undefined;

    if (!authenticated) {
      const result = {
        authenticated: false,
        ...(aliyunOAuth ? { aliyun_oauth: aliyunOAuth } : {}),
        config: configName,
        config_file: configFile,
        message: localize({ "en-US": "Not authenticated.", "zh-CN": "未认证。" }),
        hint: [
          localize({
            "en-US": `Aliyun OAuth:       ${oauthLogin} (recommended)`,
            "zh-CN": `阿里云 OAuth：       ${oauthLogin}（推荐）`,
          }),
          localize({
            "en-US": `API key (model):   ${apiKeyLogin} or DASHSCOPE_API_KEY`,
            "zh-CN": `模型 API Key：   ${apiKeyLogin} 或 DASHSCOPE_API_KEY`,
          }),
          localize({
            "en-US": `Console gateway:   ${consoleLogin} (compatible)`,
            "zh-CN": `控制台网关：   ${consoleLogin}（兼容）`,
          }),
          localize({
            "en-US": `OpenAPI (AK/SK):   ${pre ? openApiLogin : `${openApiGuide} (browser guide; or paste --access-key-id / --access-key-secret)`}`,
            "zh-CN": `OpenAPI（AK/SK）：   ${pre ? openApiLogin : `${openApiGuide}（浏览器引导；或粘贴 --access-key-id / --access-key-secret）`}`,
          }),
          localize({
            "en-US": `Get API Key: ${API_KEY_PAGE}`,
            "zh-CN": `获取 API Key：${API_KEY_PAGE}`,
          }),
        ].join("\n"),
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
      );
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
          "en-US": `  Console gateway:  not configured (recommended: ${oauthLogin}; compatible: ${consoleLogin})`,
          "zh-CN": `  控制台网关：  未配置（推荐：${oauthLogin}；兼容：${consoleLogin}）`,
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
