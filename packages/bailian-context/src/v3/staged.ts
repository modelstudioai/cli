import { BudgetDenied } from "./budget.ts";
import type { Remote } from "./gateway.ts";
import type { Job, Jobs } from "./jobs.ts";
import { id, keyOf } from "./store.ts";
import { pctxWriter, type UsageLedger, type UsageEvent } from "./usage.ts";
import { withOutbound } from "./ports.ts";

/** Adapter owns protocol mapping and physical send instrumentation. No default cloud binding. */
export interface Stages {
  upload(bytes: Uint8Array, job: Job): Promise<string>;
  describe(file: string): Promise<string>;
  append(file: string, target: string): Promise<string>;
  status(
    ticket: string,
    cursor?: string,
  ): Promise<{ state: string; documents: { file: string; state: string }[]; next?: string }>;
  probe(file: string, target: string, job?: Job): Promise<string | undefined>;
}
interface Ticket {
  key: string;
  file: string;
  phase: "uploaded" | "appending" | "indexed" | "unknown";
  ticket?: string;
  started?: number;
}
export function stageKnowledge(
  jobs: Jobs,
  stages: Stages,
  other: Omit<Remote, "file">,
  ledger?: UsageLedger,
): Remote {
  const { store } = jobs;
  return {
    remove: (key, kind) => other.remove(key, kind),
    event: (key, trace) => other.event(key, trace),
    async submit(action, bytes, job) {
      if (action !== "knowledge") return other.submit(action, bytes, job);
      jobs.check(job);
      const file = await stages.upload(bytes, job);
      if (!file) throw Error("unconfirmed_upload");
      const handle = keyOf(job.key, file);
      store.put<Ticket>("ticket", handle, { key: job.key, file, phase: "uploaded" });
      return [handle];
    },
    async file(handle) {
      let task = store.require<Ticket>("ticket", handle);
      const { file, key } = task;
      const job = store.require<Job>("job", key);
      const step = async <Result>(operation: string, work: () => Promise<Result>) => {
        if (!ledger) return work();
        const event: UsageEvent = {
          kind: "knowledge",
          operation,
          source: "archive",
          id: id(),
          event: id(),
          traceId: job.traceId,
          parent: job.operationId,
          producer: "archive",
          status: "failed",
          startedAt: store.now(),
          revision: 1,
          attempts: [],
        };
        try {
          const result = await withOutbound(event, work, store.now);
          event.status = "success";
          return result;
        } finally {
          ledger.record(event, pctxWriter);
        }
      };
      const pending = { file, parse: "PARSE_SUCCESS", job: "PENDING", document: "PENDING" };
      try {
        jobs.check(job);
      } catch {
        return { ...pending, job: "FAILED" };
      }
      if (task.phase === "appending" && (task.started ?? 0) + 60000 > store.now()) return pending;
      if (task.phase === "unknown" || task.phase === "appending")
        return { ...pending, job: "UNKNOWN" };
      if (task.phase === "uploaded") {
        const parse = await step("parse", () => stages.describe(file));
        if (parse !== "PARSE_SUCCESS") return { ...pending, parse };
        // Persist the fence BEFORE invoking the non-idempotent append, even on process loss.
        const owns = store.atomic(() => {
          if (
            store.require<Ticket>("ticket", handle).phase !== "uploaded" ||
            store.require<Job>("job", key).state !== "pending"
          )
            return false;
          jobs.check(job);
          store.put("ticket", handle, { ...task, phase: "appending", started: store.now() });
          return true;
        });
        if (!owns) return pending;
        try {
          const ticket = await step("append", () => stages.append(file, job.target));
          if (!ticket) throw Error("missing_ticket");
          task = store.put<Ticket>("ticket", handle, { ...task, ticket, phase: "indexed" });
        } catch (error) {
          if (error instanceof BudgetDenied) {
            store.put("ticket", handle, { ...task, phase: "uploaded" });
            return pending;
          }
          store.put("ticket", handle, { ...task, phase: "unknown" });
          return { ...pending, job: "UNKNOWN" };
        }
      }
      const pages = new Set<string>();
      let cursor: string | undefined;
      let document: string | undefined;
      do {
        if (pages.has(cursor ?? "") || pages.size >= 100) return { ...pending, job: "UNKNOWN" };
        pages.add(cursor ?? "");
        const page = await step("job.status", () => stages.status(task.ticket!, cursor));
        if (page.state !== "COMPLETED") return { ...pending, job: page.state };
        for (const row of page.documents) {
          if (row.file !== file) continue;
          if (document && document !== row.state) return { ...pending, job: "UNKNOWN" };
          document = row.state;
        }
        cursor = page.next;
      } while (cursor);
      if (document !== "FINISH")
        return { ...pending, job: "COMPLETED", document: document ?? "MISSING" };
      jobs.check(job);
      jobs.registry.check(job.source, ["search", "query"], job.epoch);
      return {
        file,
        parse: "PARSE_SUCCESS",
        job: "COMPLETED",
        document,
        probe: await step("search", () => stages.probe(file, job.target, job)),
      };
    },
  };
}
