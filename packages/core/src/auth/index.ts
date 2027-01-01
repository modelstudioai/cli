export { activeConsoleOAuth } from "./console-token.ts";
export {
  emptyModelFlagError,
  resolveApiKey,
  resolveApiKeySource,
  resolveConsole,
  resolveOpenApi,
  describeAuthState,
  describeModelConnectionIssue,
  resolveModelBaseUrl,
  resolveModelBaseUrlSource,
  resolveModelBaseUrlState,
  optionalModelBaseUrlState,
  resolveModelConnectionProvenance,
  isModelConnectionSourceMismatch,
  legacyModelWorkspaceId,
  withLegacyModelWorkspace,
} from "./resolver.ts";
export { makeAuthStore, type AuthStore, type AuthPersistPatch } from "./store.ts";
export {
  createOpenApiCredentialProvider,
  consoleCredentialKey,
  cachedOAuthConsoleToken,
  bindOpenApiConsoleCredentials,
  oauthConfigurationFingerprint,
} from "./openapi-provider.ts";
export { createOAuthSecretStore, type OAuthSecretStore } from "./secure-store.ts";
export {
  ALIYUN_CLI_CLIENT_ID,
  INTL_ALIYUN_CLI_CLIENT_ID,
  ALIYUN_CLI_SCOPE,
  ALIYUN_OAUTH_BASE_URL,
  INTL_ALIYUN_OAUTH_BASE_URL,
  ALIYUN_AUTHORIZATION_URL,
  INTL_ALIYUN_AUTHORIZATION_URL,
  normalizeOAuthUrl,
  normalizeOpenApiHost,
  parseAliyunOAuthProfile,
  profileSite,
} from "./aliyun-config.ts";
export {
  createOAuthProofKey,
  aliyunAuthorizationUrl,
  parseAliyunCallback,
  exchangeAliyunCode,
  exchangeAliyunSts,
  refreshAliyunTokens,
  revokeAliyunTokens,
  type AliyunOAuthDeps,
} from "./aliyun-oauth.ts";
export type {
  AliyunOAuthProfile,
  AliyunOAuthSession,
  AliyunOAuthTokens,
  OpenApiCredentialProvider,
} from "./aliyun-types.ts";
export type {
  ApiKeyCredential,
  ConsoleCredential,
  OpenApiCredential,
  AuthState,
  ModelConnectionIssue,
  CredentialSource,
  ModelConnectionProvenance,
} from "./types.ts";
export {
  getOpenApiCallerIdentity,
  generateCLIAccessToken,
  refreshAccessToken,
  resolveCLIAccessTokenTarget,
  resolveModelStudioHost,
  identifyConsoleAccount,
  validateConsoleAccessToken,
} from "./refresh-token.ts";

export { ensureModelApiKey } from "./model-api-key.ts";
