import {
  describeAuthState,
  getConfigPath,
  getInstallMethod,
  isModelConnectionSourceMismatch,
  profileSite,
  readConfigFile,
  resolveModelConnectionProvenance,
  type AuthState,
  type CredentialState,
  type Identity,
  type InstallMethod,
  type ModelConnectionProvenance,
  type ResolutionSources,
  type Settings,
} from "bailian-cli-core";
import { readFileSync } from "node:fs";

/**
 * A read-only snapshot of everything the offline checks need, resolved from the
 * same pure core functions the business commands use — never a child process and
 * never `ctx.authStore`/`ctx.configStore` (those are lint-scoped to auth/config).
 * Prefer the runtime-resolved {@link ResolutionSources} so flag/env/profile match
 * what authStage actually injected.
 */
export interface DoctorLocalContext {
  sources: ResolutionSources;
  auth: AuthState;
  provenance: ModelConnectionProvenance;
  connectionMismatch: boolean;
  installMethod: InstallMethod;
  configPath: string;
  profileName: string;
  consoleSite?: "domestic" | "international";
  consoleRegion?: string;
  /** Distinguishes a missing file from a parse failure that fell back to defaults. */
  configFileState: "ok" | "missing" | "corrupted";
}

export interface DoctorLocalContextOptions {
  /** Model-domain sources already resolved by the runtime (flags + selected profile). */
  sources?: ResolutionSources;
  /** Pre-release control-plane sources when Console/OpenAPI come from another profile. */
  controlSources?: ResolutionSources;
}

/** Detect config JSON parse failure without depending on warning callbacks. */
/** Credential presence for the shared DoctorReport envelope. */
export function doctorCredentialState(context: DoctorLocalContext): CredentialState {
  const { apiKey, console: consoleCred, openapi, aliyunOAuth } = context.auth;
  const consoleReady = Boolean(
    consoleCred || openapi || aliyunOAuth?.console_enabled || aliyunOAuth?.openapi_enabled,
  );
  return {
    apiKey: apiKey ? "resolved" : "missing",
    console: consoleReady ? "resolved" : "missing",
  };
}

export function inspectConfigFileState(path: string): DoctorLocalContext["configFileState"] {
  try {
    JSON.parse(readFileSync(path, "utf-8"));
    return "ok";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    if (error instanceof SyntaxError) return "corrupted";
    throw error;
  }
}

function fallbackSources(settings: Settings): ResolutionSources {
  const configPath = settings.configPath ?? getConfigPath();
  return {
    flags: {},
    file: readConfigFile(settings.configName, configPath),
    env: process.env,
    configName: settings.configName,
    configPath,
  };
}

function mergeAuthState(model: AuthState, control: AuthState): AuthState {
  return {
    ...(control.aliyunOAuth || model.aliyunOAuth
      ? { aliyunOAuth: control.aliyunOAuth ?? model.aliyunOAuth }
      : {}),
    ...(model.apiKey ? { apiKey: model.apiKey } : {}),
    ...(control.console
      ? { console: control.console }
      : model.console
        ? { console: model.console }
        : {}),
    ...(control.openapi
      ? { openapi: control.openapi }
      : model.openapi
        ? { openapi: model.openapi }
        : {}),
  };
}

export function buildDoctorLocalContext(
  identity: Identity,
  settings: Settings,
  options: DoctorLocalContextOptions = {},
): DoctorLocalContext {
  const sources = options.sources ?? fallbackSources(settings);
  const controlSources = options.controlSources ?? sources;
  const configPath = sources.configPath ?? settings.configPath ?? getConfigPath();
  const provenance = resolveModelConnectionProvenance(sources);
  const modelAuth = describeAuthState(sources);
  const controlAuth = describeAuthState(controlSources);
  const auth = mergeAuthState(modelAuth, controlAuth);
  const aliyun = controlSources.file.aliyun_oauth ?? sources.file.aliyun_oauth;
  return {
    sources,
    auth,
    provenance,
    connectionMismatch: isModelConnectionSourceMismatch(provenance),
    installMethod: getInstallMethod(identity),
    configPath,
    profileName: settings.configName ?? sources.configName ?? "default",
    consoleSite: settings.consoleSite ?? (aliyun ? profileSite(aliyun) : undefined),
    consoleRegion: settings.consoleRegion ?? aliyun?.console_region,
    configFileState: inspectConfigFileState(configPath),
  };
}
