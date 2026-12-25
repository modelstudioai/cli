import { CredentialError } from "bailian-cli-core";
import { formatCommand, quoteShellArgument } from "bailian-cli-core";
import {
  BailianError,
  ExitCode,
  isSandboxNetworkDenialCode,
  openApiTimestampHint,
  type LocalizedText,
} from "bailian-cli-core";
import type { OutputReporter } from "./output/reporter.ts";
import { flushOutput } from "./output/flush.ts";
import { sanitizeDiagnosticDetails } from "./output/diagnostics.ts";
import { API_KEY_PAGE } from "./urls.ts";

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
): BailianError {
  if (error instanceof BailianError) return error;
  if (error instanceof Error) {
    return (
      classifyRuntimeError(error, commandPrefix, localize, configName) ??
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
  const pinned = configName ? quoteShellArgument(configName, process.platform) : undefined;
  const withConfig = pinned ? `${args} --config ${pinned}` : args;
  return formatCommand(commandPrefix, withConfig);
}

/** Complete recovery text supplied before Console errors can be wrapped by commands. */
export function aliyunRecoveryHint(
  commandPrefix: string,
  configName?: string,
  localize: Localize = english,
): string {
  const command = recoveryCommand(commandPrefix, "auth login --oauth", configName);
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
): string {
  if (aliyun) return aliyunRecoveryHint(commandPrefix, configName, localize);
  const command = recoveryCommand(commandPrefix, "auth login --oauth", configName);
  return localize({
    "en-US": `Run \`${command}\` to sign in or refresh your console session.`,
    "zh-CN": `请运行 \`${command}\` 登录或刷新控制台会话。`,
  });
}

/** Native DashScope code for free-tier-only exhaustion (not TPS/TPM insufficient_quota). */
const FREE_TIER_ONLY_API_CODE = "AllocationQuota.FreeTierOnly";

export interface ErrorHintOptions {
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

/** Add runtime-owned recovery guidance without modifying service error messages. */
export function errorHint(
  error: BailianError,
  commandPrefix: string,
  localize: Localize,
  options: ErrorHintOptions = {},
): string | undefined {
  const configName = options.configName;
  let hint = error.hint;
  const timestampHint = openApiTimestampHint(error);
  if (timestampHint) {
    const recovery = localize(timestampHint);
    return hint && !hint.includes(recovery) ? `${hint}\n${recovery}` : hint || recovery;
  }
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
      case "aliyun-refresh-uncertain":
        return options.hasCommand?.("auth login")
          ? aliyunRecoveryHint(commandPrefix, configName, localize)
          : localize({
              "en-US": "Use the CLI that manages this profile to sign in to Aliyun again.",
              "zh-CN": "请使用管理此配置的 CLI 重新登录阿里云。",
            });
      case "missing-api-key":
        // OAuth does not provision inference keys; prefer explicit API key setup.
        return [
          `Set DASHSCOPE_API_KEY, pass --api-key, or run \`${recoveryCommand(commandPrefix, "auth login --api-key <your-key>", configName)}\`.`,
          recoveryCommand(commandPrefix, "auth status", configName),
          localize({
            "en-US": `Get API Key: ${API_KEY_PAGE}`,
            "zh-CN": `获取 API Key：${API_KEY_PAGE}`,
          }),
        ].join("\n");
      case "missing-console-token":
        return `Run \`${recoveryCommand(commandPrefix, "auth login --oauth", configName)}\`.`;
      case "unverified-console-renewal":
        return hint ?? consoleRecoveryHint(commandPrefix, configName, false, localize);
      case "expired-console-session":
        return hint ?? consoleRecoveryHint(commandPrefix, configName, false, localize);
      case "missing-openapi-pair":
      case "incomplete-openapi-config": {
        const oauthLogin = recoveryCommand(commandPrefix, "auth login --oauth", configName);
        const loginWithPair =
          "auth login --open-api --access-key-id <id> --access-key-secret <secret>";
        if (options.preControlPlane) {
          const passPair = localize({
            "en-US":
              "Keep pre-release mode enabled. If the command accepts AccessKey flags, pass both `--access-key-id` and `--access-key-secret`.",
            "zh-CN":
              "请保持预发模式开启。如果命令支持 AccessKey 参数，请同时传入 `--access-key-id` 和 `--access-key-secret`。",
          });
          if (!options.hasCommand?.("auth login")) return passPair;
          const login = recoveryCommand(commandPrefix, loginWithPair, configName);
          return `${passPair} ${localize({
            "en-US": `Or run \`${oauthLogin}\`. To save a static pair, run \`${login}\`.`,
            "zh-CN": `或运行 \`${oauthLogin}\`。如需保存静态 AccessKey，请运行 \`${login}\`。`,
          })}`;
        }
        const guide = recoveryCommand(commandPrefix, "auth login --open-api", configName);
        if (error.reason === "missing-openapi-pair") {
          return `Run \`${oauthLogin}\`. Or set BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET (or ALIBABA_CLOUD_*), pass --access-key-id / --access-key-secret, or run \`${guide}\` then paste your AccessKey.`;
        }
        return `Run \`${oauthLogin}\`. Or save a complete pair with \`${recoveryCommand(commandPrefix, loginWithPair, configName)}\`, or run \`${guide}\` for the setup guide.`;
      }
      case "incomplete-openapi-flag":
      case "incomplete-openapi-env":
        return hint;
    }
  }
  if (
    error.api?.apiCode &&
    /^(?:InvalidApiKey|invalid_api_key)(?:\.|$)/iu.test(error.api.apiCode)
  ) {
    const login = recoveryCommand(commandPrefix, "auth login --api-key <your-key>", configName);
    return localize({
      "en-US": `Configure a valid Dash API Key with \`${login}\`, DASHSCOPE_API_KEY, or --api-key.`,
      "zh-CN": `请通过 \`${login}\`、DASHSCOPE_API_KEY 或 --api-key 配置有效的 Dash API Key。`,
    });
  }
  // Append free-tier recovery before the AUTH-only early return so GENERAL
  // service errors (and async paths that already set a hint) still get guidance.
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
  if (error.exitCode !== ExitCode.AUTH) return hint;
  if (
    hint &&
    [
      "auth login --oauth",
      "auth login --console",
      "auth login --api-key",
      "auth login --open-api",
      "--access-key-id",
      "ALIBABA_CLOUD_ACCESS_KEY_",
    ].some((marker) => hint.includes(marker))
  )
    return hint;
  return [
    hint,
    `${recoveryCommand(commandPrefix, "auth login --api-key <your-key>", configName)}`,
    `${recoveryCommand(commandPrefix, "auth status", configName)}`,
    localize({ "en-US": `Get API Key: ${API_KEY_PAGE}`, "zh-CN": `获取 API Key：${API_KEY_PAGE}` }),
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}

/** Shared local-error classification; service errors are never reclassified. */
export function classifyRuntimeError(
  error: Error,
  commandPrefix: string,
  localize: Localize = english,
  configName?: string,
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
      localize({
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
