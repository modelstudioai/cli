import {
  ALIYUN_CLI_SCOPE,
  ALIYUN_OAUTH_BASE_URL,
  resolveConsoleGatewayOrigin,
  resolveModelStudioHost,
  type FlagsDef,
} from "bailian-cli-core";

const DOMESTIC_MODEL_STUDIO_HOST = resolveModelStudioHost("cn-beijing")!;
const DOMESTIC_CONSOLE_GATEWAY = resolveConsoleGatewayOrigin("cn-beijing", "domestic");

/** Aliyun OAuth specific flags shared by the `auth login --oauth` entry. */
export const ALIYUN_OAUTH_LOGIN_FLAGS = {
  clientId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "OAuth client ID; required for the first login outside pre-release",
      "zh-CN": "OAuth 客户端 ID；非预发环境首次登录必须提供",
    },
  },
  scope: {
    type: "string",
    valueHint: "<scope>",
    description: {
      "en-US": `OAuth scope (default: ${ALIYUN_CLI_SCOPE})`,
      "zh-CN": `OAuth 授权范围（默认：${ALIYUN_CLI_SCOPE}）`,
    },
  },
  oauthBaseUrl: {
    type: "string",
    valueHint: "<origin>",
    description: {
      "en-US": `OAuth token service origin (production default: ${ALIYUN_OAUTH_BASE_URL})`,
      "zh-CN": `OAuth 令牌服务源站（线上默认：${ALIYUN_OAUTH_BASE_URL}）`,
    },
  },
  authorizationUrl: {
    type: "string",
    valueHint: "<url>",
    description: {
      "en-US": "Explicit authorization URL; required for the first login outside pre-release",
      "zh-CN": "显式授权地址；非预发环境首次登录必须提供",
    },
  },
  modelstudioHost: {
    type: "string",
    valueHint: "<hostname>",
    description: {
      "en-US": `Model Studio POP hostname override (domestic production default: ${DOMESTIC_MODEL_STUDIO_HOST})`,
      "zh-CN": `Model Studio POP 主机名覆盖（国内线上默认：${DOMESTIC_MODEL_STUDIO_HOST}）`,
    },
  },
  consoleGateway: {
    type: "string",
    valueHint: "<origin>",
    description: {
      "en-US": `Console gateway origin override (domestic production default: ${DOMESTIC_CONSOLE_GATEWAY})`,
      "zh-CN": `控制台网关源站覆盖（国内线上默认：${DOMESTIC_CONSOLE_GATEWAY}）`,
    },
  },
  bailiancontrolHost: {
    type: "string",
    valueHint: "<hostname>",
    description: {
      "en-US": "Optional Bailian Control OpenAPI hostname",
      "zh-CN": "可选 Bailian Control OpenAPI 主机名",
    },
  },
} satisfies FlagsDef;
