import { httpTransport } from "bailian-cli-core";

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
  stop_reason?: { type?: string; pending_function_call_ids?: string[] };
}

export interface ManagedEvent {
  id?: string;
  type: string;
  role?: string;
  status?: string;
  is_error?: boolean;
  content?: Array<{
    type?: string;
    text?: string;
    data?: { call_id?: string; name?: string; arguments?: string; output?: string };
  }>;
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
    let page: string | undefined;
    const seen = new Set<string>();
    do {
      const path = listPath(sessionPath(id) + "/events", page, { order: "asc" });
      const result: ManagedPage<ManagedEvent> = await this.json(path, signal);
      events.push(...result.data);
      const cursor = result.next_page;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
      page = cursor;
    } while (page);
    return events;
  }

  async recentEvents(id: string, signal: AbortSignal) {
    const result = await this.json<ManagedPage<ManagedEvent>>(
      listPath(sessionPath(id) + "/events", undefined, { order: "desc" }),
      signal,
    );
    return result.data.reverse();
  }

  sendMessage(id: string, text: string, signal: AbortSignal) {
    return this.json(sessionPath(id) + "/events", signal, {
      input: [{ type: "message", role: "user", content: [{ type: "text", text }] }],
    });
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

  async *stream(id: string, signal: AbortSignal): AsyncGenerator<ManagedEvent> {
    const response = await this.fetch(sessionPath(id) + "/events/stream", signal, undefined, true);
    if (!response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const received = await reader.read();
        if (received.done) break;
        buffer += decoder.decode(received.value, { stream: true });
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
              const event = JSON.parse(data) as ManagedEvent;
              if (event && typeof event.type === "string") yield event;
            } catch (error) {
              if (!(error instanceof SyntaxError)) throw error;
            }
          }
          separator = /\r?\n\r?\n/.exec(buffer);
        }
        if (buffer.length > 2_000_000) throw new Error("MA SSE event is too large.");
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
