import { loadAccount } from "./account/get.ts";
import { seatAccess, checkCaller } from "./access.ts";
import { pages, equities } from "./team-status.ts";
import { contract, check } from "./diagnostics.ts";
import { billingTarget } from "./bss-summary.ts";
import {
  defineCommand,
  type FlagsDef,
  type ParsedFlags,
  BailianError,
  ExitCode,
} from "bailian-cli-core";
import { padEnd } from "bailian-cli-runtime";
import type { GetSubscriptionSeatDetailsResponse, TokenPlanSeatDetail } from "./types.ts";
import {
  TOKEN_PLAN_COMMON_QUERY_FLAGS,
  appendCommonQueryParams,
  callTokenPlanApi,
  prepareTokenPlanRequest,
  TOKEN_PLAN_OPENAPI_AUTH_NOTES,
  type TokenPlanQueryParams,
} from "./utils.ts";

const API_ACTION = "GetSubscriptionSeatDetails";
const API_PATH = "/tokenplan/subscription/seat-detail";

const LIST_SEATS_FLAGS = {
  pageNo: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Return only one page (default: all)",
      "zh-CN": "仅返回指定页（默认全部）",
    },
  },
  pageSize: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Page size (default: 20 for all pages)",
      "zh-CN": "每页数量（全量查询默认 20）",
    },
  },
  ...TOKEN_PLAN_COMMON_QUERY_FLAGS,
  status: {
    type: "array",
    valueHint: "<status>",
    description: {
      "en-US": "Seat status filter (repeatable): CREATING, NORMAL, LIMIT, RELEASE, STOP, REFUNDED",
      "zh-CN": "席位状态筛选（可重复）：CREATING、NORMAL、LIMIT、RELEASE、STOP、REFUNDED",
    },
  },
  statusListStr: {
    type: "string",
    valueHint: "<json>",
    description: {
      "en-US": "StatusList as JSON string, e.g. '[\"NORMAL\"]'",
      "zh-CN": "JSON 字符串格式的 StatusList，例如 '[\"NORMAL\"]'",
    },
  },
  seatId: {
    type: "string",
    valueHint: "<id>",
    description: { "en-US": "Filter by seat ID", "zh-CN": "按席位 ID 筛选" },
  },
  seatType: {
    type: "string",
    valueHint: "<type>",
    description: {
      "en-US": "Seat tier: standard, pro, or max",
      "zh-CN": "席位档位：standard、pro 或 max",
    },
  },
  queryAssigned: {
    type: "string",
    valueHint: "<bool>",
    description: {
      "en-US": "Filter by assignment: true=assigned, false=unassigned",
      "zh-CN": "按分配状态筛选：true=已分配，false=未分配",
    },
  },
} satisfies FlagsDef;
type ListSeatsFlags = ParsedFlags<typeof LIST_SEATS_FLAGS>;

export default defineCommand({
  description: {
    "en-US": "List Token Plan subscription seat details",
    "zh-CN": "列出 Token Plan 订阅席位详情",
  },
  auth: "openapi",
  usageArgs: "[flags]",
  flags: LIST_SEATS_FLAGS,
  exampleArgs: ["", "--page-size 20 --status NORMAL", "--query-assigned true --seat-type standard"],
  notes: TOKEN_PLAN_OPENAPI_AUTH_NOTES,
  validate: (flags) =>
    [flags.pageSize, flags.pageNo].some(
      (value) => value !== undefined && (!Number.isSafeInteger(value) || value < 1),
    )
      ? "Invalid pagination / 分页参数无效"
      : undefined,
  async run(ctx) {
    const { settings, flags } = ctx;
    const format = settings.output;
    const queryParams = buildQueryParams(flags);

    if (settings.dryRun) {
      const { endpoint, queryParams: query } = prepareTokenPlanRequest(
        ctx.client,
        API_PATH,
        queryParams,
      );
      ctx.output.result({ endpoint, query });
      return;
    }

    const account = await loadAccount(ctx.client);
    checkCaller(account, queryParams.CallerUacAccountId);
    const access = await seatAccess(ctx.client, account);
    const all =
      flags.pageNo === undefined
        ? await pages<TokenPlanSeatDetail>(
            ctx.client,
            API_ACTION,
            API_PATH,
            (page) => ({
              ...queryParams,
              PageNo: String(page),
              PageSize: String(flags.pageSize ?? 20),
            }),
            (row) =>
              row.SeatId ||
              (row.InstanceCode
                ? JSON.stringify([
                    row.InstanceCode,
                    row.SpecType,
                    row.Status,
                    row.StartTime,
                    row.EndTime,
                  ])
                : undefined),
          )
        : null;
    const data: GetSubscriptionSeatDetailsResponse = all
      ? { Success: true, Data: { Items: all.items, Total: all.items.length } }
      : await callTokenPlanApi<GetSubscriptionSeatDetailsResponse>({
          client: ctx.client,
          action: API_ACTION,
          path: API_PATH,
          method: "GET",
          queryParams,
        });

    if (!Array.isArray(data.Data?.Items))
      throw new BailianError("Missing seat list / 未返回席位列表");
    const visible = access.organizationWide
      ? data.Data.Items
      : data.Data.Items.filter(
          (row) =>
            !!access.self && row.AccountId === access.self && row.AssignedStatus === "ASSIGNED",
        );
    // Only project the seat contract. Never forward new credential fields from an upstream response.
    const items = visible.map(
      ({
        InstanceCode,
        EndTime,
        SeatId,
        WorkspaceId,
        SpecType,
        StartTime,
        AssignedStatus,
        AccountId,
        AccountName,
        AccountEmail,
        Status,
        EquityList,
      }) => ({
        InstanceCode,
        EndTime,
        SeatId,
        WorkspaceId,
        SpecType,
        StartTime,
        AssignedStatus,
        AccountId,
        AccountName,
        AccountEmail,
        Status,
        EquityList: EquityList?.map(
          ({
            EquityType,
            EquityUnit,
            CycleInstanceId,
            CycleStartTime,
            CycleEndTime,
            CycleTotalValue,
            CycleSurplusValue,
            CycleVersion,
          }) => ({
            EquityType,
            EquityUnit,
            CycleInstanceId,
            CycleStartTime,
            CycleEndTime,
            CycleTotalValue,
            CycleSurplusValue,
            CycleVersion,
          }),
        ),
      }),
    );
    data.Data = {
      Items: items,
      Total: access.organizationWide ? data.Data.Total : all ? items.length : undefined,
      PageNo: data.Data.PageNo,
      PageSize: data.Data.PageSize,
    };
    ctx.output.result(
      {
        Success: true,
        Data: data.Data,
        ...contract(
          "team",
          access.organizationWide ? "visible" : "self",
          billingTarget(ctx.client).international ? "ap-southeast-1" : "cn-beijing",
          [
            ...(!access.organizationWide && access.role !== "ORG_MEMBER"
              ? [
                  check(
                    "account",
                    "unknown",
                    "ROLE_UNVERIFIED",
                    {},
                    "Check organization / 核对组织身份",
                  ),
                ]
              : []),
            check(
              API_ACTION,
              all || items.length === data.Data?.Total ? "ok" : "unknown",
              all || items.length === data.Data?.Total ? "COMPLETE" : "PAGE_ONLY",
              {
                pages: access.organizationWide ? (all?.pages ?? 1) : null,
                returned: items.length,
                total: data.Data?.Total ?? null,
              },
              all ? "" : "Omit --page-no / 去掉 --page-no 查询全部",
            ),
          ],
        ),
        pages: access.organizationWide ? (all?.pages ?? 1) : null,
      },
      format === "text"
        ? {
            text:
              (access.organizationWide ? "" : "Own seats only / 仅本人席位\n") +
              renderSeats(items, data.Data?.Total, data.Data?.PageNo, data.Data?.PageSize) +
              (all || items.length === data.Data?.Total ? "" : "\nPartial page / 仅当前页"),
          }
        : undefined,
    );
  },
});

function buildQueryParams(flags: ListSeatsFlags): TokenPlanQueryParams {
  const params: TokenPlanQueryParams = {};

  if (flags.pageNo !== undefined) params.PageNo = String(flags.pageNo);
  if (flags.pageSize !== undefined) params.PageSize = String(flags.pageSize);
  appendCommonQueryParams(params, flags);
  if (flags.statusListStr) params.StatusListStr = flags.statusListStr;

  if (flags.status && flags.status.length > 0) {
    params.StatusList = flags.status;
  }

  if (flags.seatId) params.SeatId = flags.seatId;
  if (flags.seatType) params.SeatType = flags.seatType;

  if (typeof flags.queryAssigned === "string" && flags.queryAssigned.length > 0) {
    const val = flags.queryAssigned.toLowerCase();
    if (val !== "true" && val !== "false") {
      throw new BailianError("--query-assigned must be 'true' or 'false'.", ExitCode.USAGE);
    }
    params.QueryAssigned = val;
  }

  return params;
}

function date(time?: number | null) {
  return time && Number.isFinite(new Date(time).getTime()) ? new Date(time).toISOString() : "—";
}
function renderSeats(
  items: TokenPlanSeatDetail[],
  total?: number,
  pageNo?: number,
  pageSize?: number,
): string {
  const lines: string[] = [];

  if (items.length === 0) {
    return "No seats found.";
  }

  const header = [
    padEnd("SeatId", 18),
    padEnd("Type", 10),
    padEnd("Status", 10),
    padEnd("Assigned", 12),
    padEnd("Account", 20),
    "Expires · Cycle · Total / Remaining (UTC)",
  ].join(" ");
  lines.push(header);
  lines.push("-".repeat(header.length));

  for (const item of items) {
    const row = [
      padEnd(item.SeatId || item.InstanceCode || "-", 18),
      padEnd(item.SpecType ?? "-", 10),
      padEnd(item.Status ?? "-", 10),
      padEnd(item.AssignedStatus ?? "-", 12),
      padEnd(item.AccountName ?? item.AccountId ?? "-", 20),
      date(item.EndTime),
      equities(item)
        ?.map((row) =>
          [
            date(row.start),
            date(row.end),
            row.total ?? "—",
            "/",
            row.remaining ?? "—",
            row.unit ?? "—",
          ].join(" "),
        )
        .join(" | ") ?? "—",
    ].join(" ");
    lines.push(row);
  }

  if (total !== undefined) {
    lines.push("");
    lines.push(
      `Total: ${total}${pageNo !== undefined ? ` | Page: ${pageNo}` : ""}${pageSize !== undefined ? ` | PageSize: ${pageSize}` : ""}`,
    );
  }

  return lines.join("\n");
}
