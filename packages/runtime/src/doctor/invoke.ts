/**
 * In-process command invocation for the diagnostic tool host.
 *
 * Reuses the runtime's own dispatch path (flag parsing → authStage →
 * runCommandStage) with a capturing reporter, so a tool call never spawns a
 * subprocess and never writes to the parent's stdout/stderr. Telemetry,
 * update checks and confirmation stages are deliberately stripped: evidence
 * collection is read-only and must stay side-effect free.
 */
import {
  BailianError,
  Client,
  GLOBAL_FLAGS,
  buildSettings,
  createRequestSignals,
  credentialFlagDefs,
  formatCommand,
  makeAuthStore,
  makeConfigStore,
  optionalModelBaseUrlState,
  type AnyCommand,
  type FlagsDef,
  type Identity,
  type LocalizedText,
  type OutputDiagnostic,
  type ParsedFlags,
  type ResolutionSources,
  type SourceFlags,
} from "bailian-cli-core";
import { camelToKebab, parseFlags } from "../args.ts";
import { createCommandPackManager } from "../command-packs/manager.ts";
import { normalizeError } from "../error-handler.ts";
import {
  authExchangeReporter,
  authStage,
  compose,
  runCommandStage,
  type RunContext,
} from "../middleware.ts";
import { createOutputReporter } from "../output/reporter.ts";

export interface InvokeCommandOptions {
  command: AnyCommand;
  /** Command path segments, e.g. ["monitor","errors"]. */
  path: string[];
  /** camelCase flag values; serialized to --kebab argv tokens. */
  args: Record<string, unknown>;
  positionals?: Record<string, string>;
  identity: Identity;
  /** Parent invocation sources; credential/global flags are inherited. */
  sources: ResolutionSources;
  localize: (text: LocalizedText) => string;
}

export interface InvokedCommandError {
  code: string;
  message: string;
  httpStatus?: number;
  apiCode?: string;
  requestId?: string;
  exitCode: number;
}

export interface InvokedCommandResult {
  ok: boolean;
  /** Parsed JSON document written by the command's output.result. */
  result?: unknown;
  warnings: OutputDiagnostic[];
  error?: InvokedCommandError;
}

const EXIT_CODE_NAMES: Record<number, string> = {
  1: "GENERAL",
  2: "USAGE",
  3: "AUTH",
  4: "QUOTA",
  5: "TIMEOUT",
  6: "NETWORK",
  7: "CONFIRMATION_REQUIRED",
  10: "CONTENT_FILTER",
  130: "INTERRUPTED",
};

/** Render one scalar argv token; objects fall back to JSON, never [object Object]. */
function toolArgString(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return JSON.stringify(value);
}

/** Serialize camelCase args into argv tokens understood by parseFlags. */
export function serializeToolArgs(args: Record<string, unknown>, defs: FlagsDef): string[] {
  const argv: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null || value === false) continue;
    const flag = `--${camelToKebab(key)}`;
    const definition = defs[key];
    if (definition?.type === "switch") {
      if (value === true) argv.push(flag);
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) argv.push(flag, toolArgString(item));
      continue;
    }
    argv.push(flag, toolArgString(value));
  }
  return argv;
}

function pick(obj: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (key in obj) out[key] = obj[key];
  return out;
}

function collectWarnings(chunks: string[]): OutputDiagnostic[] {
  const warnings: OutputDiagnostic[] = [];
  for (const line of chunks.join("").split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as { warning?: OutputDiagnostic };
      if (parsed.warning) warnings.push(parsed.warning);
    } catch {
      /* non-JSON stderr lines are not structured warnings */
    }
  }
  return warnings;
}

/** Run one read-only command in process and capture its JSON result. */
export async function invokeCommandInProcess(
  options: InvokeCommandOptions,
): Promise<InvokedCommandResult> {
  const { command, path, args, identity, localize } = options;
  const credDefs = credentialFlagDefs(command);
  const defs: FlagsDef = { ...credDefs, ...command.flags };
  const argv = serializeToolArgs(args, defs);

  let parsedFlags: ParsedFlags<FlagsDef>;
  try {
    parsedFlags = parseFlags(argv, defs, localize);
  } catch (error) {
    const failure = normalizeError(
      error,
      formatCommand(identity),
      localize,
      options.sources.configName,
    );
    return {
      ok: false,
      warnings: [],
      error: {
        code: EXIT_CODE_NAMES[failure.exitCode] ?? "GENERAL",
        message: failure.message,
        exitCode: failure.exitCode,
      },
    };
  }

  const globalFlags = pick(parsedFlags, [
    ...Object.keys(GLOBAL_FLAGS),
    ...Object.keys(credDefs),
  ]) as Partial<SourceFlags>;
  const ownFlags = pick(parsedFlags, Object.keys(command.flags ?? {})) as ParsedFlags<FlagsDef>;
  const invalid = await command.validate?.(ownFlags);
  if (invalid) {
    return {
      ok: false,
      warnings: [],
      error: { code: "USAGE", message: localize(invalid), exitCode: 2 },
    };
  }

  // Inherit the parent's credential/global flags; force JSON + quiet capture.
  const sources: ResolutionSources = {
    ...options.sources,
    flags: {
      ...options.sources.flags,
      ...globalFlags,
      output: "json",
      quiet: true,
      verbose: false,
    },
  };
  const settings = {
    ...buildSettings(sources),
    output: "json" as const,
    quiet: true,
    verbose: false,
  };

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const reporter = createOutputReporter({
    settings: { output: "json", quiet: true, verbose: false },
    stdout: { write: (chunk) => stdoutChunks.push(chunk) },
    stderr: { write: (chunk) => stderrChunks.push(chunk) },
    localize,
    commandPrefix: formatCommand(identity),
    hasCommand: () => false,
    configName: sources.configName,
  });

  const ctx: RunContext = {
    identity,
    output: reporter.output,
    path,
    command,
    flags: ownFlags,
    positionals: options.positionals ?? {},
    confirmed: true,
    localize,
    settings,
    sources,
    configStore: makeConfigStore(sources.configName, sources.configPath),
    authStore: makeAuthStore(sources, {
      onAuthExchange: authExchangeReporter(reporter.output),
      identity,
      timeout: settings.timeout,
      debug: (diagnostic) => reporter.output.debug(diagnostic),
      warning: (diagnostic) => reporter.output.warning(diagnostic),
    }),
    commandPacks: createCommandPackManager(identity, { supported: {} }, reporter.output),
    client: new Client({
      identity,
      settings,
      debug: (diagnostic) => reporter.output.debug(diagnostic),
      ...optionalModelBaseUrlState(sources),
      requestSignals: createRequestSignals(),
    }),
  };

  try {
    await compose([authStage, runCommandStage])(ctx);
  } catch (error) {
    const failure =
      error instanceof BailianError
        ? error
        : normalizeError(error, formatCommand(identity), localize, sources.configName);
    return {
      ok: false,
      warnings: collectWarnings(stderrChunks),
      error: {
        code: EXIT_CODE_NAMES[failure.exitCode] ?? "GENERAL",
        message: failure.message,
        ...(failure.api?.httpStatus !== undefined ? { httpStatus: failure.api.httpStatus } : {}),
        ...(failure.api?.apiCode ? { apiCode: failure.api.apiCode } : {}),
        ...(failure.api?.requestId ? { requestId: failure.api.requestId } : {}),
        exitCode: failure.exitCode,
      },
    };
  }

  const stdout = stdoutChunks.join("").trim();
  let result: unknown;
  if (stdout) {
    try {
      result = JSON.parse(stdout);
    } catch {
      return {
        ok: false,
        warnings: collectWarnings(stderrChunks),
        error: {
          code: "GENERAL",
          message: `command "${path.join(" ")}" produced non-JSON output`,
          exitCode: 1,
        },
      };
    }
  }
  return { ok: true, result, warnings: collectWarnings(stderrChunks) };
}
