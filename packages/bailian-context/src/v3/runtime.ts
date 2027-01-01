import { BudgetDenied } from "./budget.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import type { PctxConfig } from "../shared/index.ts";
import { ContextError } from "../shared/errors.ts";
import { isCaptureDisabledByEnv } from "../shared/isolation.ts";
import { Catalog, digest, id, keyOf } from "./store.ts";
import { Registry, type Grant, type Evidence, type Source } from "./registry.ts";
import { Jobs, type Job } from "./jobs.ts";
import { dwsGuard } from "./dws-cloud.ts";
import { DwsIngress, type DwsPolicy } from "./dws.ts";
import { Delivery, Vault, type KeyStore, type Manifest } from "./delivery.ts";
import type { Revision } from "./registry.ts";
import type { CloudDream } from "./cloud-dream.ts";
import { Journal } from "./governance.ts";
import { Router, type Models, type Purpose, type Rule } from "./routing.ts";
import { Gateway, type Remote } from "./gateway.ts";
import { instrumentRemote, withOutbound } from "./ports.ts";
import { stageKnowledge, type Stages } from "./staged.ts";
import { pctxWriter, UsageLedger, type UsageEvent, type Attempt } from "./usage.ts";

export interface InferenceReply {
  finish?: Attempt["finish"];
  result: unknown;
  resolved?: string;
  tokens?: Attempt["tokens"];
}
export type Sender = (purpose: Purpose, body: Record<string, unknown>) => Promise<InferenceReply>;
export interface ArchiveOptions {
  home: string;
  tenant: string;
  principal: string;
  now?: () => number;
  access?: () => { epoch: number; detail: boolean; aggregate: boolean };
  grant: Grant;
  /** Separate opt-in for original, explicitly curated local notes. */
  dailyGrant?: Grant;
  modelSender?: Sender;
  remote?: Remote;
  manualTarget?: string;
  stages?: Stages;
  dws?: DwsPolicy;
  manifest?: Manifest;
  keys?: KeyStore;
  enabled?: Partial<Record<Purpose, boolean>>;
  dream?: boolean;
  verifyOnline?: (row: Source) => boolean;
  scopeValid?: () => boolean;
  /** Re-read only the original approved spans. Returned bytes must match the approval digest. */
  reloadPayload?: (job: Job) => Uint8Array;
}
export class Archive {
  readonly store: Catalog;
  readonly registry: Registry;
  readonly jobs: Jobs;
  readonly usage: UsageLedger;
  readonly router: Router;
  readonly journal: Journal;
  cloudDream?: CloudDream;
  native?: import("./native-memory.ts").NativeMemory;
  directory?: import("./catalog-read.ts").DirectoryRead;
  /** Reuse the approval timestamp, never the mutable next retry time. No live checks on local reads. */
  recentJobs() {
    if (!this.options.access?.().detail || !this.registry.scopeValid()) return [];
    const offline = new Registry(this.store, () => false, this.options.scopeValid);
    const rows = this.store.db
      .prepare(
        "SELECT id FROM records WHERE kind='approval' ORDER BY json_extract(value,'$.due') DESC",
      )
      .all();
    return rows.flatMap((row) => {
      try {
        const key = String(row.id);
        const approval = this.store.require<Job>("approval", key);
        const job = this.store.require<Job>("job", key);
        if (
          !job.evidence.length ||
          job.deadline <= this.store.now() ||
          this.store.get("hiddenTrace", job.traceId)
        )
          return [];
        const source = offline.check(job.source, ["read"], job.epoch);
        for (const evidence of job.evidence)
          offline.verify(this.store.require("evidence", evidence));
        return [
          {
            time: approval.due,
            source: source.origin,
            action: job.action,
            state: job.state,
            attempts: job.attempts,
            trace: job.traceId,
          },
        ];
      } catch {
        return [];
      }
    });
  }
  originals?: import("./originals.ts").Originals;
  readonly gateway?: Gateway;
  readonly dws?: DwsIngress;
  readonly delivery?: Delivery;
  readonly vault?: Vault;
  private readonly context = new AsyncLocalStorage<{
    origin?: string;
    traceId: string;
    source: string;
    parent: string;
  }>();
  constructor(readonly options: ArchiveOptions) {
    this.store = new Catalog(options.home, options.tenant, options.principal, options.now);
    this.registry = new Registry(this.store, options.verifyOnline, options.scopeValid);
    this.jobs = new Jobs(this.registry);
    this.usage = new UsageLedger(this.store, options.access);
    const models: Models = {
      invoke: async (purpose, body) => {
        const sender = options.modelSender;
        if (!sender || !options.enabled?.[purpose]) throw Error("unbound");
        const ctx = this.context.getStore();
        if (
          options.manualTarget &&
          (purpose === "privacy"
            ? !dwsGuard.getStore()?.()
            : purpose === "synthesis"
              ? ctx?.source !== "dream"
              : ctx?.source !== "manual" && !(ctx?.source === "dws" && dwsGuard.getStore()?.()))
        )
          throw Error("manual_only");
        const event: UsageEvent = {
          id: id(),
          traceId: ctx?.traceId ?? id(),
          parent: ctx?.parent,
          source: ctx?.origin ?? ctx?.source ?? (purpose === "privacy" ? "privacy" : "dream"),
          operation: purpose,
          purpose,
          requested: purpose === "route" ? "decision-model" : "qwen-plus",
          kind: "model",
          startedAt: this.store.now(),
          status: "failed",
          revision: 1,
          producer: "archive",
          event: id(),
          attempts: [],
        };
        try {
          if (
            (purpose === "split" || purpose === "route") &&
            dwsGuard.getStore() &&
            !dwsGuard.getStore()?.()
          )
            throw Error("evidence_or_permission");
          const response = await withOutbound(event, () => sender(purpose, body), this.store.now);
          event.status =
            response.result === undefined ||
            (purpose === "privacy" &&
              response.result !== "private" &&
              response.result !== "ordinary")
              ? "failed"
              : "success";
          const attempt = event.attempts.at(-1);
          if (attempt) {
            attempt.tokens = response.tokens;
            if (response.finish) attempt.finish = response.finish;
          }
          event.model = response.resolved;
          if (purpose === "synthesis" && response.finish === "length")
            throw new ContextError("LLM_ERROR", "Model output truncated / 模型输出截断", 422, {
              finish: "length",
            });
          if (purpose === "split" && response.finish === "length") throw Error("split_truncated");
          return response.result;
        } catch (error) {
          if (
            purpose === "synthesis" ||
            purpose === "privacy" ||
            error instanceof BudgetDenied ||
            (error instanceof Error &&
              ["split_truncated", "evidence_or_permission"].includes(error.message))
          )
            throw error;
          throw Error("service_failure");
        } finally {
          if (event.attempts.length) this.usage.record(event, pctxWriter);
          else if (event.status === "success") this.usage.gaps++;
        }
      },
    };
    this.router = new Router(
      this.jobs,
      models,
      options.enabled ?? { split: false, route: false, synthesis: false },
    );
    this.journal = new Journal(
      this.jobs,
      options.grant,
      models,
      options.dream ?? true,
      !!options.enabled?.synthesis,
    );
    if (options.remote)
      this.gateway = new Gateway(
        this.jobs,
        instrumentRemote(
          options.stages
            ? stageKnowledge(this.jobs, options.stages, options.remote, this.usage)
            : options.remote,
          this.usage,
          !!options.stages,
        ),
      );
    if (options.dws) this.dws = new DwsIngress(this.registry, options.dws);
    if (options.manifest) this.delivery = new Delivery(this.registry, options.manifest);
    if (options.keys) {
      this.vault = new Vault(this.registry, options.keys);
      this.vault.sweep();
    }
  }
  synthesize(
    inputs: {
      evidence: Evidence;
      text: string;
      origin?: string;
      family?: number;
      originalKey?: string;
    }[],
    traceId: string,
    references: { evidence: Evidence; text: string }[] = [],
    onAttempt?: (indices: number[]) => void,
  ) {
    return this.context.run({ source: "dream", traceId, parent: id() }, () =>
      this.journal.combine(inputs, references, onAttempt),
    );
  }
  declareDocument(object: string, final: boolean, taskEnded: boolean) {
    const delivery = this.delivery;
    const path = delivery?.manifest.entries?.get(object);
    if (!delivery || !path) throw Error("not_authorized");
    const { source, due } = delivery.declare(object, path, { final, taskEnded });
    const revision = delivery.evaluate(source);
    return {
      source,
      due,
      state: !revision ? "waiting" : final ? "review" : "draft",
      version: revision?.version,
    };
  }
  approveDocument(source: string, version: number, actor: string, until: number) {
    if (!this.delivery) throw Error("not_authorized");
    const revision = this.store.require<Revision>("revision", keyOf(source, version));
    const bytes = this.delivery.read(revision);
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.trim() || text.includes("\0")) throw Error("unsupported_document");
    return this.store.atomic(() => {
      const evidence = this.registry.evidence(revision, text, "document");
      return this.jobs.approve("knowledge", [evidence], revision.hash, actor, until);
    });
  }
  async sendDocument(key: string) {
    const { gateway, delivery, vault } = this;
    if (!gateway || !delivery) throw Error("unbound");
    const job = this.store.require<Job>("job", key);
    if (job.action !== "knowledge") throw Error("invalid_destination");
    const revision = this.store.require<Revision>("revision", keyOf(job.source, job.version));
    let copy: string | undefined;
    try {
      await gateway.send(key, () => {
        const bytes = delivery.read(revision);
        if (!vault) return bytes;
        copy = vault.save(
          revision,
          bytes,
          "snapshot",
          Math.min(job.deadline, this.store.now() + 600000),
        );
        return vault.read(copy, "snapshot");
      });
    } finally {
      if (copy && vault) vault.remove(copy);
    }
  }
  /** Independent of Dream. Never replay a sent/unknown job to recover its receipt. */
  drainHost?: () => Promise<void>;
  private checkedReconcile = false;
  async maintain() {
    this.vault?.sweep();
    if (isCaptureDisabledByEnv()) return;
    if (this.store.get("mode", "writer") === "readonly" || this.options.scopeValid?.() === false)
      return;
    this.delivery?.rescan();
    await this.originals?.drain();
    await this.drainHost?.();
    const gateway = this.gateway;
    if (!gateway) return;
    // Earlier versions left a review behind even after a successful retry.
    if (!this.checkedReconcile) {
      this.store.atomic(() => {
        const rows = this.store.db
          .prepare(
            "SELECT id FROM records WHERE kind='review' AND json_extract(value,'$.reason')='reconcile'",
          )
          .all();
        for (const row of rows) {
          const job = this.store.get<Job>("job", String(row.id));
          if (!job || (this.options.manualTarget && job.target !== this.options.manualTarget))
            continue;
          this.jobs.clearReconcile(job);
        }
      });
      this.checkedReconcile = true;
    }
    for (const job of this.store.all<Job>("job")) {
      if (this.options.scopeValid?.() === false) return;
      if (!["messages", "knowledge", "custom"].includes(job.action)) continue;
      if (this.options.manualTarget && job.target !== this.options.manualTarget) continue;
      try {
        if (job.state === "sent" && job.expires <= this.store.now()) this.jobs.claim(job.key);
        else if (job.state === "pending") {
          if (!this.options.manualTarget) await gateway.poll(job.key);
          else if (job.deadline <= this.store.now()) {
            this.store.atomic(() => {
              const active = this.store.require<Job>("job", job.key);
              if (active.state !== "pending") return;
              this.store.put("job", job.key, { ...active, state: "unknown" });
              if (!this.store.get("review", job.key))
                this.store.put("review", job.key, { source: job.source, reason: "reconcile" });
            });
          } else if ((this.store.get<number>("nextPoll", job.key) ?? 0) <= this.store.now()) {
            this.store.put("nextPoll", job.key, this.store.now() + 60000);
            await gateway.poll(job.key);
          }
        } else if (
          ["ready", "delay", "leased"].includes(job.state) &&
          job.due <= this.store.now()
        ) {
          if (job.action === "knowledge" && this.delivery && this.store.get("delivery", job.source))
            await this.sendDocument(job.key);
          else if (this.options.reloadPayload)
            await gateway.send(job.key, () => this.options.reloadPayload!(job));
        }
      } catch {
        this.store.atomic(() => {
          const current = this.store.require<Job>("job", job.key);
          if (current.state === "done" || current.state === "empty") return;
          if (!this.store.get("review", job.key))
            this.store.put("review", job.key, { source: job.source, reason: "reconcile" });
        });
      }
    }
    await gateway.cleanup();
  }
  close() {
    this.store.close();
  }
  async curateDaily(journal: string, segmentId: string, text: string) {
    const grant = this.options.dailyGrant;
    if (
      !grant ||
      !grant.rights.includes("retain") ||
      !grant.rights.includes("read") ||
      !grant.readers.includes(this.store.principal) ||
      grant.until <= this.store.now()
    )
      return;
    const anchor = keyOf(segmentId, 0);
    const item = this.store.atomic(() => {
      const { source } = this.registry.register("daily", keyOf(journal, anchor), grant);
      const rev = this.registry.revise(source, digest(text));
      const proof = this.registry.evidence(rev, text, anchor);
      this.store.put("dailyLink", keyOf(journal, anchor), { evidence: proof.key, hash: rev.hash });
      return proof;
    });
    await this.evaluate(item, text);
  }
  async evaluate(item: Evidence, text: string, rule: Rule = "infer") {
    const source = this.store.require<Source>("source", item.source).origin;
    const key = keyOf(item.key, rule, "v3.1");
    const span = this.store.atomic(
      () =>
        this.store.get<{ traceId: string; parent: string; source: string }>("trace", key) ??
        this.store.put("trace", key, { traceId: id(), parent: id(), source }),
    );
    this.store.put("traceSource", keyOf(item.source, span.traceId), {
      source: item.source,
      traceId: span.traceId,
    });
    const startedAt = this.store.now();
    const role = this.store.get<{ role?: string }>("hostOrigin", item.source)?.role;
    const origin =
      role === "assistant" ? "agent.assistant" : role === "user" ? "agent.user" : source;
    const result = await this.context.run({ ...span, origin }, () =>
      this.router.evaluate(item, text, rule),
    );
    for (const candidate of result)
      this.store.put("evidenceTrace", candidate.evidence, span.traceId);
    this.usage.record(
      {
        id: span.parent,
        traceId: span.traceId,
        source: origin,
        reasons: [...new Set(result.map((decision) => decision.reason))],
        startedAt,
        operation: rule,
        kind: "decision",
        status: result.some((item) => item.gate === "review")
          ? "review"
          : result.every((item) => item.gate === "skip")
            ? "skipped"
            : "success",
        producer: "archive",
        event: span.parent,
        revision: 1,
        attempts: [],
      },
      pctxWriter,
    );
    return result;
  }
  approveMessages(
    evidence: Evidence[],
    text: string,
    actor: string,
    until: number,
    dependency?: string,
  ) {
    if (!evidence.length) throw Error("invalid_approval");
    const original = this.registry.verify(evidence[0]);
    if (digest(text) !== original.hash) throw Error("changed");
    const messages = evidence.map((item) => {
      this.registry.verify(item, ["read", "messages"]);
      const decisions = this.store
        .all<import("./routing.ts").Decision>("decision")
        .filter((row) => row.evidence === item.key);
      if (decisions.some((row) => row.choice !== "B" || row.gate !== "candidate"))
        throw Error("review_required");
      if (!decisions.length && this.store.get("result", keyOf(item.key, "infer", "v3.1")))
        throw Error("select_individual_spans");
      const span = Array.from(text)
        .slice(...item.span)
        .join("");
      if (digest(span) !== item.hash) throw Error("changed");
      return span;
    });
    const payload = Buffer.from(JSON.stringify(messages));
    const job = this.jobs.approve("messages", evidence, digest(payload), actor, until, dependency);
    return { job, payload };
  }
}
export function usageForHome(
  home: string,
  cfg: PctxConfig,
  mode: string,
  params: URLSearchParams,
  span?: string,
) {
  if ((mode !== "summary" && mode !== "list" && mode !== "show") || (mode === "show" && !span))
    throw new ContextError(
      "INVALID_INPUT",
      "Use summary, list or show <id> / 请选择汇总、列表或明细",
      400,
    );
  const store = new Catalog(home, cfg.v3?.tenant ?? "local", cfg.v3?.principal ?? "local");
  try {
    return new UsageLedger(store, () => ({
      epoch: cfg.v3?.epoch ?? 1,
      detail: cfg.v3?.detail ?? true,
      aggregate: true,
    })).query(mode, params, span);
  } finally {
    store.close();
  }
}
