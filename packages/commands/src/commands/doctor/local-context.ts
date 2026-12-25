import {
  configEnvironmentMatches,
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
  /**
   * Profile a recovery command must run under to land on this account, or undefined
   * when the default Profile is implied. `profileName` cannot carry that distinction:
   * it normalizes an explicit `--config default` into the same string as no selection.
   */
  recoveryConfigName?: string;
  consoleSite?: "domestic" | "international";
  consoleRegion?: string;
  /** Distinguishes missing, corrupt, unreadable, and environment-mismatched config files. */
  configFileState: "ok" | "missing" | "corrupted" | "unreadable" | "environment_mismatch";
}

export interface DoctorLocalContextOptions {
  /** Model-domain sources already resolved by the runtime (flags + selected profile). */
  sources?: ResolutionSources;
  /**
   * Model-domain sources after Profile capability fallback / key provisioning.
   * This is where the injected Client actually reads its API Key from, so the
   * reported key and the probed key cannot drift apart.
   */
  modelSources?: ResolutionSources;
  /** Pre-release control-plane sources when Console/OpenAPI come from another profile. */
  controlSources?: ResolutionSources;
}

/** Credential presence for the shared DoctorReport envelope. */
export function doctorCredentialState(
  context: DoctorLocalContext,
  options: { consoleSession?: boolean } = {},
): CredentialState {
  const { apiKey, console: consoleCred } = context.auth;
  // OAuth enablement is authorization capability, not a cached Console session.
  const consoleReady = options.consoleSession ?? Boolean(consoleCred?.token?.trim());
  return {
    apiKey: apiKey ? "resolved" : "missing",
    console: consoleReady ? "resolved" : "missing",
  };
}

/**
 * Did this run sign with a credential that only exists for the duration of the
 * command? A key passed as a flag or read from the environment is not in the Profile,
 * and the printed re-run command names only the Profile, so copying it would silently
 * switch credentials.
 */
function outsideProfile(context: DoctorLocalContext): boolean {
  const used = [
    context.auth.apiKey?.source,
    context.auth.console?.source,
    context.auth.openapi?.source,
  ];
  return used.some((source) => source !== undefined && source !== "config");
}

/**
 * Non-sensitive replay state for the report's redacted target view. Only the
 * provenance is recorded — never a value, because the report is written to
 * `~/.bailian/doctor/last-report.json`.
 */
export function credentialReplayFields(context: DoctorLocalContext): {
  credential_source: "temporary" | "profile";
  requires_reentry: boolean;
} {
  const temporary = outsideProfile(context);
  return {
    credential_source: temporary ? "temporary" : "profile",
    requires_reentry: temporary,
  };
}

/** Detect config readability and control-plane compatibility without warning callbacks. */
export function inspectConfigFileState(path: string): DoctorLocalContext["configFileState"] {
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "corrupted";
    return configEnvironmentMatches(raw, path) ? "ok" : "environment_mismatch";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return "missing";
    if (error instanceof SyntaxError) return "corrupted";
    return "unreadable";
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

/**
 * Combine the model-domain reading with the control-plane reading.
 *
 * When the control plane is a *separate* environment (BAILIAN_PRE reads its own
 * config file) its Console / OpenAPI credentials never fall back to the model
 * Profile: probing a pre-release gateway with a production session would send a
 * live credential to the wrong environment. `packages/runtime/src/middleware.ts`
 * already refuses that fallback for the injected client, and the doctor report
 * must describe the same isolation it actually runs under.
 */
function mergeAuthState(model: AuthState, control: AuthState, controlScoped: boolean): AuthState {
  const shared = <K extends keyof AuthState>(key: K): AuthState[K] =>
    control[key] ?? (controlScoped ? undefined : model[key]);
  const aliyunOAuth = shared("aliyunOAuth");
  const consoleCred = shared("console");
  const openapi = shared("openapi");
  return {
    ...(aliyunOAuth ? { aliyunOAuth } : {}),
    ...(model.apiKey ? { apiKey: model.apiKey } : {}),
    ...(consoleCred ? { console: consoleCred } : {}),
    ...(openapi ? { openapi } : {}),
  };
}

export function buildDoctorLocalContext(
  identity: Identity,
  settings: Settings,
  options: DoctorLocalContextOptions = {},
): DoctorLocalContext {
  // The model domain is described by the sources the Client was built from; the
  // control plane keeps its own reading. `sources` alone is the *selected*
  // Profile, which is not the same thing when a capability fallback replaced it.
  const modelSources = options.modelSources ?? options.sources ?? fallbackSources(settings);
  const sources = options.sources ?? modelSources;
  // A separate control plane is a genuinely different source set; the common
  // single-environment case must keep sharing one reading of the same profile.
  // A pre flag whose model sources are *not* the pre plane means the pre Profile
  // could not be read: middleware.ts then injects no Console client at all
  // (`command.optionalConsole && controlSources`). The report must describe that
  // same empty plane, because crediting the model Profile here would claim a
  // production session for a run that demonstrably holds none, which is the exact
  // fallback this isolation exists to prevent. When the whole run is pre (its
  // model sources already carry the plane) sharing one reading is correct.
  const preRequested = settings.preControlPlane !== undefined;
  const controlPlaneMissing = preRequested && sources.preControlPlane === undefined;
  const controlSources = options.controlSources ?? (controlPlaneMissing ? undefined : sources);
  const controlScoped = controlSources !== sources;
  const configPath = sources.configPath ?? settings.configPath ?? getConfigPath();
  const provenance = resolveModelConnectionProvenance(modelSources);
  const modelAuth = describeAuthState(modelSources);
  const controlAuth = controlSources ? describeAuthState(controlSources) : {};
  const auth = mergeAuthState(modelAuth, controlAuth, controlScoped);
  const aliyun = controlSources?.file.aliyun_oauth;
  return {
    sources: modelSources,
    auth,
    provenance,
    connectionMismatch: isModelConnectionSourceMismatch(provenance),
    installMethod: getInstallMethod(identity),
    configPath,
    profileName: settings.configName ?? sources.configName ?? "default",
    recoveryConfigName: settings.recoveryConfigName,
    consoleSite: settings.consoleSite ?? (aliyun ? profileSite(aliyun) : undefined),
    consoleRegion: settings.consoleRegion ?? aliyun?.console_region,
    configFileState: inspectConfigFileState(configPath),
  };
}
