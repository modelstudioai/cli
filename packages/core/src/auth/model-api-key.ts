import { modelKeyOriginBinding } from "../config/model-base-url.ts";
import { randomUUID } from "node:crypto";
import { Client } from "../client/client.ts";
import type { ResolutionSources } from "../config/loader.ts";
import { mutateConfigFile, readConfigFile } from "../config/loader.ts";
import { getConfigPath } from "../config/paths.ts";
import { REGIONS, type ConfigFile, type Identity, type Settings } from "../config/schema.ts";
import {
  bindVerifiedConsoleAccount,
  openApiAccountBinding,
  sameConsoleScope,
  telemetryConsoleScope,
} from "../config/telemetry-account.ts";
import { unwrapConsoleResponse } from "../console/response.ts";
import { BailianError } from "../errors/base.ts";
import { CredentialError } from "../errors/credential.ts";
import { ExitCode } from "../errors/codes.ts";
import { withFileLock } from "../utils/file-lock.ts";
import {
  createOpenApiCredentialProvider,
  oauthConfigurationFingerprint,
} from "./openapi-provider.ts";
import { resolveConsole, resolveOpenApi } from "./resolver.ts";

const CREATE_ORDINARY_API_KEY = "zeldaEasy.bailian-dash-workspace.api-key.createApiKey4AgentV4";
const DEFINITE_REJECTION_STATUSES = new Set([400, 401, 403, 404, 405, 422, 429]);

function definitivelyRejected(error: unknown): boolean {
  if (error instanceof CredentialError) return error.reason === "expired-console-session";
  if (!(error instanceof BailianError) || !error.api) return false;
  const status = error.api.httpStatus;
  return (
    (status !== undefined && DEFINITE_REJECTION_STATUSES.has(status)) ||
    Boolean(error.api.apiCode && (status === undefined || status < 300))
  );
}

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
  options: { identity: Identity; settings: Settings },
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
        return { origin, signer };
      } catch (error) {
        if (error instanceof CredentialError) return undefined;
        throw error;
      }
    }
    return { origin, oauth, token };
  };

  if (!eligible(sources.file)) return undefined;
  // This lock only serializes API-key creation. Keep the config and OAuth locks available to the exchange.
  return withFileLock(`${path}.model-key-${configName ?? "default"}.lock`, async () => {
    const file = readConfigFile(configName, path);
    if (file.api_key?.trim()) return file;
    const selected = eligible(file);
    if (!selected) return undefined;
    if (file._model_key_request)
      throw new BailianError(
        "The previous API key creation has an unknown result. / 上次创建 API Key 的结果未确认。",
        ExitCode.GENERAL,
        "Check the Console API key list and import an existing key before retrying. / 请检查控制台 API Key 列表，并导入已有 Key。",
      );
    const { origin, oauth, token, signer } = selected;
    const scope = telemetryConsoleScope(file);
    const boundSources = reusableSources(file);
    const provider = oauth
      ? createOpenApiCredentialProvider(boundSources, { identity, timeout: settings.timeout })
      : undefined;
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
      consoleCred: !oauth && token ? resolveConsole(boundSources) : undefined,
      consoleAccountSources: boundSources,
      openApiProvider: provider,
      // Imported Console login cannot silently switch to a coexisting AK/SK if it expires.
      resolveConsoleOpenApiCredential: provider
        ? () => provider.getCredential("console")
        : signer
          ? () => signer
          : undefined,
    });
    const unchanged = (current: ConfigFile): boolean =>
      Boolean(
        sameConsoleScope(scope, telemetryConsoleScope(current)) &&
        current.base_url === file.base_url &&
        (oauth
          ? current.aliyun_oauth?.console_enabled &&
            current.aliyun_oauth.session_ref === oauth.session_ref &&
            oauthConfigurationFingerprint(current.aliyun_oauth) ===
              oauthConfigurationFingerprint(oauth)
          : !current.aliyun_oauth?.console_enabled &&
            (token
              ? current.access_token === file.access_token
              : signer &&
                openApiAccountBinding(file, signer) === openApiAccountBinding(current, signer))),
      );
    const request = randomUUID();
    let reserved = false;
    let existing: ConfigFile | undefined;
    const cannotSave = () =>
      new CredentialError(
        "changed-openapi-identity",
        "The Profile changed during API key creation. / 创建 API Key 期间 Profile 已变更。",
      );
    const beforeSend = async () => {
      if (reserved) {
        const current = readConfigFile(configName, path);
        if (current.api_key?.trim()) existing = current;
        if (existing || current._model_key_request !== request || !unchanged(current))
          throw cannotSave();
        return;
      }
      reserved = await mutateConfigFile(
        (current) => {
          if (current.api_key?.trim()) existing = current;
          if (existing || current._model_key_request || !unchanged(current)) return undefined;
          return { ...current, _model_key_request: request };
        },
        configName,
        { path },
      );
      if (!reserved) throw cannotSave();
    };

    let result: { key?: unknown } | null;
    try {
      result = unwrapConsoleResponse(
        await client.console(
          CREATE_ORDINARY_API_KEY,
          { description: `${identity.binName} CLI`, authSetModel: { authSetMode: "All" } },
          beforeSend,
        ),
      ) as { key?: unknown } | null;
    } catch (error) {
      if (existing) return existing;
      if (reserved && definitivelyRejected(error)) {
        // The gateway explicitly rejected the request, so no key was issued.
        await mutateConfigFile(
          (current) =>
            current._model_key_request === request
              ? { ...current, _model_key_request: undefined }
              : undefined,
          configName,
          { path },
        );
      }
      // On uncertainty, do not blindly repeat a secret-creating POST on the next run.
      throw error;
    }
    const apiKey = typeof result?.key === "string" ? result.key.trim() : "";
    if (!/^sk-(?!sp-)[A-Za-z0-9_-]+$/u.test(apiKey))
      throw new BailianError(
        "Console did not return an ordinary model API key. / 控制台未返回普通模型 API Key。",
        ExitCode.GENERAL,
      );

    let saved: ConfigFile | undefined;
    await mutateConfigFile(
      (current) => {
        if (current.api_key?.trim()) {
          saved = current;
          return undefined;
        }
        const usedSelectedConsole = client.matchesConsoleIdentity(
          oauth ? { sessionRef: oauth.session_ref } : { token: current.access_token?.trim() },
        );
        if (!usedSelectedConsole || !unchanged(current) || current._model_key_request !== request)
          return undefined;
        saved = bindVerifiedConsoleAccount(
          {
            ...current,
            api_key: apiKey,
            _model_key_request: undefined,
            _model_key_origin: { origin, binding: modelKeyOriginBinding(apiKey) },
          },
          current._telemetry_account?.uid ?? client.accountUid("console"),
          scope,
          true,
        );
        return saved;
      },
      configName,
      { path },
    );
    if (!saved) throw cannotSave();
    return saved;
  });
}
