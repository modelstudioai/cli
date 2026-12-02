import { httpTransport } from "bailian-cli-core";
import {
  createBailianSessionEventNormalizer,
  type BailianSessionEventNormalizer,
  type SessionEvent,
} from "@openagentpack/ma-events/session-events";
import { open, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export interface AgentVersion {
  id: string;
  version: number;
  name?: string;
  model?: { id?: string };
}

export interface ManagedSession {
  id: string;
  title?: string;
  agent_id?: string;
  agent?: { id?: string; version?: number };
  status?: string;
  stop_reason?: {
    type?: string;
    pending_function_call_ids?: string[];
    pending_batch_id?: string;
    pending_call_ids?: string[];
  };
}

export type ManagedEventData = Record<string, unknown> & {
  call_id?: string;
  name?: string;
  arguments?: unknown;
  output?: unknown;
};

export interface ManagedEvent {
  id?: string;
  type: string;
  role?: string;
  status?: string;
  is_error?: boolean;
  metadata?: Record<string, unknown>;
  content?: Array<{
    type?: string;
    text?: string;
    data?: ManagedEventData;
  }>;
}

export function eventData(event: ManagedEvent) {
  return event.content?.find((block) => block.type === "data" && block.data)?.data;
}

export function eventThread(event: ManagedEvent): string | undefined {
  if (event.type === "session_status") return;
  const data = event.type === "thread_created" ? eventData(event) : undefined;
  const thread =
    event.metadata?.thread_id ?? event.metadata?.session_thread_id ?? data?.session_thread_id;
  // MA main protocol messages may also carry a thrd_ identifier.
  return typeof thread === "string" && thread.startsWith("sthr_") ? thread : undefined;
}

export function eventValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value !== undefined) return JSON.stringify(value, undefined, 2);
}

const normalizerOptions = { redact: false, truncate: false };

function asManagedEvent(event: SessionEvent | undefined): ManagedEvent | undefined {
  if (!event?.event_id) return;
  const metadata = event.metadata;
  return {
    id: event.event_id,
    type: event.type,
    role: event.role,
    status: typeof metadata?.event_status === "string" ? metadata.event_status : undefined,
    is_error: event.is_error ?? undefined,
    metadata,
    content: event.content as ManagedEvent["content"],
  };
}

function eventSnapshots(
  events: Record<string, unknown>[],
  normalizer: BailianSessionEventNormalizer = createBailianSessionEventNormalizer(
    normalizerOptions,
  ),
) {
  return events.flatMap((raw) => {
    const event = asManagedEvent(normalizer.seed(raw));
    return event ? [event] : [];
  });
}

export interface ManagedPage<Item> {
  data: Item[];
  next_page?: string;
}

export interface FunctionResult {
  output: string;
  isError: boolean;
}

export class ManagedTuiApi {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  private async fetch(path: string, signal: AbortSignal, body?: object, stream = false) {
    const response = await httpTransport.fetch(this.baseUrl.replace(/\/+$/, "") + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + this.apiKey,
        Accept: stream ? "text/event-stream" : "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: stream ? signal : AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
    if (!response.ok) {
      const bodyText = (await response.text()).slice(0, 4000).replaceAll(this.apiKey, "***");
      throw new Error("MA HTTP " + response.status + (bodyText ? " · " + bodyText : ""));
    }
    return response;
  }

  private async json<Result>(path: string, signal: AbortSignal, body?: object): Promise<Result> {
    return (await this.fetch(path, signal, body)).json() as Promise<Result>;
  }

  listAgents(signal: AbortSignal, page?: string) {
    return this.json<ManagedPage<AgentVersion>>(listPath("/agents", page), signal);
  }

  listSessions(signal: AbortSignal, page?: string, agentId?: string) {
    return this.json<ManagedPage<ManagedSession>>(
      listPath("/sessions", page, agentId ? { agent_id: agentId } : {}),
      signal,
    );
  }

  getAgent(id: string, signal: AbortSignal) {
    return this.json<AgentVersion>("/agents/" + encodeURIComponent(id), signal);
  }

  createAgent(
    fields: { name: string; model: string; system: string },
    tools: readonly object[],
    signal: AbortSignal,
  ) {
    return this.json<AgentVersion>("/agents", signal, {
      name: fields.name,
      model: { id: fields.model },
      system: fields.system,
      tools,
    });
  }

  getSession(id: string, signal: AbortSignal) {
    return this.json<ManagedSession>(sessionPath(id), signal);
  }

  createSession(agent: AgentVersion, signal: AbortSignal) {
    return this.json<ManagedSession>("/sessions", signal, {
      agent: { type: "agent", id: agent.id, version: agent.version },
    });
  }

  async history(id: string, signal: AbortSignal) {
    const events: ManagedEvent[] = [];
    const normalizer = createBailianSessionEventNormalizer(normalizerOptions);
    let page: string | undefined;
    const seen = new Set<string>();
    do {
      const path = listPath(sessionPath(id) + "/events", page, {
        order: "asc",
        event_format: "snapshot",
      });
      const result: ManagedPage<Record<string, unknown>> = await this.json(path, signal);
      events.push(...eventSnapshots(result.data, normalizer));
      const cursor = result.next_page;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
      page = cursor;
    } while (page);
    return events;
  }

  async recentEvents(id: string, signal: AbortSignal) {
    const result = await this.json<ManagedPage<Record<string, unknown>>>(
      listPath(sessionPath(id) + "/events", undefined, { order: "desc", event_format: "snapshot" }),
      signal,
    );
    return eventSnapshots(result.data.reverse());
  }

  sendMessage(id: string, text: string, signal: AbortSignal) {
    return this.json(sessionPath(id) + "/events", signal, {
      input: [{ type: "message", role: "user", content: [{ type: "text", text }] }],
    });
  }

  interrupt(id: string, signal: AbortSignal) {
    return this.json(sessionPath(id) + "/events", signal, { input: [{ type: "interrupt" }] });
  }

  sendResult(id: string, callId: string, result: FunctionResult, signal: AbortSignal) {
    return this.json(sessionPath(id) + "/events", signal, {
      input: [
        {
          type: "function_call_output",
          role: "tool",
          is_error: result.isError,
          content: [{ type: "data", data: { call_id: callId, output: result.output } }],
        },
      ],
    });
  }

  submitApproval(
    id: string,
    decision: { batch_id: string; call_id: string; result: "allow" | "deny" },
    threadId: string | undefined,
    signal: AbortSignal,
  ) {
    return this.json(sessionPath(id) + "/events", signal, {
      input: [
        {
          type: "tool_approval_response",
          role: "user",
          ...(threadId && { session_thread_id: threadId }),
          content: [{ type: "data", data: decision }],
        },
      ],
    });
  }

  async downloadFile(id: string, filename: string, directory: string, signal: AbortSignal) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid MA file ID.");
    const safeName = basename(filename.replaceAll("\\", "/")).replace(/^\.+/, "") || id;
    const destination = join(directory, safeName);
    const response = await this.fetch("/files/" + encodeURIComponent(id) + "/content", signal);
    if (!response.body) throw new Error("MA did not return a file body.");
    const source = Readable.from(response.body as AsyncIterable<Uint8Array>);
    let target;
    try {
      target = await open(destination, "wx", 0o600);
    } catch (error) {
      await response.body.cancel().catch(() => {});
      throw error;
    }
    try {
      await pipeline(source, target.createWriteStream(), { signal });
      return destination;
    } catch (error) {
      await target.close().catch(() => {});
      await rm(destination, { force: true });
      throw error;
    }
  }

  async *stream(id: string, signal: AbortSignal): AsyncGenerator<ManagedEvent> {
    const query = new URLSearchParams([
      ["event_format", "snapshot"],
      ["event_deltas[]", "message"],
      ["event_deltas[]", "reasoning"],
    ]);
    const response = await this.fetch(
      sessionPath(id) + "/events/stream?" + query,
      signal,
      undefined,
      true,
    );
    if (!response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const normalizer = createBailianSessionEventNormalizer(normalizerOptions);
    let buffer = "";
    try {
      for (;;) {
        const received = await reader.read();
        buffer += decoder.decode(received.value, { stream: !received.done });
        if (received.done && buffer.trim()) buffer += "\n\n";
        let separator = /\r?\n\r?\n/.exec(buffer);
        while (separator) {
          const packet = buffer.slice(0, separator.index);
          buffer = buffer.slice(separator.index + separator[0].length);
          const data = packet
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (data && data !== "[DONE]") {
            try {
              const raw: unknown = JSON.parse(data);
              if (raw && typeof raw === "object" && !Array.isArray(raw)) {
                const event = asManagedEvent(normalizer.push(raw as Record<string, unknown>));
                if (event) yield event;
              }
            } catch (error) {
              if (!(error instanceof SyntaxError)) throw error;
            }
          }
          separator = /\r?\n\r?\n/.exec(buffer);
        }
        if (buffer.length > 2_000_000) throw new Error("MA SSE event is too large.");
        if (received.done) break;
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

function sessionPath(id: string) {
  return "/sessions/" + encodeURIComponent(id);
}

function listPath(path: string, page?: string, extra: Record<string, string> = {}) {
  return path + "?" + new URLSearchParams({ limit: "100", ...extra, ...(page ? { page } : {}) });
}
