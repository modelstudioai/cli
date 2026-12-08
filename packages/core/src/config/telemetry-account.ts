import { createHash } from "node:crypto";
import type { ConsoleGatewayTarget } from "../console/gateway.ts";
import type { ConfigFile } from "./schema.ts";

export interface TelemetryAccount {
  binding: string;
  uid?: string;
  retryAfter?: number;
}

export function normalizeAccountUid(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value !== "string") return undefined;
  const uid = value.trim();
  return /^[1-9]\d{0,63}$/u.test(uid) ? uid : undefined;
}

export function telemetryConsoleScope(file: ConfigFile): Omit<ConsoleGatewayTarget, "token"> {
  const oauth = file.aliyun_oauth?.console_enabled ? file.aliyun_oauth : undefined;
  return {
    region: oauth?.console_region ?? file.console_region ?? "cn-beijing",
    site: oauth ? (oauth.console_site ?? "domestic") : (file.console_site ?? "domestic"),
    switchAgent: file.console_switch_agent,
    gateway: oauth?.console_gateway,
  };
}

/** Detect local credential/scope changes and bind the UID without storing a secret twice. */
export function telemetryAccountBinding(file: ConfigFile): string | undefined {
  const oauth = file.aliyun_oauth?.console_enabled ? file.aliyun_oauth : undefined;
  const token = file.access_token?.trim();
  if (!oauth?.session_ref && !token) return undefined;
  const credential = oauth
    ? [
        "oauth",
        oauth.session_ref,
        oauth.client_id,
        oauth.scope,
        oauth.authorization_url,
        oauth.oauth_base_url,
        oauth.modelstudio_host,
        oauth.bailiancontrol_host,
        file.console_site,
        file.console_region,
      ]
    : ["console", token];
  return createHash("sha256")
    .update(JSON.stringify([credential, telemetryConsoleScope(file), file.api_key, file.base_url]))
    .digest("hex");
}

export function parseTelemetryAccount(
  value: unknown,
  file: ConfigFile,
): TelemetryAccount | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { binding, uid, retryAfter } = value as Partial<TelemetryAccount>;
  if (!binding || binding !== telemetryAccountBinding(file)) return undefined;
  const accountUid = normalizeAccountUid(uid);
  if (accountUid) return { binding, uid: accountUid };
  if (Number.isSafeInteger(retryAfter)) return { binding, retryAfter };
  return undefined;
}
