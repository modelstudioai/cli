import { setTimeout as wait } from "node:timers/promises";
import {
  eventData,
  eventThread,
  eventValue,
  type FunctionResult,
  type ManagedEvent,
  type ManagedSession,
  type ManagedTuiApi,
} from "./tui-api.ts";
import { isLocalTuiTool, runLocalTuiTool, type ToolApproval } from "./tui-tools.ts";

interface SessionView {
  event(event: ManagedEvent): void;
  status(status: string): void;
  error(error: unknown): void;
  approve: (request: ToolApproval, callId: string, source?: "cloud") => Promise<boolean>;
}

export class ManagedTuiSession {
  private snapshot: ManagedSession;
  private readonly events = new Map<string, ManagedEvent>();
  private readonly receipts = new Map<string, FunctionResult>();
  private readonly delivered = new Set<string>();
  private readonly liveBuffer = new Map<string, ManagedEvent>();
  private readonly cloudDecisions = new Set<string>();
  private ownTurn = false;
  private interrupting = false;
  private localExecution: AbortController | undefined;
  private ready = false;
  private sending = false;
  private baseline = new Set<string>();
  private observedActive = false;

  constructor(
    private readonly api: ManagedTuiApi,
    initial: ManagedSession,
    private readonly project: string,
    private readonly signal: AbortSignal,
    private readonly view: SessionView,
  ) {
    this.snapshot = initial;
  }

  get canSend() {
    return (
      this.ready &&
      !this.sending &&
      !this.ownTurn &&
      !this.interrupting &&
      this.snapshot.stop_reason?.type !== "requires_action" &&
      !this.snapshot.stop_reason?.pending_function_call_ids?.length &&
      !this.snapshot.stop_reason?.pending_call_ids?.length &&
      ["idle", "created", "failed", "cancelled", undefined].includes(this.snapshot.status)
    );
  }

  get canInterrupt() {
    return (
      this.ready &&
      !this.interrupting &&
      (this.ownTurn || ["running", "busy", "in_progress"].includes(this.snapshot.status ?? ""))
    );
  }

  async interrupt() {
    if (!this.canInterrupt) return;
    this.interrupting = true;
    this.view.status("stopping");
    try {
      await this.api.interrupt(this.snapshot.id, this.signal);
      this.localExecution?.abort();
    } catch (error) {
      this.interrupting = false;
      throw error;
    }
  }

  async send(text: string) {
    if (!this.canSend) return false;
    this.sending = true;
    this.baseline = new Set(this.events.keys());
    try {
      await this.api.sendMessage(this.snapshot.id, text, this.signal);
      this.ownTurn = true;
      this.observedActive = false;
      this.view.status("generating");
      return true;
    } finally {
      this.sending = false;
    }
  }

  async follow() {
    let loaded = false;
    const streaming = this.streamEvents();
    try {
      while (!this.signal.aborted) {
        try {
          const [session, events] = await Promise.all([
            this.api.getSession(this.snapshot.id, this.signal),
            loaded
              ? this.api.recentEvents(this.snapshot.id, this.signal)
              : this.api.history(this.snapshot.id, this.signal),
          ]);
          this.snapshot = session;
          for (const event of events) this.accept(event);
          loaded = true;
          if (!this.ready) {
            this.ready = true;
            for (const event of this.liveBuffer.values()) this.accept(event, true);
            this.liveBuffer.clear();
          }
          if (this.ownTurn && ["in_progress", "running", "busy"].includes(session.status ?? "")) {
            this.observedActive = true;
          }
          await this.processCloudApprovals();
          await this.processPending();
          this.updateStatus();
        } catch (error) {
          if (!this.signal.aborted) this.view.error(error);
        }
        await wait(this.ownTurn ? 700 : 1800, undefined, { signal: this.signal });
      }
    } catch (error) {
      if (!this.signal.aborted) this.view.error(error);
    } finally {
      await streaming;
    }
  }

  private async streamEvents() {
    while (!this.signal.aborted) {
      try {
        for await (const event of this.api.stream(this.snapshot.id, this.signal)) {
          if (this.ready) this.accept(event, true);
          else if (event.id) {
            if (this.liveBuffer.size >= 1024 && !this.liveBuffer.has(event.id)) {
              const oldest = this.liveBuffer.keys().next().value;
              if (oldest) this.liveBuffer.delete(oldest);
            }
            this.liveBuffer.set(event.id, event);
          }
        }
      } catch {
        // History and status polling is the fallback while the stream reconnects.
      }
      await wait(2200, undefined, { signal: this.signal }).catch(() => {});
    }
  }

  private accept(event: ManagedEvent, live = false) {
    if (!event.id) return;
    const previous = this.events.get(event.id);
    if (previous?.status === "completed" && event.status !== "completed") return;
    if (!live && previous?.status === "in_progress" && event.status === "in_progress") return;
    if (previous && JSON.stringify(previous) === JSON.stringify(event)) return;
    this.events.set(event.id, event);
    if (this.ownTurn && !this.baseline.has(event.id) && !eventThread(event)) {
      const phase = eventData(event)?.session_status;
      if (phase === "running" || phase === "busy" || phase === "in_progress") {
        this.observedActive = true;
      }
    }
    this.view.event(event);
  }

  private updateStatus() {
    const reason = this.snapshot.stop_reason;
    if (reason?.pending_call_ids?.length || reason?.pending_batch_id) {
      this.view.status("waiting-approval");
      return;
    }
    if (reason?.type === "requires_action" || reason?.pending_function_call_ids?.length) {
      this.view.status(this.ownTurn ? "waiting-tool" : "waiting-other-client");
      return;
    }
    if (this.ownTurn && this.snapshot.status === "idle") {
      const assistantReplied = [...this.events].some(
        ([id, event]) =>
          !this.baseline.has(id) &&
          event.type === "message" &&
          event.role === "assistant" &&
          !eventThread(event) &&
          event.status === "completed",
      );
      let sawUser = false;
      let sawEnd = false;
      for (const [id, event] of this.events) {
        if (this.baseline.has(id) || eventThread(event)) continue;
        if (event.type === "message" && event.role === "user") sawUser = true;
        const data = eventData(event);
        if (sawUser && event.type === "session_status" && data?.session_status === "idle")
          sawEnd = true;
      }
      if (assistantReplied || (sawEnd && reason?.type) || (this.observedActive && reason?.type))
        this.ownTurn = false;
    }
    if (reason?.type === "interrupted" || reason?.type === "cancelled") {
      this.ownTurn = false;
      this.interrupting = false;
      this.view.status("cancelled");
      return;
    }
    if (this.snapshot.status === "failed" || this.snapshot.status === "cancelled")
      this.ownTurn = false;
    if (
      this.snapshot.status === "failed" ||
      this.snapshot.status === "cancelled" ||
      (!this.ownTurn && this.snapshot.status === "idle")
    )
      this.interrupting = false;
    this.view.status(
      this.interrupting
        ? "stopping"
        : this.ownTurn
          ? "generating"
          : (this.snapshot.status ?? "idle"),
    );
  }

  private async processCloudApprovals() {
    if (this.interrupting) return;
    const reason = this.snapshot.stop_reason;
    if (reason?.type !== "requires_action" || !reason.pending_batch_id) return;
    const batchId = reason.pending_batch_id;
    for (const callId of reason.pending_call_ids ?? []) {
      const key = JSON.stringify([batchId, callId]);
      if (this.cloudDecisions.has(key)) continue;
      const lookup = (events: Iterable<ManagedEvent>) =>
        [...events].reverse().find((event) => {
          const data = eventData(event);
          return (
            event.type === "tool_approval_request" &&
            data?.batch_id === batchId &&
            data.call_id === callId
          );
        });
      const request = lookup(this.events.values());
      const data = request && eventData(request);
      const args = data && eventValue(data.arguments);
      if (
        !request ||
        !data?.name ||
        args === undefined ||
        (data.tool_type !== "builtin" && data.tool_type !== "mcp")
      )
        continue;
      if (
        [...this.events.values()].some((event) => {
          const response = eventData(event);
          return (
            event.type === "tool_approval_response" &&
            response?.batch_id === batchId &&
            response.call_id === callId
          );
        })
      )
        continue;

      const source = typeof data.server_label === "string" ? "\n" + data.server_label : "";
      const allowed = await this.view.approve(
        { tool: data.name, details: args + source },
        callId,
        "cloud",
      );
      this.signal.throwIfAborted();
      const [current, recent] = await Promise.all([
        this.api.getSession(this.snapshot.id, this.signal),
        this.api.recentEvents(this.snapshot.id, this.signal),
      ]);
      this.snapshot = current;
      const currentRequest = lookup(recent);
      if (
        current.stop_reason?.type !== "requires_action" ||
        current.stop_reason.pending_batch_id !== batchId ||
        !current.stop_reason.pending_call_ids?.includes(callId) ||
        !currentRequest ||
        JSON.stringify(eventData(currentRequest)) !== JSON.stringify(data) ||
        eventThread(currentRequest) !== eventThread(request) ||
        recent.some((event) => {
          const response = eventData(event);
          return (
            event.type === "tool_approval_response" &&
            response?.batch_id === batchId &&
            response.call_id === callId
          );
        })
      ) {
        throw new Error("The cloud approval changed. Review the latest request.");
      }
      this.cloudDecisions.add(key);
      await this.api.submitApproval(
        this.snapshot.id,
        {
          batch_id: batchId,
          call_id: callId,
          result: allowed ? "allow" : "deny",
        },
        eventThread(request),
        this.signal,
      );
      break;
    }
  }

  private async processPending() {
    if (!this.ownTurn || this.interrupting) return;
    const pending = this.snapshot.stop_reason?.pending_function_call_ids ?? [];
    for (const callId of pending) {
      if (this.delivered.has(callId)) continue;
      let result = this.receipts.get(callId);
      if (!result) {
        const call = [...this.events.values()].find(
          (event) => event.type === "function_call" && event.content?.[0]?.data?.call_id === callId,
        );
        const action = call && eventData(call);
        const args = action && eventValue(action.arguments);
        if (!action?.name || !isLocalTuiTool(action.name) || args === undefined) {
          continue;
        }
        if (call?.id && this.baseline.has(call.id)) continue;
        const current = await this.api.getSession(this.snapshot.id, this.signal);
        if (!current.stop_reason?.pending_function_call_ids?.includes(callId)) continue;
        const execution = new AbortController();
        this.localExecution = execution;
        try {
          result = await runLocalTuiTool(
            action.name,
            args,
            this.project,
            AbortSignal.any([this.signal, execution.signal]),
            (request) => this.view.approve(request, callId),
          );
        } catch (error) {
          if (execution.signal.aborted && !this.signal.aborted) return;
          throw error;
        } finally {
          this.localExecution = undefined;
        }
        this.receipts.set(callId, result);
      }
      if (this.interrupting) return;
      const session = await this.api.getSession(this.snapshot.id, this.signal);
      if (!session.stop_reason?.pending_function_call_ids?.includes(callId)) continue;
      await this.api.sendResult(this.snapshot.id, callId, result, this.signal);
      this.delivered.add(callId);
      this.receipts.delete(callId);
    }
  }
}
