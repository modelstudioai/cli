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
  consoleSite?: "domestic" | "international";
  consoleRegion?: string;
  /** Distinguishes missing, corrupt, unreadable, and environment-mismatched config files. */
  configFileState: "ok" | "missing" | "corrupted" | "unreadable" | "environment_mismatch";
}

export interface DoctorLocalContextOptions {
  /** Model-domain sources already resolved by the runtime (flags + selected profile). */
  sources?: ResolutionSources;
  /** Pre-release control-plane sources when Console/OpenAPI come from another profile. */
  controlSources?: ResolutionSources;
}

/** Credential presence for the shared DoctorReport envelope. */
export function doctorCredentialState(
  context: DoctorLocalContext,
  options: { consoleSession?: boolean } = {},
): CredentialState {
  const { apiKey, console: consoleCred, openapi, aliyunOAuth } = context.auth;
  // An OAuth profile that merely *claims* Console is not a session this report can
  // use: the online rows report `auth.console` as not_run because doctor refuses to
  // exchange one (docs/agents/doctor-change.md §D), and the envelope must not then
  // claim the opposite. Callers that did peek pass what they actually found; the
  // offline entries have no session question to answer and keep the local reading.
  const consoleReady =
    options.consoleSession ??
    Boolean(consoleCred || openapi || aliyunOAuth?.console_enabled || aliyunOAuth?.openapi_enabled);
  return {
    apiKey: apiKey ? "resolved" : "missing",
    console: consoleReady ? "resolved" : "missing",
  };
}

/** Detect config readability and control-plane compatibility without warning callbacks. */
export function inspectConfigFileState(path: string): DoctorLocalContext["configFileState"] {
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8")) as unknown;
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
  const sources = options.sources ?? fallbackSources(settings);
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
  const provenance = resolveModelConnectionProvenance(sources);
  const modelAuth = describeAuthState(sources);
  const controlAuth = controlSources ? describeAuthState(controlSources) : {};
  const auth = mergeAuthState(modelAuth, controlAuth, controlScoped);
  const aliyun = controlSources?.file.aliyun_oauth;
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
