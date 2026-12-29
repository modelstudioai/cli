import { createHash } from "node:crypto";
import { BailianError } from "../errors/base.ts";
import { ExitCode } from "../errors/codes.ts";
import type { ConfigFile } from "./schema.ts";

/** After merging normalized fields, retain only metadata for the same model connection. */
export function reconcileModelConnection(
  previous: ConfigFile,
  next: ConfigFile,
  explicitBaseUrl = false,
): void {
  const binding = previous._model_key_origin;
  if (!binding) return;
  const keyChanged = previous.api_key !== next.api_key;
  if (!keyChanged && previous.base_url === next.base_url) return;
  delete next._model_key_origin;
  // A full UI form may echo an auto-generated URL even when only the key was edited.
  if (
    keyChanged &&
    !explicitBaseUrl &&
    next.base_url === previous.base_url &&
    next.base_url === binding.workspaceOrigin
  )
    delete next.base_url;
}

/** Model URL errors must not expose a pasted password, query or fragment. */
export class InvalidModelBaseUrlError extends BailianError {
  constructor() {
    super(
      "Invalid model base URL. / 模型 Base URL 无效。",
      ExitCode.USAGE,
      "Use an absolute HTTP(S) URL. / 请提供完整的 HTTP(S) 地址。",
    );
  }
}

/** Return only the origin. Display and config parsing must never echo malformed input. */
export function parseModelBaseUrl(input: unknown): string | undefined {
  if (typeof input !== "string") return;
  try {
    const parsed = new URL(input.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.origin;
  } catch {
    // A malformed URL is not an origin.
  }
  return undefined;
}

export function normalizeModelBaseUrl(input: unknown): string {
  const origin = parseModelBaseUrl(input);
  if (!origin) throw new InvalidModelBaseUrlError();
  return origin;
}

/** A regional inference default applies only to the key created alongside it. */
export function modelKeyOriginBinding(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** Only permit one public MaaS host label for the selected region, without URL components. */
export function workspaceEndpointOrigin(endpoint: unknown, region: string): string | undefined {
  if (typeof endpoint !== "string") return undefined;
  const host = endpoint
    .trim()
    .replace(/^https:\/\//i, "")
    .replace(/\/$/, "")
    .toLowerCase();
  const match = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.([a-z0-9-]+)\.maas\.aliyuncs\.com$/.exec(
    host,
  );
  if (!match || match[1] === "trial" || match[1] === "token-plan" || match[2] !== region)
    return undefined;
  return "https://" + host;
}
