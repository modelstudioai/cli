import { exchangeBinding } from "./console-token.ts";
export { consoleExchangeAgent, rejectedConsoleBinding } from "./console-token.ts";
import { setTimeout as wait } from "node:timers/promises";
import { isSandboxNetworkDenialCode, networkCauseCode } from "../client/network-diagnostics.ts";
import { mutateConfigFile, readConfigFile } from "../config/loader.ts";
import { BailianError } from "../errors/base.ts";
import { ExitCode } from "../errors/codes.ts";
import { withFileLock } from "../utils/file-lock.ts";

export type AuthExchangeKind = "oauth-sts" | "console-token" | "model-api-key";
export type AuthExchangeReporter = (event: {
  kind: AuthExchangeKind;
  via: "OAuth" | "AK/SK" | "STS" | "Console Token";
  profile: string;
  persisted: boolean;
}) => void;

export function reportAuthExchange(
  report: AuthExchangeReporter | undefined,
  event: Parameters<AuthExchangeReporter>[0],
): void {
  try {
    report?.(event);
  } catch {
    // A broken diagnostic stream must not fail a completed exchange.
  }
}

/**
 * One instance per command and credential target. Share concurrent preparation
 * and remember its final error so serial probes cannot start new retry budgets.
 * Success releases the promise: the provider rechecks expiry on the next call.
 * Never wrap a business request or a lower-level retry with this helper.
 */
export function commandCredential<T>(prepare: () => Promise<T>): () => Promise<T> {
  let attempt: Promise<T> | undefined;
  return () => {
    attempt ??= prepare().then((credential) => {
      attempt = undefined;
      return credential;
    });
    return attempt;
  };
}

export const AUTH_EXCHANGE_COOLDOWN_MS = 5 * 60 * 1000;

export function authRetryAfter(headers: Headers): number | undefined {
  const value = headers.get("retry-after")?.trim();
  if (!value) return undefined;
  const milliseconds = /^\d+$/u.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  if (Number.isSafeInteger(milliseconds)) return Math.max(0, milliseconds);
}

const COOLDOWN_REASONS = {
  timeout: ["timed out", "请求超时"],
  connection: ["lost its connection", "网络连接中断"],
  rateLimit: ["was rate limited", "请求被限流"],
} as const;

export interface AuthExchangeCooldown {
  until: number;
  reason: keyof typeof COOLDOWN_REASONS;
}

export function isRateLimitCode(code: string | undefined): boolean {
  return /^(?:Throttling(?:\.|$)|TooManyRequests(?:\.|$))/iu.test(code ?? "");
}

function transientExchangeReason(error: unknown): AuthExchangeCooldown["reason"] | undefined {
  const networkCode = networkCauseCode(error);
  if (isSandboxNetworkDenialCode(networkCode)) return undefined;
  if (error instanceof BailianError) {
    const status = error.api?.httpStatus;
    if (status === 429 || isRateLimitCode(error.api?.apiCode)) return "rateLimit";
    if (status === 408 || status === 504 || error.exitCode === ExitCode.TIMEOUT) return "timeout";
    if (error.exitCode === ExitCode.NETWORK) return "connection";
  }
  if (!(error instanceof Error)) return undefined;
  if (error.name === "TimeoutError") return "timeout";
  if (
    error instanceof TypeError &&
    (/fetch failed|network error|connection (?:lost|closed|reset)|socket hang up/iu.test(
      error.message,
    ) ||
      /^(?:ECONNRESET|ETIMEDOUT|EPIPE|UND_ERR_)/u.test(
        String((error.cause as NodeJS.ErrnoException | undefined)?.code ?? ""),
      ))
  )
    return "connection";
}

function exchangeRejection(error: unknown): unknown {
  if (!(error instanceof BailianError) || error.hint || error.api?.httpStatus !== 403) return error;
  return new BailianError(
    error.message,
    error.exitCode,
    "Check the current Profile's permissions for this authentication exchange. / 请检查当前 Profile 是否有权限进行此鉴权兑换。",
    { api: error.api, cause: error.cause, rawResponse: error.rawResponse },
  );
}

interface AuthExchangeOptions {
  path: string;
  configName?: string;
  kind: AuthExchangeKind;
  scope: readonly unknown[];
  timeout: number;
  dryRun?: boolean;
}

export function retryAuthExchange<Result>(
  options: AuthExchangeOptions,
  attempt: () => Promise<Result>,
): Promise<Result> {
  return withAuthExchangeLock(options, (retry) => retry(attempt));
}

/** Cache checks and persistence share the exchange lock. Only the remote operation is retryable. */
export async function withAuthExchangeLock<Result>(
  options: AuthExchangeOptions,
  operation: (retry: <Value>(attempt: () => Promise<Value>) => Promise<Value>) => Promise<Result>,
): Promise<Result> {
  const { path, configName, kind, timeout, dryRun } = options;
  const binding = exchangeBinding([kind, options.scope]);
  const cooldownError = ({ until, reason }: AuthExchangeCooldown, cause?: unknown) => {
    const seconds = Math.max(1, Math.ceil((until - Date.now()) / 1000));
    const [english, chinese] = COOLDOWN_REASONS[reason];
    const message = `Authentication exchange ${english}. Retry in ${seconds}s. / 自动兑换鉴权时${chinese}，请在 ${seconds} 秒后重试。`;
    if (cause instanceof BailianError)
      return new BailianError(cause.message, cause.exitCode, message, {
        api: cause.api,
        cause: cause.cause,
      });
    return new BailianError(
      cause instanceof Error ? cause.message : message,
      ExitCode.NETWORK,
      cause ? message : undefined,
    );
  };
  const retry = async <Value>(attempt: () => Promise<Value>) => {
    const cooldown = readConfigFile(configName, path)._auth_exchange_cooldowns?.[binding];
    if (!dryRun && cooldown && cooldown.until > Date.now()) throw cooldownError(cooldown);
    const coolDown = async (
      error: unknown,
      delay: number,
      reason: AuthExchangeCooldown["reason"],
    ) => {
      const now = Date.now();
      const until = now + Math.max(delay, AUTH_EXCHANGE_COOLDOWN_MS);
      if (!dryRun)
        await mutateConfigFile(
          (file) => {
            const active = Object.entries(file._auth_exchange_cooldowns ?? {}).filter(
              ([, entry]) => entry.until > now,
            );
            return {
              ...file,
              _auth_exchange_cooldowns: {
                ...Object.fromEntries(active),
                [binding]: { until, reason },
              },
            };
          },
          configName,
          { path },
        );
      throw cooldownError({ until, reason }, error);
    };

    try {
      return await attempt();
    } catch (error) {
      const reason = transientExchangeReason(error);
      if (!reason) throw exchangeRejection(error);
      const delay = error instanceof BailianError ? (error.api?.retryAfterMs ?? 0) : 0;
      if (delay > timeout * 1000) return coolDown(error, delay, reason);
      if (delay) await wait(delay);
      try {
        return await attempt();
      } catch (failure) {
        const finalReason = transientExchangeReason(failure);
        if (!finalReason) throw exchangeRejection(failure);
        return coolDown(
          failure,
          failure instanceof BailianError ? (failure.api?.retryAfterMs ?? 0) : 0,
          finalReason,
        );
      }
    }
  };
  const run = () => operation(retry);
  return dryRun
    ? run()
    : withFileLock(`${path}.auth-exchange-${binding}.lock`, run, (2 * timeout + 5) * 1000);
}
