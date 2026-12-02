import { eventData, eventThread, eventValue, type ManagedEvent } from "./tui-api.ts";

type ToolFields = {
  name?: string;
  arguments?: string;
  output?: string;
  isError?: boolean;
  approval?: "requested" | "allow" | "deny";
};

export type TranscriptPart =
  | { id: string; type: "message"; role: "user" | "assistant"; text: string; streaming: boolean }
  | { id: string; type: "reasoning" | "error"; text: string; streaming: boolean }
  | ({ id: string; type: "tool" } & ToolFields);

const toolCalls = new Set([
  "tool_call",
  "function_call",
  "mcp_call",
  "tool_confirmation",
  "tool_approval_request",
]);
const toolOutputs = new Set(["tool_call_output", "function_call_output", "mcp_call_output"]);

export function transcriptText(event: ManagedEvent) {
  return event.content?.flatMap((part) => (part.text ? [part.text] : [])).join("\n") ?? "";
}

export function projectTranscriptEvent(event: ManagedEvent): TranscriptPart | undefined {
  const data = eventData(event);
  const streaming = event.status === "in_progress";
  if (event.id && (event.type === "reasoning" || event.type === "error")) {
    const text = transcriptText(event) || (typeof data?.message === "string" ? data.message : "");
    return text ? { id: event.id, type: event.type, text, streaming } : undefined;
  }
  if (
    event.id &&
    ["message", "thread_message_sent", "thread_message_received"].includes(event.type)
  ) {
    const role =
      event.role ??
      (event.type === "thread_message_sent"
        ? "user"
        : event.type === "thread_message_received"
          ? "assistant"
          : undefined);
    if (role !== "user" && role !== "assistant") return;
    const text = transcriptText(event);
    return text ? { id: event.id, type: "message", role, text, streaming } : undefined;
  }
  if (
    !toolCalls.has(event.type) &&
    !toolOutputs.has(event.type) &&
    event.type !== "tool_approval_response"
  )
    return;
  const id = data?.call_id ?? event.id;
  if (!id) return;
  const thread = eventThread(event);
  const args = eventValue(data?.arguments ?? data?.input);
  const approved = data?.result === "allow" || data?.result === "deny" ? data.result : undefined;
  return {
    id: thread ? JSON.stringify([thread, id]) : id,
    type: "tool",
    ...(data?.name && { name: data.name }),
    ...(args !== undefined && { arguments: args }),
    ...(event.type === "tool_approval_request" && { approval: "requested" as const }),
    ...(event.type === "tool_approval_response" && approved && { approval: approved }),
    ...(toolOutputs.has(event.type) && {
      output: eventValue(data?.output) ?? transcriptText(event),
      isError: event.is_error ?? event.status === "failed",
    }),
  };
}

export interface TranscriptFile {
  id: string;
  filename?: string;
  contentType?: string;
  size?: number;
}

export function transcriptFiles(event: ManagedEvent): TranscriptFile[] {
  const meta = event.metadata;
  const attachments = Array.isArray(meta?.attachments) ? meta.attachments : [];
  const artifacts = Array.isArray(meta?.artifacts) ? meta.artifacts : [meta?.artifact];
  const files = new Map<string, TranscriptFile>();
  for (const item of [...artifacts, ...attachments, ...(event.content ?? [])]) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const file = item as Record<string, unknown>;
    if (typeof file.file_id !== "string" || !file.file_id) continue;
    files.set(file.file_id, {
      id: file.file_id,
      filename: typeof file.filename === "string" ? file.filename : undefined,
      contentType: typeof file.content_type === "string" ? file.content_type : undefined,
      size: typeof file.size === "number" ? file.size : undefined,
    });
  }
  return [...files.values()];
}

export function readToolArgument(input: string | undefined, name: string): string | undefined {
  if (!input) return;
  try {
    const value: unknown = JSON.parse(input);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const argument = (value as Record<string, unknown>)[name];
      if (typeof argument === "string") return argument;
    }
  } catch {
    // Arguments can be incomplete while a call is streaming.
  }
}

export function formatToolDetails(text: string) {
  try {
    return JSON.stringify(JSON.parse(text), undefined, 2);
  } catch {
    return text;
  }
}

export function compactToolText(text: string, maxLength = 90) {
  const line = text.trim().replace(/\s+/g, " ");
  const letters = Array.from(line);
  return letters.length > maxLength ? letters.slice(0, maxLength - 1).join("") + "…" : line;
}
