import {
  CredentialError,
  formatCommand,
  BailianError,
  ExitCode,
  isSandboxNetworkDenialCode,
  type LocalizedText,
} from "bailian-cli-core";
import type { OutputReporter } from "./output/reporter.ts";
import { flushOutput } from "./output/flush.ts";
import { sanitizeDiagnosticDetails } from "./output/diagnostics.ts";
import { type CredentialTarget, isTokenPlanProfile, modelKeyPage } from "./urls.ts";

/** Render the error, flush tracked stderr/stdout, then terminate. */
export async function handleError(
  error: unknown,
  reporter: Pick<OutputReporter, "error">,
): Promise<never> {
  const code = reporter.error(error);
  // Wait until writes complete; no timeout, so format-based warnings do not apply.
  await flushOutput(null);
  process.exit(code);
}

export function normalizeError(
  error: unknown,
  commandPrefix: string,
  localize: Localize,
  configName?: string,
  hasCommand?: ErrorHintOptions["hasCommand"],
): BailianError {
  if (error instanceof BailianError) return error;
  if (error instanceof Error) {
    return (
      classifyRuntimeError(error, commandPrefix, localize, configName, hasCommand) ??
      new BailianError(error.message, ExitCode.GENERAL, undefined, { cause: error })
    );
  }
  const message =
    error !== null && typeof error === "object"
      ? JSON.stringify(sanitizeDiagnosticDetails(error))
      : String(error);
  return new BailianError(message, ExitCode.GENERAL);
}

type Localize = (text: LocalizedText) => string;
const english: Localize = (text) => (typeof text === "string" ? text : text["en-US"]);

/**
 * Format a recovery command; append `--config <name>` when a profile must be pinned
 * so following the hint does not hit the wrong credentials/billing config.
 */
function recoveryCommand(commandPrefix: string, args: string, configName?: string): string {
  const withConfig = configName ? `${args} --config ${configName}` : args;
  return formatCommand(commandPrefix, withConfig);
}

/** Pin the guide's site and profile when saving the pair, even for an explicit domestic site. */
export function openApiPasteCommand(
  commandPrefix: string,
  options: { site?: string; config?: string } = {},
): string {
  const site =
    options.site === "international" || options.site === "domestic"
      ? ` --console-site ${options.site}`
      : "";
  return recoveryCommand(
    commandPrefix,
    `auth login --open-api --access-key-id <id> --access-key-secret <secret>${site}`,
    options.config?.trim(),
  );
}

function controlLogin(mode: "oauth" | "open-api", target: CredentialTarget) {
  const site =
    target.consoleSite === "international" || target.consoleSite === "domestic"
      ? ` --console-site ${target.consoleSite}`
      : "";
  const region =
    mode === "oauth" &&
    (target.consoleRegion === "cn-beijing" || target.consoleRegion === "ap-southeast-1")
      ? ` --console-region ${target.consoleRegion}`
      : "";
  return `auth login --${mode}${site}${region}`;
}

/** Complete recovery text supplied before Console errors can be wrapped by commands. */
export function aliyunRecoveryHint(
  commandPrefix: string,
  configName?: string,
  localize: Localize = english,
  target: CredentialTarget = {},
): string {
  const command = recoveryCommand(commandPrefix, controlLogin("oauth", target), configName);
  return localize({
    "en-US": `Run \`${command}\` to sign in to Aliyun again.`,
    "zh-CN": `请运行 \`${command}\` 重新登录阿里云。`,
  });
}

export function consoleRecoveryHint(
  commandPrefix: string,
  configName?: string,
  aliyun = false,
  localize: Localize = english,
  target: ErrorHintOptions = {},
): string {
  if (target.hasCommand?.("auth login") === false)
    return localize({
      "en-US": "Sign in to Console using the CLI that manages this profile.",
      "zh-CN": "请使用管理此配置的 CLI 登录控制台。",
    });
  if (aliyun) return aliyunRecoveryHint(commandPrefix, configName, localize, target);
  const command = recoveryCommand(commandPrefix, controlLogin("oauth", target), configName);
  return localize({
    "en-US": `Run \`${command}\` to open your browser and authorize Console access.`,
    "zh-CN": `请运行 \`${command}\` 打开浏览器，登录阿里云并授权访问控制台。`,
  });
}

/** Native DashScope code for free-tier-only exhaustion (not TPS/TPM insufficient_quota). */
const FREE_TIER_ONLY_API_CODE = "AllocationQuota.FreeTierOnly";

export interface ErrorHintOptions extends CredentialTarget {
  /**
   * Product command existence check. Free-tier recovery renders only when both
   * `usage free` and `usage freetier` exist in the product command map.
   */
  hasCommand?: (path: string) => boolean;
  /**
   * Profile to pin in recovery commands (via `resolveRecoveryConfigName`).
   * Implicit default is undefined; explicit `--config default` is `"default"`.
   */
  configName?: string;
  /** Pre-release mode resolved by the hosting CLI for this invocation. */
  preControlPlane?: boolean;
}

/** Detect AllocationQuota.FreeTierOnly without matching TPS/TPM insufficient_quota. */
function isFreeTierOnlyExhausted(error: BailianError): boolean {
  if (error.api?.apiCode === FREE_TIER_ONLY_API_CODE) return true;
  const message = error.message;
  // Documented FreeTierOnly copy, plus OpenAI-compat wrappers that keep the
  // distinctive "use free tier only" phrase when type/code are remapped.
  return (
    /use free tier only/i.test(message) ||
    /The free tier of the model has been exhausted/i.test(message)
  );
}

/** Localized free-tier recovery steps; only call when the product exposes usage commands. */
function freeTierRecoveryHint(
  commandPrefix: string,
  localize: Localize,
  configName?: string,
): string {
  const statusCommand = recoveryCommand(commandPrefix, "usage free --model <model>", configName);
  // Omit --yes so the caller hits the confirmation gate (exit 7) first.
  const disableCommand = recoveryCommand(
    commandPrefix,
    "usage freetier --off --model <model>",
    configName,
  );
  return localize({
    "en-US": `Check status: ${statusCommand}\nTo keep calling after free quota runs out (pay-as-you-go), disable auto-stop — confirmation required: ${disableCommand}`,
    "zh-CN": `查看状态：${statusCommand}\n若要在免费额度用尽后按量继续调用，请停用自动停止（需确认）：${disableCommand}`,
  });
}

/** Shared first-step instructions for command failures and auth status. */
export function credentialGuidance(
  domain: "apiKey" | "console" | "openapi" | "incomplete-openapi-config",
  commandPrefix: string,
  localize: Localize,
  options: ErrorHintOptions = {},
): string {
  const { configName } = options;
  const supportsLogin = options.hasCommand?.("auth login") !== false;
  if (domain === "apiKey") {
    const page = modelKeyPage(options);
    const keySource = isTokenPlanProfile(options)
      ? localize({
          "en-US": `Get your Token Plan subscription API Key at ${page}`,
          "zh-CN": `请在订阅管理页面获取 Token Plan 专属 API Key：${page}`,
        })
      : localize({
          "en-US": `Create a model API Key at ${page}`,
          "zh-CN": `在百炼控制台创建模型 API Key：${page}`,
        });
    const plan = isTokenPlanProfile(options);
    const login = recoveryCommand(
      commandPrefix,
      plan ? "auth login --api-key <your-key>" : "auth login --api-key <your-key> --base-url <url>",
      configName,
    );
    if (!plan) {
      const paired = localize({
        "en-US":
          "Set DASHSCOPE_API_KEY and DASHSCOPE_BASE_URL together, or pass --api-key with --base-url.",
        "zh-CN":
          "请成对设置 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL，或同时传入 --api-key 和 --base-url。",
      });
      const instruction = localize({
        "en-US": `Then run \`${login}\` locally.`,
        "zh-CN": `然后在本地运行 \`${login}\`。`,
      });
      return [keySource, supportsLogin && instruction, paired].filter(Boolean).join("\n");
    }
    const setup = supportsLogin
      ? localize({
          "en-US": `Then run \`${login}\` locally, set DASHSCOPE_API_KEY, or pass --api-key.`,
          "zh-CN": `然后在本地运行 \`${login}\`，也可设置 DASHSCOPE_API_KEY 或传入 --api-key。`,
        })
      : localize({
          "en-US": "Set DASHSCOPE_API_KEY or pass --api-key.",
          "zh-CN": "请设置 DASHSCOPE_API_KEY 或传入 --api-key。",
        });
    return [keySource, setup].join("\n");
  }
  if (domain === "console")
    return consoleRecoveryHint(commandPrefix, configName, false, localize, options);

  if (options.openApiRegion === "us-east-1") {
    return localize({
      "en-US":
        "Browser login does not support us-east-1. Set BAILIAN_ACCESS_KEY_ID and BAILIAN_ACCESS_KEY_SECRET together (or the ALIBABA_CLOUD_* pair).",
      "zh-CN":
        "us-east-1 不支持浏览器登录。请在本地同时设置 BAILIAN_ACCESS_KEY_ID 和 BAILIAN_ACCESS_KEY_SECRET，或使用同一来源的 ALIBABA_CLOUD_* 密钥对。",
    });
  }
  const oauthLogin = recoveryCommand(
    commandPrefix,
    controlLogin("oauth", {
      consoleSite: options.consoleSite,
      consoleRegion: options.openApiRegion ?? options.consoleRegion,
    }),
    configName,
  );
  const guideArgs = controlLogin("open-api", options);
  const loginWithPair = () =>
    openApiPasteCommand(commandPrefix, { site: options.consoleSite, config: configName });
  if (options.preControlPlane) {
    const passPair = localize({
      "en-US":
        "Keep pre-release mode enabled. If the command accepts AccessKey flags, pass both `--access-key-id` and `--access-key-secret`.",
      "zh-CN":
        "请保持预发模式开启。如果命令支持 AccessKey 参数，请同时传入 `--access-key-id` 和 `--access-key-secret`。",
    });
    if (!options.hasCommand?.("auth login")) return passPair;
    const login = loginWithPair();
    return `${passPair} ${localize({
      "en-US": `Or run \`${oauthLogin}\`. To save a static pair, run \`${login}\`.`,
      "zh-CN": `或运行 \`${oauthLogin}\`。如需保存静态 AccessKey，请运行 \`${login}\`。`,
    })}`;
  }
  if (!supportsLogin)
    return localize({
      "en-US":
        "Set BAILIAN_ACCESS_KEY_ID and BAILIAN_ACCESS_KEY_SECRET or pass --access-key-id and --access-key-secret.",
      "zh-CN":
        "请设置 BAILIAN_ACCESS_KEY_ID 和 BAILIAN_ACCESS_KEY_SECRET，或传入 --access-key-id 和 --access-key-secret。",
    });
  const guide = recoveryCommand(commandPrefix, guideArgs, configName);
  const browser = localize({
    "en-US": `Run \`${oauthLogin}\` to authorize OpenAPI access in your browser (recommended). For static AK/SK, run \`${guide}\` to open the browser setup guide, then run the command it provides locally to save the pair.`,
    "zh-CN": `推荐运行 \`${oauthLogin}\` 在浏览器中授权访问 OpenAPI。使用静态 AK/SK 时，运行 \`${guide}\` 打开浏览器配置向导，再按向导给出的命令在本地保存密钥对。`,
  });
  if (domain === "incomplete-openapi-config") {
    const login = loginWithPair();
    return [
      browser,
      localize({
        "en-US": `To complete this profile with an existing pair, run \`${login}\`.`,
        "zh-CN": `如已有密钥对，请运行 \`${login}\` 补全当前配置。`,
      }),
    ].join("\n");
  }
  return [
    browser,
    localize({
      "en-US":
        "You can also set BAILIAN_ACCESS_KEY_ID and BAILIAN_ACCESS_KEY_SECRET (or ALIBABA_CLOUD_*), or pass --access-key-id and --access-key-secret.",
      "zh-CN":
        "也可设置 BAILIAN_ACCESS_KEY_ID 和 BAILIAN_ACCESS_KEY_SECRET（或 ALIBABA_CLOUD_*），或传入 --access-key-id 和 --access-key-secret。",
    }),
  ].join("\n");
}

/** Add runtime-owned recovery guidance without modifying service error messages. */
export function errorHint(
  error: BailianError,
  commandPrefix: string,
  localize: Localize = english,
  options: ErrorHintOptions = {},
): string | undefined {
  const configName = options.configName;
  let hint = error.hint;
  if (error instanceof CredentialError) {
    switch (error.reason) {
      case "changed-openapi-identity":
        return localize({
          "en-US":
            "Credentials or endpoints changed during this command; rerun it using the intended profile.",
          "zh-CN": "命令执行期间凭据或端点已变更，请使用目标配置重新执行。",
        });
      case "aliyun-oauth-session":
      case "missing-aliyun-session":
      case "invalid-aliyun-session":
      case "aliyun-refresh-uncertain":
        return options.hasCommand?.("auth login")
          ? aliyunRecoveryHint(commandPrefix, configName, localize, options)
          : localize({
              "en-US": "Use the CLI that manages this profile to sign in to Aliyun again.",
              "zh-CN": "请使用管理此配置的 CLI 重新登录阿里云。",
            });
      case "missing-model-url":
        return localize({
          "en-US":
            "Pair --api-key with --base-url, or set DASHSCOPE_API_KEY and DASHSCOPE_BASE_URL together.",
          "zh-CN":
            "命令行请同时传入 --api-key 和 --base-url，环境变量请同时设置 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。",
        });
      case "missing-target-api-key":
        return localize({
          "en-US": "Pass --api-key or set DASHSCOPE_API_KEY for the trusted endpoint.",
          "zh-CN": "请为指定的可信端点传入 --api-key 或设置 DASHSCOPE_API_KEY。",
        });
      case "missing-api-key":
        return [
          credentialGuidance("apiKey", commandPrefix, localize, options),
          options.hasCommand?.("auth status") !== false &&
            recoveryCommand(commandPrefix, "auth status", configName),
        ]
          .filter(Boolean)
          .join("\n");
      case "missing-console-token":
        return credentialGuidance("console", commandPrefix, localize, options);
      case "unverified-console-renewal":
      case "expired-console-session":
        return hint ?? credentialGuidance("console", commandPrefix, localize, options);
      case "incomplete-openapi-config":
        return credentialGuidance(error.reason, commandPrefix, localize, options);
      case "missing-openapi-pair":
        return credentialGuidance("openapi", commandPrefix, localize, options);
      case "incomplete-openapi-flag":
      case "incomplete-openapi-env":
        return hint;
    }
  }
  if (
    error.api?.apiCode &&
    /^(?:InvalidApiKey|invalid_api_key)(?:\.|$)/iu.test(error.api.apiCode)
  ) {
    const guidance = credentialGuidance("apiKey", commandPrefix, localize, options);
    if (!hint) return guidance;
    return hint.includes(guidance) ? hint : `${hint}\n${guidance}`;
  }
  // Keep existing context such as a task ID when adding free-tier recovery.
  // Dedup against the full recovery text only — commands must not assemble this
  // guidance themselves (see docs/agents/error-hint-change.md).
  const supportsFreeTier =
    options.hasCommand?.("usage free") === true && options.hasCommand?.("usage freetier") === true;
  if (supportsFreeTier && isFreeTierOnlyExhausted(error)) {
    const recovery = freeTierRecoveryHint(commandPrefix, localize, configName);
    if (!hint?.includes(recovery)) {
      hint = hint ? `${hint}\n${recovery}` : recovery;
    }
  }
  // AUTH also covers role grants, service activation and third-party providers.
  // Only a known credential domain can determine the correct login instructions.
  return hint;
}

/** Shared local-error classification; service errors are never reclassified. */
export function classifyRuntimeError(
  error: Error,
  commandPrefix: string,
  localize: Localize = english,
  configName?: string,
  hasCommand?: ErrorHintOptions["hasCommand"],
): BailianError | undefined {
  if (error instanceof BailianError) return error;
  const baseUrlHint = localize({
    "en-US": `If the DashScope host is wrong, check baseUrl (--base-url, ${recoveryCommand(commandPrefix, "config show", configName)}, or DASHSCOPE_BASE_URL).`,
    "zh-CN": `如果 DashScope 主机地址有误，请检查 baseUrl（--base-url、${recoveryCommand(commandPrefix, "config show", configName)} 或 DASHSCOPE_BASE_URL）。`,
  });
  if (
    error.name === "AbortError" ||
    error.name === "TimeoutError" ||
    error.message.includes("timed out")
  ) {
    return new BailianError(
      localize({ "en-US": "Request timed out.", "zh-CN": "请求超时。" }),
      ExitCode.TIMEOUT,
      hasCommand?.("auth status") === false
        ? localize({
            "en-US": `Try increasing --timeout (e.g. --timeout 60).\n${baseUrlHint}`,
            "zh-CN": `请尝试增大 --timeout（例如 --timeout 60）。\n${baseUrlHint}`,
          })
        : localize({
            "en-US": `Try increasing --timeout (e.g. --timeout 60).\n${baseUrlHint}\nRun: ${recoveryCommand(commandPrefix, "auth status", configName)} — to check credentials.`,
            "zh-CN": `请尝试增大 --timeout（例如 --timeout 60）。\n${baseUrlHint}\n运行 ${recoveryCommand(commandPrefix, "auth status", configName)} 检查凭证。`,
          }),
      { cause: error },
    );
  }
  if (error instanceof TypeError && error.message === "fetch failed") {
    const cause = error.cause as NodeJS.ErrnoException | undefined;
    const detailParts = [
      cause?.code,
      cause?.message !== cause?.code ? cause?.message : undefined,
    ].filter(Boolean);
    const detail = detailParts.length
      ? detailParts.join(": ")
      : localize({ "en-US": "unknown cause", "zh-CN": "未知原因" });
    return new BailianError(
      localize({
        "en-US": `Network request failed: ${detail}`,
        "zh-CN": `网络请求失败：${detail}`,
      }),
      ExitCode.NETWORK,
      networkHint(cause?.code, commandPrefix, baseUrlHint, localize),
      { cause: cause ?? error },
    );
  }
  const errno = (error as NodeJS.ErrnoException).code;
  if (typeof errno === "string" && errno.startsWith("E")) {
    let hint: LocalizedText = {
      "en-US": "Check the file path and permissions.",
      "zh-CN": "请检查文件路径和权限。",
    };
    if (errno === "ENOENT")
      hint = { "en-US": "File or directory not found.", "zh-CN": "文件或目录不存在。" };
    else if (errno === "EACCES" || errno === "EPERM")
      hint = {
        "en-US": "Permission denied — check file or directory permissions.",
        "zh-CN": "权限不足，请检查文件或目录权限。",
      };
    else if (errno === "ENOSPC")
      hint = {
        "en-US": "Disk full — free up space and try again.",
        "zh-CN": "磁盘已满，请释放空间后重试。",
      };
    return new BailianError(
      localize({
        "en-US": `File system error: ${error.message}`,
        "zh-CN": `文件系统错误：${error.message}`,
      }),
      ExitCode.GENERAL,
      localize(hint),
      { cause: error },
    );
  }
  return undefined;
}

function networkHint(
  code: string | undefined,
  commandPrefix: string,
  baseUrlHint: string,
  localize: Localize,
): string {
  // Sandbox network denial (connect fails immediately with EPERM/EACCES/ENETUNREACH/EHOSTUNREACH):
  // mirrors and retries cannot help; guide toward enabling network in the agent settings or running in a regular terminal.
  if (isSandboxNetworkDenialCode(code)) {
    return localize({
      "en-US": `Outbound network appears to be blocked by the execution environment (e.g. an AI agent sandbox). Enable network access for this process in the agent settings, or run ${commandPrefix} in a regular terminal. If an egress proxy is required, set HTTPS_PROXY.`,
      "zh-CN": `出站网络似乎被执行环境（如 AI agent 沙箱）阻断。请在 agent 设置中为本进程放行网络，或在普通终端中运行 ${commandPrefix}。如需经代理出站，请设置 HTTPS_PROXY。`,
    });
  }
  switch (code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return localize({
        "en-US": `DNS resolution failed. Check DNS / network. ${baseUrlHint}`,
        "zh-CN": `DNS 解析失败，请检查 DNS 和网络。${baseUrlHint}`,
      });
    case "ECONNREFUSED":
      return localize({
        "en-US": "Connection refused. Check the target host/port and proxy settings.",
        "zh-CN": "连接被拒绝，请检查目标主机、端口和代理配置。",
      });
    case "ECONNRESET":
      return localize({
        "en-US": `Connection reset by peer. Retry, or check proxy / firewall.\nIf you are behind a VPN or corporate proxy, route ${commandPrefix} through it:\nexport HTTPS_PROXY=http://127.0.0.1:<proxy-port>`,
        "zh-CN": `连接被对端重置，请重试或检查代理和防火墙。\n如果使用 VPN 或企业代理，请为 ${commandPrefix} 配置代理：\nexport HTTPS_PROXY=http://127.0.0.1:<proxy-port>`,
      });
    case "ETIMEDOUT":
      return localize({
        "en-US": `Connection timed out. Check your network. ${baseUrlHint}`,
        "zh-CN": `连接超时，请检查网络。${baseUrlHint}`,
      });
    case "CERT_HAS_EXPIRED":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
      return localize({
        "en-US": "TLS certificate error. Check system clock and CA bundle.",
        "zh-CN": "TLS 证书错误，请检查系统时间和 CA 证书。",
      });
    default:
      return localize({
        "en-US": `Check network and proxy (HTTP_PROXY / HTTPS_PROXY). ${baseUrlHint}`,
        "zh-CN": `请检查网络和代理（HTTP_PROXY / HTTPS_PROXY）。${baseUrlHint}`,
      });
  }
}
