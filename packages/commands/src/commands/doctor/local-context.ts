import {
  configEnvironmentMatches,
  describeAuthState,
  DoctorStatus,
  localizedHeadline,
  localizedSuggestion,
  type LocalizedText,
  buildSources,
  getConfigPath,
  getInstallMethod,
  isModelConnectionSourceMismatch,
  profileSite,
  resolveModelConnectionProvenance,
  type AuthState,
  type CredentialState,
  type Identity,
  type InstallMethod,
  type ModelConnectionProvenance,
  type ModelConnectionIssue,
  type ResolutionSources,
  type Settings,
} from "bailian-cli-core";
import { readFileSync } from "node:fs";
import { modelConnectionGuidance } from "../shared/model-base-url.ts";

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
  /** Selected Profile for Console and OpenAPI, before any model fallback. */
  sources?: ResolutionSources;
  /**
   * Model-domain sources after Profile capability fallback / key provisioning.
   * This is where the injected Client actually reads its API Key from, so the
   * reported key and the probed key cannot drift apart.
   */
  modelSources?: ResolutionSources;
}

export function modelConnectionFinding(
  problem: ModelConnectionIssue,
  localize: (text: LocalizedText) => string,
) {
  const { headline, suggestion } = modelConnectionGuidance(problem);
  return {
    status: DoctorStatus.Fail,
    reason: null,
    ...localizedHeadline(localize, headline),
    ...localizedSuggestion(localize, suggestion),
    suggestionRisk: "write-user-exec" as const,
    structured: problem,
  };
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

/** Even rejected temporary overrides must be supplied again during diagnosis. */
function outsideProfile(context: DoctorLocalContext): boolean {
  const used = [
    context.provenance.apiKeySource,
    context.provenance.baseUrlSource,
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
  model_profile?: string;
} {
  const temporary = outsideProfile(context);
  const modelProfile = context.sources.configName ?? "default";
  return {
    ...(modelProfile !== context.profileName ? { model_profile: modelProfile } : {}),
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

/** Combine the model API key with credentials from the selected control plane. */
function mergeAuthState(model: AuthState, control: AuthState): AuthState {
  const { aliyunOAuth, console: consoleCred, openapi } = control;
  return {
    ...(aliyunOAuth ? { aliyunOAuth } : {}),
    ...(model.apiKey ? { apiKey: model.apiKey } : {}),
    ...(model.modelConnectionIssue ? { modelConnectionIssue: model.modelConnectionIssue } : {}),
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
  const sources =
    options.sources ??
    buildSources(
      { config: settings.recoveryConfigName ?? settings.configName },
      undefined,
      settings.preControlPlane,
    );
  const modelSources = options.modelSources ?? sources;
  const configPath =
    sources.configPath ?? settings.configPath ?? getConfigPath(settings.preControlPlane);
  const provenance = resolveModelConnectionProvenance(modelSources);
  const modelAuth = describeAuthState(modelSources);
  const auth =
    modelSources === sources ? modelAuth : mergeAuthState(modelAuth, describeAuthState(sources));
  const aliyun = sources.file.aliyun_oauth;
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
