import { consoleRecoveryHint, aliyunRecoveryHint } from "./error-handler.ts";
import type {
  AnyCommand,
  AuthExchangeReporter,
  CommandOutput,
  ApiKeyCredential,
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
  UsageError,
  activeConsoleOAuth,
  KNOWN_MODEL_BASE_URLS,
  formatCommand,
  Client,
  createRequestSignals,
  DEFAULT_LANGUAGE,
  ensureModelApiKey,
  hasPinnedModelOrigin,
  resolveModelWorkspaceOrigin,
  isModelConnectionSourceMismatch,
  resolveApiKey,
  resolveApiKeySource,
  resolveConsole,
  createOpenApiCredentialProvider,
  bindOpenApiConsoleCredentials,
  readCaller,
  requirePreConsoleGateway,
  resolveModelBaseUrlState,
  resolveModelConnectionProvenance,
  resolveRecoveryConfigName,
  resolveTelemetryAccountUid,
  resolveTelemetrySite,
  resolveWorkspaceId,
  selectApiKeyResolutionSources,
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
import { ConfirmationRequiredError, confirmationHint } from "./confirm.ts";
import { runPreparedCommand } from "./preparation.ts";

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
  /** Product command map for read-only planners (doctor); see CommandContext. */
  siblingCommands?: Readonly<Record<string, AnyCommand>>;
  prepared?: unknown;
  /** 静态产品身份(binName/version/npmPackage/clientName)。 */
  readonly identity: Identity;
  readonly output: CommandOutput;
  /** The matched command path, e.g. ["speech","recognize"]. */
  readonly path: string[];
  readonly command: AnyCommand;
  /** 只含本命令声明的 flag(分流后);全局 flag 在 sources/settings。 */
  flags: ParsedFlags<FlagsDef>;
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
  /** Optional pre-release Console sources for a model command. Missing means no Console auth. */
  controlSources?: ResolutionSources;
  provisionModelKey?: boolean;
  /**
   * Model-domain sources after the capability fallback and any automatic key
   * provisioning, i.e. the credential the injected client actually signs with.
   * Set by `authStage`; missing for non-model commands. The Console / OpenAPI
   * planes never fall back, so they keep reading `sources` / `controlSources`.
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

function writeApiKeyFallbackNotice(ctx: RunContext, fallbackFrom: string): void {
  const commandPath = ctx.path.join(" ");
  const message = formatApiKeyFallbackNotice(ctx, fallbackFrom, commandPath);
  ctx.output.warning({
    code: "PROFILE_API_KEY_FALLBACK",
    message,
    details: {
      profile: fallbackFrom,
      command_path: ctx.path,
      fallback_profile: "default",
      credential_fields: ["api_key", "base_url"],
    },
  });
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
  ctx.output.warning({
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
  return ({ kind, profile, persisted }) => {
    const labels = {
      "oauth-sts": ["OAuth STS credentials", "OAuth STS 凭证"],
      "console-token": ["Console Token", "控制台 Token"],
      "model-api-key": ["model API Key", "模型 API Key"],
    } as const;
    const [english, chinese] = labels[kind];
    output.warning({
      code: "AUTH_CREDENTIAL_EXCHANGED",
      message: persisted
        ? {
            "en-US": `Automatically obtained ${english} and saved it to Profile "${profile}".`,
            "zh-CN": `已自动获取${chinese}并保存到 Profile「${profile}」。`,
          }
        : {
            "en-US": `Automatically obtained temporary ${english} for this command.`,
            "zh-CN": `已为本次命令自动获取临时${chinese}。`,
          },
      details: { kind, profile, persisted },
    });
  };
}

/** Choose the effective Profile first. A regional default can switch the command to anonymous access. */
function selectApiKeyTarget(ctx: RunContext) {
  const { command, sources, settings } = ctx;
  if (command.auth !== "apiKey") return;
  let apiKeyRequirement = command.requiresApiKey?.(ctx.flags, ctx.positionals) ?? true;
  if (!apiKeyRequirement) return;
  const capability = command.authCapability?.(ctx.flags) ?? ctx.path.join(".");
  const selection = selectApiKeyResolutionSources(sources, capability);
  if (!command.resolveApiTarget) return { capability, selection, apiKeyRequirement };

  const effective = selection.sources;
  const oauth = activeConsoleOAuth(effective.file);
  const endpoint = resolveModelBaseUrlState(effective);
  // A validated Profile key can carry a regional origin even without base_url.
  const bound =
    endpoint.baseUrlIsDefault && resolveApiKeySource(effective) === "config"
      ? effective.file._model_key_origin
      : undefined;
  const target = command.resolveApiTarget({
    flags: ctx.flags,
    settings,
    localize: ctx.localize,
    output: ctx.output,
    baseUrl: bound?.workspaceOrigin ?? endpoint.baseUrl,
    baseUrlIsDefault: endpoint.baseUrlIsDefault && !bound,
    workspaceId: resolveWorkspaceId(effective),
    consoleRegion: oauth?.console_region ?? effective.file.console_region,
    consoleSite: oauth ? (oauth.console_site ?? "domestic") : effective.file.console_site,
  });
  if (target?.flags) {
    ctx.flags = target.flags;
    apiKeyRequirement = command.requiresApiKey?.(ctx.flags, ctx.positionals) ?? true;
    if (!apiKeyRequirement) return;
  }
  return { capability, selection, apiKeyRequirement, resolveBaseUrl: target?.resolveBaseUrl };
}

/**
 * Bake the credential for the command's declared `auth` into `ctx.client`, and
 * gate: no credential → throw before the command runs. dry-run 例外:凭证解析失败
 * 不抛(dry-run 只打印请求,无需凭证;console 的 dry-run 展示读 settings.console*)。
 * `auth: "none"` commands keep a credential-less client.
 */
export const authStage: Middleware = async (ctx, next) => {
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
    consoleRecoveryHint:
      settings.preControlPlane && command.auth === "apiKey"
        ? undefined
        : controlRecoveryHint(sources),
    debug,
    ...resolveModelBaseUrlState(sources),
  };
  // Required and optional Console calls use the same target and provider.
  // The model credential and its Profile remain independent of this selection.
  const consoleDependencies = (
    control: ResolutionSources,
    /** Read-only diagnostics may mint nothing: no lazy Console credential, no exchange. */
    options: { readOnly?: boolean } = {},
  ) => {
    const oauth = activeConsoleOAuth(control.file, control.preControlPlane?.consoleGateway);
    const consoleSettings = {
      ...settings,
      ...(control !== sources && {
        configPath: control.configPath,
        configName: control.configName,
        recoveryConfigName: controlRecoveryConfigName(control),
      }),
      ...(oauth?.console_enabled && {
        consoleRegion: control.flags.consoleRegion || oauth.console_region,
        consoleSite: control.flags.consoleSite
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
    const provider = createProvider(control, { cachedOnly: options.readOnly === true });
    let consoleCred: ConsoleCredential | undefined;
    try {
      consoleCred = resolveConsole(control, { includeLegacyToken: true });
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
      consoleRecoveryHint: controlRecoveryHint(control),
      consoleCred,
      openApiProvider: provider,
      // Account attribution is a telemetry convenience that resolves the uid by
      // validating the Console token and caching the answer back into the Profile.
      // A read-only diagnostic must not pay either cost, so it gets no sources to
      // attribute with (docs/agents/doctor-change.md §D).
      ...(options.readOnly ? {} : { consoleAccountSources: control }),
      // A read-only diagnostic reports the missing session instead of exchanging a
      // Console token behind the user's back (docs/agents/doctor-change.md §D).
      ...(options.readOnly
        ? { consoleReadOnly: true }
        : { resolveConsoleOpenApiCredential: () => provider.getCredential("console") }),
    };
  };
  const apiTarget = selectApiKeyTarget(ctx);
  if (apiTarget) {
    const { capability, selection, apiKeyRequirement } = apiTarget;
    const needsOpenApi = command.requiresOpenApi?.(ctx.flags);
    if (needsOpenApi && !settings.dryRun) {
      const control = ctx.controlSources ?? sources;
      const provider = createProvider(control);
      provider.assertAvailable();
      ctx.openApiClient = new Client({
        ...base,
        openApiProvider: bindOpenApiConsoleCredentials(provider),
        openApiAccountSources: control,
      });
    }
    const route = resolveApiKeyRoute(
      capability,
      ctx.flags,
      command.usesFixedModelEndpoint?.(ctx.flags),
    );
    // A command-owned --workspace-id is not part of the global credential flags.
    let apiSources =
      !command.requiresOpenApi &&
      (ctx.provisionModelKey || settings.dryRun) &&
      typeof ctx.flags?.workspaceId === "string"
        ? {
            ...selection.sources,
            flags: { ...selection.sources.flags, workspaceId: ctx.flags.workspaceId },
          }
        : selection.sources;
    if (selection.fallbackFrom) {
      writeApiKeyFallbackNotice(ctx, selection.fallbackFrom);
      // API Key now comes from default; recovery commands must pin default, not
      // the profile that was selected and then bypassed.
      ctx.setRecoveryConfigName?.("default", apiSources);
    }
    const provenance = resolveModelConnectionProvenance(apiSources);
    if (
      isModelConnectionSourceMismatch(provenance) &&
      provenance.apiKeySource &&
      provenance.baseUrlSource
    ) {
      writeModelConnectionMismatchNotice(ctx, provenance.apiKeySource, provenance.baseUrlSource);
    }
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
    const requireCredential = !settings.dryRun || Boolean(command.prepare);
    try {
      cred = resolveApiKey(apiSources);
    } catch (err) {
      const missing = err instanceof CredentialError && err.reason === "missing-api-key";
      if (
        missing &&
        apiKeyRequirement === true &&
        ctx.provisionModelKey &&
        needsOpenApi !== false &&
        route !== "external"
      ) {
        missingKey = err;
      } else if (requireCredential && !(missing && apiKeyRequirement === "optional")) {
        throw err;
      }
    }
    // Validate the service endpoint before any automatic account write.
    let workspaceOrigin = apiTarget.resolveBaseUrl?.();
    const workspaceEndpointError = () =>
      new UsageError(
        ctx.localize({
          "en-US":
            "This model needs a workspace endpoint. Set --base-url to the workspace API Host or sign in to Console and specify a workspace ID.",
          "zh-CN":
            "该模型需要业务空间专属地址。请用 --base-url 指定业务空间的 API Host，或登录控制台并指定业务空间 ID。",
        }),
      );
    if (missingKey) {
      // A pinned public origin cannot switch to a workspace after provisioning.
      // Reject it before creating a key, while allowing automatic discovery.
      if (
        !workspaceOrigin &&
        !settings.dryRun &&
        provenance.baseUrlSource === "config" &&
        hasPinnedModelOrigin(apiSources.file, resolveWorkspaceId(apiSources)) &&
        KNOWN_MODEL_BASE_URLS.ordinary.includes(resolveModelBaseUrlState(apiSources).baseUrl) &&
        command.requiresModelWorkspace?.(ctx)
      )
        throw workspaceEndpointError();
      const provisioned = await ensureModelApiKey(apiSources, {
        ...modelOptions,
        useWorkspaceEndpoint: route === "inference",
        requiresWorkspace: () => command.requiresModelWorkspace?.(ctx) ?? false,
      });
      if (provisioned) {
        apiSources = { ...apiSources, file: provisioned };
        cred = resolveApiKey(apiSources);
      } else if (requireCredential) throw missingKey;
    }
    // From here on this is the credential surface the injected client uses, so a
    // diagnostic that describes the run must read the same value.
    ctx.modelSources = apiSources;
    const modelEndpoint = resolveModelBaseUrlState(apiSources);
    const workspaceId = resolveWorkspaceId(apiSources);
    if (!workspaceOrigin && ctx.provisionModelKey && cred && route === "inference") {
      workspaceOrigin = await resolveModelWorkspaceOrigin(apiSources, {
        ...modelOptions,
        cachedOnly: needsOpenApi === false,
      });
    }
    if (
      !workspaceOrigin &&
      KNOWN_MODEL_BASE_URLS.ordinary.includes(modelEndpoint.baseUrl) &&
      command.requiresModelWorkspace?.(ctx)
    ) {
      const pending =
        modelEndpoint.baseUrlIsDefault ||
        (provenance.baseUrlSource === "config" &&
          !hasPinnedModelOrigin(apiSources.file, workspaceId));
      if (settings.dryRun && pending && workspaceId && /^[a-zA-Z0-9_-]+$/.test(workspaceId)) {
        workspaceOrigin = "https://workspace-pending.invalid";
      } else if (ctx.provisionModelKey && cred && (!settings.dryRun || !pending)) {
        throw workspaceEndpointError();
      }
    }
    // In pre-release mode never fall back from an unavailable Console source to
    // the model Profile, even when that Profile has valid Console credentials.
    const controlSources = settings.preControlPlane ? ctx.controlSources : sources;
    // A diagnostic must never pay for a credential it is only probing: under
    // `readOnlyCredentials` the signing provider may use static AK/SK or an
    // already-cached OAuth STS, but must not refresh tokens, exchange STS, or
    // write configuration (docs/agents/doctor-change.md §D). Business commands
    // keep the ordinary provider.
    const readOnlySigning = command.readOnlyCredentials === true;
    const signingProvider =
      command.optionalOpenApi && controlSources
        ? bindOpenApiConsoleCredentials(
            createProvider(controlSources, { cachedOnly: readOnlySigning }),
          )
        : undefined;
    const apiClientDeps = {
      ...base,
      ...(workspaceOrigin ? { baseUrl: workspaceOrigin, baseUrlIsDefault: false } : modelEndpoint),
      apiCred: cred && workspaceOrigin ? { ...cred, baseUrl: workspaceOrigin } : cred,
      modelWorkspaceId: workspaceId,
      modelConfigName: apiSources.configName ?? "default",
      baseUrlFromFlag: provenance.baseUrlSource === "flag",
      ...(signingProvider
        ? {
            openApiProvider: signingProvider,
            // Same rule as the Console plane: an STS `GetCallerIdentity` ask plus a
            // Profile write is not something a probe may spend.
            ...(readOnlySigning ? {} : { openApiAccountSources: controlSources }),
          }
        : {}),
    };
    ctx.client = new Client(apiClientDeps);
    if (command.optionalConsole && controlSources) {
      try {
        ctx.client = new Client({
          ...apiClientDeps,
          ...consoleDependencies(controlSources, { readOnly: readOnlySigning }),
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
  } else if (command.auth === "none" && command.optionalConsole && !settings.dryRun) {
    const control =
      settings.preControlPlane && !sources.preControlPlane ? ctx.controlSources : sources;
    try {
      if (control) ctx.client = new Client({ ...base, ...consoleDependencies(control) });
    } catch (error) {
      if (!(error instanceof CredentialError)) throw error;
      // Public requests must remain available without a signed-in profile.
    }
  } else if (command.auth === "console") {
    ctx.client = new Client({
      ...base,
      ...consoleDependencies(sources, { readOnly: command.readOnlyCredentials === true }),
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
      if (
        command.optionalConsole &&
        error instanceof CredentialError &&
        error.reason === "missing-openapi-pair" &&
        !settings.dryRun
      ) {
        ctx.client = new Client({ ...base, ...consoleDependencies(sources) });
        return next();
      }
      if (!settings.dryRun || command.prepare) throw error;
    }
    const boundProvider = bindOpenApiConsoleCredentials(provider);
    let consoleCred: ConsoleCredential | undefined;
    // Optional console for hybrid commands:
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
        consoleRegion: settings.consoleRegion ?? "cn-beijing",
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
  const defaultOrigin = command.defaultApiBaseUrl;
  if (defaultOrigin) ctx.client = ctx.client.withDefaultBaseUrl(() => defaultOrigin(ctx));
  await next();
};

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
  if (ctx.settings.dryRun && ctx.command.renderLocalDryRun) {
    const { flags, output, localize } = ctx;
    return ctx.command.renderLocalDryRun({ flags, output, localize });
  }
  if (
    ctx.command.prepare ||
    ctx.command.risk === undefined ||
    ctx.confirmed ||
    ctx.settings.dryRun
  ) {
    await next();
    return;
  }

  throw new ConfirmationRequiredError({
    message: ctx.localize(ctx.command.risk.message),
    hint: ctx.localize(confirmationHint()),
  });
};

/** Innermost stage: hand control to the command with its full context. */
export const runCommandStage: Middleware = async (ctx) => {
  await runPreparedCommand(ctx);
};

/** A Key can be shared by services without overriding their own hosts.
 * Use the effective capability, e.g. model-backed search resolves to text.chat.
 * Only MCP uses --url as the recipient of the Key (speech uses it for input). */
function resolveApiKeyRoute(
  capability: string,
  flags: RunContext["flags"],
  fixed = false,
): "external" | "service" | "inference" {
  const [service, , subcommand] = capability.split(".");
  if (service === "mcp" && flags.url) return "external";
  if (fixed) return "service";
  switch (service) {
    case "text":
    case "vision":
    case "embedding":
    case "rerank":
    case "omni":
    case "image":
    case "music":
    case "video":
      return "inference";
    case "speech":
      return subcommand ? "service" : "inference";
    default:
      return "service";
  }
}
