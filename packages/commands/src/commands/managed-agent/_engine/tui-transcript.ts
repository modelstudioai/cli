import type { ManagedEvent } from "./tui-api.ts";

type ToolFields = {
  name?: string;
  arguments?: string;
  output?: string;
  isError?: boolean;
};

export type TranscriptPart =
  | { id: string; type: "message"; role: "user" | "assistant"; text: string; streaming: boolean }
  | ({ id: string; type: "tool" } & ToolFields);

export function projectTranscriptEvent(event: ManagedEvent): TranscriptPart | undefined {
  if (
    event.type === "message" &&
    event.id &&
    (event.role === "user" || event.role === "assistant")
  ) {
    const text = event.content?.flatMap((part) => (part.text ? [part.text] : [])).join("\n");
    return text
      ? {
          id: event.id,
          type: "message",
          role: event.role,
          text,
          streaming: event.status === "in_progress",
        }
      : undefined;
  }
  if (event.type !== "function_call" && event.type !== "function_call_output") return;
  const data = event.content?.find((part) => part.data)?.data;
  const id = data?.call_id ?? event.id;
  if (!id) return;
  return {
    id,
    type: "tool",
    ...(data?.name && { name: data.name }),
    ...(data?.arguments !== undefined && { arguments: data.arguments }),
    ...(event.type === "function_call_output" && {
      output: data?.output ?? event.content?.map((part) => part.text ?? "").join("\n") ?? "",
      isError: event.is_error ?? event.status === "failed",
    }),
  };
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
