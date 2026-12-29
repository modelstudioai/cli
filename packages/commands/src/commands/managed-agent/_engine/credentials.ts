import { AGENTS_PROVIDER_FIELDS, bootstrapRuntimeCredentialsSync } from "@openagentpack/sdk";
import {
  commandRef,
  type CommandFormatter,
  BailianError,
  type Client,
  ExitCode,
  type Settings,
} from "bailian-cli-core";

import { resolveManagedApiBaseUrl } from "./managed-api-context.ts";

/**
 * Every env var the SDK recognizes as provider credential material (primary keys
 * from the SDK's own field map) plus bl-side interpolation aliases and bailian's
 * endpoint var (not part of AGENTS_PROVIDER_FIELDS). These are the only vars the
 * pipeline placeholders (to keep interpolation from throwing) and scrubs (so no
 * real credential persists in the environment).
 */
const CREDENTIAL_ENV_KEYS = [
  ...new Set([
    ...Object.values(AGENTS_PROVIDER_FIELDS).flatMap((fields) => fields.map((field) => field.key)),
    "BAILIAN_API_KEY",
    "BAILIAN_BASE_URL",
    "DASHSCOPE_BASE_URL",
    "CLAUDE_API_KEY",
    "QODER_API_KEY",
  ]),
];

/** How to obtain each provider's key, surfaced in the CLI's own AUTH error when it is missing. */
const CREDENTIAL_HINTS: Record<string, string> = {
  claude: "Set ANTHROPIC_API_KEY (or CLAUDE_API_KEY) in your shell or .env.",
  ark: "Set ARK_API_KEY in your shell or .env.",
  qoder: "Set QODER_PAT (or QODER_API_KEY) in your shell or .env.",
};

const BAILIAN_ONLY_NOTE = {
  "en-US": `${commandRef("managed-agent")} supports the Bailian provider only; configurations containing other providers are rejected.`,
  "zh-CN": `${commandRef("managed-agent")} 仅支持百炼 Provider；包含其他 Provider 的配置会被拒绝。`,
} as const;

/** The slice of CommandContext the credential pipeline needs: authStage-resolved client + settings. */
export interface CredentialHost {
  client: Client;
  settings: Settings;
}

/**
 * Shared `--help` note documenting where agent commands get provider
 * credentials. Bailian goes through bl's own auth chain (commands declare
 * `auth: "apiKey"`). The resolved credential is injected into the SDK in-memory
 * and scrubbed from the environment. Attach to every command that loads
 * agents.yaml. Command references are rendered by the current CLI host.
 */
export const CREDENTIALS_NOTE = [
  BAILIAN_ONLY_NOTE,
  {
    "en-US": `Bailian credentials come from bl's auth chain: --api-key > DASHSCOPE_API_KEY > \`${commandRef("auth login")}\` (active config profile).`,
    "zh-CN": `百炼凭证来自 bl 鉴权链：--api-key > DASHSCOPE_API_KEY > \`${commandRef("auth login")}\`（当前激活的配置 Profile）。`,
  },
  {
    "en-US":
      "The CLI injects the key and endpoint into the SDK in memory. Set a custom endpoint with --base-url or DASHSCOPE_BASE_URL. Project YAML cannot override it.",
    "zh-CN":
      "CLI 将解析出的 Key 和地址一起注入 SDK 内存。自定义地址请使用 --base-url 或 DASHSCOPE_BASE_URL，项目 YAML 不会覆盖 CLI 选址。",
  },
];

/**
 * Shared `--help` note for commands that never talk to a provider: they load
 * agents.yaml / local state only, so no login or provider key is required.
 */
export const OFFLINE_NOTE = [
  BAILIAN_ONLY_NOTE,
  {
    "en-US": "Runs fully offline against local files: no login or provider credentials required.",
    "zh-CN": "完全离线处理本地文件：无需登录或提供 Provider 凭证。",
  },
];

/**
 * Load the SDK's env-based credential sources (`.env`, `~/.agents/config.json`)
 * for non-bailian providers, then placeholder every credential var that is still
 * unset with "" so agents.yaml `${VAR}` interpolation never throws on a value the
 * pipeline is about to supply (bailian) or authoritatively reject ({@link
 * assertProviderCredentials}). Runs every call (no I/O cache) so a scrubbed
 * environment is repopulated if the same process resolves more than one config.
 */
export function prepareProviderEnv(): void {
  bootstrapRuntimeCredentialsSync();
  for (const key of CREDENTIAL_ENV_KEYS) {
    if (process.env[key] === undefined) process.env[key] = "";
  }
}

/** Never pair the CLI key with a project-provided endpoint. Offline loads
 * have no key and only need to satisfy the provider schema. */
export function injectProviderCredentials(
  providers: Record<string, unknown>,
  host: CredentialHost,
): void {
  const bailian = providers.bailian;
  if (!bailian || typeof bailian !== "object") return;
  const block = bailian as Record<string, unknown>;
  const credential = host.client.exportApiCredential();
  if (!credential) {
    if (!block.base_url && !block.workspace_id) {
      // Offline SDK validation needs a non-empty string even when model
      // configuration is invalid. Never synthesize a routable fallback.
      block.base_url = host.client.baseUrl ? resolveManagedApiBaseUrl(host) : "offline";
    }
    return;
  }
  block.api_key = credential.token;
  block.base_url = resolveManagedApiBaseUrl(host);
  if ("workspace_id" in block) {
    if (host.client.modelWorkspaceId) block.workspace_id = host.client.modelWorkspaceId;
    else delete block.workspace_id;
  }
}

/**
 * Remove every credential var from `process.env` after interpolation has run and
 * bailian has been overridden in-memory. From here on the real credentials live
 * only in the config object (and, after `createProjectRuntime`, in each provider
 * adapter instance) — nothing persists in the environment for the process
 * lifetime or any child process.
 */
export function scrubCredentialEnv(): void {
  for (const key of CREDENTIAL_ENV_KEYS) {
    delete process.env[key];
  }
}

/**
 * The SDK interpolates `${VAR}` into the raw YAML text, so an empty env var
 * leaves `api_key:` with nothing after it — YAML parses that as null. Normalize
 * every null provider field back to "" so the pipeline stays uniform: for
 * online commands an empty api_key is caught by {@link
 * assertProviderCredentials}; for offline commands (which skip the assert) the
 * blocks still satisfy the SDK's string schemas instead of failing zod with
 * "received null" before the run even starts.
 */
export function normalizeInterpolatedProviderBlocks(providers: Record<string, unknown>): void {
  for (const raw of Object.values(providers)) {
    if (!raw || typeof raw !== "object") continue;
    const block = raw as Record<string, unknown>;
    for (const [fieldName, value] of Object.entries(block)) {
      if (value === null) block[fieldName] = "";
    }
  }
}

/**
 * After injection, fail with a CLI-authoritative AUTH error if Bailian's
 * `api_key` resolved empty. Replaces the SDK's raw config error with a clean
 * message and hint. Offline commands skip the check entirely.
 */
export function assertProviderCredentials(
  providers: Record<string, unknown>,
  command: CommandFormatter,
  targetProviders?: readonly string[],
): void {
  for (const [name, raw] of Object.entries(providers)) {
    if (targetProviders && !targetProviders.includes(name)) continue;
    if (!raw || typeof raw !== "object") continue;
    const block = raw as Record<string, unknown>;
    if (!("api_key" in block)) continue;
    const apiKey = block.api_key;
    if (typeof apiKey === "string" && apiKey.trim()) continue;
    throw new BailianError(
      `Provider '${name}' is configured but its API key is empty.`,
      ExitCode.AUTH,
      name === "bailian"
        ? `Run \`${command("auth login --api-key <key> --base-url <url>")}\`, or set DASHSCOPE_API_KEY and DASHSCOPE_BASE_URL. / 请同时配置 API Key 和 Base URL。`
        : (CREDENTIAL_HINTS[name] ?? `Provide credentials for provider '${name}'.`),
    );
  }
}
