import { CommandRegistry } from "./registry.ts";
import { resolve, type Resolution } from "./resolve.ts";
import { buildCommandSchema, serializeCommandSchema } from "./introspect.ts";
import {
  compose,
  authStage,
  authExchangeReporter,
  telemetryStage,
  versionCheckStage,
  confirmationStage,
  runCommandStage,
  type RunContext,
} from "./middleware.ts";
import type {
  AnyCommand,
  FlagsDef,
  Identity,
  LocalizedText,
  ParsedFlags,
  SourceFlags,
  Settings,
  ResolutionSources,
  OutputDiagnostic,
  PreControlPlane,
} from "bailian-cli-core";
import {
  formatCommand,
  DEFAULT_LANGUAGE,
  BailianError,
  ExitCode,
  GLOBAL_FLAGS,
  UsageError,
  credentialFlagDefs,
  buildSources,
  buildSettings,
  buildOutputSettings,
  getConfigPath,
  normalizeConfigName,
  ConfigEnvironmentMismatchError,
  resolveRecoveryConfigName,
  describeAuthState,
  resolveModelBaseUrlState,
  modelStudioRegionOverride,
  makeConfigStore,
  makeAuthStore,
  flushTelemetry,
  reportFirstInstallNow,
  isFirstInstallReportLaunch,
  Client,
  createRequestSignals,
} from "bailian-cli-core";
import { setupProxyFromEnv } from "./proxy.ts";
import { handleError } from "./error-handler.ts";
import { forceExitAfterGrace } from "./force-exit.ts";
import { flushOutput, INTERRUPT_FLUSH_TIMEOUT_MS, trackStreamWrites } from "./output/flush.ts";
import { type OutputReporter, createOutputReporter } from "./output/reporter.ts";
import { loadCommandPacks } from "./command-packs/load.ts";
import { createCommandPackManager } from "./command-packs/manager.ts";
import type { CommandPackPolicy } from "./command-packs/types.ts";
import { createTranslator } from "./i18n.ts";

/** Per-product identity injected by each CLI entrypoint (bl / rag / …). */
export interface CliOptions {
  /** Product binary name and default invocation (e.g. "bl", "rag"). */
  binName: string;
  /** Explicit executable invocation for structured command references. */
  commandInvocation?: Identity["commandInvocation"];
  /** Product version for `--version` output, telemetry and update checks. */
  version: string;
  /** User-Agent / telemetry client name (e.g. "bailian-cli", "rag-cli")。必填,无默认。 */
  clientName: string;
  /** npm package name for self-update (e.g. "bailian-cli", "bailian-cli-rag"). */
  npmPackage: string;
  /** Root-help suggestions shown after credentials are configured. */
  quickStartTasks?: readonly string[];
  /** Command Packs accepted by this product. Omit when the product supports none. */
  commandPacks?: CommandPackPolicy;
  /** Enable ordinary API Key provisioning for this host's built-ins, never Command Packs. */
  modelKeyProvisioning?: boolean;
  /** Resolve pre-release routing once per invocation; omitted by hosts without a control-plane switch. */
  preControlPlane?: () => PreControlPlane | undefined;
}

export interface Cli {
  run(argv?: string[]): Promise<void>;
}

/** 从解析结果里挑出给定 key 的子集(全局/命令 flag 分流用)。 */
function pick(obj: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (key in obj) out[key] = obj[key];
  return out;
}

/** Tolerant, read-only presentation flags for failures before full parsing. */
function presentationFlags(argv: string[]): Partial<SourceFlags> {
  const flags: Partial<SourceFlags> = {};
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === "--") break;
    if (argument === "--quiet") {
      flags.quiet = true;
      continue;
    }
    if (argument === "--verbose") {
      flags.verbose = true;
      continue;
    }

    for (const key of ["output", "config"] as const) {
      let value: string | undefined;
      if (argument.startsWith(`--${key}=`)) value = argument.slice(key.length + 3);
      else if (argument === `--${key}`) {
        const next = argv[index + 1];
        if (next !== undefined && !next.startsWith("--")) {
          value = next;
          index++;
        }
      } else continue;

      if (value === undefined) continue;
      if (key === "config") {
        flags.config = value;
        continue;
      }
      // Only accept legal formats here; illegal values are rejected by parseFlags.
      if (value === "text" || value === "json") flags.output = value;
    }
  }
  return flags;
}

function isPresentationOnly(resolution?: Resolution): boolean {
  return (
    resolution?.kind === "help" ||
    resolution?.kind === "version" ||
    resolution?.kind === "introspect"
  );
}

function isConfigReadFailure(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "EACCES" || code === "EPERM" || code === "EISDIR";
}

function usesModelConfig(resolution: Resolution, registry: CommandRegistry): boolean {
  if (resolution.kind === "usageError") return resolution.command?.auth === "apiKey";
  if (resolution.kind !== "run" && resolution.kind !== "help") return false;
  const target = resolution.kind === "run" ? resolution : registry.locate(resolution.path);
  if (target.kind !== "run" && target.kind !== "leaf") return false;
  const { apiKey, console, openApi } = resolution.parsedFlags;
  return (
    target.command.auth === "apiKey" ||
    // Login itself is auth-free, so only the model login mode uses the model file.
    (resolution.path.join(" ") === "auth login" &&
      typeof apiKey === "string" &&
      Boolean(apiKey.trim()) &&
      !console &&
      !openApi)
  );
}

interface ProcessOutputContext {
  getReporter: () => OutputReporter;
  localize: (text: LocalizedText) => string;
  getOutputFormat: () => "text" | "json";
}

const activeProcessOutputs = new Set<ProcessOutputContext>();
const managedInterruptHandlers = new Set<() => void>();
/** True while the default SIGINT path is flushing before exit(130). */
let interruptExiting = false;

/**
 * Let a command cancel asynchronous work and finish cleanup before the runtime exits.
 * With `exitOnRepeat`, a second Ctrl-C exits 130 immediately instead of calling the handler.
 */
export function registerInterruptHandler(
  handler: () => void,
  options: { exitOnRepeat?: boolean } = {},
): () => void {
  let received = false;
  const listener = () => {
    if (received && options.exitOnRepeat) {
      process.exit(130);
      return;
    }
    received = true;
    handler();
  };
  managedInterruptHandlers.add(listener);
  process.on("SIGINT", listener);
  return () => {
    managedInterruptHandlers.delete(listener);
    process.removeListener("SIGINT", listener);
  };
}

/** Give an OAuth refresh time to finish its session write before exiting on Ctrl-C. */
async function withRefreshSignal<Result>(
  refresh: (signal: AbortSignal) => Promise<Result>,
  localize: (text: LocalizedText) => string,
): Promise<Result> {
  const controller = new AbortController();
  const release = registerInterruptHandler(() => {
    release();
    controller.abort(
      new BailianError(
        localize({ "en-US": "Interrupted. Exiting.", "zh-CN": "操作已中断，正在退出。" }),
        ExitCode.INTERRUPTED,
      ),
    );
  });
  try {
    const result = await refresh(controller.signal);
    controller.signal.throwIfAborted();
    return result;
  } catch (error) {
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    release();
  }
}

/** One process event produces one error, using the first still-active invocation. */
function handleInterrupt(): void {
  if (managedInterruptHandlers.size > 0) return;
  // Second Ctrl-C during flush: exit immediately instead of waiting out the short timeout.
  if (interruptExiting) {
    process.exit(130);
    return;
  }
  const active = activeProcessOutputs.values().next().value;
  if (!active) return;
  interruptExiting = true;
  active
    .getReporter()
    .error(
      new BailianError(
        active.localize({ "en-US": "Interrupted. Exiting.", "zh-CN": "操作已中断，正在退出。" }),
        130 as ExitCode,
      ),
    );
  void flushTelemetry(500)
    .catch(() => undefined)
    .then(() =>
      flushOutput(INTERRUPT_FLUSH_TIMEOUT_MS, {
        mode: "deadline",
        format: active.getOutputFormat(),
      }),
    )
    .finally(() => process.exit(130));
}

/** Keep EPIPE protection after run() returns, without retaining completed invocations. */
function handleStdoutPipeError(error: NodeJS.ErrnoException): void {
  // Broken pipe: further flush cannot deliver data and may wait out the timeout.
  if (error.code === "EPIPE") process.exit(0);
  const active = activeProcessOutputs.values().next().value;
  if (active) {
    const code = active.getReporter().error(error);
    void flushOutput(INTERRUPT_FLUSH_TIMEOUT_MS, {
      mode: "deadline",
      format: active.getOutputFormat(),
    }).finally(() => process.exit(code));
    return;
  }
  // Outside an invocation, let other listeners handle errors or retain Node's failure behavior.
  if (process.stdout.listenerCount("error") === 1) throw error;
}

function installProcessHandlers(
  getReporter: () => OutputReporter,
  localize: (text: LocalizedText) => string,
  getOutputFormat: () => "text" | "json",
): () => void {
  if (!process.stdout.listeners("error").includes(handleStdoutPipeError)) {
    process.stdout.on("error", handleStdoutPipeError);
  }
  if (activeProcessOutputs.size === 0) {
    interruptExiting = false;
    process.on("SIGINT", handleInterrupt);
  }
  const context = { getReporter, localize, getOutputFormat };
  activeProcessOutputs.add(context);
  return () => {
    activeProcessOutputs.delete(context);
    if (activeProcessOutputs.size === 0) process.removeListener("SIGINT", handleInterrupt);
  };
}

/**
 * Build a CLI from an injected command set — each product (bl / rag / …) passes
 * its own commands + identity. `run` resolves argv into a {@link Resolution},
 * then dispatches it.
 */
export function createCli(commands: Record<string, AnyCommand>, opts: CliOptions): Cli {
  const { binName, version, npmPackage, clientName } = opts;
  const identity: Identity = {
    binName,
    version,
    npmPackage,
    clientName,
    ...(opts.commandInvocation ? { commandInvocation: opts.commandInvocation } : {}),
  };
  const commandPrefix = formatCommand(identity);
  // Static product command map only (Command Packs are not included).
  const hasCommand = (path: string) => path in commands;
  const commandPackPolicy = opts.commandPacks ?? { supported: {} };
  let loadedCommandPacksPromise: ReturnType<typeof loadCommandPacks> | undefined;

  const runMiddleware = compose([
    telemetryStage,
    confirmationStage,
    versionCheckStage,
    authStage,
    runCommandStage,
  ]);

  function getLoadedCommandPacks(): ReturnType<typeof loadCommandPacks> {
    if (!loadedCommandPacksPromise) {
      loadedCommandPacksPromise = loadCommandPacks(commands, identity, commandPackPolicy);
    }
    return loadedCommandPacksPromise;
  }

  async function getRegistry(
    translator: ReturnType<typeof createTranslator>,
  ): Promise<CommandRegistry> {
    const loaded = await getLoadedCommandPacks();
    return new CommandRegistry(loaded.commands, commandPrefix, translator);
  }

  /** Render help for `path`; root ([]) doubles as the onboarding / login guide. */
  function renderHelp(registry: CommandRegistry, path: string[], sources: ResolutionSources): void {
    registry.printHelp(path, process.stderr);
    if (path.length > 0) return;

    let hasKey = false;
    try {
      const auth = describeAuthState(sources);
      hasKey = !!(auth.apiKey || auth.console);
    } catch {
      /* Credential inspection failure — fall through to welcome. */
    }
    if (hasKey) {
      if (opts.quickStartTasks?.length) registry.printQuickStart(opts.quickStartTasks);
    } else {
      registry.printWelcome();
    }
  }

  async function dispatch(
    registry: CommandRegistry,
    res: Resolution,
    localize: (text: LocalizedText) => string,
    initialSources: ResolutionSources,
    configureOutput: (settings: Pick<Settings, "output" | "quiet" | "verbose">) => OutputReporter,
    preControlPlane?: PreControlPlane,
  ): Promise<void> {
    const command = res.kind === "run" || res.kind === "usageError" ? res.command : undefined;
    const outputSettings = buildOutputSettings({
      ...initialSources,
      flags: res.kind === "run" ? res.parsedFlags : initialSources.flags,
    });
    if (command?.defaultOutput !== undefined) {
      if (
        outputSettings.outputSource === "default" ||
        (outputSettings.outputSource === "file" && command.defaultOutputOverridesProfile)
      ) {
        outputSettings.output =
          outputSettings.outputSource === "default" && process.stdout.isTTY
            ? (command.defaultInteractiveOutput ?? command.defaultOutput)
            : command.defaultOutput;
      }
      outputSettings.outputExplicit = true;
    }
    if (
      res.kind === "run" &&
      command?.verboseFlags?.some((flag) => Boolean(res.parsedFlags[flag]))
    ) {
      outputSettings.verbose = true;
    }
    // Parsing can fail after identifying a command; its output default still applies.
    const reporter = configureOutput(outputSettings);

    switch (res.kind) {
      case "introspect":
        process.stdout.write(
          serializeCommandSchema(buildCommandSchema(registry, identity, res.path)),
        );
        return;
      case "version":
        process.stdout.write(`${commandPrefix} ${version}\n`);
        return;

      case "help":
        renderHelp(registry, res.path, {
          ...initialSources,
          flags: res.parsedFlags as Partial<SourceFlags>,
        });
        return;

      case "usageError":
        throw res.error;

      case "run": {
        try {
          // 全局与凭证域 flag 进 sources,命令自有 flag 进 ctx.flags。
          const credDefs = credentialFlagDefs(res.command);
          const parsedFlags = res.parsedFlags;
          const globalFlags = pick(parsedFlags, [
            ...Object.keys(GLOBAL_FLAGS),
            ...Object.keys(credDefs),
          ]) as Partial<SourceFlags>;
          if (typeof globalFlags.workspaceId === "string" && !globalFlags.workspaceId.trim()) {
            throw new UsageError(
              localize({
                "en-US": "--workspace-id must not be empty or whitespace.",
                "zh-CN": "--workspace-id 不能为空或仅包含空白字符。",
              }),
            );
          }
          const ownFlags = pick(
            parsedFlags,
            Object.keys(res.command.flags ?? {}),
          ) as ParsedFlags<FlagsDef>;
          const invalid = await res.command.validate?.(ownFlags);
          if (invalid) throw new UsageError(localize(invalid));
          let selectedCommand = res.command;
          if (res.command.auth === "console" && res.command.useOpenApiWhen) {
            const auth = res.command.useOpenApiWhen(ownFlags) ? "openapi" : "console";
            const allowed = credentialFlagDefs({ auth });
            for (const key of Object.keys(credDefs)) {
              if (parsedFlags[key] !== undefined && !(key in allowed)) {
                const flag = "--" + key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
                throw new UsageError(
                  localize({
                    "en-US": `${flag} is not supported in this mode.`,
                    "zh-CN": `当前模式不支持 ${flag}。`,
                  }),
                );
              }
            }
            selectedCommand = { ...res.command, auth };
          }

          // 校验通过 → 建源、解析 settings、组 ctx,进中间件执行命令。
          const sources = { ...initialSources, flags: globalFlags };
          const settings = { ...buildSettings(sources), ...outputSettings };
          let controlSources: ResolutionSources | undefined;
          if (preControlPlane && !sources.preControlPlane) {
            // Keep model options (including workspace and output), but never use
            // a production Profile's Console scope on the pre-release gateway.
            settings.preControlPlane = preControlPlane;
            settings.consoleRegion = globalFlags.consoleRegion || undefined;
            settings.consoleSite =
              (globalFlags.consoleSite as Settings["consoleSite"]) || undefined;
            settings.consoleSwitchAgent = globalFlags.consoleSwitchAgent || undefined;
            if (res.command.requiresOpenApi?.(ownFlags)) {
              controlSources = buildSources(
                globalFlags,
                (warning) => reporter.output.warning(warning),
                preControlPlane,
              );
            } else if (res.command.optionalConsole || res.command.optionalOpenApi) {
              try {
                const selected = buildSources(
                  globalFlags,
                  (warning) => reporter.output.warning(warning),
                  preControlPlane,
                );
                const controlSettings = buildSettings(selected);
                Object.assign(settings, {
                  consoleRegion: controlSettings.consoleRegion,
                  consoleSite: controlSettings.consoleSite,
                  consoleSwitchAgent: controlSettings.consoleSwitchAgent,
                });
                // Only optionalOpenApi (doctor account) adopts the pre Profile
                // workspace. optionalConsole-only business commands (finetune /
                // cmodel) keep the model Profile workspace unless --workspace-id
                // is explicit — production workspace must not be silently swapped.
                if (res.command.optionalOpenApi && !globalFlags.workspaceId) {
                  settings.workspaceId = controlSettings.workspaceId;
                }
                controlSources = selected;
              } catch {
                if (res.command.optionalOpenApi && !globalFlags.workspaceId) {
                  settings.workspaceId = undefined;
                }
                reporter.output.warning({
                  code: "PRE_CONSOLE_CONFIG_UNAVAILABLE",
                  message: {
                    "en-US":
                      "Pre-release Console configuration is unavailable; continuing without its credentials.",
                    "zh-CN": "预发控制台配置不可用；将不使用控制台凭据继续执行。",
                  },
                });
              }
            }
          }
          const modelEndpoint = resolveModelBaseUrlState(sources);
          const openApiRegion =
            res.command.flags?.regionId && !preControlPlane
              ? modelStudioRegionOverride(
                  modelEndpoint.baseUrl,
                  typeof ownFlags.regionId === "string" ? ownFlags.regionId : undefined,
                )
              : undefined;
          const setRecoveryConfigName = (name: string | undefined, selected: ResolutionSources) => {
            const endpoint =
              selected === sources ? modelEndpoint : resolveModelBaseUrlState(selected);
            reporter.setRecoveryConfigName(name, {
              openApiRegion,
              consoleRegion:
                selected === sources ? settings.consoleRegion : selected.file.console_region,
              consoleSite: selected === sources ? settings.consoleSite : selected.file.console_site,
              baseUrl:
                endpoint.baseUrlIsDefault && !selected.file._model_key_origin
                  ? undefined
                  : endpoint.baseUrl,
            });
          };
          setRecoveryConfigName(settings.recoveryConfigName, sources);
          const ctx: RunContext = {
            hasCommand,
            withRefreshSignal: (refresh) => withRefreshSignal(refresh, localize),
            commandPath: (command) => registry.commandPath(command),
            siblingCommands: commands,
            identity,
            output: reporter.output,
            path: res.path,
            command: selectedCommand,
            provisionModelKey:
              opts.modelKeyProvisioning === true && commands[res.path.join(" ")] === res.command,
            flags: ownFlags,
            positionals: res.positionals,
            confirmed: parsedFlags.yes === true,
            localize,
            settings,
            sources,
            controlSources,
            configStore: makeConfigStore(sources.configName, sources.configPath),
            authStore: makeAuthStore(sources, {
              onAuthExchange: authExchangeReporter(reporter.output),
              identity,
              timeout: settings.timeout,
              debug: (diagnostic) => reporter.output.debug(diagnostic),
              warning: (diagnostic) => reporter.output.warning(diagnostic),
            }),
            commandPacks: createCommandPackManager(identity, commandPackPolicy, reporter.output),
            setRecoveryConfigName,
            client: new Client({
              identity,
              settings,
              debug: (diagnostic) => reporter.output.debug(diagnostic),
              ...modelEndpoint,
              // `auth: "none"` commands keep this Client, so it needs its own
              // per-run record; the other auth domains get a fresh one from
              // authStage.
              requestSignals: createRequestSignals(),
            }),
          };
          await runMiddleware(ctx);
          await flushTelemetry(1000);
        } catch (err) {
          // 裸调用（命令后什么都没写）下的 UsageError → 当"还没写完"，打 help、exit 0；
          // 写了 flag 却无效、或执行时报错 → 报错、exit 2。
          if (err instanceof UsageError && res.rest.length === 0 && !preControlPlane) {
            registry.printHelp(res.path, process.stderr);
            return;
          }
          throw err;
        }
        return;
      }
    }
  }

  return {
    async run(argv: string[] = process.argv.slice(2)) {
      // Installers launch `bl --bailian-first-install-report` with the env var
      // after a new user's install.json is written. Either one alone is a normal run.
      if (isFirstInstallReportLaunch(argv)) {
        try {
          setupProxyFromEnv();
        } catch {
          // An invalid proxy must not fail installation. The report then uses a direct connection.
        }
        await reportFirstInstallNow(identity);
        return;
      }
      const flags = presentationFlags(argv);
      let translator = createTranslator(DEFAULT_LANGUAGE);
      const localize = (text: LocalizedText) => translator.localize(text);
      const initialSettings = buildOutputSettings({ flags, env: process.env });
      let outputFormat: "text" | "json" = initialSettings.output;
      let preControlPlane: PreControlPlane | undefined;
      const reporterOptions = {
        localize,
        commandPrefix,
        hasCommand,
        isPreControlPlane: () => preControlPlane !== undefined,
      };
      let reporter = createOutputReporter({ ...reporterOptions, settings: initialSettings });
      const warnings: OutputDiagnostic[] = [];
      const cleanup = installProcessHandlers(
        () => reporter,
        localize,
        () => outputFormat,
      );
      try {
        let controlPlaneError: UsageError | undefined;
        try {
          preControlPlane = opts.preControlPlane?.();
        } catch (error) {
          if (!(error instanceof UsageError)) throw error;
          controlPlaneError = error;
        }

        let registry: CommandRegistry | undefined;
        let resolution: Resolution | undefined;
        let sourcePlane = preControlPlane;
        if (preControlPlane || controlPlaneError) {
          // Only the pre-release switch needs to identify the command before
          // loading preferences. The registry localizes lazily after selection.
          registry = await getRegistry({
            get language() {
              return translator.language;
            },
            localize,
          });
          resolution = resolve(argv, registry, localize);
          if (controlPlaneError && !isPresentationOnly(resolution)) throw controlPlaneError;
          if (usesModelConfig(resolution, registry)) sourcePlane = undefined;
        }

        let sources: ResolutionSources = { flags, env: process.env, file: {} };
        if (!controlPlaneError) {
          try {
            sources = buildSources(flags, (warning) => warnings.push(warning), sourcePlane);
          } catch (error) {
            // Help/version must remain usable to recover from bad pre-release
            // configuration. Doctor also diagnoses unreadable config files, but
            // no other command may silently continue without its configuration.
            let recoverable = Boolean(preControlPlane && isPresentationOnly(resolution));
            if (!recoverable) {
              registry ??= await getRegistry(translator);
              resolution ??= resolve(argv, registry, localize);
              const commandPath = resolution.kind === "run" ? resolution.path.join(" ") : "";
              const doctorRun =
                commandPath === "doctor" ||
                commandPath === "doctor agent" ||
                commandPath === "doctor auth" ||
                commandPath === "doctor account";
              const bareDoctor = commandPath === "doctor";
              recoverable =
                doctorRun &&
                (isConfigReadFailure(error) ||
                  (error instanceof ConfigEnvironmentMismatchError &&
                    (bareDoctor || preControlPlane !== undefined)));
              if (recoverable) {
                sources.configPath = getConfigPath(sourcePlane);
                // buildSources failed before it could populate the selected
                // profile. Preserve an explicit --config so doctor reports the
                // profile the user actually asked to inspect.
                sources.configName = normalizeConfigName(flags.config);
              }
              if (!recoverable) throw error;
            }
          }
        }
        const recoveryConfigName = resolveRecoveryConfigName(sources);
        translator = createTranslator(sources.file.language ?? DEFAULT_LANGUAGE);
        const sourceSettings = buildOutputSettings(sources);
        outputFormat = sourceSettings.output;
        reporter = createOutputReporter({
          ...reporterOptions,
          settings: sourceSettings,
          configName: recoveryConfigName,
        });
        setupProxyFromEnv();
        registry ??= await getRegistry(translator);
        // On parser failures, render the diagnostic in the selected language.
        if (!resolution || resolution.kind === "usageError") {
          resolution = resolve(argv, registry, localize);
        }
        await dispatch(
          registry,
          resolution,
          localize,
          sources,
          (settings) => {
            outputFormat = settings.output;
            reporter = createOutputReporter({
              ...reporterOptions,
              settings,
              configName: recoveryConfigName,
            });
            for (const warning of warnings.splice(0)) reporter.output.warning(warning);
            return reporter;
          },
          preControlPlane,
        );
      } catch (error) {
        for (const warning of warnings.splice(0)) reporter.output.warning(warning);
        await flushTelemetry(1000);
        await handleError(error, reporter);
      } finally {
        cleanup();
      }
    },
  };
}

/**
 * Product entry helper: await the invocation, flush tracked stdout/stderr, then
 * exit. Bun force-exits immediately so keep-alive sockets cannot linger
 * (~50 s on Windows release binaries). Affected Windows Node versions get a
 * bounded dispatcher close + short delay before `process.exit` to avoid the
 * UV_HANDLE_CLOSING race (#356); other Node platforms exit immediately.
 * Failure / interrupt paths still call `process.exit` directly.
 *
 * `run()` itself stays unchanged for in-process harnesses. Install write
 * tracking before `run()` so every real write's callback is awaited; an empty
 * `write("")` flush is not reliable on Bun when stdout is a pipe.
 *
 * Success-path flush waits until writes complete (no hard timeout) so slow
 * readers such as `| less` are not truncated.
 */
export async function runToExit(cli: Cli, argv?: string[]): Promise<void> {
  trackStreamWrites(process.stdout);
  trackStreamWrites(process.stderr);
  await cli.run(argv);
  await flushOutput(null);
  const code =
    typeof process.exitCode === "number" ? process.exitCode : Number(process.exitCode ?? 0);
  await forceExitAfterGrace(Number.isFinite(code) ? code : 0);
}
