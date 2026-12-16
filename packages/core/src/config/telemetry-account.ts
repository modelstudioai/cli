import { activeConsoleOAuth } from "../auth/console-token.ts";
import { createHash } from "node:crypto";
import type { OpenApiCredential } from "../auth/types.ts";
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
  const oauth = activeConsoleOAuth(file);
  return {
    region: oauth?.console_region ?? file.console_region ?? "cn-beijing",
    site: oauth ? (oauth.console_site ?? "domestic") : (file.console_site ?? "domestic"),
    switchAgent: file.console_switch_agent,
    gateway: oauth?.console_gateway,
  };
}

/** Detect local Console credential/scope changes without including model credentials. */
export function telemetryAccountBinding(file: ConfigFile): string | undefined {
  const fields = telemetryAccountBindingFields(file);
  return fields && hashBinding(fields);
}

function telemetryAccountBindingFields(file: ConfigFile): unknown[] | undefined {
  const oauth = activeConsoleOAuth(file);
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
  // switchAgent routes a request to a workspace without changing the login.
  const { region, site, gateway } = telemetryConsoleScope(file);
  return [credential, { region, site, gateway }];
}

export function parseTelemetryAccount(
  value: unknown,
  file: ConfigFile,
): TelemetryAccount | undefined {
  if (!value || typeof value !== "object") return undefined;
  const fields = telemetryAccountBindingFields(file);
  if (!fields) return undefined;
  const { binding: storedBinding, uid, retryAfter } = value as Partial<TelemetryAccount>;
  const binding = hashBinding(fields);
  // Older bindings included the configured workspace and, initially, the model key.
  if (storedBinding !== binding) {
    const legacy = [fields[0], telemetryConsoleScope(file)];
    if (
      storedBinding !== hashBinding(legacy) &&
      storedBinding !== hashBinding([...legacy, file.api_key, file.base_url])
    )
      return undefined;
  }
  const accountUid = normalizeAccountUid(uid);
  if (accountUid) return { binding, uid: accountUid };
  if (Number.isSafeInteger(retryAfter)) return { binding, retryAfter };
  return undefined;
}

/** Compare the actual signer with the selected Profile without retaining credential material. */
export function openApiAccountBinding(
  file: ConfigFile,
  credential: OpenApiCredential,
): string | undefined {
  if (credential.source !== "config") return undefined;
  if (credential.method === "aliyun-oauth") {
    const profile = file.aliyun_oauth;
    if (!profile?.openapi_enabled || profile.session_ref !== credential.sessionRef)
      return undefined;
    return hashBinding([
      profile.session_ref,
      profile.client_id,
      profile.scope,
      profile.authorization_url,
      profile.oauth_base_url,
      profile.modelstudio_host,
      profile.bailiancontrol_host,
      profile.console_gateway,
      profile.console_region,
      profile.console_site,
    ]);
  }
  if (
    file.access_key_id?.trim() !== credential.accessKeyId ||
    file.access_key_secret?.trim() !== credential.accessKeySecret ||
    (file.security_token?.trim() || undefined) !== credential.securityToken
  )
    return undefined;
  return hashBinding([
    credential.accessKeyId,
    credential.accessKeySecret,
    credential.securityToken,
  ]);
}

/** Scope exchange locks and recognize a sibling process's freshly saved token. */
export function consoleTokenSignerBinding(
  token: string,
  credential: Pick<OpenApiCredential, "accessKeyId" | "accessKeySecret" | "securityToken">,
): string {
  return hashBinding([
    token,
    credential.accessKeyId.trim(),
    credential.accessKeySecret.trim(),
    credential.securityToken?.trim() || undefined,
  ]);
}

function hashBinding(values: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

export function sameConsoleAccountScope(
  left: Pick<ConsoleGatewayTarget, "region" | "site">,
  right: Pick<ConsoleGatewayTarget, "region" | "site">,
): boolean {
  return left.region === right.region && left.site === right.site;
}

export function sameConsoleScope(
  left: Pick<ConsoleGatewayTarget, "region" | "site" | "switchAgent">,
  right: Pick<ConsoleGatewayTarget, "region" | "site" | "switchAgent">,
): boolean {
  return sameConsoleAccountScope(left, right) && left.switchAgent === right.switchAgent;
}

export function bindVerifiedConsoleAccount(
  file: ConfigFile,
  accountUid?: string,
  scope?: Pick<ConsoleGatewayTarget, "region" | "site" | "switchAgent">,
): ConfigFile {
  const uid =
    file.telemetry !== false &&
    (!scope || sameConsoleAccountScope(telemetryConsoleScope(file), scope))
      ? normalizeAccountUid(accountUid)
      : undefined;
  const binding = uid && telemetryAccountBinding(file);
  if (binding) file._telemetry_account = { binding, uid };
  else delete file._telemetry_account;
  return file;
}
