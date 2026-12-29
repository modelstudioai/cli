import { stripVTControlCharacters } from "node:util";
import {
  BailianError,
  ExitCode,
  formatOutput,
  type CommandOutput,
  type LocalizedText,
  type OutputMessage,
  type Settings,
} from "bailian-cli-core";
import type { CredentialTarget } from "../urls.ts";
import { errorHint, normalizeError } from "../error-handler.ts";
import { createTranslator } from "../i18n.ts";
import { diagnosticPayload } from "./diagnostics.ts";
import { ConfirmationRequiredError } from "../confirm.ts";

export interface OutputWriter {
  write(chunk: string): unknown;
}

export interface OutputReporterOptions {
  settings: Pick<Settings, "output" | "quiet" | "verbose">;
  stdout?: OutputWriter;
  stderr?: OutputWriter;
  localize?: (text: LocalizedText) => string;
  commandPrefix?: string;
  /** Product command existence check for recovery hint capability gating. */
  hasCommand?: (path: string) => boolean;
  /** Profile pinned in recovery hints (via resolveRecoveryConfigName). */
  configName?: string;
  /** Read the invocation's pre-release mode, which may be resolved after reporter creation. */
  isPreControlPlane?: () => boolean;
}

export interface OutputReporter {
  output: CommandOutput;
  /** Override the profile pinned in recovery hints (e.g. after API Key fallback). */
  setRecoveryConfigName(name: string | undefined, target?: CredentialTarget): void;
  /** Runtime-only terminal error rendering. The lifecycle owns process exit. */
  error(error: unknown): ExitCode;
}

/** Each invocation owns its writers, final result slot and terminal error state. */
export function createOutputReporter(options: OutputReporterOptions): OutputReporter {
  const { output: format, quiet, verbose } = options.settings;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const translator = createTranslator("en-US");
  const localize = options.localize ?? ((text: LocalizedText) => translator.localize(text));
  let resultWritten = false;
  let errorCode: ExitCode | undefined;
  let recoveryConfigName = options.configName;
  let recoveryTarget: CredentialTarget = {};

  function diagnostic(level: "warning" | "debug", input: OutputMessage): void {
    const payload = diagnosticPayload(input, localize, format);
    if (format === "json") {
      stderr.write(JSON.stringify({ [level]: payload }) + "\n");
    } else {
      const label =
        level === "warning" ? localize({ "en-US": "Warning", "zh-CN": "警告" }) : "debug";
      const details = payload.details === undefined ? "" : ` ${JSON.stringify(payload.details)}`;
      stderr.write(stripVTControlCharacters(`${label}: ${payload.message}${details}`) + "\n");
    }
  }

  function information(message: LocalizedText): void {
    if (format === "text" && !quiet) {
      stderr.write(
        stripVTControlCharacters(diagnosticPayload(message, localize, format).message) + "\n",
      );
    }
  }

  return {
    output: {
      result(data, resultOptions) {
        if (resultWritten) {
          throw new BailianError(
            localize({
              "en-US": "A final result has already been written.",
              "zh-CN": "最终结果已经输出，不能重复输出。",
            }),
          );
        }
        // Serialize before writing; invalid values must not reserve the result slot.
        const serialized =
          format === "text" && resultOptions?.text !== undefined
            ? resultOptions.text
            : formatOutput(data, format);
        if (typeof serialized !== "string") {
          throw new BailianError(
            localize({
              "en-US": "The final result is not serializable.",
              "zh-CN": "最终结果无法序列化。",
            }),
          );
        }
        stdout.write(serialized + "\n");
        resultWritten = true;
      },
      progress: information,
      info: information,
      warning: (warning) => diagnostic("warning", warning),
      debug(details) {
        if (verbose) diagnostic("debug", details);
      },
    },
    setRecoveryConfigName(name, target) {
      if (target) recoveryTarget = target;
      recoveryConfigName = name;
    },
    error(error) {
      if (errorCode !== undefined) return errorCode;
      const failure = normalizeError(
        error,
        options.commandPrefix ?? "cli",
        localize,
        recoveryConfigName,
        options.hasCommand,
      );
      const hint = errorHint(failure, options.commandPrefix ?? "cli", localize, {
        ...recoveryTarget,
        hasCommand: options.hasCommand,
        configName: recoveryConfigName,
        preControlPlane: options.isPreControlPlane?.(),
      });
      if (verbose && error instanceof Error && !(error instanceof BailianError)) {
        diagnostic("debug", {
          code: "ERROR_STACK",
          message: { "en-US": "Error stack", "zh-CN": "错误调用栈" },
          details: { stack: error.stack },
        });
      }
      if (format === "json") {
        const payload = failure.toJSON();
        if (hint !== undefined) payload.error.hint = hint;
        stderr.write(JSON.stringify(payload) + "\n");
      } else {
        const lines: string[] = [];
        if (failure instanceof ConfirmationRequiredError) {
          const details = failure.toJSON().error;
          if (details.target) {
            const { config, base_url, resource_id, api_key_source } = details.target;
            if (resource_id) lines.push(`ID: ${JSON.stringify(resource_id)}`);
            lines.push(`Profile: ${config}`);
            if (api_key_source && api_key_source !== "config")
              lines.push(
                `API Key: ${api_key_source === "env" ? "DASHSCOPE_API_KEY" : "--api-key"}`,
              );
            lines.push(
              `Base URL: ${base_url ?? localize({ "en-US": "Undetermined. Check credentials before confirming.", "zh-CN": "尚未确定，请先核对凭证再确认。" })}`,
            );
          }
          if (details.plan === undefined) {
            for (const notice of details.notices ?? []) lines.push(notice.message);
          }
          if (details.plan !== undefined) {
            lines.push(
              JSON.stringify({ plan: details.plan, notices: details.notices ?? [] }, null, 2),
            );
          }
        }
        const field = (label: LocalizedText, value: string | number) =>
          lines.push(`${localize(label)}: ${value}`);
        field({ "en-US": "Error", "zh-CN": "错误" }, failure.message);
        if (hint) field({ "en-US": "Hint", "zh-CN": "提示" }, hint);
        if (failure.api?.httpStatus !== undefined) {
          const suffix = failure.api.apiCode ? ` (${failure.api.apiCode})` : "";
          field({ "en-US": "Status", "zh-CN": "状态" }, `HTTP ${failure.api.httpStatus}${suffix}`);
        } else if (failure.api?.apiCode)
          field({ "en-US": "Code", "zh-CN": "错误码" }, failure.api.apiCode);
        if (failure.api?.requestId)
          field({ "en-US": "Request ID", "zh-CN": "请求 ID" }, failure.api.requestId);
        let cause: unknown = failure.cause;
        const seen = new Set<Error>();
        while (cause instanceof Error && seen.size < 5 && !seen.has(cause)) {
          seen.add(cause);
          const code = (cause as NodeJS.ErrnoException).code;
          const repeatsNormalizedMessage =
            failure !== error && cause === error && cause.message === failure.message && !code;
          if (!repeatsNormalizedMessage) {
            const message = cause.message;
            field(
              { "en-US": "Caused by", "zh-CN": "原因" },
              code ? `${code}: ${message}` : message,
            );
          }
          cause = cause.cause;
        }
        field({ "en-US": "Exit code", "zh-CN": "退出码" }, failure.exitCode);
        stderr.write(stripVTControlCharacters(lines.join("\n")) + "\n");
      }
      errorCode = failure.exitCode;
      return errorCode;
    },
  };
}
