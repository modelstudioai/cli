import { savedConsoleScope } from "./console-token.ts";
import { modelKeyOriginBinding, workspaceEndpointOrigin } from "../config/model-base-url.ts";
import { Client } from "../client/client.ts";
import type { CommandContext } from "../types/command.ts";
import { resolveConsoleWorkspace } from "../console/workspace.ts";
import {
  mutateConfigFile,
  readConfigFile,
  resolveWorkspaceId,
  type ResolutionSources,
} from "../config/loader.ts";
import { getConfigPath } from "../config/paths.ts";
import { REGIONS, type ConfigFile, type Identity, type Settings } from "../config/schema.ts";
import { unwrapConsoleResponse } from "../console/response.ts";
import { BailianError } from "../errors/base.ts";
import { CredentialError } from "../errors/credential.ts";
import { ExitCode } from "../errors/codes.ts";
import { isModelApiKey } from "../utils/token.ts";
import { withFileLock } from "../utils/file-lock.ts";
import { createOpenApiCredentialProvider, sameConsoleProfile } from "./openapi-provider.ts";
import type { OpenApiCredentialProvider } from "./aliyun-types.ts";
import { resolveConsole, resolveOpenApi } from "./resolver.ts";
import { reportAuthExchange, retryAuthExchange, type AuthExchangeReporter } from "./exchange.ts";

const CREATE_ORDINARY_API_KEY = "zeldaEasy.bailian-dash-workspace.api-key.createApiKey4AgentV4";

function hasConnectionOverride(sources: ResolutionSources): boolean {
  const { flags, env } = sources;
  return Boolean(
    flags.apiKey ||
    flags.baseUrl ||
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

export interface ModelAccessOptions {
  identity: Identity;
  settings: Settings;
  createProvider?: (sources: ResolutionSources) => OpenApiCredentialProvider;
  localize: CommandContext["localize"];
  onAuthExchange?: AuthExchangeReporter;
  consoleRecoveryHint?: string;
  consoleRetryHint?: () => string;
}

function modelConsoleProfile(sources: ResolutionSources) {
  if (
    sources.preControlPlane ||
    sources.configName === "token-plan" ||
    hasConnectionOverride(sources)
  )
    return undefined;
  const { file } = sources;
  const { region } = savedConsoleScope(file);
  const origin =
    region === "cn-beijing" ? REGIONS.cn : region === "ap-southeast-1" ? REGIONS.intl : undefined;
  if (!origin || file.base_url || file.api_key) return undefined;
  const oauth = file.aliyun_oauth?.console_enabled ? file.aliyun_oauth : undefined;
  const token = file.access_token?.trim();
  if (!oauth && !token) {
    try {
      const signer = resolveOpenApi({ ...sources, file: { ...file, aliyun_oauth: undefined } });
      if (signer.source !== "config" || signer.securityToken) return undefined;
      return { origin, token };
    } catch (error) {
      if (error instanceof CredentialError) return undefined;
      throw error;
    }
  }
  return { origin, token };
}

/** Read-only eligibility for a future model command. Never exchange or create credentials. */
export function canProvisionModelApiKey(sources: ResolutionSources): boolean {
  return Boolean(modelConsoleProfile(sources));
}

/** One Console lookup supplies both the routing identity and the model origin. */
async function prepareModelConsole(
  sources: ResolutionSources,
  options: ModelAccessOptions,
  selected: NonNullable<ReturnType<typeof modelConsoleProfile>>,
) {
  const { file, configName } = sources;
  const { settings, identity } = options;
  const { origin, token } = selected;
  const path = sources.configPath ?? getConfigPath();
  const workspaceId = resolveWorkspaceId(sources);
  const scope = savedConsoleScope(file);
  const provider =
    options.createProvider?.(sources) ??
    createOpenApiCredentialProvider(sources, {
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
    consoleCred: token ? resolveConsole(sources, { includeLegacyToken: true }) : undefined,
    openApiProvider: provider,
    consoleAccountSources: sources,
    consoleRecoveryHint: options.consoleRecoveryHint,
    consoleRetryHint: options.consoleRetryHint,
    onAuthExchange: options.onAuthExchange,
    resolveConsoleOpenApiCredential: async () => {
      const signer = await provider.getCredential("console");
      if (signer.source !== "config" || (signer.securityToken && signer.method !== "aliyun-oauth"))
        throw new CredentialError(
          "missing-openapi-pair",
          "A saved credential is required. / 需要当前 Profile 中可复用的凭据。",
        );
      return signer;
    },
  });
  const prepared = await client.prepareConsoleCredential();
  const target = await resolveConsoleWorkspace({
    client,
    settings: { ...settings, workspaceId },
    localize: options.localize,
  });

  const workspaceOrigin = workspaceEndpointOrigin(target.endpoint, scope.region);
  if (
    !workspaceOrigin ||
    typeof target.workspaceId !== "string" ||
    !/^[a-zA-Z0-9_-]+$/.test(target.workspaceId) ||
    /^(trial|token-plan)$/i.test(target.workspaceId)
  )
    throw new BailianError(
      options.localize({
        "en-US": "Invalid workspace endpoint. Check the API Host in Console.",
        "zh-CN": "工作空间推理地址无效，请核对控制台中的 API Host。",
      }),
      ExitCode.GENERAL,
    );
  return { client, prepared, target, workspaceOrigin };
}

/** Missing ordinary model access is provisioned once, in the selected durable Console Profile. */
export async function ensureModelApiKey(
  sources: ResolutionSources,
  options: ModelAccessOptions,
): Promise<ConfigFile | undefined> {
  const { settings, identity } = options;
  const { configName } = sources;
  if (settings.dryRun || settings.preControlPlane) return undefined;
  const initial = modelConsoleProfile(sources);
  if (!initial) return undefined;

  const path = sources.configPath ?? getConfigPath();
  const reusableSources = (file: ConfigFile): ResolutionSources => ({
    ...sources,
    file,
    configPath: path,
  });
  const workspaceId = resolveWorkspaceId(sources);
  const cannotSave = () =>
    new CredentialError(
      "changed-openapi-identity",
      "The Profile changed during API key creation. / 创建 API Key 期间 Profile 已变更。",
    );
  // Guard edits to the selected Profile. Workspace discovery and scoped creation
  // can legitimately use different tokens after automatic renewal.
  const checkProfile = (current: ConfigFile) => {
    if (
      current.workspace_id !== sources.file.workspace_id ||
      !sameConsoleProfile(sources.file, current, true)
    )
      throw cannotSave();
    if (!current.api_key?.trim()) {
      if (current.base_url) throw cannotSave();
      return undefined;
    }
    // A concurrent caller may already have saved a key for the same target.
    if (
      current._model_key_origin?.origin !== initial.origin ||
      !current.base_url ||
      current.base_url !== current._model_key_origin.workspaceOrigin ||
      !current._model_key_origin.workspaceId ||
      (workspaceId && current._model_key_origin.workspaceId !== workspaceId)
    )
      throw cannotSave();
    return current;
  };
  // This lock only serializes API-key creation. Keep the config and OAuth locks available to the exchange.
  return withFileLock(
    `${path}.model-key-${configName ?? "default"}.lock`,
    async () => {
      const file = readConfigFile(configName, path);
      if (checkProfile(file)) return file;
      const selected = modelConsoleProfile(reusableSources(file));
      if (!selected) return undefined;
      const { origin } = selected;
      const { client, prepared, target, workspaceOrigin } = await prepareModelConsole(
        reusableSources(file),
        options,
        selected,
      );
      const creator = client.withConsoleSwitchAgent(target.switchAgent);
      let existing: ConfigFile | undefined;
      const beforeSend = async () => {
        existing = checkProfile(readConfigFile(configName, path));
        if (existing) throw cannotSave();
      };

      type CreatedKey = { key?: unknown; workspace_id?: unknown };
      let result: CreatedKey | null;
      try {
        result = unwrapConsoleResponse(
          await retryAuthExchange(
            {
              path,
              configName,
              kind: "model-api-key",
              scope: [origin, prepared.sessionRef ?? prepared.token, target.switchAgent],
              timeout: settings.timeout,
            },
            () =>
              creator.console(
                CREATE_ORDINARY_API_KEY,
                {
                  reqDTO: {
                    description: `${identity.binName} CLI`,
                    authSetModel: { authSetMode: "All" },
                  },
                },
                beforeSend,
              ),
          ),
        ) as CreatedKey | null;
      } catch (error) {
        if (existing) return existing;
        throw error;
      }
      if (result?.workspace_id !== target.workspaceId)
        throw new BailianError(
          options.localize({
            "en-US":
              "Could not verify the workspace of the newly created API key. Check the Console before retrying.",
            "zh-CN": "无法确认新建 API Key 属于指定工作空间，未保存。请先在控制台核对，再重试。",
          }),
          ExitCode.GENERAL,
        );
      const apiKey = typeof result?.key === "string" ? result.key.trim() : "";
      if (!isModelApiKey(apiKey))
        throw new BailianError(
          "Console did not return an ordinary model API key. / 控制台未返回普通模型 API Key。",
          ExitCode.GENERAL,
        );

      let saved: ConfigFile | undefined;
      const created = await mutateConfigFile(
        (current) => {
          saved = checkProfile(current);
          if (saved) return undefined;
          saved = {
            ...current,
            api_key: apiKey,
            base_url: workspaceOrigin,
            _model_key_origin: {
              origin,
              binding: modelKeyOriginBinding(apiKey),
              workspaceId: target.workspaceId,
              workspaceOrigin,
            },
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
          via: "Console Token",
          profile: configName ?? "default",
          persisted: true,
        });
      return saved;
    },
    (5 * settings.timeout + 5) * 1000,
  );
}
