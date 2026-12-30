import { loadAccount } from "./account/get.ts";
import { keyInput } from "./key-input.ts";
import { plainTokenPlanKey } from "./privacy.ts";
import { checkCaller, seatAccess } from "./access.ts";
import { seatInventory } from "./seat-actions.ts";
import {
  submitOnce,
  secretPreview,
  usage,
  validId,
  sensitiveRead,
  deliver,
  report,
  risk,
  label,
  secretFlag,
} from "./execution.ts";
import { formatCommand } from "bailian-cli-core";
import { defineCommand, type FlagsDef, type ParsedFlags } from "bailian-cli-core";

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
  secretFile: { ...secretFlag.secretFile, required: true },
  accountId: {
    type: "string",
    valueHint: "<id>",
    description: { "en-US": "Target member account ID", "zh-CN": "目标成员账号 ID" },
    required: true,
  },
  ...TOKEN_PLAN_WORKSPACE_FLAG,
  name: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "API key name (1–128 characters, default: CLI)",
      "zh-CN": "API Key 名称（1–128 个字符，默认 CLI）",
    },
  },
  description: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "API key description (up to 200 characters)",
      "zh-CN": "API Key 描述（最多 200 个字符）",
    },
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
  risk: risk(label("Create a team seat key and save once", "创建团队席位密钥并仅保存一次")),
  usageArgs: "--account-id <id> --workspace-id <id> --secret-file <path> [flags]",
  flags: CREATE_KEY_FLAGS,
  exampleArgs: [
    "--account-id acc_123 --workspace-id ws_456 --secret-file ./seat.key",
    {
      "en-US":
        "--account-id acc_123 --workspace-id ws_456 --secret-file ./seat.key --name dev --description 'Dev key'",
      "zh-CN":
        "--account-id acc_123 --workspace-id ws_456 --secret-file ./seat.key --name dev --description '开发密钥'",
    },
  ],
  notes: TOKEN_PLAN_OPENAPI_AUTH_NOTES,
  validate(flags) {
    keyInput(flags);
    return undefined;
  },
  async run(ctx) {
    const { identity, settings, flags } = ctx;

    const workspaceId = requireWorkspaceId(settings, flags, formatCommand(identity));
    const queryParams = buildQueryParams(flags, { accountId: flags.accountId, workspaceId });

    if (settings.dryRun) {
      const { endpoint, queryParams: query } = prepareTokenPlanRequest(
        ctx.client,
        API_PATH,
        queryParams,
      );
      ctx.output.result({ endpoint, query, preflight: secretPreview(flags.secretFile) });
      return;
    }

    secretPreview(flags.secretFile);
    if (!validId(flags.accountId) || !validId(workspaceId))
      usage("Verify account and workspace / 请核对账号和工作空间");
    const account = await loadAccount(ctx.client);
    checkCaller(account, flags.callerUacAccountId);
    const access = await seatAccess(ctx.client, account);
    if (
      (!access.organizationWide && access.self !== flags.accountId) ||
      !access.membership?.workspaces?.some((row) => row.workspaceId === workspaceId)
    )
      usage("Verify membership and workspace / 请核对成员权限和工作空间");
    const common: TokenPlanQueryParams = {};
    appendCommonQueryParams(common, flags);
    const seats = await seatInventory(ctx.client, common);
    const owned = seats.filter((row) => row.AccountId === flags.accountId);
    const target = owned[0];
    if (
      owned.length !== 1 ||
      !target ||
      target.Status !== "NORMAL" ||
      target.AssignedStatus !== "ASSIGNED" ||
      (target.WorkspaceId && target.WorkspaceId !== workspaceId) ||
      (target.EndTime != null && target.EndTime <= Date.now()) ||
      (target.StartTime != null && target.StartTime > Date.now())
    )
      usage("Verify the active seat / 请核对有效席位");
    const id = await submitOnce(
      ctx,
      "team",
      API_ACTION,
      "list-seats",
      () =>
        deliver(flags.secretFile, async () => {
          const data = await sensitiveRead(() =>
            callTokenPlanApi<CreateTokenPlanKeyResponse>({
              client: ctx.client,
              action: API_ACTION,
              path: API_PATH,
              method: "POST",
              queryParams,
            }),
          );

          return {
            secret: plainTokenPlanKey(data.Data?.PlainApiKey),
            result:
              validId(data.Data?.ApiKeyId) &&
              !/^sk-/i.test(data.Data.ApiKeyId) &&
              data.Data.ApiKeyId !== data.Data.PlainApiKey
                ? data.Data.ApiKeyId
                : undefined,
          };
        }),
      { accountId: flags.accountId, workspaceId },
    );
    const sameSeat = await seatInventory(ctx.client, common).then(
      (rows) =>
        rows.some(
          (row) =>
            row.SeatId === target.SeatId &&
            row.AccountId === flags.accountId &&
            row.AssignedStatus === "ASSIGNED" &&
            row.Status === "NORMAL" &&
            (!row.WorkspaceId || row.WorkspaceId === workspaceId),
        ),
      () => false,
    );
    const verified = id && sameSeat;
    report(
      ctx,
      "team",
      API_ACTION,
      {
        keyId: id ?? null,
        delivered: true,
        seatConfirmed: sameSeat,
        keyReadback: "not_available",
        invocation: "not_run",
        accountId: flags.accountId,
        workspaceId,
      },
      verified ? "ok" : "pending",
      verified
        ? ""
        : "Keep private file. Verify seat and key ID before retry / 保留私有文件，先核对席位及密钥 ID，勿重复创建",
      true,
    );
  },
});

function buildQueryParams(
  flags: CreateKeyFlags,
  resolved: { accountId: string; workspaceId: string },
): TokenPlanQueryParams {
  const params: TokenPlanQueryParams = {};

  params.AccountId = resolved.accountId;
  params.WorkspaceId = resolved.workspaceId;
  const { name, description } = keyInput(flags);
  params.Name = name;
  params.Description = description ?? "";
  appendCommonQueryParams(params, flags);

  return params;
}
