import { BailianError, ExitCode, workspaceMaaSBaseUrl, type Client } from "bailian-cli-core";

export const HAPPYWAN_VIDEO_MODEL = "happywan";
export const LEGACY_VIDEO_MODEL = "wan3.0-video";

export function isHappyWanVideoModel(model: string): boolean {
  return /^(happywan|happywan-prime)$/i.test(model);
}

export function resolveVideoModel(
  configuredModel: string | undefined,
  legacyFlags: string[],
  usesTokenPlan: boolean,
): string {
  if (configuredModel) {
    if (isHappyWanVideoModel(configuredModel) && legacyFlags.length) {
      throw new BailianError(
        "HappyWan does not support " +
          legacyFlags.join(", ") +
          ". Use --model wan3.0-video for these options.",
        ExitCode.USAGE,
      );
    }
    return configuredModel;
  }
  return legacyFlags.length || usesTokenPlan ? LEGACY_VIDEO_MODEL : HAPPYWAN_VIDEO_MODEL;
}

/** An explicitly configured origin always wins. */
export function happyWanClient(client: Client, workspaceId?: string): Client {
  return client.withDefaultBaseUrl(() =>
    workspaceId ? workspaceMaaSBaseUrl(workspaceId) : undefined,
  );
}
