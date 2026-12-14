import { modelKeyOriginBinding } from "../config/model-base-url.ts";
import { Client } from "../client/client.ts";
import type { ResolutionSources } from "../config/loader.ts";
import { mutateConfigFile, readConfigFile } from "../config/loader.ts";
import { getConfigPath } from "../config/paths.ts";
import { REGIONS, type ConfigFile, type Identity, type Settings } from "../config/schema.ts";
import { sameConsoleScope, telemetryConsoleScope } from "../config/telemetry-account.ts";
import { unwrapConsoleResponse } from "../console/response.ts";
import { BailianError } from "../errors/base.ts";
import { CredentialError } from "../errors/credential.ts";
import { ExitCode } from "../errors/codes.ts";
import { isModelApiKey } from "../utils/token.ts";
import { withFileLock } from "../utils/file-lock.ts";
import {
  createOpenApiCredentialProvider,
  oauthConfigurationFingerprint,
} from "./openapi-provider.ts";
import { resolveConsole, resolveOpenApi } from "./resolver.ts";
import { reportAuthExchange, retryAuthExchange, type AuthExchangeReporter } from "./exchange.ts";

const CREATE_ORDINARY_API_KEY = "zeldaEasy.bailian-dash-workspace.api-key.createApiKey4AgentV4";
function hasConnectionOverride(sources: ResolutionSources): boolean {
  const { flags, env } = sources;
  return Boolean(
    flags.apiKey ||
    flags.baseUrl ||
    flags.workspaceId ||
    flags.accessKeyId !== undefined ||
    flags.accessKeySecret !== undefined ||
    flags.consoleSite ||
    flags.consoleRegion ||
    flags.consoleSwitchAgent != null ||
    env.DASHSCOPE_API_KEY?.trim() ||
    env.DASHSCOPE_BASE_URL?.trim() ||
    env.BAILIAN_ACCESS_KEY_ID?.trim() ||
    env.BAILIAN_ACCESS_KEY_SECRET?.trim(),
  );
}

/** Missing ordinary model access is provisioned once, in the selected durable Console Profile. */
export async function ensureModelApiKey(
  sources: ResolutionSources,
  options: {
    identity: Identity;
    settings: Settings;
    onAuthExchange?: AuthExchangeReporter;
    consoleRecoveryHint?: string;
    consoleRetryHint?: () => string;
  },
): Promise<ConfigFile | undefined> {
  const { settings, identity } = options;
  const { configName } = sources;
  if (
    settings.dryRun ||
    settings.preControlPlane ||
    sources.preControlPlane ||
    configName === "token-plan" ||
    hasConnectionOverride(sources)
  )
    return undefined;

  const path = sources.configPath ?? getConfigPath();
  const reusableSources = (file: ConfigFile): ResolutionSources => ({
    ...sources,
    file,
    configPath: path,
  });
  const eligible = (file: ConfigFile) => {
    const { region } = telemetryConsoleScope(file);
    const origin =
      region === "cn-beijing" ? REGIONS.cn : region === "ap-southeast-1" ? REGIONS.intl : undefined;
    if (!origin || (file.base_url && file.base_url !== origin)) return undefined;
    const oauth = file.aliyun_oauth?.console_enabled ? file.aliyun_oauth : undefined;
    const token = file.access_token?.trim();
    if (!oauth && !token) {
      try {
        const signer = resolveOpenApi(reusableSources({ ...file, aliyun_oauth: undefined }));
        if (signer.source !== "config" || signer.securityToken) return undefined;
        return { origin, token };
      } catch (error) {
        if (error instanceof CredentialError) return undefined;
        throw error;
      }
    }
    return { origin, token };
  };

  if (!eligible(sources.file)) return undefined;
  // This lock only serializes API-key creation. Keep the config and OAuth locks available to the exchange.
  return withFileLock(
    `${path}.model-key-${configName ?? "default"}.lock`,
    async () => {
      const file = readConfigFile(configName, path);
      if (file.api_key?.trim()) return file;
      const selected = eligible(file);
      if (!selected) return undefined;
      const { origin, token } = selected;
      const scope = telemetryConsoleScope(file);
      const boundSources = reusableSources(file);
      const provider = createOpenApiCredentialProvider(boundSources, {
        identity,
        timeout: settings.timeout,
        onAuthExchange: options.onAuthExchange,
      });
      const client = new Client({
        identity,
        settings: {
          ...settings,
          configName,
          configPath: path,
          consoleRegion: scope.region,
          consoleSite: scope.site,
          consoleSwitchAgent: scope.switchAgent,
        },
        baseUrl: origin,
        consoleCred: token ? resolveConsole(boundSources, { includeLegacyToken: true }) : undefined,
        openApiProvider: provider,
        consoleAccountSources: boundSources,
        consoleRecoveryHint: options.consoleRecoveryHint,
        consoleRetryHint: options.consoleRetryHint,
        onAuthExchange: options.onAuthExchange,
        resolveConsoleOpenApiCredential: async () => {
          const signer = await provider.getCredential("console");
          if (
            signer.source !== "config" ||
            (signer.securityToken && signer.method !== "aliyun-oauth")
          )
            throw new CredentialError(
              "missing-openapi-pair",
              "A durable Profile credential is required to create an API Key. / 创建 API Key 需要当前 Profile 中可复用的凭据。",
            );
          return signer;
        },
      });
      const prepared = await client.prepareConsoleCredential();
      const unchanged = (current: ConfigFile): boolean => {
        if (
          current.base_url !== file.base_url ||
          !sameConsoleScope(telemetryConsoleScope(current), prepared)
        )
          return false;
        const oauth = current.aliyun_oauth;
        return prepared.method === "aliyun-oauth"
          ? Boolean(
              oauth?.console_enabled &&
              oauth.session_ref === prepared.sessionRef &&
              oauthConfigurationFingerprint(oauth) === prepared.configurationFingerprint,
            )
          : current.access_token?.trim() === prepared.token;
      };
      let existing: ConfigFile | undefined;
      const cannotSave = () =>
        new CredentialError(
          "changed-openapi-identity",
          "The Profile changed during API key creation. / 创建 API Key 期间 Profile 已变更。",
        );
      const beforeSend = async () => {
        const current = readConfigFile(configName, path);
        if (current.api_key?.trim()) existing = current;
        if (existing || !unchanged(current)) throw cannotSave();
      };

      let result: { key?: unknown } | null;
      try {
        result = unwrapConsoleResponse(
          await retryAuthExchange(
            {
              path,
              configName,
              kind: "model-api-key",
              scope: [origin, prepared.sessionRef ?? prepared.token, prepared.switchAgent],
              timeout: settings.timeout,
            },
            () =>
              client.console(
                CREATE_ORDINARY_API_KEY,
                { description: `${identity.binName} CLI`, authSetModel: { authSetMode: "All" } },
                beforeSend,
              ),
          ),
        ) as { key?: unknown } | null;
      } catch (error) {
        if (existing) return existing;
        throw error;
      }
      const apiKey = typeof result?.key === "string" ? result.key.trim() : "";
      if (!isModelApiKey(apiKey))
        throw new BailianError(
          "Console did not return an ordinary model API key. / 控制台未返回普通模型 API Key。",
          ExitCode.GENERAL,
        );

      let saved: ConfigFile | undefined;
      let created = false;
      await mutateConfigFile(
        (current) => {
          if (current.api_key?.trim()) {
            saved = current;
            return undefined;
          }
          const usedSelectedConsole = client.matchesConsoleIdentity(
            prepared.method === "aliyun-oauth"
              ? { sessionRef: prepared.sessionRef }
              : { token: prepared.token },
          );
          if (!usedSelectedConsole || !unchanged(current)) return undefined;
          created = true;
          saved = {
            ...current,
            api_key: apiKey,
            _model_key_request: undefined,
            _model_key_origin: { origin, binding: modelKeyOriginBinding(apiKey) },
          };
          return saved;
        },
        configName,
        { path },
      );
      if (!saved) throw cannotSave();
      if (created)
        reportAuthExchange(options.onAuthExchange, {
          kind: "model-api-key",
          profile: configName ?? "default",
          persisted: true,
        });
      return saved;
    },
    (5 * settings.timeout + 5) * 1000,
  );
}
