import { setTimeout as wait } from "node:timers/promises";
import type { FunctionResult, ManagedEvent, ManagedSession, ManagedTuiApi } from "./tui-api.ts";
import { isLocalTuiTool, runLocalTuiTool, type ToolApproval } from "./tui-tools.ts";

interface SessionView {
  event(event: ManagedEvent): void;
  status(status: string): void;
  error(error: unknown): void;
  approve: (request: ToolApproval, callId: string) => Promise<boolean>;
}

export class ManagedTuiSession {
  private snapshot: ManagedSession;
  private readonly events = new Map<string, ManagedEvent>();
  private readonly receipts = new Map<string, FunctionResult>();
  private readonly delivered = new Set<string>();
  private ownTurn = false;
  private ready = false;
  private sending = false;
  private baseline = new Set<string>();
  private waitingSince = 0;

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
      !this.snapshot.stop_reason?.pending_function_call_ids?.length &&
      ["idle", "created", "failed", "cancelled", undefined].includes(this.snapshot.status)
    );
  }

  async send(text: string) {
    if (!this.canSend) return false;
    this.sending = true;
    this.baseline = new Set(this.events.keys());
    try {
      await this.api.sendMessage(this.snapshot.id, text, this.signal);
      this.ownTurn = true;
      this.waitingSince = Date.now();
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
          this.ready = true;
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
        for await (const event of this.api.stream(this.snapshot.id, this.signal))
          this.accept(event);
      } catch {
        // History and status polling is the fallback while the stream reconnects.
      }
      await wait(2200, undefined, { signal: this.signal }).catch(() => {});
    }
  }

  private accept(event: ManagedEvent) {
    if (!event.id) return;
    const previous = this.events.get(event.id);
    if (previous?.status === "completed" && event.status && event.status !== "completed") return;
    if (previous && JSON.stringify(previous) === JSON.stringify(event)) return;
    this.events.set(event.id, event);
    this.view.event(event);
  }

  private updateStatus() {
    const pending = this.snapshot.stop_reason?.pending_function_call_ids ?? [];
    if (pending.length) {
      this.view.status(this.ownTurn ? "waiting-tool" : "waiting-other-client");
      return;
    }
    if (this.ownTurn && this.snapshot.status === "idle") {
      const assistantReplied = [...this.events].some(
        ([id, event]) =>
          !this.baseline.has(id) &&
          event.type === "message" &&
          event.role === "assistant" &&
          event.status === "completed",
      );
      const timedOut = Date.now() - this.waitingSince > 120_000;
      if (assistantReplied || timedOut) this.ownTurn = false;
    }
    if (this.snapshot.status === "failed" || this.snapshot.status === "cancelled")
      this.ownTurn = false;
    this.view.status(this.ownTurn ? "generating" : (this.snapshot.status ?? "idle"));
  }

  private async processPending() {
    if (!this.ownTurn) return;
    const pending = this.snapshot.stop_reason?.pending_function_call_ids ?? [];
    for (const callId of pending) {
      if (this.delivered.has(callId)) continue;
      let result = this.receipts.get(callId);
      if (!result) {
        const call = [...this.events.values()].find(
          (event) => event.type === "function_call" && event.content?.[0]?.data?.call_id === callId,
        );
        const action = call?.content?.[0]?.data;
        if (!action?.name || !isLocalTuiTool(action.name) || typeof action.arguments !== "string") {
          continue;
        }
        if (call?.id && this.baseline.has(call.id)) continue;
        const current = await this.api.getSession(this.snapshot.id, this.signal);
        if (!current.stop_reason?.pending_function_call_ids?.includes(callId)) continue;
        result = await runLocalTuiTool(
          action.name,
          action.arguments,
          this.project,
          this.signal,
          (request) => this.view.approve(request, callId),
        );
        this.receipts.set(callId, result);
      }
      const session = await this.api.getSession(this.snapshot.id, this.signal);
      if (!session.stop_reason?.pending_function_call_ids?.includes(callId)) continue;
      await this.api.sendResult(this.snapshot.id, callId, result, this.signal);
      this.delivered.add(callId);
      this.receipts.delete(callId);
    }
  }
}
