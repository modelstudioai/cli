import type { OutputDiagnostic } from "../types/output.ts";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  openSync,
  closeSync,
  fsyncSync,
  unlinkSync,
} from "fs";
import { createHmac, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { withFileLock } from "../utils/file-lock.ts";
import { CONFIG_FILE_KEYS, parseConfigFile, type ConfigFile, type Settings } from "./schema.ts";
import { ensureConfigDir, getConfigPath, isPreConfigPath } from "./paths.ts";
import type { PreControlPlane } from "./control-plane.ts";
import { detectOutputFormat } from "../output/formatter.ts";
import { BailianError, UsageError } from "../errors/base.ts";
import { ExitCode } from "../errors/codes.ts";
import type { SourceFlags } from "../types/command.ts";
import { validateTimeout } from "./validation.ts";
import { parseTelemetryAccount } from "./telemetry-account.ts";

const CONFIG_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ACTIVE_CONFIG_KEY = "active_config";
const CONTROL_ENVIRONMENT_KEY = "control_environment";

function isReservedConfigKey(key: string): boolean {
  return (
    key === ACTIVE_CONFIG_KEY ||
    key === CONTROL_ENVIRONMENT_KEY ||
    (CONFIG_FILE_KEYS as readonly string[]).includes(key)
  );
}

function isConfigBlock(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/**
 * 校验并规范化 `--config <name>`：`undefined`/""/"default" 都视为未指定（等价顶层默认配置）。
 * 合法命名只允许字母、数字、`-`/`_`，且不能与 `ConfigFile` 顶层字段同名（避免写入时与默认配置字段歧义）。
 */
export function normalizeConfigName(name?: unknown): string | undefined {
  if (name === undefined || name === "" || name === "default") return undefined;
  if (typeof name !== "string" || !CONFIG_NAME_PATTERN.test(name)) {
    const display = typeof name === "string" ? name : JSON.stringify(name);
    throw new BailianError(
      `Invalid config name "${display}".`,
      ExitCode.USAGE,
      "Use letters, numbers, '-' or '_', starting with a letter or number.",
    );
  }
  if (isReservedConfigKey(name)) {
    throw new BailianError(
      `Invalid config name "${name}". It conflicts with a config key.`,
      ExitCode.USAGE,
    );
  }
  return name;
}

export class ConfigEnvironmentMismatchError extends UsageError {
  constructor(path: string) {
    super(
      `Config file does not match the selected control-plane environment: ${path}. / 配置文件与当前控制面环境不匹配：${path}。`,
    );
    this.name = "ConfigEnvironmentMismatchError";
  }
}

export function configEnvironmentMatches(raw: unknown, path: string): boolean {
  if (isPreConfigPath(path)) {
    return isConfigBlock(raw) && raw[CONTROL_ENVIRONMENT_KEY] === "pre";
  }
  return !isConfigBlock(raw) || !Object.hasOwn(raw, CONTROL_ENVIRONMENT_KEY);
}

function assertConfigEnvironment(raw: unknown, path: string): void {
  if (!configEnvironmentMatches(raw, path)) throw new ConfigEnvironmentMismatchError(path);
}

/** 读完整配置原始对象（不经过 `parseConfigFile` 过滤），保留其他命名配置 block。 */
function readRawConfigObject(
  path: string,
  onWarning?: (warning: OutputDiagnostic) => void,
): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf-8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return isPreConfigPath(path) ? { [CONTROL_ENVIRONMENT_KEY]: "pre" } : {};
    }
    if (!(error instanceof SyntaxError)) throw error;
    if (isPreConfigPath(path)) throw new ConfigEnvironmentMismatchError(path);
    onWarning?.({
      code: "CONFIG_CORRUPTED",
      message: {
        "en-US": "Config file is corrupted; using defaults.",
        "zh-CN": "配置文件已损坏，将使用默认配置。",
      },
    });
    return {};
  }
  assertConfigEnvironment(raw, path);
  return isConfigBlock(raw) ? raw : {};
}

/** 读取顶层激活元数据；按需校验命名 Profile 必须实际存在。 */
function readStoredActiveConfigName(
  raw: Record<string, unknown>,
  requireExisting: boolean,
): string | undefined {
  const activeConfigName = normalizeConfigName(raw[ACTIVE_CONFIG_KEY]);
  if (activeConfigName && requireExisting && !isConfigBlock(raw[activeConfigName])) {
    throw new BailianError(
      `Active config "${activeConfigName}" does not exist.`,
      ExitCode.USAGE,
      "Use --config default to select the default config, then activate an existing profile.",
    );
  }
  return activeConfigName;
}

/** Read only the selector, without validating credentials in unrelated Profiles. */
export function readActiveConfigName(path = getConfigPath()): string {
  return readStoredActiveConfigName(readRawConfigObject(path), true) ?? "default";
}

function readRawConfigBlock(raw: Record<string, unknown>, configName?: string): unknown {
  if (!configName) return raw;
  const block = raw[configName];
  return isConfigBlock(block) ? block : {};
}

export class ProfileConflictError extends UsageError {
  constructor() {
    super("Profile changed. Refresh the page and try again. / Profile 已变更，请刷新页面后重试。");
  }
}

// A page only needs an opaque version for the lifetime of its local server.
// Ignore other Profiles, active_config and background bookkeeping.
const revisionKey = randomUUID();
const versionedFields = [
  "_profile_id",
  "accessToken",
  "_model_key_origin",
  ...CONFIG_FILE_KEYS.filter((key) => !key.startsWith("_")),
];
function profileRevision(raw: Record<string, unknown>, name?: string): string {
  const block = name ? raw[name] : raw;
  if (!isConfigBlock(block)) return "new";
  const fields = Object.fromEntries(versionedFields.map((field) => [field, block[field]]));
  // STS renewal rewrites OAuth metadata. Keep session and authorization changes visible.
  const oauth = fields.aliyun_oauth;
  if (isConfigBlock(oauth)) {
    fields.aliyun_oauth = Object.fromEntries(
      Object.keys(oauth)
        .filter((key) => key !== "access_token_expires_at" && key !== "sts_expires_at")
        .sort()
        .map((key) => [key, oauth[key]]),
    );
  }
  return createHmac("sha256", revisionKey)
    .update(JSON.stringify([name, fields]))
    .digest("base64url");
}

function checkRevision(raw: Record<string, unknown>, name: string | undefined, expected?: string) {
  if (expected !== undefined && expected !== profileRevision(raw, name))
    throw new ProfileConflictError();
}

/** Capture the credentials and their version from the same read. */
export function readProfileSnapshot(name: string | undefined, path: string, expected?: string) {
  const raw = readRawConfigObject(path);
  checkRevision(raw, name, expected);
  return {
    revision: profileRevision(raw, name),
    file: parseConfigFile(readRawConfigBlock(raw, name), { tolerateInvalidOAuth: true }),
  };
}

export function readConfigFile(
  configName?: string,
  path = getConfigPath(),
  options: { tolerateInvalidOAuth?: boolean } = {},
): ConfigFile {
  const raw = readRawConfigObject(path);
  return parseConfigFile(readRawConfigBlock(raw, configName), options);
}

/** 写入所选 Profile；登录流程可在同一次原子写入中将显式 Profile 设为激活项。 */
export async function writeConfigFile(
  data: Record<string, unknown>,
  configName?: string,
  options: { activate?: boolean; path?: string } = {},
): Promise<void> {
  await mutateConfigFile(() => data as ConfigFile, configName, options);
}

export async function mutateConfigFile(
  update: (current: ConfigFile) => ConfigFile | undefined,
  configName?: string,
  options: {
    activate?: boolean;
    path?: string;
    tolerateInvalidOAuth?: boolean;
    lockTimeoutMs?: number;
    /** A delayed login callback must not recreate a deleted Profile. */
    requireExisting?: boolean;
    expectedRevision?: string;
    onCommitted?: (revision: string) => void;
  } = {},
): Promise<boolean> {
  const path = options.path ?? getConfigPath();
  if (configName === CONTROL_ENVIRONMENT_KEY) normalizeConfigName(configName);
  await ensureConfigDir(dirname(path));
  return withFileLock(
    `${path}.lock`,
    async () => {
      const raw = readRawConfigObject(path);
      if (options.requireExisting) resolveConfigProfileActivation(raw, configName);
      checkRevision(raw, configName, options.expectedRevision);
      const original = readRawConfigBlock(raw, configName);
      const updated = update(
        parseConfigFile(original, {
          tolerateInvalidOAuth: options.tolerateInvalidOAuth,
        }),
      );
      if (updated === undefined) return false;
      const next = { ...updated };
      if (next._telemetry_account && !parseTelemetryAccount(next._telemetry_account, next))
        delete next._telemetry_account;
      if (Object.hasOwn(next, CONTROL_ENVIRONMENT_KEY)) {
        throw new BailianError(
          "control_environment is reserved config metadata. / control_environment 是保留的配置元数据。",
          ExitCode.USAGE,
        );
      }
      // An unrelated write must not turn a malformed address into a missing
      // address and activate trial. An explicit unset deletes the property.
      if (
        Object.hasOwn(next, "base_url") &&
        next.base_url === undefined &&
        isConfigBlock(original)
      ) {
        Object.assign(next, { base_url: original.base_url });
      }
      if (configName) {
        // Assign an ID only on creation. Legacy Profiles need no migration:
        // deleting and recreating one gives it a new ID even with identical fields.
        const prior = raw[configName];
        const id = isConfigBlock(prior) ? prior._profile_id : randomUUID();
        raw[configName] = typeof id === "string" ? { ...next, _profile_id: id } : next;
      } else {
        for (const key of CONFIG_FILE_KEYS) delete raw[key];
        // Retire the legacy local key-creation marker on the next write.
        if (typeof raw._model_key_request === "string") delete raw._model_key_request;
        // The parser migrates this legacy scalar to access_token. Leaving the
        // old key behind would restore the credential after signing out.
        if (typeof raw.accessToken === "string") delete raw.accessToken;
        Object.assign(raw, next);
      }
      if (options.activate) raw[ACTIVE_CONFIG_KEY] = configName ?? "default";
      writeRawConfigObject(raw, path);
      options.onCommitted?.(profileRevision(raw, configName));
      return true;
    },
    options.lockTimeoutMs,
  );
}

function writeRawConfigObject(raw: Record<string, unknown>, path: string): void {
  assertConfigEnvironment(raw, path);
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  const handle = openSync(temporaryPath, "wx", 0o600);
  try {
    try {
      writeFileSync(handle, JSON.stringify(raw, null, 2) + "\n");
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(temporaryPath, path);
  } finally {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
  }
}

/** 全量配置快照：顶层默认配置 + 各命名 profile。 */
export interface ConfigProfiles {
  revisions: Record<string, string>;
  /** 顶层默认配置（parseConfigFile 过滤后）。 */
  default: ConfigFile;
  /** 命名配置 name -> 配置。 */
  named: Record<string, ConfigFile>;
  /** 当前持久化激活项；default 表示顶层配置。 */
  active: string;
}

/**
 * 读取全部 profile：顶层默认配置与各命名 block。
 * 命名 block = raw 中不属于默认配置字段或保留元数据、且值为普通对象的项。
 */
export function readConfigProfiles(path = getConfigPath()): ConfigProfiles {
  const raw = readRawConfigObject(path);
  const revisions: Record<string, string> = { default: profileRevision(raw) };
  const named: Record<string, ConfigFile> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isReservedConfigKey(key)) continue;
    if (isConfigBlock(value)) {
      named[key] = parseConfigFile(value);
      revisions[key] = profileRevision(raw, key);
    }
  }
  return {
    revisions,
    default: parseConfigFile(raw),
    named,
    active: readStoredActiveConfigName(raw, true) ?? "default",
  };
}

function resolveConfigProfileActivation(raw: Record<string, unknown>, name?: unknown): string {
  const configName = normalizeConfigName(name);
  if (configName && !isConfigBlock(raw[configName])) {
    throw new BailianError(
      `Config "${configName}" does not exist.`,
      ExitCode.USAGE,
      "Create or log in to the profile before activating it.",
    );
  }
  return configName ?? "default";
}

/** 校验激活目标并返回规范化展示名；不写配置。 */
export function validateConfigProfileActivation(name?: unknown, path = getConfigPath()): string {
  return resolveConfigProfileActivation(readRawConfigObject(path), name);
}

/** 将已存在的命名 Profile（或 default）设为持久化激活项。 */
export async function activateConfigProfile(
  name?: unknown,
  path = getConfigPath(),
  expectedRevision?: string,
): Promise<string> {
  await ensureConfigDir(dirname(path));
  return withFileLock(`${path}.lock`, async () => {
    const raw = readRawConfigObject(path);
    const active = resolveConfigProfileActivation(raw, name);
    checkRevision(raw, normalizeConfigName(active), expectedRevision);
    raw[ACTIVE_CONFIG_KEY] = active;
    writeRawConfigObject(raw, path);
    return active;
  });
}

/** 删除一个命名 profile block；存在才删并回写，返回是否有变更。 */
export async function deleteConfigProfile(
  name?: unknown,
  path = getConfigPath(),
  expectedRevision?: string,
): Promise<boolean> {
  const configName = normalizeConfigName(name);
  if (!configName) {
    throw new BailianError("Cannot delete the default profile.", ExitCode.USAGE);
  }
  await ensureConfigDir(dirname(path));
  return withFileLock(`${path}.lock`, async () => {
    const raw = readRawConfigObject(path);
    checkRevision(raw, configName, expectedRevision);
    if (!isConfigBlock(raw[configName])) return false;
    if (parseConfigFile(raw[configName]).aliyun_oauth)
      throw new BailianError(
        "Remove the OAuth session before deleting this profile. / 删除此配置前请先退出 OAuth 会话。",
        ExitCode.USAGE,
      );
    delete raw[configName];
    if (readStoredActiveConfigName(raw, false) === configName) raw[ACTIVE_CONFIG_KEY] = "default";
    writeRawConfigObject(raw, path);
    return true;
  });
}

/**
 * 解析的三个来源,dispatch 边界一次构建。flags 收 Partial:ParsedFlags 里 switch 是
 * 必填 boolean,收 Partial 让 pipeline 等无 flag 场景传 {} 即可。
 */
export interface ResolutionSources {
  /** Selected for this legacy command only, never persisted or used for Console access. */
  legacyWorkspaceId?: string;
  /** Region requested for this model service only. */
  modelRegion?: string;
  flags: Partial<SourceFlags>;
  file: ConfigFile;
  env: NodeJS.ProcessEnv;
  /** 当前命名配置名(`--config <name>` 解析后);未指定或 `default` 时为 undefined。 */
  configName?: string;
  /** 所选环境的配置文件路径，不受 configName 影响。 */
  configPath?: string;
  /** These sources were selected for the pre-release control plane. */
  preControlPlane?: PreControlPlane;
}

export interface ApiKeyResolutionSourceSelection {
  sources: ResolutionSources;
  /** Named Profile whose file-backed API credential was replaced by default. */
  fallbackFrom?: string;
}

/**
 * Select the file-backed API-key source for a command capability. Only a
 * persisted active Profile capability list enables fallback. An explicit --config or
 * API connection override bypasses it. Ignore unrelated URLs for independent endpoints.
 */
export function selectApiKeyResolutionSources(
  sources: ResolutionSources,
  capability: string,
  keyOnly = false,
): ApiKeyResolutionSourceSelection {
  if (
    sources.flags.config !== undefined ||
    sources.flags.apiKey !== undefined ||
    sources.env.DASHSCOPE_API_KEY?.trim() ||
    (!keyOnly && (sources.flags.baseUrl !== undefined || sources.env.DASHSCOPE_BASE_URL?.trim()))
  ) {
    return { sources };
  }
  if (!sources.configName) return { sources };

  const allowedCapabilities = sources.file.api_key_capabilities;
  if (allowedCapabilities === undefined) return { sources };
  if (allowedCapabilities.includes(capability)) return { sources };

  return {
    sources: {
      ...sources,
      file: readConfigFile(undefined, sources.configPath ?? getConfigPath(sources.preControlPlane)),
      configName: undefined,
    },
    fallbackFrom: sources.configName,
  };
}

function isInheritedControlEnvKey(name: string): boolean {
  // Windows treats environment variable names as case-insensitive.
  const key = name.toUpperCase();
  return (
    key.startsWith("BAILIAN_ACCESS_KEY_") ||
    key.startsWith("ALIBABA_CLOUD_ACCESS_KEY_") ||
    key === "BAILIAN_SECURITY_TOKEN" ||
    key === "ALIBABA_CLOUD_SECURITY_TOKEN" ||
    key === "BAILIAN_WORKSPACE_ID"
  );
}

/** Doctor uses the same environment filter even when the file cannot be read. */
export function configEnvironment(preControlPlane?: PreControlPlane): NodeJS.ProcessEnv {
  return preControlPlane
    ? Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !isInheritedControlEnvKey(name)),
      )
    : process.env;
}

export function buildSources(
  flags: Partial<SourceFlags>,
  onWarning?: (warning: OutputDiagnostic) => void,
  preControlPlane?: PreControlPlane,
): ResolutionSources {
  const configPath = getConfigPath(preControlPlane);
  const raw = readRawConfigObject(configPath, onWarning);
  const configName =
    flags.config !== undefined
      ? normalizeConfigName(flags.config)
      : readStoredActiveConfigName(raw, true);
  return {
    flags,
    file: parseConfigFile(readRawConfigBlock(raw, configName)),
    env: configEnvironment(preControlPlane),
    configName,
    configPath,
    ...(preControlPlane ? { preControlPlane } : {}),
  };
}

/** Presentation-only resolution, also safe before config loading or unrelated validation. */
export function buildOutputSettings({
  flags,
  env,
  file = {},
}: Pick<ResolutionSources, "flags" | "env"> & { file?: ConfigFile }): Pick<
  Settings,
  "output" | "outputExplicit" | "outputSource" | "quiet" | "verbose"
> {
  const output = flags.output || env.DASHSCOPE_OUTPUT || file.output;
  return {
    output: detectOutputFormat(output),
    outputExplicit: Boolean(output),
    outputSource: flags.output
      ? "flag"
      : env.DASHSCOPE_OUTPUT
        ? "env"
        : file.output
          ? "file"
          : "default",
    quiet: flags.quiet || env.DASHSCOPE_QUIET === "1",
    verbose: flags.verbose || env.DASHSCOPE_VERBOSE === "1",
  };
}

/**
 * Config name for recovery hints (does not change IO-layer `configName` semantics).
 * Explicit `--config default` is normalized to undefined in the loader; keep
 * `"default"` here so copying the hint does not fall back to an active named profile.
 */
export function resolveRecoveryConfigName(sources: {
  flags: { config?: unknown };
  configName?: string;
}): string | undefined {
  if (sources.flags.config !== undefined) {
    return sources.configName ?? "default";
  }
  return sources.configName;
}

export function resolveWorkspaceId({ flags, file, env }: ResolutionSources): string | undefined {
  return flags.workspaceId || env.BAILIAN_WORKSPACE_ID || file.workspace_id || undefined;
}

/**
 * 纯解析 sources → Settings(命令唯一会读的配置面)。不含身份、baseUrl、鉴权。
 * 各字段链序 flag > env > file > 默认;锁定表 tests/config-priority.test.ts。
 */
export function buildSettings(s: ResolutionSources): Settings {
  const { flags, file, env } = s;

  const envTimeout = env.DASHSCOPE_TIMEOUT ? Number(env.DASHSCOPE_TIMEOUT) : undefined;
  const validEnvTimeout = validateTimeout(envTimeout) === undefined ? envTimeout : undefined;
  const timeout = flags.timeout ?? validEnvTimeout ?? file.timeout ?? 300;
  const timeoutError = validateTimeout(timeout);
  if (timeoutError) {
    throw new BailianError(timeoutError["en-US"], ExitCode.USAGE);
  }

  return {
    ...(s.preControlPlane ? { preControlPlane: s.preControlPlane } : {}),
    configPath: s.configPath ?? getConfigPath(s.preControlPlane),
    configName: s.configName,
    recoveryConfigName: resolveRecoveryConfigName(s),
    ...buildOutputSettings(s),
    outputDir: file.output_dir || undefined,
    timeout,
    watermark: file.watermark ?? true,
    defaultTextModel: file.default_text_model,
    defaultVideoModel: file.default_video_model,
    defaultImageToVideoModel: file.default_image_to_video_model,
    defaultReferenceToVideoModel: file.default_reference_to_video_model,
    defaultImageModel: file.default_image_model,
    defaultSpeechModel: file.default_speech_model,
    defaultSpeechRecognitionModel: file.default_speech_recognition_model,
    defaultOmniModel: file.default_omni_model,
    workspaceId: resolveWorkspaceId(s),
    explicitWorkspaceId: flags.workspaceId,
    consoleRegion: flags.consoleRegion || file.console_region || undefined,
    consoleSite: (flags.consoleSite as Settings["consoleSite"]) || file.console_site || undefined,
    consoleSwitchAgent: flags.consoleSwitchAgent || file.console_switch_agent || undefined,
    dryRun: flags.dryRun || false,
    telemetry: env.DO_NOT_TRACK === "1" ? false : (file.telemetry ?? true),
    skillFanout: file.skill_fanout ?? true,
    bizFrom: flags.bizFrom ?? undefined,
  };
}
