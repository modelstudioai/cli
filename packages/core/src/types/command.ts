import type { CommandOutput } from "./output.ts";
import type { Identity, Settings } from "../config/schema.ts";
import type { ConfigStore } from "../config/store.ts";
import type { AuthStore } from "../auth/store.ts";
import type { Client } from "../client/client.ts";
import type { CommandPackManager } from "./command-pack-manager.ts";

export type LocalizedText = string | { readonly "en-US": string; readonly "zh-CN": string };

// ── Flag definitions ─────────────────────────────────────────────────────────
// Flags are keyed by camelCase name (the key IS the parsed flag name, e.g.
// `maxTokens` ↔ `--max-tokens`). The flag's type drives both runtime parsing
// and the compile-time flag types inferred via ParsedFlags.

/** A presence flag: `--quiet`. No value; absent → false. */
export interface SwitchFlag {
  type: "switch";
  description: LocalizedText;
}
/** A value flag: `--prompt <text>`, `--n <count>`, `--watermark true|false`. */
export interface ValueFlag {
  type: "string" | "number" | "boolean" | "array";
  description: LocalizedText;
  valueHint: string;
  required?: boolean;
  implicitValue?: boolean;
  /**
   * Restrict to a fixed set of values. The parser rejects anything else and the
   * parsed type narrows to the union. Declare with `as const` so the literals
   * survive inference: `choices: ["mp3", "wav"] as const`.
   */
  choices?: readonly string[];
  /** Accept legacy values without advertising them in help or widening the parsed type. */
  choiceAliases?: Readonly<Record<string, string>>;
  /** Match choices without regard to case and return the declared spelling. */
  caseInsensitiveChoices?: boolean;
}
export type FlagDef = SwitchFlag | ValueFlag;
export type FlagsDef = Record<string, FlagDef>;

// ── Type inference: definition → parsed flag types ───────────────────────────
type ParsedValue<F extends FlagDef> = F extends SwitchFlag
  ? boolean
  : F extends { type: "number" }
    ? number
    : F extends { type: "boolean" }
      ? boolean
      : F extends { choices: readonly (infer C extends string)[] }
        ? F extends { type: "array" }
          ? C[]
          : C
        : F extends { type: "array" }
          ? string[]
          : string;

/** Switches and `required` value flags are present; other value flags optional. */
type IsRequired<F extends FlagDef> = F extends SwitchFlag
  ? true
  : F extends { required: true }
    ? true
    : false;

/**
 * Map a FlagsDef to the parsed flags object type. Required flags (switches +
 * `required: true`) are required properties; optional value flags are `?`.
 */
export type ParsedFlags<F extends FlagsDef> = {
  [K in keyof F as IsRequired<F[K]> extends true ? K : never]: ParsedValue<F[K]>;
} & {
  [K in keyof F as IsRequired<F[K]> extends true ? never : K]?: ParsedValue<F[K]>;
};

export type AuthRequirement = "apiKey" | "console" | "openapi" | "none";

/**
 * Opt-in positional argument accepted after the command path (e.g.
 * `doctor error <code>`). Commands without `positionals` keep the strict
 * no-positional behavior: trailing bare tokens remain a usage error.
 */
export interface PositionalDef {
  /** Key under {@link CommandContext.positionals}; must not collide with any visible flag. */
  name: string;
  /** Placeholder shown in usage errors, e.g. "<code>". */
  valueHint: string;
  /** Defaults to true. Optional positionals must come after required ones. */
  required?: boolean;
}

// ── Flag 分组:全局(所有命令) + 凭证域(按命令的 auth 可见) ────────────────────
/** 所有命令都可用的全局 flag。 */
export const GLOBAL_FLAGS = {
  introspect: {
    type: "switch",
    description: {
      "en-US": "Print the machine-readable command schema (JSON) and exit",
      "zh-CN": "输出机器可读的命令说明（JSON）并退出",
    },
  },
  output: {
    type: "string",
    valueHint: "<text|json>",
    choices: ["text", "json"] as const,
    description: { "en-US": "Output format: text, json", "zh-CN": "输出格式：text、json" },
  },
  timeout: {
    type: "number",
    valueHint: "<seconds>",
    description: { "en-US": "Request timeout", "zh-CN": "请求超时时间" },
  },
  quiet: {
    type: "switch",
    description: { "en-US": "Suppress non-essential output", "zh-CN": "隐藏非必要输出" },
  },
  verbose: {
    type: "switch",
    description: {
      "en-US": "Print HTTP request/response details",
      "zh-CN": "打印 HTTP 请求和响应详情",
    },
  },
  dryRun: {
    type: "switch",
    description: { "en-US": "Dry run mode", "zh-CN": "仅预览，不实际执行" },
  },
  config: {
    type: "string",
    valueHint: "<name>",
    description: {
      "en-US": "Use a config profile for this command",
      "zh-CN": "为当前命令使用指定配置 Profile",
    },
  },
  // Caller-declared source for usage attribution. Skills/agents should pass their
  // own name when invoking commands so PV/UV can be segmented by calling skill/product.
  bizFrom: {
    type: "string",
    valueHint: "<source>",
    description: {
      "en-US":
        "Business source for usage analytics; callers/skills should pass their name so command calls are attributed to the calling skill/product",
      "zh-CN":
        "业务来源标识，用于用量统计；调用方/skill 调用命令时建议带上自身名称，以便归因到具体 skill/产品",
    },
  },
  help: {
    type: "switch",
    description: { "en-US": "Show help", "zh-CN": "显示帮助信息" },
  },
  version: {
    type: "switch",
    description: { "en-US": "Print version", "zh-CN": "显示版本信息" },
  },
} satisfies FlagsDef;

/** Command-scoped flag for commands that support parallel API calls. */
export const CONCURRENT_FLAG = {
  concurrent: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Run N parallel requests (default: 1)",
      "zh-CN": "并行发送 N 个请求（默认：1）",
    },
  },
} satisfies FlagsDef;

/** Command-scoped flag for task-based commands that can return without polling. */
export const ASYNC_FLAG = {
  async: {
    type: "switch",
    description: {
      "en-US": "Return async task id without waiting",
      "zh-CN": "直接返回异步任务 ID，不等待任务完成",
    },
  },
} satisfies FlagsDef;

/** Model 域凭证/连接 flag,`auth: "apiKey"` 命令可见。 */
export const MODEL_AUTH_FLAGS = {
  apiKey: {
    type: "string",
    valueHint: "<key>",
    description: { "en-US": "API key", "zh-CN": "API Key" },
  },
  baseUrl: {
    type: "string",
    valueHint: "<url>",
    description: { "en-US": "API base URL", "zh-CN": "API Base URL" },
  },
} satisfies FlagsDef;

/** Console 域目标/作用域 flag,`auth: "console"` 命令可见。 */
const ACCOUNT_CONSOLE_FLAGS = {
  consoleRegion: {
    type: "string",
    valueHint: "<region>",
    description: {
      "en-US": "Console gateway region (e.g. cn-beijing, ap-southeast-1)",
      "zh-CN": "控制台网关地域（例如 cn-beijing、ap-southeast-1）",
    },
  },
  consoleSite: {
    type: "string",
    valueHint: "<site>",
    description: {
      "en-US": "Console site: domestic, international",
      "zh-CN": "控制台站点：domestic、international",
    },
  },
  consoleSwitchAgent: {
    type: "number",
    valueHint: "<uid>",
    description: {
      "en-US": "Switch agent UID for delegated access",
      "zh-CN": "切换代理访问的 UID",
    },
  },
} satisfies FlagsDef;

export const CONSOLE_AUTH_FLAGS = {
  ...ACCOUNT_CONSOLE_FLAGS,
  workspaceId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Workspace ID (env: BAILIAN_WORKSPACE_ID)",
      "zh-CN": "Workspace ID（环境变量：BAILIAN_WORKSPACE_ID）",
    },
  },
} satisfies FlagsDef;

/** Alibaba Cloud OpenAPI AK/SK credential flags, visible to `auth: "openapi"` commands. */
export const OPENAPI_AUTH_FLAGS = {
  accessKeyId: {
    type: "string",
    valueHint: "<key>",
    description: {
      "en-US": "Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)",
      "zh-CN": "阿里云 Access Key ID（环境变量：ALIBABA_CLOUD_ACCESS_KEY_ID）",
    },
  },
  accessKeySecret: {
    type: "string",
    valueHint: "<key>",
    description: {
      "en-US": "Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)",
      "zh-CN": "阿里云 Access Key Secret（环境变量：ALIBABA_CLOUD_ACCESS_KEY_SECRET）",
    },
  },
  securityToken: {
    type: "string",
    valueHint: "<token>",
    description: {
      "en-US": "Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)",
      "zh-CN": "阿里云 STS Security Token（环境变量：ALIBABA_CLOUD_SECURITY_TOKEN）",
    },
  },
} satisfies FlagsDef;

/** sources 里可能出现的全部 flag(全局 + 凭证域)。 */
export type SourceFlags = ParsedFlags<
  typeof GLOBAL_FLAGS &
    typeof MODEL_AUTH_FLAGS &
    typeof CONSOLE_AUTH_FLAGS &
    typeof OPENAPI_AUTH_FLAGS
>;

/** 该命令可见的凭证域 flag 定义。 */
export function credentialFlagDefs(cmd: {
  auth: AuthRequirement;
  /** Account-wide Console operations do not accept a workspace filter. */
  consoleScope?: "account";
  optionalConsole?: boolean;
  useOpenApiWhen?: AnyCommand["useOpenApiWhen"];
  optionalOpenApi?: boolean;
  requiresOpenApi?: AnyCommand["requiresOpenApi"];
}): FlagsDef {
  if (cmd.auth === "apiKey") {
    if (cmd.requiresOpenApi) return { ...MODEL_AUTH_FLAGS, ...OPENAPI_AUTH_FLAGS };
    return {
      ...MODEL_AUTH_FLAGS,
      ...(cmd.optionalConsole ? CONSOLE_AUTH_FLAGS : {}),
      ...(cmd.optionalOpenApi ? OPENAPI_AUTH_FLAGS : {}),
    };
  }
  if (cmd.auth === "console") {
    const consoleFlags =
      cmd.consoleScope === "account" ? ACCOUNT_CONSOLE_FLAGS : CONSOLE_AUTH_FLAGS;
    return cmd.useOpenApiWhen ? { ...consoleFlags, ...OPENAPI_AUTH_FLAGS } : consoleFlags;
  }
  if (cmd.auth === "openapi") {
    return cmd.optionalConsole
      ? { ...OPENAPI_AUTH_FLAGS, ...CONSOLE_AUTH_FLAGS }
      : OPENAPI_AUTH_FLAGS;
  }
  return {};
}

/** Global flags minus the ones this command opts out of via `hiddenGlobalFlags`. */
export function visibleGlobalFlags(cmd?: {
  hiddenGlobalFlags?: readonly (keyof typeof GLOBAL_FLAGS)[];
}): FlagsDef {
  const hidden = new Set<string>(cmd?.hiddenGlobalFlags ?? []);
  return Object.fromEntries(
    Object.entries(GLOBAL_FLAGS).filter(([key]) => !hidden.has(key)),
  ) as FlagsDef;
}

/**
 * What a command's `run` receives: `client` for all network calls (its
 * credential is already injected per the command's `auth`), `settings` for the
 * resolved configuration surface, `identity` for product identity, and `flags`
 * for parsed arguments. Never handle tokens or baseUrl.
 */
export interface CommandContext<F extends FlagsDef = FlagsDef, Prepared = undefined> {
  /** Explicit runtime confirmation. A read-only planner may skip lookups used solely to classify risk. */
  readonly confirmed?: boolean;
  /** Check whether the current product exposes a recovery command. */
  hasCommand?: (path: string) => boolean;
  /**
   * The running product's command map (`"billing trend"` → command). Read-only
   * planners such as `doctor` derive their tool surface from it instead of a
   * hand-maintained list. Absent in narrow contexts and unit tests.
   */
  siblingCommands?: Readonly<Record<string, AnyCommand>>;
  /** Resolve a unique registered product path; older hosts may omit this capability. */
  commandPath?: (command: AnyCommand) => string[] | undefined;
  /** Read-only preparation result, supplied only after the runtime confirmation gate. */
  prepared?: Prepared;
  /** 静态产品身份(binName/version/npmPackage/clientName)。 */
  identity: Identity;
  /** Unified per-invocation result and diagnostic output. */
  output: CommandOutput;
  /**
   * Locale selector for user-facing output: picks the `en-US` / `zh-CN` variant
   * of a {@link LocalizedText} per the resolved language. Supplied by the runtime
   * (RunContext.localize). Commands use it to localize what they *print*; the
   * localized command metadata (description/flags/notes) is rendered by the
   * runtime's help output and does not need this.
   */
  localize: (text: LocalizedText) => string;
  /** flag/env/file 解析后的有效配置面。 */
  settings: Settings;
  /** 只含本命令声明的 flag;全局 flag 经 settings 读。 */
  flags: ParsedFlags<F>;
  /** Parsed opt-in positional arguments keyed by {@link PositionalDef.name}. */
  positionals?: Record<string, string>;
  /** Network surface; the credential for the command's `auth` is pre-injected. */
  client: Client;
  /** Separate control-plane client for model commands that also query OpenAPI. */
  openApiClient?: Client;
  /** 配置持久化能力；lint 限定 commands/config/** 使用。 */
  configStore: ConfigStore;
  /** 鉴权持久化能力；lint 限定 commands/auth/** 使用。 */
  authStore: AuthStore;
  /** Command Pack 管理能力；lint 限定 commands/plugin/** 使用。 */
  commandPacks: CommandPackManager;
}

// ── Command ──────────────────────────────────────────────────────────────────
/**
 * A command. Generic over its flags `F` so `run`/`validate` receive precisely
 * typed flags (`ParsedFlags<F>` = 命令自有 flag). Stored heterogeneously as
 * {@link AnyCommand}; the precise typing lives at the `defineCommand` call site.
 */
export type CommandRiskLevel = "high";

export interface CommandRisk {
  level: CommandRiskLevel;
  message: LocalizedText;
  reason?: "destructive" | "billing";
}

export interface CommandNotice {
  code: string;
  message: LocalizedText;
  url?: string;
}

export interface CommandPreparation<Prepared> {
  data: Prepared;
  preview: unknown;
  /** Existing commands may render their established preview format and partial-failure exit status. */
  renderDryRun?: () => void;
  /** Release temporary artifacts on preview, declined confirmation, success and failure. */
  dispose?: () => void;
  risk: CommandRisk | null;
  /** For risky plans, require the confirmed target to match in addition to --yes. */
  confirmation?: { matched: boolean; hint: LocalizedText };
  notices: readonly CommandNotice[];
}

export interface Command<F extends FlagsDef = FlagsDef, Prepared = undefined> {
  /** Fallback when no output format is configured by flag, environment or Profile. */
  defaultOutput?: Settings["output"];
  /** Native terminal presentation when no flag, environment or Profile selects a format. */
  defaultInteractiveOutput?: Settings["output"];
  /** Existing command switches that explicitly request diagnostic output (for example --trace). */
  verboseFlags?: readonly (keyof F & string)[];
  /**
   * Global flags this command opts out of: hidden from its help / introspect /
   * reference and rejected by the parser. Other commands keep them.
   */
  hiddenGlobalFlags?: readonly (keyof typeof GLOBAL_FLAGS)[];
  /** Apply defaultOutput over a Profile preference; flag/env still take precedence. */
  defaultOutputOverridesProfile?: boolean;
  description: LocalizedText;
  /** Service origin when flags, environment and the active API profile supply no base URL. */
  defaultApiBaseUrl?: (
    ctx: Pick<CommandContext<F>, "flags" | "settings" | "localize">,
  ) => string | undefined;
  /**
   * Select a service or public catalog using the effective Profile, before
   * requesting credentials. Validate the origin before creating a missing key.
   */
  resolveApiTarget?: (
    ctx: Pick<CommandContext<F>, "flags" | "settings" | "localize" | "output"> & {
      baseUrl: string;
      baseUrlIsDefault: boolean;
      workspaceId?: string;
      consoleRegion?: string;
      consoleSite?: Settings["consoleSite"];
    },
  ) => { flags?: ParsedFlags<F>; resolveBaseUrl?: () => string | undefined } | undefined;
  /** Credential this command requires. See {@link AuthRequirement}. */
  auth: AuthRequirement;
  /** Console commands with a mutually exclusive OpenAPI mode select it before auth. */
  useOpenApiWhen?: (flags: ParsedFlags<F>) => boolean;
  /** Commands with their own credentials must never inherit the Profile account. */
  telemetryAccountSource?: "console";
  /** Account-wide Console operations do not accept a workspace filter. */
  consoleScope?: "account";
  /**
   * Declares the command performs no implicit side effects: no background
   * update-check / auto-update, and no telemetry emission (its own explicit
   * requests are unaffected). The runtime uses this to keep diagnostics (e.g.
   * `doctor`) runnable under a read-only HOME and no network without a stray
   * update probe or beacon. It does NOT change auth resolution or output.
   */
  offline?: boolean;
  /**
   * Capability key used for Profile API-key selection (see
   * `selectApiKeyResolutionSources`). Defaults to the command path joined with
   * ".". Commands whose network target switches with a flag supply a resolver
   * so credential selection follows the actual connection: `search web` model
   * mode talks Chat Completions and authenticates as `text.chat`, while
   * `--mode mcp` keeps the MCP-only `search.web` capability.
   */
  authCapability?: (flags: ParsedFlags<F>) => string;
  /** Routes such as Batch choose their own host independently of the workspace. */
  usesFixedModelEndpoint?: (flags: ParsedFlags<F>) => boolean;
  /** Prevent provisioning a key when this model route cannot run without a workspace. */
  requiresModelWorkspace?: (
    ctx: Pick<CommandContext<F>, "flags" | "settings" | "localize">,
  ) => boolean;
  /** Opt in to a separate OpenAPI client for live reads. Workspace filters belong to that query.
   * Return false for supplied data to use existing model credentials without control-plane lookups. */
  requiresOpenApi?: (flags: ParsedFlags<F>) => boolean;
  /** A public source can optionally use an available key to resolve authenticated dependencies. */
  requiresApiKey?: (
    flags: ParsedFlags<F>,
    positionals?: Record<string, string>,
  ) => boolean | "optional";
  /**
   * Use an available Console credential to enrich public, API Key or OpenAPI
   * queries. API Key and OpenAPI commands expose Console flags to select the
   * precheck target. Mixed OpenAPI reads can fall back to an existing Console
   * session when the key pair is absent.
   */
  optionalConsole?: boolean;
  /** Inject a lazy signing provider from the selected control profile, without requiring a login. */
  optionalOpenApi?: boolean;
  /**
   * Read-only diagnostic intent: the runtime may only sign with a credential the
   * user already holds (static AK/SK, or an OAuth STS that is still live in the
   * session cache). A stale OAuth session is never refreshed and no STS is minted
   * for the run, so the command cannot write credentials or spend a token exchange.
   * Set by `bl doctor account`; see docs/agents/doctor-change.md §D.
   */
  readOnlyCredentials?: boolean;
  /**
   * Runtime-classified operation risk and its user-facing consequence message.
   * Omit for normal commands.
   * High-risk commands must return from `run` on `settings.dryRun` before any
   * remote request or local write; runtime only owns the confirmation gate.
   */
  risk?: CommandRisk;
  /** Render a local-only preview before update checks, authentication and preparation. */
  renderLocalDryRun?: (
    ctx: Pick<CommandContext<F>, "flags" | "output" | "localize">,
  ) => void | Promise<void>;
  /** Read-only planning. Temporary package inspection must be cleaned up via dispose; do not change installed files or remote resources. */
  prepare?: (ctx: CommandContext<F>) => Promise<CommandPreparation<Prepared>>;
  /** Usage line arg portion, e.g. "--prompt <text> [flags]". Manually written. */
  usageArgs?: string;
  /** Example args (without the `<bin> <path>` prefix). */
  exampleArgs?: LocalizedText[];
  /** Additional help paragraphs rendered below flags. */
  notes?: LocalizedText[];
  flags?: F;
  /**
   * Opt-in positional arguments after the command path. The runtime accepts up
   * to this many trailing bare tokens and exposes them via `ctx.positionals`.
   */
  positionals?: readonly PositionalDef[];
  /**
   * Cross-flag validation, after parsing and before run. Return an error message
   * → UsageError; undefined to pass. Single-flag `required` is enforced by the
   * parser — use this for rules spanning flags or depending on a flag's *value*.
   * May be async for read-only local preflight. Runtime awaits it before auth
   * and confirmation. Do not perform remote requests or local writes here.
   */
  validate?: (
    flags: ParsedFlags<F>,
  ) => LocalizedText | undefined | Promise<LocalizedText | undefined>;
  run: (ctx: CommandContext<F, Prepared>) => Promise<void>;
}

/** Type-erased command for heterogeneous storage (registry / context). */
export type AnyCommand = Command<any, any>;

/** Identity wrapper whose only job is to infer `F` from `spec.flags`. */
export function defineCommand<F extends FlagsDef, Prepared = undefined>(
  spec: Command<F, Prepared>,
): Command<F, Prepared> {
  return spec;
}
