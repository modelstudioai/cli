import { formatCommand } from "bailian-cli-core";
import { defineCommand, type FlagsDef, type ParsedFlags } from "bailian-cli-core";
import { padEnd } from "bailian-cli-runtime";
import type { CreateTokenPlanKeyResponse } from "./types.ts";
import {
  TOKEN_PLAN_COMMON_QUERY_FLAGS,
  TOKEN_PLAN_WORKSPACE_FLAG,
  appendCommonQueryParams,
  callTokenPlanApi,
  prepareTokenPlanRequest,
  requireWorkspaceId,
  TOKEN_PLAN_OPENAPI_AUTH_NOTES,
  type TokenPlanQueryParams,
} from "./utils.ts";

const API_ACTION = "CreateTokenPlanKey";
const API_PATH = "/tokenplan/api-keys";

const CREATE_KEY_FLAGS = {
  accountId: {
    type: "string",
    valueHint: "<id>",
    description: { "en-US": "Target member account ID", "zh-CN": "目标成员账号 ID" },
    required: true,
  },
  ...TOKEN_PLAN_WORKSPACE_FLAG,
  description: {
    type: "string",
    valueHint: "<text>",
    description: { "en-US": "API key description", "zh-CN": "API Key 描述" },
  },
  ...TOKEN_PLAN_COMMON_QUERY_FLAGS,
} satisfies FlagsDef;
type CreateKeyFlags = ParsedFlags<typeof CREATE_KEY_FLAGS>;

export default defineCommand({
  description: {
    "en-US": "Create a Token Plan API key for a seat",
    "zh-CN": "为席位创建 Token Plan API Key",
  },
  auth: "openapi",
  usageArgs: "--account-id <id> --workspace-id <id> [flags]",
  flags: CREATE_KEY_FLAGS,
  exampleArgs: [
    "--account-id acc_123 --workspace-id ws_456",
    {
      "en-US": "--account-id acc_123 --workspace-id ws_456 --description 'Dev key'",
      "zh-CN": "--account-id acc_123 --workspace-id ws_456 --description '开发密钥'",
    },
  ],
  notes: TOKEN_PLAN_OPENAPI_AUTH_NOTES,
  async run(ctx) {
    const { identity, settings, flags } = ctx;
    const format = settings.output;

    const workspaceId = requireWorkspaceId(settings, flags, formatCommand(identity));
    const queryParams = buildQueryParams(flags, { accountId: flags.accountId, workspaceId });

    if (settings.dryRun) {
      const { endpoint, queryParams: query } = prepareTokenPlanRequest(
        ctx.client,
        API_PATH,
        queryParams,
      );
      ctx.output.result({ endpoint, query });
      return;
    }

    const data = await callTokenPlanApi<CreateTokenPlanKeyResponse>({
      client: ctx.client,
      action: API_ACTION,
      path: API_PATH,
      method: "POST",
      queryParams,
    });

    ctx.output.result(data, format === "text" ? { text: renderKey(data) } : undefined);
  },
});

function buildQueryParams(
  flags: CreateKeyFlags,
  resolved: { accountId: string; workspaceId: string },
): TokenPlanQueryParams {
  const params: TokenPlanQueryParams = {};

  params.AccountId = resolved.accountId;
  params.WorkspaceId = resolved.workspaceId;
  if (flags.description) params.Description = flags.description;
  appendCommonQueryParams(params, flags);

  return params;
}

function renderKey(data: CreateTokenPlanKeyResponse): string {
  const lines: string[] = [];

  const item = data.Data;
  if (!item) {
    return "API key created.";
  }

  lines.push(`${padEnd("ApiKeyId", 14)} ${item.ApiKeyId ?? "-"}`);
  lines.push(`${padEnd("MaskedApiKey", 14)} ${item.MaskedApiKey ?? "-"}`);
  if (item.Description) {
    lines.push(`${padEnd("Description", 14)} ${item.Description}`);
  }
  if (item.PlainApiKey) {
    lines.push("");
    lines.push(`PlainApiKey (shown once): ${item.PlainApiKey}`);
  }

  return lines.join("\n");
}
