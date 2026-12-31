import { referenceIndex } from "./dream-ledger.ts";
import { access, classify, pathScopes, readPolicy, type Material } from "./source-policy.ts";
import {
  classified,
  hardRestriction,
  archiveRestriction,
  excludedFromArchive,
  matchesSensitive,
  personalSignal,
} from "./privacy.ts";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { eligibleName } from "./document-check.ts";
import { basename, extname, sep } from "node:path";
import type { ContextEngine } from "../engine/index.ts";
import { ContextError } from "../shared/index.ts";
import { dwsGuard, dwsPolicyKey, type DwsInput } from "./dws-cloud.ts";
import { dwsAuto, automation, resources } from "./permissions.ts";
import type { Archive } from "./runtime.ts";
import type { Evidence, Revision } from "./registry.ts";
import type { Decision } from "./routing.ts";
import type { Job } from "./jobs.ts";
import { keyOf, digest, id as newToken } from "./store.ts";
import { historicalMessages, type Range } from "./history.ts";
import type { DwsCommandRunner } from "../plugins/dingtalk-dws/runner.ts";

interface Plan {
  id: string;
  source: string;
  version: number;
  target: string;
  hash: string;
  file: string;
  until: number;
  decisions: Decision[];
  policy?: string;
}
function invalid(message: string): never {
  throw new ContextError("INVALID_INPUT", message, 400);
}
function input(file: string, home: string, limit: number) {
  let path: string;
  let text: string;
  try {
    path = realpathSync(file);
    if (
      lstatSync(file).isSymbolicLink() ||
      path.startsWith(realpathSync(home) + sep) ||
      ![".txt", ".md"].includes(extname(path).toLowerCase()) ||
      path.split(sep).some((s) => s.startsWith("."))
    )
      throw Error();
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = fstatSync(fd);
      if (!before.isFile() || before.size > limit || !before.size) throw Error();
      const bytes = readFileSync(fd);
      const after = fstatSync(fd);
      if (
        bytes.length !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        after.size !== before.size
      )
        throw Error();
      text = new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } finally {
      closeSync(fd);
    }
  } catch {
    return invalid(
      "Use a stable UTF-8 .txt or .md outside pctx home / 请选择稳定、非隐藏、未链接的 UTF-8 文本，大小上限 " +
        limit +
        " B",
    );
  }
  if (hardRestriction(text))
    return invalid("Sensitive or empty input / 空内容、私密数据或疑似凭据，已阻止发送");
  return { file: keyOf(path), hash: digest(text), text };
}
type Options = {
  sourceObject?: string;
  self?: boolean;
  model?: boolean;
  as?: "knowledge" | "memory";
  origin?: Evidence;
  recovery?: string;
};
type Bridge = { target: string; check(): void };

/** File plans are read-only. Eligible new curate entries may use an explicit automatic policy. */
export class ManualArchive {
  constructor(
    readonly archive: Archive,
    private bridge: Bridge,
    private engine: ContextEngine,
  ) {}
  private get store() {
    return this.archive.store;
  }
  private evidence(key: string) {
    return this.store.require<Evidence>("evidence", key);
  }
  private getPlan(id: string) {
    const plan = this.store.get<Plan>("manualPlan", id);
    if (!plan || plan.target !== this.bridge.target)
      return invalid("Unknown plan or target changed / 计划无效或目标已变更");
    return plan;
  }
  private select(plan: Plan, choice: string) {
    return plan.decisions
      .filter(
        (decision) =>
          decision.choice === choice &&
          decision.gate === "candidate" &&
          (this.store.get<{ state: string }>("knowledge", decision.evidence)?.state ?? "active") ===
            "active",
      )
      .map((decision) => this.evidence(decision.evidence));
  }
  private marker(plan: Plan) {
    const key = this.select(plan, "A")
      .map((e) => e.key)
      .sort()[0];
    return key ? "pctx-ref-" + key.slice(0, 24) : undefined;
  }
  async recover(id: string, path: string, approval?: string) {
    this.bridge.check();
    const plan = this.getPlan(id);
    const failed = plan.decisions[0];
    const refusal = () =>
      invalid("Ineligible or changed recovery / 原版、权限或失败状态不符合恢复条件");
    if (
      plan.decisions.length !== 1 ||
      failed.gate !== "review" ||
      ![
        "inference_or_validation",
        "split_parse",
        "split_structure",
        "unverified_span",
        "lost_context",
        "split_truncated",
        "service_failure",
        "context_overflow",
      ].includes(failed.reason)
    )
      return refusal();
    const proof = this.evidence(failed.evidence);
    const self = proof.self === "self";
    const parents = pathScopes(this.store, "manual", path);
    const limits = access(this.store, "manual", parents);
    const read = () => input(path, this.engine.stateStore.paths.home, 8192);
    const check = () => {
      const current = access(this.store, "manual", parents);
      const file = read();
      this.archive.registry.verify(proof, ["read", "retain", "split", "route"]);
      return (
        current.collect &&
        current.sync &&
        !current.private &&
        current.version === limits.version &&
        current.generation === limits.generation &&
        file.file === plan.file &&
        file.hash === plan.hash &&
        proof.hash === plan.hash &&
        proof.source === plan.source &&
        proof.version === plan.version &&
        proof.segment === keyOf("manual", "infer", self) &&
        !this.store.get("dwsLink", plan.source) &&
        !this.store.get("hostOrigin", plan.source) &&
        !this.store.all<Job>("job", plan.source).some((job) => job.version === plan.version)
      );
    };
    if (!check()) return refusal();
    const key = keyOf("recover", proof.key, plan.target);
    const scope = keyOf(
      key,
      limits.version,
      limits.generation,
      plan.id,
      this.engine.getConfig().bailian.memory.rules,
    );
    const previous = this.store.get<{ plan?: string }>("recoveryClaim", key);
    if (previous) return { state: previous.plan ? "complete" : "review", plan: previous.plan };
    if (!approval) {
      const ticket = newToken();
      this.store.put("recoveryTicket", ticket, { scope, until: this.store.now() + 300000 });
      return { ticket, reason: failed.reason, version: proof.version, self, delivery: false };
    }
    this.store.atomic(() => {
      const ticket = this.store.get<{ scope: string; until: number }>("recoveryTicket", approval);
      if (
        !ticket ||
        ticket.scope !== scope ||
        ticket.until <= this.store.now() ||
        !check() ||
        this.store.get("recoveryClaim", key)
      )
        return refusal();
      this.store.drop("recoveryTicket", approval);
      this.store.put("recoveryClaim", key, {});
    });
    const { file, text, hash } = read();
    if (hash !== plan.hash || !check()) return refusal();
    const decision = await classify(
      this.archive,
      this.engine.getConfig(),
      { source: "manual", object: file, parents },
      text,
      check,
    );
    if (!decision.allow || !decision.valid() || !check()) return refusal();
    const result = await dwsGuard.run(
      () => decision.valid() && check(),
      () => this.prepare(file, text, hash, { model: true, self, recovery: key }),
    );
    this.store.put("recoveryClaim", key, { plan: result.plan });
    return { state: "complete", plan: result.plan };
  }
  async plan(path: string, opts: Options) {
    this.bridge.check();
    if (
      !!opts.model === !!opts.as ||
      (opts.as && !["knowledge", "memory"].includes(opts.as)) ||
      (opts.as === "memory" && !opts.self)
    )
      return invalid(
        "Choose --allow-model or --as knowledge|memory. Memory requires --self / 请选择模型分流或指定目标，个人记忆需本人确认",
      );
    const parents = pathScopes(this.store, "manual", path);
    if (!access(this.store, "manual", parents).collect)
      return invalid("Collection disabled / 来源已停止采集");
    const { file, text, hash } = input(
      path,
      this.engine.stateStore.paths.home,
      opts.as === "knowledge" ? 1048576 : 8192,
    );

    const live = () => input(path, this.engine.stateStore.paths.home, 1048576).hash === hash;
    const decision = await classify(
      this.archive,
      this.engine.getConfig(),
      { source: "manual", object: file, parents },
      text,
      live,
    );
    if (!decision.allow) return invalid("Restricted by privacy policy / 隐私策略已暂停处理");
    return dwsGuard.run(decision.valid, () => this.prepare(file, text, hash, opts));
  }
  async autoDaily(
    text: string,
    self: boolean,
    permitted: () => boolean,
    material: Material = { source: "daily", object: digest(text) },
  ) {
    if (!permitted()) return;
    const decision = await classify(
      this.archive,
      this.engine.getConfig(),
      material,
      text,
      permitted,
    );
    if (!decision.allow) return;
    const valid = decision.valid;
    const cfg = this.engine.getConfig();
    if (automation(cfg) !== "auto" || archiveRestriction(text) || !valid()) return;
    const available = resources(cfg);
    if (!available.knowledge && !available.memory) return;
    const hash = digest(text);
    if (this.store.get("generatedKnowledge", hash)) return;
    const host = material.source.startsWith("agents.")
      ? this.store.get<{ evidence: string }>("hostMessage", material.object)
      : undefined;
    const origin = host ? this.evidence(host.evidence) : undefined;
    if (material.source.startsWith("agents.")) {
      if (origin && origin.hash !== hash) return;
      if (origin) this.archive.registry.verify(origin, ["read", "retain", "publish"]);
      self =
        origin?.self === "self" &&
        !!origin.speaker &&
        (!origin.subject || origin.speaker === origin.subject);
      if (!available.knowledge && !self) return;
    }
    const file = origin && self ? keyOf("daily", hash, origin.key) : keyOf("daily", hash);
    const proposal = await dwsGuard.run(valid, () =>
      this.prepare(file, text, hash, { model: true, self, origin, sourceObject: material.object }),
    );
    const p = this.getPlan(proposal.plan);
    if (!valid() || automation(this.engine.getConfig()) !== "auto") return;
    const targets = {
      knowledge: available.knowledge && !!this.select(p, "A").length,
      memory: self && available.memory && !!this.select(p, "B").length,
    };
    if (!targets.knowledge && !targets.memory) return;
    const result = await dwsGuard.run(valid, () => this.publish(p, text, targets, valid));
    if (valid() && decision.row.result === "ordinary") {
      const parents = [...(material.parents ?? []), decision.row.id];
      const limits = access(this.store, material.source, parents, material.sent);
      if (limits.sync && limits.dream !== "off" && !limits.private) {
        for (const job of this.store.all<Job>("job", p.source)) {
          if (job.version !== p.version || job.state !== "done") continue;
          this.store.put("dreamReceipt", job.key, {
            source: material.source,
            generation: limits.generation,
            parents,
            sent: material.sent,
          });
        }
      }
    }
    return result;
  }
  // Preview stores only a scoped digest and a short-lived one-use ticket.
  async backfill(
    paths: string[],
    destination: "knowledge" | "memory" | Range,
    token?: string,
    runner?: DwsCommandRunner,
  ) {
    this.bridge.check();
    const cfg = this.engine.getConfig();
    const permission = () => {
      const live = this.engine.getConfig();
      return keyOf(
        this.bridge.target,
        live.controls,
        readPolicy(this.store).version,
        live.bailian.memory.rules,
        live.bailian.memory.profileEnabled,
        live.scopes.default,
        live.v3,
        dwsPolicyKey(live),
      );
    };
    if (
      cfg.controls?.backfill !== "manual" ||
      cfg.scopes.default !== "default" ||
      !cfg.v3 ||
      cfg.v3.mode !== "shadow"
    )
      throw new ContextError("SCOPE_DENIED", "请先开启 --backfill manual，并使用非私密范围", 403);
    const policy = permission(),
      home = this.engine.stateStore.paths.home;
    const isDws = typeof destination !== "string";
    if (isDws ? paths.length : !paths.length || paths.length > 50)
      return invalid("请选择 1 至 50 个历史文件或一个钉钉时间窗");
    const checkFile = (path: string) => {
      const limits = access(this.store, "manual", pathScopes(this.store, "manual", path));
      if (!limits.sync || limits.private || readPolicy(this.store).privacy.semantic)
        return invalid("Review required / 请单独核实文件权限");
      if (!eligibleName(basename(path)) || matchesSensitive(basename(path), cfg))
        return invalid("文件名称或类型不允许补归档");
      const entry = input(path, home, destination === "memory" ? 8192 : 1048576);
      if (
        excludedFromArchive(entry.text, cfg) ||
        this.store.get("generatedKnowledge", entry.hash) ||
        (destination === "knowledge" && personalSignal.test(entry.text))
      )
        return invalid("存在受限、派生或混合内容，请单独复核");
      return { file: entry.file, hash: entry.hash, bytes: Buffer.byteLength(entry.text) };
    };
    const files = paths.map(checkFile);
    if (new Set(files.map((f) => f.hash)).size !== files.length)
      return invalid("请先移除同批重复文件");
    const rows = isDws
      ? await historicalMessages(this.engine.stateStore, this.archive, cfg, destination, runner)
      : [];
    const size = files.length + rows.length;
    const fingerprint = keyOf(
      policy,
      destination,
      files,
      rows.map((r) => [r.original.key, digest(r.text), r.self]),
    );
    const now = this.store.now(),
      kind = "backfillGrant";
    type Ticket = { fingerprint: string; until: number };
    if (!token) {
      const until = now + 15 * 60000;
      const grant = size ? newToken() : undefined;
      this.store.db
        .prepare("DELETE FROM records WHERE kind=? AND json_extract(value,'$.until')<=?")
        .run(kind, now);
      if (grant) this.store.put<Ticket>(kind, keyOf(grant), { until, fingerprint });
      return {
        state: "preview",
        destination,
        count: size,
        bytes:
          files.reduce((n, f) => n + f.bytes, 0) +
          rows.reduce((n, r) => n + Buffer.byteLength(r.text), 0),
        fingerprint,
        approval: grant,
        expires: grant ? new Date(until).toISOString() : undefined,
      };
    }
    const ticket = this.store.atomic(() => {
      const key = keyOf(token),
        prior = this.store.get<Ticket>(kind, key);
      if (
        !size ||
        !prior ||
        prior.until <= now ||
        prior.fingerprint !== fingerprint ||
        permission() !== policy
      )
        return invalid("补归档授权无效、内容已变更或预览已过期");
      this.store.drop(kind, key);
      return prior;
    });
    const current = () => this.store.now() < ticket.until && permission() === policy;
    const items = [];
    for (let i = 0; i < size; i++) {
      if (!current()) return invalid("权限已变更或批准已过期，请核对已提交任务");
      if (isDws) {
        const row = rows[i]!;
        const plan = await this.routeDws({ ...row, valid: () => current() && row.valid() }, true);
        items.push({
          index: i,
          plan,
          jobs: plan
            ? this.store
                .all<Job>("job", this.getPlan(plan).source)
                .map((j) => ({ id: j.key, state: j.state }))
            : undefined,
        });
      } else {
        const path = paths[i]!;
        if (keyOf(checkFile(path)) !== keyOf(files[i])) return invalid("原件已变更");
        const plan = await this.plan(path, { as: destination, self: destination === "memory" });
        if (!current() || keyOf(checkFile(path)) !== keyOf(files[i]))
          return invalid("原件或权限已变更");
        const status = await dwsGuard.run(current, () =>
          this.approve(plan.plan, path, {
            knowledge: destination === "knowledge",
            memory: destination === "memory",
          }),
        );
        items.push({ index: i, plan: plan.plan, jobs: "jobs" in status ? status.jobs : [] });
      }
    }
    return { state: "processed", count: size, items };
  }
  async autoDws(input: DwsInput) {
    return this.routeDws(input, false);
  }
  private async routeDws(input: DwsInput, backfill: boolean) {
    const cfg = this.engine.getConfig();
    const { text, original, kind } = input;
    const since = cfg.dingtalkArchive?.since;
    const policy = dwsPolicyKey(cfg);
    const version = readPolicy(this.store).version;
    const valid = () => {
      const live = this.engine.getConfig();
      if (
        !dwsAuto(live) ||
        policy !== dwsPolicyKey(live) ||
        version !== readPolicy(this.store).version ||
        matchesSensitive(text, live) ||
        !input.valid()
      )
        return false;
      this.archive.registry.verify(original, ["read", "retain"]);
      return true;
    };
    if (
      since === undefined ||
      !((backfill || input.sent >= since) && input.sent <= this.store.now()) ||
      !valid() ||
      archiveRestriction(text) ||
      this.store.get("generatedKnowledge", digest(text)) ||
      Buffer.byteLength(text) > 8192 ||
      /https?:\/\/\S+\?|pctx-ref-|pctx-v3:|内部机密|禁止转发|禁止外传|不外传|保密|机密/iu.test(text)
    )
      return;
    const decision = await classify(
      this.archive,
      cfg,
      {
        source: input.sourceName ?? "dingtalk.group",
        object: input.object,
        parents: input.parents,
        sent: input.sent,
      },
      text,
      valid,
    );
    if (!decision.allow) return;
    if (!backfill && decision.row.result === "ordinary")
      this.archive.cloudDream?.registerDws(input);
    const self =
      kind === "message" &&
      input.self &&
      original.self === "self" &&
      !!original.speaker &&
      (!original.subject || original.subject === original.speaker) &&
      !/(转述|转发|代拟|代写|他说|她说|同事说|[“”「」"]|引用|原话|^>|forwarded|quoted|said:)/imu.test(
        text,
      );
    const r = resources(cfg);
    if (!r.knowledge && !(r.memory && self)) return;
    return dwsGuard.run(valid, async () => {
      const document = kind !== "message";
      const file = document
        ? keyOf("dws-document", kind, input.object, input.parents)
        : keyOf("dws", kind, input.object, policy);
      const proposal = await this.prepare(
        file,
        text,
        digest(text),
        document ? { as: "knowledge" } : { model: true, self },
        input,
      );
      const p = this.getPlan(proposal.plan);
      if (!valid()) return;
      const targets = {
        knowledge: r.knowledge && !!this.select(p, "A").length,
        memory: self && r.memory && !!this.select(p, "B").length,
      };
      if (targets.knowledge || targets.memory) await this.publish(p, text, targets, valid);
      if (
        document &&
        input.sourceName &&
        input.parents?.length &&
        decision.row.result === "ordinary" &&
        valid()
      ) {
        const parents = [...input.parents, decision.row.id];
        const limits = access(this.store, input.sourceName, parents, input.sent);
        const job = this.store
          .all<Job>("job", p.source)
          .find((candidate) => candidate.version === p.version && candidate.action === "knowledge");
        if (job && limits.sync && limits.dream !== "off")
          referenceIndex(
            this.store,
            job,
            text,
            input.sourceName,
            limits.generation,
            "default",
            parents,
            input.sent,
          );
      }
      return proposal.plan;
    });
  }
  private async prepare(file: string, text: string, hash: string, opts: Options, dws?: DwsInput) {
    this.bridge.check();
    const { registry, options } = this.archive;
    if (opts.model && (!options.enabled?.split || !options.enabled.route))
      return invalid("Models disabled / 双模型未开启");
    const target = this.bridge.target;
    const { source } = registry.register(dws ? "dws" : "manual", keyOf(target, file), {
      onlineOnly: !!dws,
      rights: ["read", "retain", "split", "route", "search", "query", "publish", "messages"],
      target,
      readers: [this.store.principal],
      until: Number.MAX_SAFE_INTEGER,
    });
    if (dws)
      this.store.put("dwsLink", source, {
        original: dws.original.key,
        version: readPolicy(this.store).version,
        policy: dwsPolicyKey(this.engine.getConfig()),
      });
    const rev = registry.revise(
      source,
      hash,
      undefined,
      undefined,
      dws?.kind === "message" ? dws.original.key : "1",
    );
    const rule = opts.model ? "infer" : opts.as === "memory" ? "remember" : "formal";
    const origin = opts.origin ?? dws?.original;
    const actor = origin?.speaker ?? keyOf(target, this.store.principal);
    if (opts.origin)
      this.store.put("hostOrigin", source, {
        evidence: opts.origin.key,
        object: opts.sourceObject,
        role: opts.origin.speaker === "assistant" ? "assistant" : "user",
      });
    const evidence = registry.evidence(
      rev,
      text,
      keyOf("manual", rule, !!opts.self, ...(opts.recovery ? [opts.recovery] : [])),
      undefined,
      opts.self
        ? { speaker: actor, subject: origin ? undefined : actor, self: "self" }
        : { speaker: origin?.speaker, self: origin?.self === "other" ? "other" : "unknown" },
    );
    if (!origin && opts.self && rule !== "formal")
      this.archive.native?.noteInterest(evidence, text);
    const verify = dwsGuard.getStore();
    if (rule === "infer") {
      if (origin?.hash === hash) this.store.put("knowledgeParent", origin.key, evidence.key);
      if (opts.sourceObject && !opts.origin && !dws)
        this.store.put("dailyKnowledge", keyOf(target, opts.sourceObject, hash), evidence.key);
    }
    const decisions = verify
      ? await classified.run({ original: text, valid: verify }, () =>
          this.archive.evaluate(evidence, text, rule),
        )
      : await this.archive.evaluate(evidence, text, rule);
    this.bridge.check();
    registry.current(rev);
    const policy = keyOf(
      this.engine.getConfig().bailian.memory.rules,
      ...(readPolicy(this.store).version ? [readPolicy(this.store).version] : []),
    );
    const id = keyOf(evidence.key, decisions, target, policy);
    const plan = this.store.put<Plan>("manualPlan", id, {
      id,
      source,
      version: rev.version,
      target,
      hash,
      file,
      policy,
      until: this.store.now() + 15 * 60000,
      decisions,
    });
    return {
      ...this.status(id),
      plan: id,
      preview: plan.decisions.map((d) => {
        const [start, end] = this.evidence(d.evidence).span;
        return {
          choice: d.choice,
          gate: d.gate,
          reason: d.reason,
          span: [start, end],
          text: Array.from(text).slice(start, end).join(""),
        };
      }),
      knowledgeReference: this.marker(plan),
    };
  }
  status(id?: string) {
    this.bridge.check();
    const cfg = this.engine.getConfig();
    const details = (p: Plan) => ({
      plan: p.id,
      version: p.version,
      expires: new Date(p.until).toISOString(),
      decisions: p.decisions.map((d) => ({
        choice: d.choice,
        gate: d.gate,
        reason: d.reason,
        span: this.evidence(d.evidence).span,
      })),
      jobs: this.store
        .all<Job>("job", p.source)
        .filter(
          (j) =>
            j.version === p.version &&
            j.target === p.target &&
            j.evidence.some((k) => p.decisions.some((d) => d.evidence === k)),
        )
        .map((j) => ({
          id: j.key,
          destination: j.action === "knowledge" ? "knowledge" : "memory",
          state: j.state,
          attempts: j.attempts,
        })),
    });
    if (id) return details(this.getPlan(id));
    return {
      mode: automation(cfg),
      dream: this.archive.cloudDream?.status(),
      route: !!this.archive.options.enabled?.route,
      split: !!this.archive.options.enabled?.split,
      memory: !!(
        cfg.bailian.memory.libraryId &&
        cfg.bailian.memory.userId &&
        cfg.bailian.memory.obsProjectId
      ),
      knowledge: !!(
        cfg.bailian.knowledge.agentId &&
        cfg.bailian.knowledge.indexId &&
        cfg.bailian.knowledge.categoryId
      ),
      plans: this.store
        .all<Plan>("manualPlan")
        .filter((p) => p.target === this.bridge.target)
        .sort((a, b) => b.until - a.until)
        .slice(0, 20)
        .map(details),
    };
  }
  async approve(
    id: string,
    path: string,
    targets: { memory: boolean; knowledge: boolean; profile?: boolean },
  ) {
    this.bridge.check();
    const p = this.getPlan(id);
    const { file, hash, text } = input(path, this.engine.stateStore.paths.home, 1048576);
    if (file !== p.file || hash !== p.hash || p.until <= this.store.now())
      return invalid("File changed or approval expired / 原件已变更或批准窗口已过期");
    const version = readPolicy(this.store).version;
    return dwsGuard.run(
      () => readPolicy(this.store).version === version,
      () => this.publish(p, text, targets),
    );
  }
  private async publish(
    p: Plan,
    text: string,
    targets: { memory: boolean; knowledge: boolean; profile?: boolean },
    valid?: () => boolean,
  ) {
    const id = p.id;
    this.bridge.check();
    const current = this.engine.getConfig();
    if (matchesSensitive(text, current)) return invalid("已命中本地敏感词");
    const cfg = current.bailian;
    if (
      p.policy !==
      keyOf(
        cfg.memory.rules,
        ...(readPolicy(this.store).version ? [readPolicy(this.store).version] : []),
      )
    )
      return invalid("Rules changed. Re-plan / 记忆规则已变更，请重新生成计划");
    const kb = this.select(p, "A"),
      mem = this.select(p, "B");
    // A paused fact destination must not suppress independently eligible knowledge or profiles.
    if (valid && targets.memory && current.controls?.facts === "manual") {
      const points = Array.from(text);
      const profileOnly =
        cfg.memory.profileEnabled &&
        mem.every((e) => personalSignal.test(points.slice(...e.span).join("")));
      if (!profileOnly) {
        this.store.put("review", keyOf("fact", p.id), {
          source: p.source,
          plan: p.id,
          reason: "fact_approval_required",
        });
        targets = { ...targets, memory: false };
        if (!targets.knowledge) return this.status(p.id);
      }
    }
    if (
      (!targets.knowledge && !targets.memory && !targets.profile) ||
      (targets.knowledge &&
        (!kb.length ||
          !cfg.knowledge.indexId ||
          !cfg.knowledge.agentId ||
          !cfg.knowledge.categoryId)) ||
      ((targets.memory || targets.profile) &&
        (!mem.length ||
          !cfg.memory.userId ||
          !cfg.memory.libraryId ||
          (targets.memory && !cfg.memory.obsProjectId)))
    )
      return invalid("No eligible selection or target / 请选择已配置且有明确候选的目标库");
    const { registry, jobs, gateway } = this.archive;
    if (!gateway) throw Error("unbound");
    const actor = valid ? "auto-policy" : this.store.principal;
    const until = this.store.now() + 24 * 3600000;
    const sends = this.store.atomic(() => {
      const rev = this.store.require<Revision>("revision", keyOf(p.source, p.version));
      registry.current(rev);
      const approved: { job: Job; payload: Buffer }[] = [];
      const points = Array.from(text);
      if (targets.knowledge) {
        const slices = kb.map((item) => {
          const part = points.slice(...item.span).join("");
          if (digest(part) !== item.hash) throw Error("changed");
          return part;
        });
        const payload = Buffer.from(slices.join("\n\n") + "\n\n" + this.marker(p) + "\n");
        const slot = keyOf(p.source, p.version, p.target);
        const previous = this.store.get<string>("manualKnowledge", slot);
        const job = jobs.approve("knowledge", kb, digest(payload), actor, until);
        if (previous && previous !== job.key)
          return invalid("该版本已有知识投递计划，请核对原任务");
        this.store.put("manualKnowledge", slot, job.key);
        approved.push({ job, payload });
      }
      if (targets.memory || targets.profile) {
        const delivery = this.archive.approveMessages(mem, text, actor, until);
        if (!this.archive.native) throw Error("unavailable");
        this.archive.native.prepare(
          delivery.job,
          delivery.payload,
          !!valid,
          targets.profile,
          targets.memory,
        );
        approved.push(delivery);
      }
      return approved;
    });
    for (const { job, payload } of sends) {
      this.bridge.check();
      await gateway.send(job.key, () => {
        if (valid && !valid()) throw Error("invalidated");
        return payload;
      });
      const pending = this.store.require<Job>("job", job.key);
      if (pending.state === "pending") await gateway.poll(job.key).catch(() => undefined);
    }
    return this.status(id);
  }
}
