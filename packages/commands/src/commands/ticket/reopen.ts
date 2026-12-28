import { defineCommand, type AcsQueryParams, type FlagsDef } from "bailian-cli-core";
import {
  TICKET_CONTENT_FLAGS,
  TICKET_ID_POSITIONAL,
  TICKET_OPENAPI_AUTH_NOTES,
  TICKET_UID_FLAG,
  appendUid,
  callTicketApi,
  emitDryRun,
  readTicketContent,
  requireTicketId,
} from "./utils.ts";
import type { WorkorderActionResponse } from "bailian-cli-core";

export default defineCommand({
  description: {
    "en-US": "Reopen a closed Alibaba Cloud ticket with a reason",
    "zh-CN": "重新打开已关闭的阿里云工单并说明原因",
  },
  auth: "openapi",
  risk: {
    level: "high",
    message: {
      "en-US": "This reopens a real ticket and sends the reason to Alibaba Cloud support.",
      "zh-CN": "该操作会重新打开一个真实工单，并把原因发送给阿里云支持人员。",
    },
  },
  usageArgs: "<ticket-id> (--content <text> | --content-file <path>) [flags]",
  positionals: [TICKET_ID_POSITIONAL],
  flags: { ...TICKET_CONTENT_FLAGS, ...TICKET_UID_FLAG } satisfies FlagsDef,
  exampleArgs: [
    '0005PYGCW --content "The problem came back" --dry-run',
    {
      "en-US": '0005PYGCW --content "The problem came back" --yes  # Execute only after confirming',
      "zh-CN": '0005PYGCW --content "问题又出现了" --yes  # 仅在确认后执行',
    },
  ],
  notes: [
    ...TICKET_OPENAPI_AUTH_NOTES,
    {
      "en-US": "The service allows at most 10 ReopenTicket calls per minute.",
      "zh-CN": "服务端限制每分钟最多重开 10 个工单。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const ticketId = requireTicketId(ctx.positionals);
    const content = readTicketContent(flags);
    const body: AcsQueryParams = { TicketId: ticketId, Content: content };
    appendUid(body, flags);

    const call = { action: "ReopenTicket", body };
    if (settings.dryRun) return emitDryRun(ctx, call);

    const data = await callTicketApi<WorkorderActionResponse>(ctx, call);
    ctx.output.result(
      data,
      settings.output === "text"
        ? {
            text: `${ctx.localize({ "en-US": "Reopened ticket", "zh-CN": "已重新打开工单" })} ${ticketId}`,
          }
        : undefined,
    );
  },
});
