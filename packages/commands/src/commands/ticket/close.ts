import { defineCommand, type AcsQueryParams, type FlagsDef } from "bailian-cli-core";
import {
  TICKET_ID_POSITIONAL,
  TICKET_OPENAPI_AUTH_NOTES,
  TICKET_UID_FLAG,
  appendUid,
  callTicketApi,
  emitDryRun,
  requireTicketId,
} from "./utils.ts";
import type { WorkorderResponse } from "bailian-cli-core";

export default defineCommand({
  description: {
    "en-US": "Close an Alibaba Cloud ticket",
    "zh-CN": "关闭阿里云工单",
  },
  auth: "openapi",
  risk: {
    level: "high",
    message: {
      "en-US":
        "This closes a real ticket; support will stop working on it. Reopen it with `ticket reopen` if needed.",
      "zh-CN":
        "该操作会关闭一个真实工单，支持人员将停止处理；如需继续，可用 `ticket reopen` 重新打开。",
    },
  },
  usageArgs: "<ticket-id> [flags]",
  positionals: [TICKET_ID_POSITIONAL],
  flags: { ...TICKET_UID_FLAG } satisfies FlagsDef,
  exampleArgs: ["0005PYGCW --dry-run", "0005PYGCW --yes"],
  notes: TICKET_OPENAPI_AUTH_NOTES,
  async run(ctx) {
    const { settings, flags } = ctx;
    const ticketId = requireTicketId(ctx.positionals);
    const body: AcsQueryParams = { TicketId: ticketId };
    appendUid(body, flags);

    const call = { action: "CloseTicket", body };
    if (settings.dryRun) return emitDryRun(ctx, call);

    const data = await callTicketApi<WorkorderResponse>(ctx, call);
    ctx.output.result(
      data,
      settings.output === "text"
        ? {
            text: `${ctx.localize({ "en-US": "Closed ticket", "zh-CN": "已关闭工单" })} ${ticketId}`,
          }
        : undefined,
    );
  },
});
