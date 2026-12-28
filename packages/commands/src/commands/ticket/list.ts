import {
  defineCommand,
  BailianError,
  ExitCode,
  type AcsQueryParams,
  type FlagsDef,
} from "bailian-cli-core";
import { padEnd } from "bailian-cli-runtime";
import { parseCommaList } from "../shared/params.ts";
import {
  TICKET_OPENAPI_AUTH_NOTES,
  TICKET_UID_FLAG,
  appendUid,
  callTicketApi,
  emitDryRun,
  isKnownTicketStatus,
  resolveTicketStatus,
} from "./utils.ts";
import type { WorkorderTicketListResponse, WorkorderTicketSummary } from "bailian-cli-core";

const LIST_FLAGS = {
  status: {
    type: "string",
    valueHint: "<status,status,...>",
    description: {
      "en-US":
        "Filter by status (comma-separated): assigned, dealing, wait_feedback, feedback, wait_confirm, confirmed; labels and ordinals are accepted",
      "zh-CN":
        "按状态筛选（逗号分隔）：assigned、dealing、wait_feedback、feedback、wait_confirm、confirmed；也可用中文名或序号",
    },
  },
  keyword: {
    type: "string",
    valueHint: "<keyword>",
    description: {
      "en-US": "Fuzzy match against the ticket description",
      "zh-CN": "按工单描述模糊搜索",
    },
  },
  createdFrom: {
    type: "string",
    valueHint: "<date|ms>",
    description: {
      "en-US":
        "Tickets created on or after this time; only applied together with --created-to (2026-01-01, 2026-01-01 10:00, ISO 8601, or epoch milliseconds)",
      "zh-CN":
        "创建时间不早于该时刻，需与 --created-to 成对使用（2026-01-01、2026-01-01 10:00、ISO 8601 或毫秒时间戳）",
    },
  },
  createdTo: {
    type: "string",
    valueHint: "<date|ms>",
    description: {
      "en-US":
        "Tickets created before this time; only applied together with --created-from (same formats)",
      "zh-CN": "创建时间早于该时刻，需与 --created-from 成对使用（格式同上）",
    },
  },
  ticketId: {
    type: "string",
    valueHint: "<ticket-id,ticket-id,...>",
    description: {
      "en-US": "Only these tickets (comma-separated ticket IDs)",
      "zh-CN": "只查这些工单（工单 ID，逗号分隔）",
    },
  },
  pageNumber: {
    type: "number",
    valueHint: "<n>",
    description: { "en-US": "Page number (default: 1)", "zh-CN": "页码（默认：1）" },
  },
  pageSize: {
    type: "number",
    valueHint: "<10-100>",
    description: {
      "en-US": "Page size (default: 10, range 10-100)",
      "zh-CN": "每页数量（默认：10，范围 10-100）",
    },
  },
  ...TICKET_UID_FLAG,
} satisfies FlagsDef;

export default defineCommand({
  description: {
    "en-US": "List Alibaba Cloud tickets",
    "zh-CN": "列出阿里云工单",
  },
  auth: "openapi",
  usageArgs: "[flags]",
  flags: LIST_FLAGS,
  exampleArgs: [
    "",
    "--status wait_feedback",
    "--status 待反馈,处理中 --page-size 20",
    "--created-from 2026-01-01 --created-to 2026-12-31 --keyword ecs",
    "--ticket-id 0005PYGCW,0006S6ZL6E",
    "--output json",
  ],
  notes: TICKET_OPENAPI_AUTH_NOTES,
  async run(ctx) {
    const { settings, flags } = ctx;
    const body: AcsQueryParams = {};
    if (flags.keyword) body.Keyword = flags.keyword;
    const createdFrom = parseTimestamp(flags.createdFrom, "--created-from");
    const createdTo = parseTimestamp(flags.createdTo, "--created-to");
    if (createdFrom !== undefined) body.StartDate = createdFrom;
    if (createdTo !== undefined) body.EndDate = createdTo;
    // The gateway wants TicketIdList as one comma-joined field, unlike the indexed StatusList.
    const ticketIds = flags.ticketId ? parseCommaList(flags.ticketId) : [];
    if (ticketIds.length > 0) body.TicketIdList = ticketIds.join(",");
    const statuses = flags.status ? resolveStatuses(parseCommaList(flags.status)) : [];
    if (statuses.length > 0) body.StatusList = statuses;
    appendUid(body, flags);

    // The service rejects PageSize without PageNumber, so both are always sent.
    const pageNumber = flags.pageNumber ?? 1;
    const pageSize = flags.pageSize ?? 10;
    if (!Number.isInteger(pageNumber) || pageNumber < 1) {
      throw new BailianError(
        "--page-number must be a positive integer. / --page-number 必须是正整数。",
        ExitCode.USAGE,
      );
    }
    if (!Number.isInteger(pageSize) || pageSize < 10 || pageSize > 100) {
      throw new BailianError(
        "--page-size must be an integer between 10 and 100. / --page-size 必须是 10 到 100 之间的整数。",
        ExitCode.USAGE,
      );
    }
    const queryParams = { PageNumber: String(pageNumber), PageSize: String(pageSize) };

    const call = { action: "ListTickets", queryParams, body };
    if (settings.dryRun) return emitDryRun(ctx, call);

    const data = await callTicketApi<WorkorderTicketListResponse>(ctx, call);
    ctx.output.result(
      data,
      settings.output === "text"
        ? { text: renderTickets(data.Data ?? [], data.TotalCount, data.PageNumber, data.PageSize) }
        : undefined,
    );
  },
});

function resolveStatuses(inputs: string[]): string[] {
  return inputs.map((input) => {
    const status = resolveTicketStatus(input);
    if (!isKnownTicketStatus(status)) {
      throw new BailianError(
        `Unknown ticket status "${input}". Expected one of: assigned, dealing, wait_feedback, feedback, wait_confirm, confirmed. / 未知工单状态 "${input}"，可选：assigned、dealing、wait_feedback、feedback、wait_confirm、confirmed。`,
        ExitCode.USAGE,
      );
    }
    return status;
  });
}

export function parseTimestamp(input: string | undefined, flag: string): number | undefined {
  const trimmed = input?.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const parsed = Date.parse(trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T"));
  if (Number.isNaN(parsed)) {
    throw new BailianError(
      `${flag} must be a date (2026-01-01), a date with time (2026-01-01 10:00), ISO 8601, or epoch milliseconds. / ${flag} 需为日期（2026-01-01）、带时间的日期（2026-01-01 10:00）、ISO 8601 或毫秒时间戳。`,
      ExitCode.USAGE,
    );
  }
  return parsed;
}

function renderTickets(
  tickets: WorkorderTicketSummary[],
  total?: number,
  pageNumber?: number,
  pageSize?: number,
): string {
  if (tickets.length === 0) return "No tickets found.";
  const header = [padEnd("TicketId", 14), padEnd("Status", 12), "Title"].join(" ");
  const lines = [header, "-".repeat(header.length)];
  for (const ticket of tickets) {
    lines.push(
      [
        padEnd(ticket.TicketId ?? "-", 14),
        padEnd(ticket.Status?.Label ?? ticket.Status?.Value ?? "-", 12),
        singleLine(ticket.Title),
      ].join(" "),
    );
  }
  lines.push(
    "",
    `Total: ${total ?? tickets.length}${pageNumber !== undefined ? ` | Page: ${pageNumber}` : ""}${pageSize !== undefined ? ` | PageSize: ${pageSize}` : ""}`,
  );
  return lines.join("\n");
}

function singleLine(title: string | undefined): string {
  const text = (title ?? "-").replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}
