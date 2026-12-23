import { defineCommand, type FlagsDef } from "bailian-cli-core";
import {
  TICKET_ID_POSITIONAL,
  TICKET_OPENAPI_AUTH_NOTES,
  TICKET_UID_FLAG,
  callTicketApi,
  emitDryRun,
  formatTime,
  requireTicketId,
} from "./utils.ts";
import type { WorkorderListResponse, WorkorderNote } from "bailian-cli-core";

export default defineCommand({
  description: {
    "en-US": "List the communication records of an Alibaba Cloud ticket",
    "zh-CN": "列出阿里云工单的沟通记录",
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
    const queryParams: Record<string, string> = { TicketId: ticketId };
    if (flags.uid) queryParams.Uid = flags.uid;

    const call = { action: "ListTicketNotes", queryParams };
    if (settings.dryRun) return emitDryRun(ctx, call);

    const data = await callTicketApi<WorkorderListResponse<WorkorderNote>>(ctx, call);
    ctx.output.result(
      data,
      settings.output === "text"
        ? { text: renderNotes(data.Data ?? [], ticketId, ctx.localize) }
        : undefined,
    );
  },
});

function renderNotes(
  notes: WorkorderNote[],
  ticketId: string,
  localize: (text: { "en-US": string; "zh-CN": string }) => string,
): string {
  if (notes.length === 0) return `No communication records for ${ticketId}.`;
  const lines: string[] = [];
  for (const note of notes) {
    const role =
      note.User?.Role === 2
        ? localize({ "en-US": "Support", "zh-CN": "客服" })
        : localize({ "en-US": "You", "zh-CN": "用户" });
    const attachments = (note.Attachments ?? [])
      .map((attachment) => attachment.Name ?? attachment.Url ?? "")
      .filter(Boolean);
    lines.push(
      `[${formatTime(note.CreateTime)}] ${role}${note.User?.Name ? ` (${note.User.Name})` : ""}`,
    );
    lines.push(
      `  ${note.Type === 1 ? `[${localize({ "en-US": "card", "zh-CN": "卡片" })}]` : (note.Dialog?.Content ?? "-")}`,
    );
    if (attachments.length > 0) {
      lines.push(
        `  ${localize({ "en-US": "Attachments", "zh-CN": "附件" })}: ${attachments.join(", ")}`,
      );
    }
  }
  lines.push("", `Total: ${notes.length}`);
  return lines.join("\n");
}
