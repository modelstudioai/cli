import type { ConsoleCredential, OpenApiCredential } from "./types.ts";
import type { ConsoleSite } from "../console/gateway.ts";

export interface AliyunOAuthProfile {
  client_id: string;
  scope: string;
  authorization_url: string;
  oauth_base_url: string;
  modelstudio_host: string;
  bailiancontrol_host?: string;
  console_gateway: string;
  console_region: string;
  console_site?: ConsoleSite;
  session_ref: string;
  console_enabled: boolean;
  openapi_enabled: boolean;
  access_token_expires_at?: number;
  sts_expires_at?: number;
}

export interface AliyunOAuthTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
}

export interface AliyunOAuthSession extends AliyunOAuthTokens {
  configurationFingerprint?: string;
  refreshPending?: boolean;
  sts?: {
    accessKeyId: string;
    accessKeySecret: string;
    securityToken: string;
    expiresAt: number;
  };
  consoleTokens?: Record<string, { token: string; expiresAt?: number }>;
}

export type SigningState = "ready" | "absent" | "indeterminate";
export interface SigningProbe {
  state: SigningState;
  credential?: OpenApiCredential;
}

export interface OpenApiCredentialProvider {
  /** A Console token obtained for an OpenAPI signer must not replace a separate login. */
  readonly preserveConsoleLogin?: boolean;
  getCredential(purpose?: "openapi" | "console"): Promise<OpenApiCredential>;
  getStaticConsoleSigner?(): OpenApiCredential | undefined;
  assertAvailable(purpose?: "openapi" | "console"): void;
  resolveHost(
    host: string,
    credential?: OpenApiCredential,
    purpose?: "openapi" | "console",
  ): string;
  resolveConsoleTarget(
    target: Omit<ConsoleCredential, "token" | "source">,
    purpose?: "openapi" | "console",
    signer?: OpenApiCredential,
  ): Omit<ConsoleCredential, "token" | "source">;
  getConsoleCredential(
    target: Omit<ConsoleCredential, "token" | "source">,
    options?: { includeExpired?: boolean; reload?: boolean },
  ): Promise<ConsoleCredential | undefined>;
  /**
   * Cache-only Console token read. Must never call getCredential / refresh /
   * STS / save — used by doctor-style peeks even when the provider is the
   * bound OpenAPI wrapper that otherwise resolves identity first.
   */
  /**
   * Optional: a provider written before this method existed must keep compiling.
   * A missing implementation means "no cached session to peek", never a crash.
   */
  peekConsoleCredential?(
    target: Omit<ConsoleCredential, "token" | "source">,
  ): Promise<ConsoleCredential | undefined>;
  /** Cache-only OpenAPI signer read; never refresh, exchange STS or persist. */
  peekCachedOpenApiCredential?(): Promise<OpenApiCredential | undefined>;
  /** Cache-only signing availability, preserving read failures as indeterminate. */
  probeSigningState?(): Promise<SigningState>;
  /** Same read as probeSigningState, retaining the signer for local redaction. */
  probeSigningSnapshot?(): Promise<SigningProbe>;
  saveConsoleCredential(
    credential: ConsoleCredential,
    purpose?: "openapi" | "console",
  ): Promise<void>;
}
