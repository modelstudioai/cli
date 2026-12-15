import { createHash } from "node:crypto";
import type { ConfigFile } from "../config/schema.ts";
import type { ConsoleCredential } from "./types.ts";

/** In particular, avoid including the token or signer in errors and diagnostics. */
export function exchangeBinding(parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** OAuth issues a session token. Only static exchanges retain per-agent isolation. */
export function consoleExchangeAgent(method: ConsoleCredential["method"], switchAgent?: number) {
  return method === "aliyun-oauth" ? undefined : switchAgent;
}

export function rejectedConsoleBinding(credential: ConsoleCredential): string {
  return exchangeBinding([
    credential.token,
    credential.sessionRef,
    credential.configurationFingerprint,
    credential.gateway,
    credential.region,
    credential.site,
    consoleExchangeAgent(credential.method, credential.switchAgent),
  ]);
}

/** Match the saved Console session used for requests, even when OAuth is configured. */
export function hasUsableConsoleToken(file: ConfigFile, gateway?: string): boolean {
  const token = file.access_token?.trim();
  if (!token) return false;
  return !file._rejected_console_tokens?.includes(
    rejectedConsoleBinding({
      token,
      gateway,
      source: "config",
      region: file.console_region ?? "cn-beijing",
      site: file.console_site ?? "domestic",
      switchAgent: file.console_switch_agent,
    }),
  );
}

export function activeConsoleOAuth(file: ConfigFile, gateway?: string) {
  return file.aliyun_oauth?.console_enabled && !hasUsableConsoleToken(file, gateway)
    ? file.aliyun_oauth
    : undefined;
}
