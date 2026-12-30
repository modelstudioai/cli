import { defineCommand, type AcsQueryParams, type FlagsDef } from "bailian-cli-core";
import {
  TICKET_ID_POSITIONAL,
  TICKET_OPENAPI_AUTH_NOTES,
  TICKET_UID_FLAG,
  appendUid,
  callTicketApi,
  emitDryRun,
  formatTime,
  requireTicketId,
} from "./utils.ts";
import type { WorkorderTicket, WorkorderTicketResponse } from "bailian-cli-core";

export default defineCommand({
  description: {
    "en-US": "Show an Alibaba Cloud ticket",
    "zh-CN": "查看阿里云工单详情",
  },
  auth: "openapi",
  usageArgs: "<ticket-id> [flags]",
  positionals: [TICKET_ID_POSITIONAL],
  flags: { ...TICKET_UID_FLAG } satisfies FlagsDef,
  exampleArgs: ["0005PYGCW", "0005PYGCW --output json"],
  notes: TICKET_OPENAPI_AUTH_NOTES,
  async run(ctx) {
    const { settings, flags } = ctx;
    const ticketId = requireTicketId(ctx.positionals);
    const body: AcsQueryParams = { TicketId: ticketId };
    appendUid(body, flags);

    const call = { action: "GetTicket", body };
    if (settings.dryRun) return emitDryRun(ctx, call);

    const data = await callTicketApi<WorkorderTicketResponse>(ctx, call);
    ctx.output.result(
      data,
      settings.output === "text" ? { text: renderTicket(data.Data, ticketId) } : undefined,
    );
  },
});

function renderTicket(ticket: WorkorderTicket | undefined, ticketId: string): string {
  if (!ticket) return `No ticket found for ${ticketId}.`;
  const lines = [
    `${ticket.Title ?? "-"}`,
    "",
    `TicketId:   ${ticket.TicketId ?? ticketId}`,
    `Status:     ${ticket.Status?.Label ?? ticket.Status?.Value ?? "-"}`,
    `Severity:   ${ticket.Severity?.Label ?? ticket.Severity?.Value ?? "-"}`,
    `Created:    ${formatTime(ticket.CreateTime)}`,
    `CategoryId: ${ticket.CategoryId ?? "-"}`,
    `Creator:    ${ticket.CreatorName ?? ticket.CreatorId ?? "-"}`,
    "",
    "Description:",
    ticket.Description ?? "-",
  ];
  return lines.join("\n");
}
