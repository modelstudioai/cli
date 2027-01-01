import { consoleRecoveryHint, aliyunRecoveryHint } from "./error-handler.ts";
import type {
  AnyCommand,
  AuthExchangeReporter,
  CommandOutput,
  OutputDiagnostic,
  ApiKeyCredential,
  ModelConnectionIssue,
  AuthStore,
  ConfigStore,
  CommandPackManager,
  ConsoleCredential,
  CredentialSource,
  FlagsDef,
  Identity,
  ParsedFlags,
  ResolutionSources,
  Settings,
  LocalizedText,
} from "bailian-cli-core";
import {
  CredentialError,
  describeModelConnectionIssue,
  UsageError,
  activeConsoleOAuth,
  formatCommand,
  Client,
  createRequestSignals,
  DEFAULT_LANGUAGE,
  defaultConsoleRegion,
  ensureModelApiKey,
  isModelConnectionSourceMismatch,
  legacyModelWorkspaceId,
  withLegacyModelWorkspace,
  resolveApiKey,
  resolveConsole,
  createOpenApiCredentialProvider,
  bindOpenApiConsoleCredentials,
  readCaller,
  requirePreConsoleGateway,
  resolveModelBaseUrlState,
  optionalModelBaseUrlState,
  resolveModelConnectionProvenance,
  resolveRecoveryConfigName,
  resolveTelemetryAccountUid,
  resolveTelemetrySite,
  selectApiKeyResolutionSources,
  validateModelWorkspaceId,
  trackCommandExecution,
} from "bailian-cli-core";
import { maybeShowStatusBar } from "./output/status-bar.ts";
import { createTranslator } from "./i18n.ts";
import {
  canSilentlyInstall,
  checkForUpdate,
  getPendingUpdatePlan,
  performAutoUpdate,
  pinRecordStatus,
  readPinnedVersion,
} from "./utils/update-checker.ts";
import { ConfirmationRequiredError, confirmationHint, confirmationTarget } from "./confirm.ts";
import {
  deferWarningsForConfirmation,
  emitPendingWarnings,
  runPreparedCommand,
} from "./preparation.ts";

/**
 * What each middleware stage gets for the invocation in flight: the matched
 * `command` with its `path`/`settings`/`flags`, and the `client` (populated by
 * {@link authStage}). A stage reads these and may augment them before `next()`.
 */
export interface RunContext {
  hasCommand?: (path: string) => boolean;
  withRefreshSignal?: <Result>(
    refresh: (signal: AbortSignal) => Promise<Result>,
  ) => Promise<Result>;
  commandPath?: (command: AnyCommand) => string[] | undefined;
  prepared?: unknown;
  /** 静态产品身份(binName/version/npmPackage/clientName)。 */
  readonly identity: Identity;
  readonly output: CommandOutput;
  /** The matched command path, e.g. ["speech","recognize"]. */
  readonly path: string[];
  readonly command: AnyCommand;
  /** 只含本命令声明的 flag(分流后);全局 flag 在 sources/settings。 */
  flags: ParsedFlags<FlagsDef>;
  /** Hold warnings for the confirmation envelope until auth and preparation succeed. */
  flagWarnings?: readonly OutputDiagnostic[];
  /** Explicit old script option, isolated from the Console workspace and saved Profile. */
  legacyWorkspaceFlag?: string;
  /** Opt-in positional values keyed by PositionalDef.name (empty when none). */
  positionals?: Record<string, string>;
  /** Whether the runtime-owned --yes flag was explicitly supplied. */
  readonly confirmed: boolean;
  /** Locale selector for runtime-owned command metadata and messages. */
  readonly localize: (text: LocalizedText) => string;
  /** 解析后的有效配置面(命令的新读取面;双轨迁移期与 config 并存)。 */
  settings: Settings;
  /** 解析源:provider/访问器用;业务命令不可见(窄视图类型不含此字段)。 */
  sources: ResolutionSources;
  provisionModelKey?: boolean;
  /**
   * Model-domain sources after the capability fallback and any automatic key
   * provisioning, i.e. the credential the injected client actually signs with.
   * Set by `authStage`; missing for non-model commands. The Console / OpenAPI
   * planes never fall back, so they keep reading `sources`.
   */
  modelSources?: ResolutionSources;
  /** 配置持久化能力；lint 限定 commands/config/** 使用。 */
  configStore: ConfigStore;
  /** 鉴权持久化能力；lint 限定 commands/auth/** 使用。 */
  authStore: AuthStore;
  /** Command Pack 管理能力；lint 限定 commands/plugin/** 使用。 */
  commandPacks: CommandPackManager;
  /** Network surface with the credential baked in — set by {@link authStage}. */
  client: Client;
  openApiClient?: Client;
  /** Rewrite the profile pinned in runtime recovery hints (API Key fallback). */
  setRecoveryConfigName?: (name: string | undefined, sources: ResolutionSources) => void;
}

/** Koa-style onion middleware: do work, call `next()`, do work after it returns. */
export type Middleware = (ctx: RunContext, next: () => Promise<void>) => Promise<void>;

function formatApiKeyFallbackNotice(
  ctx: RunContext,
  fallbackFrom: string,
  commandPath: string,
): string {
  const translator = createTranslator(ctx.sources.file.language ?? DEFAULT_LANGUAGE);
  return translator.localize({
    "en-US": `Profile "${fallbackFrom}" does not support command "${commandPath}"; API Key settings will be read from Profile "default" for this run.`,
    "zh-CN": `Profile "${fallbackFrom}" 不支持命令 "${commandPath}"，本次将从 Profile "default" 读取 API Key 配置。`,
  });
}

function apiKeyFallbackNotice(
  ctx: RunContext,
  fallbackFrom: string,
  keyOnly = false,
): OutputDiagnostic {
  const commandPath = ctx.path.join(" ");
  const message = formatApiKeyFallbackNotice(ctx, fallbackFrom, commandPath);
  return {
    code: "PROFILE_API_KEY_FALLBACK",
    message,
    details: {
      profile: fallbackFrom,
      command_path: ctx.path,
      fallback_profile: "default",
      credential_fields: keyOnly ? ["api_key"] : ["api_key", "base_url"],
    },
  };
}

function connectionWarning(ctx: RunContext, warning: OutputDiagnostic): void {
  if (deferWarningsForConfirmation(ctx)) {
    ctx.flagWarnings = [...(ctx.flagWarnings ?? []), warning];
  } else ctx.output.warning(warning);
}

function legacyWorkspaceNotice(baseUrl: string, source?: CredentialSource): OutputDiagnostic {
  const option = source === "env" ? "DASHSCOPE_BASE_URL" : "--base-url";
  return {
    code: "LEGACY_WORKSPACE_ENDPOINT",
    message: {
      "en-US": `Using ${baseUrl} from the legacy workspace ID. Set ${option} to this address for future requests.`,
      "zh-CN": `本次按工作空间 ID 使用专属地址 ${baseUrl}。请将 ${option} 设置为该地址。`,
    },
  };
}

function describeCredentialSourceLabel(
  field: "api_key" | "base_url",
  source: CredentialSource,
  configPath: string,
  language: "en-US" | "zh-CN",
): string {
  if (source === "flag") {
    return field === "api_key" ? "--api-key" : "--base-url";
  }
  if (source === "env") {
    const envName = field === "api_key" ? "DASHSCOPE_API_KEY" : "DASHSCOPE_BASE_URL";
    return language === "zh-CN" ? `环境变量 (${envName})` : `env (${envName})`;
  }
  return language === "zh-CN" ? `配置文件 (${configPath})` : `config (${configPath})`;
}

function formatModelConnectionMismatchNotice(
  ctx: RunContext,
  apiKeySource: CredentialSource,
  baseUrlSource: CredentialSource,
): string {
  const language = ctx.sources.file.language ?? DEFAULT_LANGUAGE;
  const translator = createTranslator(language);
  const configPath = ctx.sources.configPath ?? ctx.settings.configPath ?? "~/.bailian/config.json";
  const apiKeyLabel = describeCredentialSourceLabel("api_key", apiKeySource, configPath, language);
  const baseUrlLabel = describeCredentialSourceLabel(
    "base_url",
    baseUrlSource,
    configPath,
    language,
  );
  return translator.localize({
    "en-US": [
      "api_key and base_url are resolved from different sources.",
      `api_key ← ${apiKeyLabel}`,
      `base_url ← ${baseUrlLabel}`,
      "These may not match. The request will continue.",
      `Set both from the same source, or run ${formatCommand(ctx.identity, "config show")} to view effective configuration.`,
    ].join("\n"),
    "zh-CN": [
      "api_key 和 base_url 来自不同配置源。",
      `api_key ← ${apiKeyLabel}`,
      `base_url ← ${baseUrlLabel}`,
      "两者可能不匹配，请求仍会继续。",
      `建议设为同一来源，或运行 ${formatCommand(ctx.identity, "config show")} 查看生效配置。`,
    ].join("\n"),
  });
}

function writeModelConnectionMismatchNotice(
  ctx: RunContext,
  apiKeySource: CredentialSource,
  baseUrlSource: CredentialSource,
): void {
  connectionWarning(ctx, {
    code: "API_KEY_BASE_URL_SOURCE_MISMATCH",
    message: formatModelConnectionMismatchNotice(ctx, apiKeySource, baseUrlSource),
    details: { api_key_source: apiKeySource, base_url_source: baseUrlSource },
  });
}

/** Fold a middleware list into a single runnable function. */
export function compose(stack: Middleware[]): (ctx: RunContext) => Promise<void> {
  return (ctx) => {
    const dispatch = (i: number): Promise<void> => {
      const mw = stack[i];
      if (!mw) return Promise.resolve();
      return mw(ctx, () => dispatch(i + 1));
    };
    return dispatch(0);
  };
}

export function authExchangeReporter(output: CommandOutput): AuthExchangeReporter {
  return ({ kind, via, profile, persisted }) => {
    const actions = {
      "oauth-sts": ["obtained STS credentials", "获取 STS 凭证"],
      "console-token": [
        persisted ? "obtained a Console Token" : "obtained a temporary Console Token",
        persisted ? "获取 Console Token" : "获取临时 Console Token",
      ],
      "model-api-key": ["created a model API Key", "创建 API Key"],
    } as const;
    const [english, chinese] = actions[kind];
    const message = persisted
      ? {
          "en-US": `Automatically ${english} using ${via} and saved it to Profile "${profile}".`,
          "zh-CN": `已通过 ${via} 自动${chinese}，保存至配置「${profile}」。`,
        }
      : {
          "en-US": `Automatically ${english} using ${via} for this command only.`,
          "zh-CN": `已通过 ${via} 自动${chinese}，仅本次使用。`,
        };
    output.warning({
      code: "AUTH_CREDENTIAL_EXCHANGED",
      message,
      details: { kind, via, profile, persisted },
      detailsInText: false,
    });
  };
}

/** Choose the effective Profile first. A regional default can switch the command to anonymous access. */
function selectLocalApiKeyTarget(ctx: RunContext) {
  const { command, sources } = ctx;
  if (command.auth !== "apiKey") return;
  const apiKeyRequirement = command.requiresApiKey?.(ctx.flags, ctx.positionals) ?? true;
  if (!apiKeyRequirement) return;
  const capability = command.authCapability?.(ctx.flags) ?? ctx.path.join(".");
  const destination = command.apiKeyEndpoint?.(ctx.flags);
  const fixedOrigin = destination ? new URL(destination).origin : undefined;
  const selection = selectApiKeyResolutionSources(sources, capability, !!fixedOrigin);
  if (!command.requiresOpenApi && typeof ctx.flags?.workspaceId === "string") {
    validateModelWorkspaceId(ctx.flags.workspaceId);
    selection.sources = {
      ...selection.sources,
      flags: { ...selection.sources.flags, workspaceId: ctx.flags.workspaceId },
    };
  }
  if (command.modelRegion)
    selection.sources = { ...selection.sources, modelRegion: command.modelRegion(ctx.flags) };
  const legacyWorkspaceId =
    !fixedOrigin && legacyModelWorkspaceId(selection.sources, ctx.legacyWorkspaceFlag);
  if (legacyWorkspaceId) {
    const enabled =
      typeof command.legacyWorkspace === "function"
        ? command.legacyWorkspace(ctx)
        : (command.legacyWorkspace ?? command.flags?.workspaceId?.legacyWorkspace);
    if (enabled) {
      selection.sources = withLegacyModelWorkspace(selection.sources, legacyWorkspaceId);
      // The endpoint notice replaces "ignored" only when this exact flag supplied the address.
      const ignored = command.flags?.workspaceId?.ignoredWarningCode;
      if (ignored && sources.flags.apiKey && ctx.legacyWorkspaceFlag)
        ctx.flagWarnings = ctx.flagWarnings?.filter(({ code }) => code !== ignored);
    }
  }
  return { fixedOrigin, selection, apiKeyRequirement };
}

function selectApiKeyTarget(ctx: RunContext) {
  const local = selectLocalApiKeyTarget(ctx);
  const { command, settings } = ctx;
  if (!local || !command.resolveApiTarget) return local;
  const effective = local.selection.sources;
  const oauth = activeConsoleOAuth(effective.file, effective.preControlPlane?.consoleGateway);
  const endpoint =
    local.apiKeyRequirement === "optional"
      ? optionalModelBaseUrlState(effective)
      : resolveModelBaseUrlState(effective);
  const target = command.resolveApiTarget({
    flags: ctx.flags,
    settings,
    localize: ctx.localize,
    output: ctx.output,
    baseUrl: endpoint.routingBaseUrl ?? endpoint.baseUrl,
    baseUrlIsDefault: endpoint.baseUrlIsDefault,
    workspaceId: endpoint.modelWorkspaceId,
    consoleRegion: oauth?.console_region ?? effective.file.console_region,
    consoleSite: oauth ? (oauth.console_site ?? "domestic") : effective.file.console_site,
  });
  if (!target?.flags) return local;
  ctx.flags = target.flags;
  const apiKeyRequirement = command.requiresApiKey?.(ctx.flags, ctx.positionals) ?? true;
  if (!apiKeyRequirement) return;
  return { ...local, apiKeyRequirement };
}

/**
 * Bind the credential for the command's declared `auth` to `ctx.client`.
 * Static previews tolerate absent credentials, never invalid explicit input.
 * `auth: "none"` commands keep a credential-less client.
 */
export const authStage: Middleware = async (ctx, next) => {
  try {
    await resolveCommandAuth(ctx);
  } catch (error) {
    emitPendingWarnings(ctx);
    throw error;
  }
  // Preparation and confirmation own these warnings once auth succeeds.
  await next();
};

async function resolveCommandAuth(ctx: RunContext): Promise<void> {
  const { command, settings, sources } = ctx;
  const debug = (diagnostic: Parameters<CommandOutput["debug"]>[0]) => ctx.output.debug(diagnostic);
  const onAuthExchange = authExchangeReporter(ctx.output);
  const consoleRetryHint = () =>
    ctx.localize({
      "en-US":
        "Run the command again to try renewing the Console session before sending the request.",
      "zh-CN": "请重新执行命令，下次请求前将尝试续期控制台会话。",
    });
  const controlRecoveryConfigName = (controlSources: ResolutionSources) =>
    controlSources === sources
      ? settings.recoveryConfigName
      : resolveRecoveryConfigName(controlSources);
  const createProvider = (
    controlSources: ResolutionSources,
    /** Read-only diagnostics may not mint or refresh anything. */
    options: { cachedOnly?: boolean } = {},
  ) =>
    createOpenApiCredentialProvider(
      controlSources,
      {
        identity: ctx.identity,
        withRefreshSignal: ctx.withRefreshSignal,
        timeout: settings.timeout,
        debug,
        onAuthExchange,
        dryRun: settings.dryRun,
        recoveryHint: ctx.hasCommand?.("auth login")
          ? aliyunRecoveryHint(
              formatCommand(ctx.identity),
              controlRecoveryConfigName(controlSources),
              ctx.localize,
              settings,
            )
          : ctx.localize({
              "en-US": "Use the CLI that manages this profile to sign in to Aliyun again.",
              "zh-CN": "请使用管理此配置的 CLI 重新登录阿里云。",
            }),
      },
      options,
    );
  // Console credentials do not fall back; keep the selected control profile pin.
  const controlRecoveryHint = (controlSources: ResolutionSources) =>
    consoleRecoveryHint(
      formatCommand(ctx.identity),
      controlRecoveryConfigName(controlSources),
      Boolean(controlSources.file.aliyun_oauth?.console_enabled && ctx.hasCommand?.("auth login")),
      ctx.localize,
      {
        consoleRegion: settings.consoleRegion,
        consoleSite: settings.consoleSite,
        hasCommand: ctx.hasCommand,
      },
    );
  const base = {
    identity: ctx.identity,
    settings,
    requestSignals: createRequestSignals(),
    onAuthExchange,
    consoleRetryHint,
    consoleRecoveryHint: controlRecoveryHint(sources),
    debug,
    ...optionalModelBaseUrlState(sources),
  };
  // Required and optional Console calls use the same target and provider.
  // The model credential and its Profile remain independent of this selection.
  const consoleDependencies = (
    /** Read-only diagnostics may mint nothing: no lazy Console credential, no exchange. */
    options: { readOnly?: boolean } = {},
  ) => {
    const oauth = activeConsoleOAuth(sources.file, sources.preControlPlane?.consoleGateway);
    const consoleSettings = {
      ...settings,
      ...(oauth?.console_enabled && {
        consoleRegion: sources.flags.consoleRegion || oauth.console_region,
        consoleSite: sources.flags.consoleSite
          ? settings.consoleSite
          : (oauth.console_site ?? "domestic"),
      }),
    };
    const preview = command.auth === "console" && settings.dryRun && !command.prepare;
    if (consoleSettings.preControlPlane && !preview) {
      requirePreConsoleGateway(consoleSettings.preControlPlane, {
        region: consoleSettings.consoleRegion,
        site: consoleSettings.consoleSite,
      });
    }
    const provider = createProvider(sources, { cachedOnly: options.readOnly === true });
    let consoleCred: ConsoleCredential | undefined;
    try {
      consoleCred = resolveConsole(sources, { includeLegacyToken: true });
    } catch (error) {
      try {
        provider.assertAvailable("console");
      } catch (credentialError) {
        if (!preview) {
          throw credentialError instanceof CredentialError &&
            credentialError.reason === "missing-openapi-pair"
            ? error
            : credentialError;
        }
      }
    }
    return {
      settings: consoleSettings,
      consoleCred,
      openApiProvider: provider,
      // Account attribution is a telemetry convenience that resolves the uid by
      // validating the Console token and caching the answer back into the Profile.
      // A read-only diagnostic must not pay either cost, so it gets no sources to
      // attribute with (docs/agents/doctor-change.md §D).
      ...(options.readOnly ? {} : { consoleAccountSources: sources }),
      // A read-only diagnostic reports the missing session instead of exchanging a
      // Console token behind the user's back (docs/agents/doctor-change.md §D).
      ...(options.readOnly
        ? { consoleReadOnly: true }
        : { resolveConsoleOpenApiCredential: () => provider.getCredential("console") }),
    };
  };
  const apiTarget = selectApiKeyTarget(ctx);
  if (apiTarget) {
    const { fixedOrigin, selection, apiKeyRequirement } = apiTarget;
    const needsOpenApi = command.requiresOpenApi?.(ctx.flags);
    if (needsOpenApi && !settings.dryRun) {
      const provider = createProvider(sources);
      provider.assertAvailable();
      ctx.openApiClient = new Client({
        ...base,
        openApiProvider: bindOpenApiConsoleCredentials(provider),
        openApiAccountSources: sources,
      });
    }
    let apiSources = selection.sources;
    if (selection.fallbackFrom) {
      connectionWarning(
        ctx,
        apiKeyFallbackNotice(ctx, selection.fallbackFrom, Boolean(fixedOrigin)),
      );
      // API Key now comes from default; recovery commands must pin default, not
      // the profile that was selected and then bypassed.
      ctx.setRecoveryConfigName?.("default", apiSources);
    }
    const provenance = fixedOrigin ? undefined : resolveModelConnectionProvenance(apiSources);
    const modelOptions = {
      localize: ctx.localize,
      identity: ctx.identity,
      createProvider,
      settings,
      onAuthExchange,
      consoleRecoveryHint: controlRecoveryHint(apiSources),
      consoleRetryHint,
    };
    let cred: ApiKeyCredential | undefined;
    let missingKey: CredentialError | undefined;
    let modelConnectionIssue: ModelConnectionIssue | undefined;
    const optional = apiKeyRequirement === "optional";
    const requireCredential = !settings.dryRun || Boolean(command.prepare);
    try {
      cred = resolveApiKey(apiSources, fixedOrigin);
    } catch (err) {
      const missing = err instanceof CredentialError && err.reason === "missing-api-key";
      if (
        missing &&
        apiKeyRequirement === true &&
        ctx.provisionModelKey &&
        needsOpenApi !== false &&
        !fixedOrigin
      ) {
        missingKey = err;
      } else if (optional) {
        modelConnectionIssue = describeModelConnectionIssue(apiSources, err);
        if (!missing && !modelConnectionIssue) throw err;
      } else if (
        requireCredential ||
        !(missing || (err instanceof CredentialError && err.reason === "missing-target-api-key"))
      )
        throw err;
    }
    if (
      cred &&
      provenance &&
      isModelConnectionSourceMismatch(provenance) &&
      provenance.apiKeySource &&
      provenance.baseUrlSource
    ) {
      writeModelConnectionMismatchNotice(ctx, provenance.apiKeySource, provenance.baseUrlSource);
    }
    if (missingKey) {
      const provisioned = await ensureModelApiKey(apiSources, modelOptions);
      if (provisioned) {
        apiSources = { ...apiSources, file: provisioned };
        cred = resolveApiKey(apiSources);
      } else if (requireCredential) throw missingKey;
    }
    // From here on this is the credential surface the injected client uses, so a
    // diagnostic that describes the run must read the same value.
    ctx.modelSources = apiSources;
    // Public sources and independent diagnostics can run without a model connection.
    const modelEndpoint = fixedOrigin
      ? { baseUrl: fixedOrigin, baseUrlIsDefault: false, modelWorkspaceId: undefined }
      : optional
        ? optionalModelBaseUrlState(apiSources)
        : resolveModelBaseUrlState(apiSources);
    const requestedWorkspace = command.requiresOpenApi ? undefined : apiSources.flags.workspaceId;
    const boundWorkspace = modelEndpoint.modelWorkspaceId;
    if (
      boundWorkspace &&
      requestedWorkspace &&
      boundWorkspace.toLowerCase() !== requestedWorkspace.toLowerCase()
    ) {
      throw new UsageError(
        "The workspace ID conflicts with the model endpoint. Select a matching --config. / 工作空间 ID 和模型地址不一致，请用 --config 选择匹配的配置。",
      );
    }
    if (apiSources.legacyWorkspaceId && modelEndpoint.baseUrl) {
      connectionWarning(ctx, legacyWorkspaceNotice(modelEndpoint.baseUrl, cred?.source));
      ctx.setRecoveryConfigName?.(apiSources.configName ?? "default", apiSources);
    }
    // A diagnostic must never pay for a credential it is only probing: under
    // `readOnlyCredentials` the signing provider may use static AK/SK or an
    // already-cached OAuth STS, but must not refresh tokens, exchange STS, or
    // write configuration (docs/agents/doctor-change.md §D). Business commands
    // keep the ordinary provider.
    const readOnlySigning = command.readOnlyCredentials === true;
    const signingProvider = command.optionalOpenApi
      ? bindOpenApiConsoleCredentials(createProvider(sources, { cachedOnly: readOnlySigning }))
      : undefined;
    const apiClientDeps = {
      ...base,
      ...modelEndpoint,
      apiCred: cred,
      modelConnectionIssue,
      modelConfigName: apiSources.configName ?? "default",
      baseUrlFromFlag: provenance?.baseUrlSource === "flag",
      ...(signingProvider
        ? {
            openApiProvider: signingProvider,
            // Same rule as the Console plane: an STS `GetCallerIdentity` ask plus a
            // Profile write is not something a probe may spend.
            ...(readOnlySigning ? {} : { openApiAccountSources: sources }),
          }
        : {}),
    };
    ctx.client = new Client(apiClientDeps);
    if (command.optionalConsole) {
      try {
        ctx.client = new Client({
          ...apiClientDeps,
          ...consoleDependencies({ readOnly: readOnlySigning }),
          ...(signingProvider ? { openApiProvider: signingProvider } : {}),
        });
      } catch {
        if (settings.preControlPlane) {
          ctx.output.warning({
            code: "PRE_CONSOLE_UNAVAILABLE",
            message: {
              "en-US": "Pre-release Console is unavailable; continuing with the model API only.",
              "zh-CN": "预发控制台不可用，将仅通过模型 API 继续执行。",
            },
          });
        }
      }
    }
    if (cred && !command.prepare) maybeShowStatusBar(settings, cred.token, cred, ctx.output);
  } else if (command.auth === "console") {
    ctx.client = new Client({
      ...base,
      ...consoleDependencies({ readOnly: command.readOnlyCredentials === true }),
    });
  } else if (command.auth === "openapi") {
    // A token alone would otherwise be ignored and could select a different account.
    const { accessKeyId, accessKeySecret, securityToken } = sources.flags;
    if (
      command.risk &&
      securityToken !== undefined &&
      (!accessKeyId?.trim() || !accessKeySecret?.trim())
    ) {
      throw new UsageError(
        ctx.localize({
          "en-US": "Pass --security-token together with --access-key-id and --access-key-secret.",
          "zh-CN": "使用 --security-token 时，请同时提供 --access-key-id 和 --access-key-secret。",
        }),
      );
    }
    // `readOnlyCredentials` carries the same promise here as in the other auth
    // domains (docs/agents/doctor-change.md §D): sign with static AK/SK or an
    // already-cached OAuth STS, and mint, persist, or attribute nothing else.
    const readOnlySigning = command.readOnlyCredentials === true;
    const provider = createProvider(sources, { cachedOnly: readOnlySigning });
    try {
      provider.assertAvailable();
    } catch (error) {
      if (!settings.dryRun || command.prepare) throw error;
    }
    const boundProvider = bindOpenApiConsoleCredentials(provider);
    let consoleCred: ConsoleCredential | undefined;
    // Optional console for hybrid commands (e.g. usage summary free-tier):
    // inject when available, but never block the OpenAPI flow.
    if (command.optionalConsole) {
      try {
        consoleCred = resolveConsole(sources);
      } catch {
        // Best-effort only — OpenAPI flow continues without console.
      }
    }
    ctx.client = new Client({
      ...base,
      settings: {
        ...settings,
        consoleRegion:
          settings.consoleRegion ?? defaultConsoleRegion(settings.consoleSite ?? "domestic"),
        consoleSite: settings.consoleSite ?? "domestic",
      },
      ...(consoleCred ? { consoleCred } : {}),
      openApiProvider: boundProvider,
      // Account attribution signs a GetCallerIdentity request and caches the uid back
      // into the Profile, so a read-only command gets no sources to attribute with.
      ...(readOnlySigning ? {} : { openApiAccountSources: sources }),
      ...(readOnlySigning
        ? { consoleReadOnly: true }
        : { resolveConsoleOpenApiCredential: () => boundProvider.getCredential() }),
    });
  }
}

/** Record command execution (start / success / failure) around the command. */
export const telemetryStage: Middleware = (ctx, next) => {
  // Offline diagnostics must not emit a beacon. Dry-run still tracks — the
  // event carries `dryRun: true` so Agent planning volume stays measurable.
  if (ctx.command.offline || ctx.command.readOnlyCredentials) return next();
  const isLogin = ctx.path.length === 2 && ctx.path[0] === "auth" && ctx.path[1] === "login";
  return trackCommandExecution(
    {
      identity: ctx.identity,
      settings: ctx.settings,
      authMethod: ctx.command.auth,
      caller: readCaller(process.env),
      resolveAccountUid: async ({ site, siteReason }, success) => {
        if (ctx.command.auth === "apiKey") return undefined;
        if (isLogin) {
          const login = ctx.authStore.lastLogin;
          return success && login?.kind === "console" ? login.uid : undefined;
        }
        if (siteReason === "unknown-host") return undefined;
        if (ctx.command.auth === "openapi") return ctx.client.accountUid("openapi");
        if (ctx.command.auth === "console" || ctx.command.telemetryAccountSource === "console")
          return ctx.client.accountUid("console");
        if (!ctx.sources) return undefined;
        return resolveTelemetryAccountUid(ctx.sources, {
          identity: ctx.identity,
          site,
          allowBackfill: false,
        });
      },
      resolveSite: () => {
        const login = isLogin ? ctx.authStore.lastLogin : undefined;
        if (login?.kind === "console")
          return resolveTelemetrySite({ auth: "console", consoleSite: login.site });
        if (login?.kind === "apiKey")
          return resolveTelemetrySite({ auth: "apiKey", baseUrl: login.baseUrl });
        return resolveTelemetrySite({
          auth: ctx.command.auth,
          consoleSite: ctx.settings.consoleSite,
          productSite: ctx.client.productSite,
          lastResolvedOrigin: ctx.client.lastResolvedOrigin,
          baseUrl: ctx.client.baseUrl,
          baseUrlIsDefault: ctx.client.baseUrlIsDefault,
        });
      },
    },
    ctx.path,
    ctx.flags,
    next,
  );
};

/**
 * Kick off a debounced update check before the command, then — only on success
 * — surface any pending notification. Never affects the command's exit code:
 * if `next()` throws, the notice is skipped (no update nag on failure).
 */
export const versionCheckStage: Middleware = async (ctx, next) => {
  // Planning and explicitly disabled update checks must not trigger background writes.
  if (
    ctx.command.prepare ||
    ctx.command.offline ||
    ctx.command.readOnlyCredentials ||
    process.env.NO_UPDATE_NOTIFIER === "1"
  ) {
    await next();
    return;
  }
  const isUpdateCommand = ctx.path.length === 1 && ctx.path[0] === "update";
  // `bl update` resolves the install target itself — skip the background check
  // so cold-cache explicit updates do not double-fetch latest + packuments.
  if (isUpdateCommand) {
    await next();
    return;
  }
  // Ordinary commands must not wait on official npm after the mirror answers.
  const pending = checkForUpdate(
    ctx.identity.version,
    ctx.identity.npmPackage,
    ctx.identity.clientName,
    { awaitOfficialConfirm: false },
  ).catch(() => {});
  await next();
  try {
    await pending;

    const plan = getPendingUpdatePlan();
    if (plan.action === "none") return;
    const pinStatus = pinRecordStatus(ctx.identity.npmPackage);
    const silentAllowed =
      canSilentlyInstall(process.env, process.stdout.isTTY === true) &&
      pinStatus !== "unreadable" &&
      readPinnedVersion(ctx.identity.npmPackage) === null;
    if (plan.action === "install" && silentAllowed) {
      const result = await performAutoUpdate(
        ctx.identity.version,
        plan.version,
        ctx.identity.npmPackage,
        ctx.identity.clientName,
        {
          output: ctx.output,
          binName: ctx.identity.binName,
          ...(ctx.identity.commandInvocation ? { commandPrefix: formatCommand(ctx.identity) } : {}),
          ...(plan.reason === "unpublished" ? { allowDowngrade: true } : {}),
        },
      );
      if (result !== "skipped") return;
    }
    const switchCommand = formatCommand(ctx.identity, "update");
    const unpublished = plan.reason === "unpublished";
    const unconfirmed = plan.action === "notify" && plan.unconfirmed === true;
    ctx.output.warning({
      code: "UPDATE_AVAILABLE",
      message: unpublished
        ? {
            "en-US": `Installed ${ctx.identity.version} is no longer published. Switch to ${plan.version} with ${switchCommand}.`,
            "zh-CN": `当前版本 ${ctx.identity.version} 已从发布源撤回。运行 ${switchCommand} 切换到 ${plan.version}。`,
          }
        : unconfirmed
          ? {
              "en-US": `Update available: ${ctx.identity.version} → ${plan.version}. Run ${switchCommand} when the official npm registry is reachable to confirm before installing.`,
              "zh-CN": `发现新版本：${ctx.identity.version} → ${plan.version}。请在官方 npm 源可达时运行 ${switchCommand}，确认后再安装。`,
            }
          : {
              "en-US": `Update available: ${ctx.identity.version} → ${plan.version}. Run ${switchCommand} to upgrade.`,
              "zh-CN": `发现新版本：${ctx.identity.version} → ${plan.version}。运行 ${switchCommand} 升级。`,
            },
      details: {
        current_version: ctx.identity.version,
        latest_version: plan.version,
        upgrade_command: switchCommand,
        ...(unconfirmed ? { official_confirm_required: true } : {}),
      },
    });
  } catch {
    /* Update state and install failures stay inside the update. The command already finished. */
  }
};

/**
 * Safety gate before update/auth/command stages. Telemetry may wrap this stage
 * so confirmation-required failures remain observable.
 */
export const confirmationStage: Middleware = async (ctx, next) => {
  if (
    ctx.command.prepare ||
    ctx.command.risk === undefined ||
    ctx.confirmed ||
    ctx.settings.dryRun
  ) {
    await next();
    return;
  }

  const local = selectLocalApiKeyTarget(ctx);
  const selection = local?.selection;
  const target = confirmationTarget(ctx, selection?.sources, local?.fixedOrigin);
  const warnings = [...(ctx.flagWarnings ?? [])];
  if (selection?.sources.legacyWorkspaceId && target?.base_url)
    warnings.push(legacyWorkspaceNotice(target.base_url, target.api_key_source));
  if (selection?.fallbackFrom)
    warnings.push(apiKeyFallbackNotice(ctx, selection.fallbackFrom, !!local?.fixedOrigin));
  throw new ConfirmationRequiredError({
    message: ctx.localize(ctx.command.risk.message),
    hint: ctx.localize(confirmationHint()),
    target,
    notices: warnings.length
      ? warnings.map(({ code, message }) => ({ code, message: ctx.localize(message) }))
      : undefined,
  });
};

/** Innermost stage: hand control to the command with its full context. */
export const runCommandStage: Middleware = async (ctx) => {
  await runPreparedCommand(ctx);
};
