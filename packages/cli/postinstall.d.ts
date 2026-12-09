/** Types for the published postinstall script. Not shipped as a runtime file. */
export function recordNpmInstall(options?: {
  launchFirstInstallReport?: () => void;
  /** First-install reach launcher (injectable for tests). Independent from telemetry reporting. */
  launchCapabilityReach?: () => void;
}): void;
