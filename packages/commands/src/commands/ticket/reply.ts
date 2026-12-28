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
    "en-US": "Reply to an Alibaba Cloud ticket",
    "zh-CN": "回复阿里云工单",
  },
  auth: "openapi",
  risk: {
    level: "high",
    message: {
      "en-US": "This sends a real reply to Alibaba Cloud support; support staff will see it.",
      "zh-CN": "该操作会向阿里云支持人员发送一条真实回复。",
    },
  },
  usageArgs: "<ticket-id> (--content <text> | --content-file <path>) [flags]",
  positionals: [TICKET_ID_POSITIONAL],
  flags: {
    ...TICKET_CONTENT_FLAGS,
    encrypt: {
      type: "switch",
      description: {
        "en-US": "Encrypt the reply content",
        "zh-CN": "加密回复内容",
      },
    },
    ...TICKET_UID_FLAG,
  } satisfies FlagsDef,
  exampleArgs: [
    '0005PYGCW --content "The issue is still happening" --dry-run',
    {
      "en-US":
        '0005PYGCW --content "The issue is still happening" --yes  # Execute only after confirming',
      "zh-CN": '0005PYGCW --content "问题仍然存在" --yes  # 仅在确认后执行',
    },
  ],
  notes: TICKET_OPENAPI_AUTH_NOTES,
  async run(ctx) {
    const { settings, flags } = ctx;
    const ticketId = requireTicketId(ctx.positionals);
    const content = readTicketContent(flags);
    const body: AcsQueryParams = {
      TicketId: ticketId,
      Content: content,
      Encrypt: flags.encrypt ? "true" : "false",
    };
    appendUid(body, flags);

    const call = { action: "ReplyTicket", body };
    if (settings.dryRun) return emitDryRun(ctx, call);

    const data = await callTicketApi<WorkorderActionResponse>(ctx, call);
    ctx.output.result(
      data,
      settings.output === "text"
        ? {
            text: `${ctx.localize({ "en-US": "Reply sent to ticket", "zh-CN": "已回复工单" })} ${ticketId} (dialog ${data.Data ?? "-"})`,
          }
        : undefined,
    );
  },
});
