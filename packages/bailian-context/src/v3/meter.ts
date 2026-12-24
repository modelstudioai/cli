import { AsyncLocalStorage } from "node:async_hooks";
import type { BailianHttpRequest, BailianTransport } from "../adapters/bailian/client.ts";
import { Catalog, id } from "./store.ts";
import { UsageLedger, pctxWriter, type UsageEvent } from "./usage.ts";
import { withOutbound } from "./ports.ts";

type Entry = "cli" | "daemon" | "web" | "mcp" | "dws" | "dream" | "sdk" | "hook";
type Context = { entry: Entry; traceId: string; command?: string; invocation?: string };
const owner = new AsyncLocalStorage<Context>();
/** Only installed at trusted pctx entry points. No request header or argv value grants ownership. */
export function pctxEntry<Result>(entry: Entry, work: () => Result) {
  return owner.run({ entry, traceId: id() }, work);
}
export function kbCommand<Result>(work: () => Result) {
  const context = owner.getStore();
  return context
    ? owner.run({ ...context, command: "pctx.kb.sync", invocation: id() }, work)
    : work();
}
export interface Intent {
  kind: "knowledge" | "memory" | "source" | "model";
  operation: string;
  model?: string;
  purpose?: string;
}
export class PctxMeter {
  cache(kind: "memory" | "knowledge") {
    const root = owner.getStore();
    if (!root) return;
    this.save({
      source: root.entry,
      kind,
      operation: "search",
      cache: true,
      id: id(),
      event: id(),
      traceId: root.traceId,
      producer: "pctx",
      startedAt: Date.now(),
      revision: 1,
      status: "success",
      attempts: [],
    });
  }
  private readonly current = new AsyncLocalStorage<UsageEvent>();
  constructor(
    readonly home: string,
    readonly ledger?: UsageLedger,
  ) {}
  private save(event: UsageEvent) {
    let store: Catalog | undefined;
    try {
      if (this.ledger) this.ledger.record(event, pctxWriter);
      else {
        store = new Catalog(this.home, "local", "local");
        new UsageLedger(store).record(event, pctxWriter);
      }
    } catch {
      // Accounting must never cause a retry of a completed operation.
    } finally {
      store?.close();
    }
  }
  async run<Result>(intent: Intent, work: () => Promise<Result>) {
    const root = owner.getStore();
    if (!root) return work();
    const parent = this.current.getStore();
    if (parent?.operation === "syncFile" && intent.kind === "knowledge") return work();
    const event: UsageEvent = {
      source: root.entry,
      kind: intent.kind,
      operation: intent.operation,
      requested: intent.model,
      purpose: intent.purpose,
      traceId: root.traceId,
      invocation: root.invocation,
      command: root.command,
      parent: parent?.id,
      id: id(),
      event: id(),
      producer: "pctx",
      startedAt: Date.now(),
      revision: 1,
      status: "failed",
      attempts: [],
    };
    try {
      const result = await this.current.run(event, () => withOutbound(event, work));
      event.status = "success";
      if (intent.kind === "model" && result && typeof result === "object") {
        const response = result as { model?: unknown; usage?: Record<string, unknown> };
        const usage = response.usage;
        if (typeof response.model === "string" && /^[a-z0-9_.-]{1,96}$/i.test(response.model))
          event.model = response.model;
        const last = event.attempts.at(-1);
        const number = (value: unknown) =>
          typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
        if (last && usage)
          last.tokens = {
            input: number(usage.prompt_tokens ?? usage.input_tokens),
            output: number(usage.completion_tokens ?? usage.output_tokens),
            total: number(usage.total_tokens),
            cachedInput: number(usage.cached_tokens),
          };
      }
      if (
        intent.operation === "syncFile" &&
        result &&
        typeof result === "object" &&
        "action" in result &&
        ["skipped_unchanged", "dry_run"].includes(String(result.action))
      )
        event.status = "skipped";
      return result;
    } finally {
      this.save(event);
    }
  }
  bind(transport: BailianTransport): BailianTransport {
    return {
      requestJson: <Result>(request: BailianHttpRequest) => {
        const { meter, ...wire } = request;
        const work = () => transport.requestJson<Result>(wire);
        return meter ? this.run(meter, work) : work();
      },
      putRaw: (url, data, headers) =>
        this.run({ kind: "knowledge", operation: "put" }, () =>
          transport.putRaw(url, data, headers),
        ),
    };
  }
}
