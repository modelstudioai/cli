import {
  dreamBody,
  dreamItem,
  dreamPayload as payload,
  recoveredLayout,
  dreamStats,
  type Layout,
  type DreamOutput,
  type Exposure,
} from "./dream-reuse.ts";
import { pathScopes, scopeId } from "./source-policy.ts";
import { episode, knowledgeSupport, knowledgeView, recallPassages } from "./knowledge.ts";
import { events, lineage, role, unsupported } from "./dream-proof.ts";
import { ContextError } from "../shared/index.ts";
import { lstatSync, realpathSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import type { ContextEngine } from "../engine/context-engine.ts";
import type { Archive } from "./runtime.ts";
import type { Job } from "./jobs.ts";
import type { Evidence, Source } from "./registry.ts";
import { digest, id, keyOf } from "./store.ts";
import { policy as hostPolicy, hostGrant } from "./host-policy.ts";
import { agentSource, access, classify, chatSince } from "./source-policy.ts";
import {
  externalChatReference,
  archiveRestriction,
  excludedFromArchive,
  personalSignal,
} from "./privacy.ts";

import {
  type Note,
  type Run,
  type Step,
  type Input,
  type Index,
  beginRun,
  endRun,
  owned,
  deliveryView,
  history,
  recordNote,
  reconsiderSupport,
  covered,
  legacyCoverage,
  groupTopics,
  groupBasis as basisOf,
  traceGroup,
  evidenceKey,
  factHashes,
  sharedTopic,
  independent,
  originalFact,
  mixed,
} from "./dream-ledger.ts";

import { automation, dwsChannel, targetOf } from "./permissions.ts";
import { dwsGuard, type DwsInput } from "./dws-cloud.ts";
import type { Reference } from "./gateway.ts";
function chatGrant(cfg: import("../shared/index.ts").PctxConfig, direct: boolean) {
  const archive = cfg.dingtalkArchive;
  return keyOf(
    cfg.plugins["dingtalk-dws"],
    archive?.mode,
    archive?.since,
    direct ? archive?.direct : archive?.groups,
  );
}
type Review = {
  id: string;
  kind: "conflict" | "update";
  grant: string;
  refs: string[];
  documents: string[];
  synthesis: string;
  claims: string[];
  layout?: Layout;
  until: number;
  expires: number;
  slot?: string;
  previous?: string;
  at: number;
  claimKey: string;
};
type TextChecks = ReturnType<import("./store.ts").Catalog["textChecks"]>;
interface Origin {
  grant: string;
  notes: string[];
  documents?: string[];
}
function unsafe(text: string, cfg: import("../shared/index.ts").PctxConfig, capture = false) {
  return (
    (capture ? archiveRestriction(text) : excludedFromArchive(text, cfg)) ||
    Buffer.byteLength(text) > 8192 ||
    externalChatReference(text) ||
    /(?:scope\s*:\s*private|derived:\s*true)|pctx-ref-|(?:^|\n)### |(?:不(?:要|得)外传|禁止上传|仅限本地|私密|密码[：:])|https?:\/\/\S+[?&]/imu.test(
      text,
    )
  );
}

/** Only original entries captured at the trusted curate hook can enter a cloud batch.
 * A journal scan, timestamp, pasted segment id or plugin event alone never grants access. */
function equivalentClaim(claim: string) {
  return claim
    .trim()
    .replace(/[。]$/u, "")
    .replace(/必须采用|须使用|必须使用/gu, "必须使用")
    .replace(/缺省情况下|默认情况下/gu, "默认情况下");
}
import { originalTurn, templateKey } from "./origin.ts";
import { isTransientProcessStatement } from "./routing.ts";
function transientClaim(claim: string) {
  if (
    originalTurn(claim) !== claim ||
    isTransientProcessStatement(claim) ||
    /^(?:当前进度|本轮执行|本次运行|截至今日|已过期|仅本次|本次临时|worker_done\b|CI run #)/iu.test(
      claim.trim(),
    )
  )
    return true;
  return (
    /(?:任务(?:号|编号)?\s*[#：:]?\s*\d+|测试(?:全部)?通过|部署完成|已部署|流水线(?:成功|完成)|进度\s*\d+%|本次已|今天已|tests? passed|deployment completed)/iu.test(
      claim,
    ) || /^(?:已完成|正在|待发布|已上线|已合并|已提交|已验收|已通过)/u.test(claim)
  );
}

function unchanged(group: Input[]) {
  const prior = new Set(
    group.filter((item) => item.note.reason === "insufficient").map((item) => item.root),
  );
  return prior.size > 0 && group.every((item) => item.event || prior.has(item.root));
}

export class CloudDream {
  constructor(
    private archive: Archive,
    private engine: ContextEngine,
    private target: string,
  ) {}
  private get store() {
    return this.archive.store;
  }
  private policy() {
    const cfg = this.engine.getConfig();
    if (targetOf(cfg) !== this.target) return;
    const auth = cfg.dream.autoKnowledge,
      kb = cfg.bailian.knowledge;
    if (
      !auth ||
      cfg.scopes.default !== "default" ||
      auth.target !== this.target ||
      !cfg.dream.enabled ||
      !cfg.dream.synthesisEnabled ||
      !cfg.bailian.enabled ||
      !cfg.models ||
      !kb.indexId ||
      !kb.categoryId ||
      !kb.agentId ||
      !this.archive.options.enabled?.synthesis ||
      !this.archive.registry.scopeValid() ||
      this.store.get("mode", "writer") === "readonly"
    )
      return;
    return {
      grant: keyOf(auth.target, auth.since),
      since: auth.since,
    };
  }
  enabled() {
    return !!this.policy();
  }
  status() {
    const cfg = this.engine.getConfig().dream;
    const policy = this.policy();
    const states: Record<string, number> = {};
    const jobs = new Set<string>();
    if (policy)
      for (const row of this.store.all<Note>("dreamNote")) {
        if (row.grant !== policy.grant) continue;
        const state = row.state;
        states[state] = (states[state] ?? 0) + 1;
        if (row.job) jobs.add(row.job);
      }
    return {
      local: cfg.enabled,
      cron: cfg.cron,
      autoKnowledge: !!policy,
      since: policy?.since,
      notes: states,
      jobs: [...jobs]
        .map((key) => this.store.require<Job>("job", key))
        .sort((a, b) => b.due - a.due)
        .slice(0, 20)
        .map(({ key, state, attempts }) =>
          this.store.get("dreamOutput", key)
            ? { key, ...deliveryView(this.archive.registry, key, this.target) }
            : { key, state, attempts },
        ),
    };
  }
  filteredDaily() {
    const policy = this.policy();
    if (!policy) return;
    this.store.atomic(() => {
      const count = this.store.get<number>("dreamFiltered", policy.grant) ?? 0;
      this.store.put("dreamFiltered", policy.grant, count + 1);
    });
  }
  validateDaily(journal: string, segment: string, text: string) {
    if (unsafe(text, this.engine.getConfig(), true) || !/^[a-f0-9-]{36}$/u.test(segment))
      return false;
    return !!this.read({ journal, segment, hash: digest(text) }, true);
  }
  register(journal: string, segment: string, text: string, host?: string) {
    const policy = this.policy(),
      at = this.store.now();
    if (
      !policy ||
      at < policy.since ||
      unsafe(text, this.engine.getConfig()) ||
      isTransientProcessStatement(text) ||
      !/^[a-f0-9-]{36}$/u.test(segment)
    )
      return;
    const hash = digest(text);
    if (this.store.get("generatedKnowledge", hash) || personalSignal.test(text)) return;
    const sourceName = host ? agentSource(host) : "daily";
    const key = keyOf(policy.grant, sourceName, hash);
    if (this.store.get("dreamNote", key) || this.store.get("dreamNote", keyOf(policy.grant, hash)))
      return;
    const parents = [keyOf(this.store.scope, sourceName, segment, hash, [])];
    const limits = access(this.store, sourceName, parents);
    if (!limits.sync || limits.dream === "off") return;
    const note: Note = {
      key,
      journal,
      segment,
      parents,
      grant: policy.grant,
      hash,
      at,
      state: "waiting",
      sourceName,
      generation: limits.generation,
      mode: limits.dream === "reference" ? "reference" : "active",
      host,
    };
    if (this.read(note)) recordNote(this.store, note);
  }
  registerDws(input: DwsInput) {
    const policy = this.policy(),
      cfg = this.engine.getConfig();
    const sourceName = input.sourceName;
    if (
      !policy ||
      !sourceName ||
      input.kind !== "message" ||
      !input.parents?.length ||
      input.sent < policy.since ||
      !input.valid()
    )
      return;
    const direct = sourceName === "dingtalk.direct";
    if (input.sent < (chatSince(this.store, cfg, sourceName) ?? Infinity)) return;
    // A legacy journal grant alone cannot authorize a chat for synthesis.
    if (cfg.dingtalkArchive?.[direct ? "direct" : "groups"]?.mode !== "auto") return;
    const parents = [
      ...input.parents,
      keyOf(this.store.scope, sourceName, input.object, digest(input.text), input.parents),
    ];
    const limits = access(this.store, sourceName, parents, input.sent);
    const text = input.text.trim();
    if (
      !limits.sync ||
      limits.dream === "off" ||
      limits.private ||
      unsafe(text, cfg) ||
      personalSignal.test(text)
    )
      return;
    this.archive.registry.verify(input.original, ["read", "retain"]);
    const audience = keyOf("chat", input.parents, direct ? input.original.speaker : undefined);
    const hash = digest(text),
      key = keyOf(policy.grant, audience, input.original.key, hash);
    const note: Note = {
      key,
      journal: "dws",
      segment: input.object,
      reply: input.reply,
      message: input.message,
      hash,
      grant: policy.grant,
      at: this.store.now(),
      state: "waiting",
      sourceName,
      generation: limits.generation,
      parents,
      audience,
      evidence: input.original.key,
      auth: chatGrant(cfg, direct),
      sent: input.sent,
      mode: limits.dream === "reference" ? "reference" : "active",
    };
    recordNote(this.store, note, text);
  }
  private async collectHosts(grant: string, since: number, preview: boolean, run?: Run) {
    const transient = new Map<string, Note>();
    for (const item of this.store.all<{
      object: string;
      grant: string;
      at: number;
      confirmation?: string;
    }>("dreamHostQueue")) {
      const { object, at } = item;
      const row = this.store.get<{
        host: string;
        project?: string;
        parents: string[];
        text: string;
        evidence: string;
        role: string;
      }>("hostMessage", object);
      if (
        !row ||
        originalTurn(row.text) !== row.text ||
        row.role !== (item.confirmation ? "assistant" : "user") ||
        at < since
      ) {
        if (run) this.noteReason(run, "before_discovery_invalid_origin");
        if (!preview) this.store.drop("dreamHostQueue", object);
        continue;
      }
      try {
        const cfg = this.engine.getConfig();
        const sourceName = agentSource(row.host);
        if (this.store.containsDwsCopy(row.text)) {
          if (run) this.noteReason(run, "before_discovery_dws_copy");
          continue;
        }
        const limits = access(this.store, sourceName, row.parents);
        const valid = () => {
          const evidence = this.store.require<Evidence>("evidence", row.evidence);
          this.archive.registry.verify(evidence, ["read", "retain"]);
          return (
            evidence.hash === digest(row.text) &&
            this.policy()?.grant === grant &&
            hostGrant(this.store, this.engine.getConfig(), row.host, row.text, true) === item.grant
          );
        };
        if (
          !valid() ||
          !limits.sync ||
          limits.dream === "off" ||
          personalSignal.test(row.text) ||
          unsafe(row.text, cfg) ||
          isTransientProcessStatement(row.text) ||
          this.store.get("generatedKnowledge", digest(row.text))
        ) {
          if (run) this.noteReason(run, "before_discovery_policy_or_risk");
          continue;
        }
        const decision = await classify(
          this.archive,
          cfg,
          { source: sourceName, object, parents: row.parents },
          row.text,
          valid,
          preview,
        );
        if (!decision.allow || decision.row.result !== "ordinary" || !decision.valid()) {
          if (run) this.noteReason(run, "before_discovery_privacy");
          continue;
        }
        const hash = digest(row.text),
          key = item.confirmation
            ? keyOf(grant, object, item.confirmation, hash)
            : keyOf(grant, sourceName, hash);
        if (
          this.store.get("dreamNote", keyOf(grant, hash)) ||
          this.store.get("dreamNote", key) ||
          transient.has(key)
        ) {
          if (run) this.noteReason(run, "before_discovery_duplicate");
          continue;
        }
        const note: Note = {
          key,
          journal: "agent",
          segment: object,
          hash,
          grant,
          at,
          state: "waiting",
          sourceName,
          generation: access(this.store, sourceName, [...row.parents, decision.row.id]).generation,
          parents: [...row.parents, decision.row.id],
          host: row.host,
          evidence: row.evidence,
          originalRight: this.store
            .require<Source>(
              "source",
              this.store.require<Evidence>("evidence", row.evidence).source,
            )
            .rights.includes("synthesis")
            ? "synthesis"
            : "publish",
          auth: item.grant,
          confirmation: item.confirmation,
          mode: item.confirmation || limits.dream === "reference" ? "reference" : "active",
          audience: row.project ?? keyOf("project", row.parents.at(-2)),
        };
        if (!preview) recordNote(this.store, note);
        transient.set(key, preview ? note : this.store.require<Note>("dreamNote", key));
      } catch {
        if (run) this.noteReason(run, "before_discovery_unavailable");
        if (!preview) this.store.put("review", object, { reason: "host_dream_unavailable" });
      } finally {
        if (!preview) this.store.drop("dreamHostQueue", object);
      }
    }
    return [...transient.values()];
  }
  private read(
    note: Pick<Note, "journal" | "segment" | "hash"> & Partial<Note>,
    capture = false,
    checks?: TextChecks,
  ) {
    try {
      const cfg = this.engine.getConfig();
      if (note.journal !== "dws" && this.store.hasDwsRevision(note.hash)) return;
      if (!capture) {
        const source = note.sourceName ?? "daily";
        const limits = access(this.store, source, note.parents, note.sent);
        if (
          !limits.sync ||
          limits.dream !== (note.confirmation ? "active" : (note.mode ?? "active")) ||
          limits.generation !== (note.generation ?? 0) ||
          limits.private
        )
          return;
        if (note.evidence) {
          const proof = this.store.require<Evidence>("evidence", note.evidence);
          const right = note.journal === "agent" ? (note.originalRight ?? "publish") : "summary";
          this.archive.registry.verify(
            proof,
            note.confirmation ? ["read", "retain"] : ["read", "retain", right],
          );
          let text: string | undefined;
          if (note.journal === "dws") {
            const chat = source === "dingtalk.direct" ? "private" : "group";
            const row = this.store.get<{ evidence: string; blocked?: boolean; kind: string }>(
              "message",
              proof.segment,
            );
            if (
              !row ||
              !note.auth ||
              !note.sent ||
              !note.audience ||
              row.blocked ||
              row.evidence !== proof.key ||
              row.kind !== chat ||
              (note.sent ?? 0) < (chatSince(this.store, cfg, source) ?? Infinity) ||
              chatGrant(cfg, chat === "private") !== note.auth ||
              !dwsChannel(cfg, chat, note.sent!, "message")
            )
              return;
            text = this.store.get<{ body: string }>("dreamBody", note.key!)?.body;
          } else if (note.journal === "agent" && note.host) {
            const row = this.store.get<{ role: string; text: string; evidence: string }>(
              "hostMessage",
              note.segment,
            );
            if (
              !note.auth ||
              !note.audience ||
              row?.role !==
                (note.confirmation && note.mode === "reference" ? "assistant" : "user") ||
              row.evidence !== proof.key ||
              proof.hash !== note.hash ||
              hostGrant(this.store, cfg, note.host, row.text, true) !== note.auth
            )
              return;
            text = row.text;
          }
          if (text && note.journal === "agent" && this.store.containsDwsCopy(text)) return;
          if (!text || digest(text) !== note.hash) return;
          // Only memoize the pure content predicate after re-reading the
          // source, grant, evidence, privacy verdict and copy restrictions.
          const safe = checks
            ? checks.check(
                keyOf("dream-text-v1", cfg.controls?.sensitiveTerms, text),
                () => !unsafe(text, cfg),
              )
            : !unsafe(text, cfg);
          return safe ? text : undefined;
        }
      }
      if (!/^daily\/\d{4}-\d{2}-\d{2}\.md$/u.test(note.journal)) return;
      const md = this.engine.mdStore;
      const path = join(md.paths.home, note.journal);
      if (lstatSync(md.paths.dailyDir).isSymbolicLink() || !lstatSync(path).isFile()) return;
      const doc = md.loadDocument(path);
      if (
        doc.scope !== "default" ||
        doc.frontmatter.kind !== "daily" ||
        doc.frontmatter.superseded_by ||
        (doc.frontmatter.valid_until &&
          !(Date.parse(doc.frontmatter.valid_until) > this.store.now()))
      )
        return;
      const matches = doc.body
        .split(/^### /mu)
        .filter((chunk) => chunk.includes("segmentId: " + note.segment));
      if (matches.length !== 1) return;
      const [title, meta, blank, ...body] = matches[0].split("\n");
      const text = body.join("\n").trim();
      const host = meta?.match(/ \| source: agent:([\w.-]+)(?: \||$)/u)?.[1];
      if (!capture && note.sourceName && host !== note.host) return;
      if (host) {
        const policy = hostPolicy(this.store, host, this.engine.getConfig());
        const limits = access(this.store, agentSource(host));
        if (
          !policy.chat ||
          !limits.sync ||
          (!capture && limits.dream === "off") ||
          !["auto", "manual"].includes(policy.mode)
        )
          return;
      }
      if (
        blank !== "" ||
        !title ||
        !meta ||
        unsafe(title, this.engine.getConfig()) ||
        // Only the generated UUID can accidentally resemble a phone number.
        // Keep source, files and the exact segment binding subject to validation.
        unsafe(
          meta.replace(
            /^(> scope: default \| segmentId: )[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?= \| source: )/u,
            "$1uuid",
          ),
          this.engine.getConfig(),
        ) ||
        unsafe(text, this.engine.getConfig(), capture) ||
        this.store.containsDwsCopy(text) ||
        digest(text) !== note.hash ||
        !meta.startsWith("> scope: default | segmentId: " + note.segment + " | source: ") ||
        !/ \| source: (cli|agent:[\w.-]+)(?: \| files: .*)?$/u.test(meta)
      )
        return;
      return text;
    } catch {
      return;
    }
  }
  publicClaims(matches?: (text: string) => boolean, checks?: TextChecks) {
    if (!this.policy()) return [];
    const claims: import("./recall.ts").Item[] = [];
    // Keep one SQLite read snapshot for this synchronous pass. The final
    // transaction opens a fresh pass and rechecks every origin.
    for (const row of this.store.db
      .prepare("SELECT value FROM records WHERE kind='ref'")
      .iterate()) {
      const ref = JSON.parse(String(row.value)) as Reference;
      if (
        ref.kind !== "knowledge" ||
        (matches && !this.store.get<string[]>("dreamClaims", ref.key)?.some(matches))
      )
        continue;
      claims.push(...this.projectClaims(ref, checks));
    }
    return claims;
  }
  projectReferences(
    host: string,
    project: string,
    matches?: (text: string) => boolean,
    checks?: TextChecks,
    mode: "automatic" | "lookup" = "automatic",
  ) {
    const grant = this.policy()?.grant;
    const results: import("./recall.ts").Item[] = [];
    if (!grant) return results;
    const cfg = this.engine.getConfig();

    for (const note of this.store.all<Note>("dreamNote")) {
      if (note.grant !== grant || !note.evidence || note.confirmation || note.state === "excluded")
        continue;

      if (note.journal !== "dws" || !note.audience) continue;
      const proof = this.store.get<Evidence>("evidence", note.evidence);
      if (!proof) continue;
      const audience = this.store.get<Source>("source", proof.source)?.recallAudience;
      if (
        !audience ||
        audience.project !== project ||
        audience.host !== host ||
        audience.epoch !== cfg.v3?.epoch ||
        audience.audience !== note.audience
      )
        continue;
      try {
        this.archive.registry.verify(proof, ["read", "retain", "summary", "query"]);
        const text = this.read(note);
        if (!text || proof.hash !== digest(text)) continue;

        const facts = knowledgeView(
          this.archive.registry,
          proof,
          text,
          mode === "lookup" ? "lookup" : "archive",
        );
        if (facts) {
          for (const passage of recallPassages(facts, mode)) {
            const member = passage.focus ?? passage.members[0];
            if (matches && !(mode === "lookup" && member.event) && !matches(passage.text)) continue;
            results.push({
              fact: {
                event: member.event,
                kind: member.kind,
                at: member.at,
                until: proof.until,
                span: member.span,
                scope: member.fields.scope ? member.quote.slice(...member.fields.scope) : undefined,
                effective: member.fields.effective
                  ? member.quote.slice(...member.fields.effective)
                  : undefined,
                gaps: ["scope", "effective", "reason"].filter((field) => !member.fields[field]),
                truncated: passage.text.length > 800,
                parts: passage.members.map(({ kind, state, span }) => ({ kind, state, span })),
              },
              text: passage.text,
              source: "dws",
              ref: "pctx-ref-" + proof.key,
              score: 0,
              decision: passage.decision,
            });
          }
        } else results.push({ text, source: "dws", ref: "pctx-ref-" + proof.key, score: 0 });
      } catch {
        continue;
      }
    }
    results.push(...this.publicClaims(matches, checks));
    return results;
  }
  readMarker?: (marker: string, remote: string) => Promise<string[]>;
  private verified(ref: Reference, repair?: Layout) {
    const store = this.store;
    const origin = store.require<Origin>("dreamOrigin", ref.source);
    if (
      ref.kind !== "knowledge" ||
      ref.target !== this.target ||
      !origin.notes.length ||
      (origin.documents?.length &&
        !origin.documents.every((job) =>
          this.index().some((entry) => {
            if (entry.job !== job || !entry.parents?.length) return false;
            const grant = access(store, entry.source, entry.parents, entry.sent);
            return (
              grant.sync &&
              !grant.private &&
              grant.generation === entry.generation &&
              entry.parents.some(
                (parent) =>
                  store.get<{ result: string }>("privacyRecord", parent)?.result === "ordinary",
              ) &&
              entry.parents.every((parent) => {
                const verdict = store.get<{ result: string }>("privacyRecord", parent);
                return !verdict || verdict.result === "ordinary";
              })
            );
          }),
        )) ||
      origin.grant !== this.policy()?.grant ||
      deliveryView(this.archive.registry, ref.key, this.target).state !== "done" ||
      keyOf(store.get("ref", keyOf(ref.key, ref.remote))) !== keyOf(ref)
    )
      throw Error("inactive");
    const output = store.require<DreamOutput>("dreamOutput", ref.key);
    const proof = store.require<Evidence>("evidence", output.evidence);
    const claims = store.require<string[]>("dreamClaims", ref.key);
    const job = store.require<Job>("job", ref.key);
    const rev = store.require<{ hash: string }>("revision", keyOf(proof.source, proof.version));
    if (
      proof.hash !== rev.hash ||
      proof.key !== keyOf(proof.source, proof.version, proof.segment, proof.span, proof.hash) ||
      !claims.length ||
      new Set(claims).size !== claims.length ||
      claims.some((c) => unsafe(c, this.engine.getConfig()) || personalSignal.test(c))
    )
      throw Error("invalid_claim");
    if (
      !this.archive.gateway?.visible(ref) ||
      !store.require<Source>("source", proof.source).rights.includes("query")
    )
      throw Error("inactive");
    const layout = output.layout ??
      repair ??
      store.get<Layout>("dreamLayout", ref.key) ?? { format: "footer-v1" as const };
    const body = dreamBody(claims, origin.notes, layout);
    if (proof.hash !== digest(body) || digest(payload(body, proof)) !== job.payload)
      throw Error("layout");
    return claims.map((c) => dreamItem(proof.key, c));
  }
  private shareStamp(ref: Reference, host: string, project: string) {
    const store = this.store;
    return keyOf(
      "share-v1",
      store.scope,
      ref,
      host,
      project,
      this.policy()?.grant,
      store.get("hostGeneration", host),
      store.get("hostInstall", host),
      store.get("hostRevision", host),
    );
  }
  private permitted(note: Note, preview = false) {
    try {
      const policy = this.policy();
      if (
        !policy ||
        note.grant !== policy.grant ||
        !note.sourceName ||
        !Number.isFinite(note.sent ?? note.at) ||
        (note.sent ?? note.at) < policy.since
      )
        return false;
      if (note.mode !== "reference" && note.mode !== "active") return false;
      if (note.confirmation && note.mode !== "reference") return false;
      return this.reusableNote(note, preview, true);
    } catch {
      return false;
    }
  }
  private knowledgeKey(note: Note) {
    return (
      note.evidence ??
      (note.journal.startsWith("daily/")
        ? this.store.get<string>("dailyKnowledge", keyOf(this.target, note.segment, note.hash))
        : undefined)
    );
  }
  private validOrigins(notes: Note[]) {
    return (
      notes.length > 0 &&
      new Set(notes.map((note) => note.grant)).size === 1 &&
      notes.every(
        (note) =>
          this.permitted(note) &&
          (!this.knowledgeKey(note) ||
            note.mode === "reference" ||
            knowledgeSupport(this.archive.registry, this.knowledgeKey(note)!) !== false),
      )
    );
  }
  private claimIssue(claim: string, cited: Input[]) {
    const issue = unsupported(claim, cited);
    if (issue) return issue;
    // Context may constrain a claim, but a proposal or unresolved question
    // cannot be its affirmative evidence, even in a mixed message.
    const confirmed = cited.map((item) => {
      const key = this.knowledgeKey(item.note);
      const proof = key ? this.store.get<Evidence>("evidence", key) : undefined;
      const facts = proof ? knowledgeView(this.archive.registry, proof, item.text) : undefined;
      if (!facts) return item;
      return {
        ...item,
        text: facts
          .filter((fact) => !fact.review && fact.state === "active")
          .map((fact) => fact.quote)
          .join("\n"),
      };
    });
    if (confirmed.some((item) => !item.text)) return "insufficient_origin";
    return unsupported(claim, confirmed);
  }
  private reusableNote(
    note: Note,
    preview = false,
    allowConfirmation = false,
    checks?: TextChecks,
  ) {
    const finding = note.parents?.at(-1);
    if (!finding || note.state === "excluded" || (note.confirmation && !allowConfirmation))
      return false;
    const proof = note.evidence
      ? this.store.require<Evidence>("evidence", note.evidence)
      : undefined;
    const parents = note.parents!.slice(0, -1);
    const hash = note.journal === "dws" ? proof?.hash : note.hash;
    if (!hash || finding !== keyOf(this.store.scope, note.sourceName, note.segment, hash, parents))
      return false;
    // Only collectHosts can supply an unwritten preview finding. It has just
    // classified this exact revision locally and accepted an ordinary verdict.
    if (!preview) {
      const decision = this.store.get<{
        result: string;
        hash: string;
        source: string;
        epoch: number;
        target: string;
      }>("privacyRecord", finding);
      if (
        decision?.result !== "ordinary" ||
        decision.hash !== hash ||
        decision.source !== note.sourceName ||
        decision.epoch !== this.engine.getConfig().v3?.epoch ||
        decision.target !== this.target
      )
        return false;
    }
    if (!this.read(note, false, checks)) return false;
    if (!proof) return !note.confirmation && note.journal.startsWith("daily/");
    return note.journal === "agent" || note.journal === "dws";
  }
  projectClaims(ref: Reference, checks?: TextChecks) {
    try {
      const origin = this.store.get<Origin>("dreamOrigin", ref.source);
      if (
        !origin?.notes.every((id) => {
          const note = this.store.require<Note>("dreamNote", id);
          return note.grant === origin.grant && this.reusableNote(note, false, false, checks);
        })
      )
        return [];
      return this.verified(ref);
    } catch {
      return [];
    }
  }
  private owner() {
    if (!this.archive.options.access?.().detail || !this.policy())
      throw Error("Dream unavailable / 无权管理归纳知识");
  }
  reuseInventory() {
    return this.engine.recallRead(() => this.inventory());
  }
  private inventory() {
    this.owner();
    const entries = [];
    for (const ref of this.store.all<Reference>("ref")) {
      const output = this.store.get<DreamOutput>("dreamOutput", ref.key);
      if (!output || ref.target !== this.target || ref.kind !== "knowledge") continue;
      let state = "blocked";
      let sourcesReusable = false;
      try {
        this.verified(ref);
        state = "verified";
        const origin = this.store.require<Origin>("dreamOrigin", ref.source);
        sourcesReusable = origin.notes.every((key) => {
          const note = this.store.require<Note>("dreamNote", key);
          return note.grant === origin.grant && this.reusableNote(note);
        });
      } catch (e) {
        if (
          e instanceof Error &&
          e.message === "layout" &&
          !output.layout &&
          !this.store.get("dreamLayout", ref.key)
        )
          state = "missing_layout";
      }
      const origin = this.store.get<Origin>("dreamOrigin", ref.source);
      const sources = [
        ...new Set(
          origin?.notes.map((n) => this.store.get<Note>("dreamNote", n)?.sourceName ?? "daily"),
        ),
      ];
      // A mixed request is not proof that a particular conclusion used both
      // channels. Count only validated per-claim inline citations.
      const layout = output.layout ?? this.store.get<Layout>("dreamLayout", ref.key);
      const jointClaims =
        state === "verified" && sourcesReusable && layout?.format === "inline-v1"
          ? layout.citations.filter((ids) => {
              return mixed(ids.map((key) => this.store.require<Note>("dreamNote", key)));
            }).length
          : undefined;
      entries.push({
        jointClaims,
        job: ref.key,
        state,
        sourcesReusable,
        sources,
        count: this.store.get<string[]>("dreamClaims", ref.key)?.length ?? 0,
      });
    }
    return entries;
  }
  async repairLayout(job: string) {
    this.owner();
    const store = this.store;
    const ref = store.all<Reference>("ref").find((r) => r.key === job && r.kind === "knowledge");
    if (!ref || !this.readMarker) throw Error("Unavailable / 无可核验的知识");
    try {
      this.verified(ref);
      return "verified";
    } catch (e) {
      if (!(e instanceof Error && e.message === "layout")) return "blocked";
    }
    const output = store.require<DreamOutput>("dreamOutput", job);
    if (output.layout || store.get("dreamLayout", job)) return "blocked";
    const chunks = await this.readMarker("pctx-ref-" + output.evidence.slice(0, 24), ref.remote);
    return store.atomic(() => {
      this.owner();
      const origin = store.require<Origin>("dreamOrigin", ref.source);
      const claims = store.require<string[]>("dreamClaims", job);
      const layout = recoveredLayout(claims, origin.notes, chunks);
      if (!layout) return "missing_layout";
      try {
        this.verified(ref, layout);
      } catch {
        return "mismatch";
      }
      store.put("dreamLayout", job, layout);
      return "repaired";
    });
  }
  manageReuse(action: string, args: string[]) {
    this.owner();
    const store = this.store;
    if (action === "usage" && !args.length)
      return {
        stats: dreamStats(store),
        entries: this.reuseInventory(),
        recent: store
          .all<Exposure>("dreamExposure")
          .filter(
            (e) =>
              e.returned &&
              e.project === keyOf("project", store.scope, realpathSync(process.cwd())),
          )
          .sort((a, b) => b.at - a.at)
          .slice(0, 50)
          .map(
            ({
              at,
              trace,
              ref,
              host,
              channel,
              written,
              received,
              injected,
              cited,
              agentCited,
              agentUsed,
              used,
            }) => ({
              at,
              trace,
              ref,
              host,
              channel,
              written,
              received,
              injected,
              cited,
              agentCited,
              agentUsed,
              used,
            }),
          ),
      };
    const [job, host, path] = args;
    const invalid = () => Error("Invalid Dream scope or feedback / 归纳范围或反馈无效");
    if (action === "feedback") {
      const [trace, ref, event] = args;
      if (args.length !== 3 || !["injected", "cited", "used"].includes(event)) throw invalid();
      return store.atomic(() => {
        const id = keyOf(trace, ref);
        const row = store.require<Exposure>("dreamExposure", id);
        if (
          !row.returned ||
          row.ref !== ref ||
          row.project !== keyOf("project", store.scope, realpathSync(process.cwd())) ||
          (event === "injected" && row.channel !== "automatic")
        )
          throw invalid();
        store.put("dreamExposure", id, { ...row, [event]: true });
        return { confirmed: event };
      });
    }
    if (!["share", "unshare"].includes(action) || args.length !== 3 || !isAbsolute(path))
      throw invalid();
    const cwd = realpathSync(path),
      project = keyOf("project", store.scope, cwd);
    const key = keyOf(job, host, project);
    return store.atomic(() => {
      if (action === "unshare") {
        store.drop("dreamShare", key);
        return { shared: false };
      }
      const source = agentSource(host);
      const rights = access(store, source, [
        ...pathScopes(store, source, cwd),
        scopeId(store, source, host, cwd),
      ]);
      const ref = store.all<Reference>("ref").find((r) => r.key === job && r.kind === "knowledge");
      if (
        !ref ||
        !lstatSync(cwd).isDirectory() ||
        !store.get("hostInstall", host) ||
        !hostPolicy(store, host, this.engine.getConfig()).chat ||
        !rights.collect ||
        rights.private
      )
        throw invalid();
      this.verified(ref);
      store.put("dreamShare", key, this.shareStamp(ref, host, project));
      if (!this.projectClaims(ref).length) throw invalid();
      return { shared: true };
    });
  }
  checkUpload(source: string) {
    if (
      this.store.get("dreamOrigin", source) &&
      !this.valid(this.store.require<Source>("source", source))
    )
      throw Error("stale_dream");
  }
  valid(row: Source) {
    const origin = this.store.get<Origin>("dreamOrigin", row.source);
    if (!origin || row.origin !== "daily" || origin.grant !== this.policy()?.grant) return false;
    if (
      origin.documents?.length &&
      !origin.documents.every((job) => this.index().some((entry) => entry.job === job))
    )
      return false;
    return this.validOrigins(origin.notes.map((key) => this.store.require<Note>("dreamNote", key)));
  }

  private currentReview(row: Review) {
    if (!this.archive.options.access?.().detail || this.policy()?.grant !== row.grant) return false;
    if (row.slot && this.store.get("dreamHead", row.slot) !== row.previous) return false;
    if (row.previous && !this.visible(row.previous)) return false;
    if (
      row.claims.some(
        (claim) => unsafe(claim, this.engine.getConfig()) || personalSignal.test(claim),
      )
    )
      return false;
    const notes = row.refs.flatMap((key) => this.store.get<Note>("dreamNote", key) ?? []);
    if (notes.length !== row.refs.length || !this.validOrigins(notes)) return false;
    const inputs = lineage(
      events(
        notes
          .filter((note) => note.mode === "active")
          .map((note) => ({ note, text: this.read(note)! })),
      ),
    );
    const layout = row.layout;
    if (
      row.claims.length &&
      (layout?.format !== "inline-v1" ||
        row.claims.some((claim, index) => {
          const cited = inputs.filter((item) => layout.citations[index]?.includes(item.note.key));
          return (
            cited.length !== layout.citations[index]?.length ||
            !independent(cited) ||
            this.claimIssue(claim, cited)
          );
        }))
    )
      return false;
    return (
      independent(inputs) &&
      !!sharedTopic(inputs) &&
      row.documents.every((job) => this.index().some((item) => item.job === job)) &&
      notes.every(
        (note) =>
          note.grant === row.grant && (note.mode === "reference" || note.state === "review"),
      )
    );
  }
  reviews() {
    if (!this.archive.options.access?.().detail || !this.policy()) return [];
    return this.store
      .all<Review>("dreamReview")
      .filter((row) => this.currentReview(row))
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        at: row.at,
        expires: row.expires,
        state: "pending",
        before: row.previous
          ? this.store.get<string[]>("dreamClaims", row.previous)?.join(" · ")
          : undefined,
        after: row.claims.join(" · "),
        evidence: row.refs.map((key) => key.slice(0, 12)),
      }));
  }
  async decide(key: string, action: string, expires: number) {
    const { gateway, registry } = this.archive;
    const denied = () =>
      new ContextError("SCOPE_DENIED", "Stale review / 审核已过期或证据不可用", 403);
    if (!gateway) throw denied();
    const delivery = this.store.atomic(() => {
      if (
        (this.store.get<{ until: number }>("dreamLock", this.target)?.until ?? 0) > this.store.now()
      )
        throw denied();
      const row = this.store.get<Review>("dreamReview", key);
      if (!row || !this.currentReview(row) || expires !== row.expires) throw denied();
      const notes = row.refs
        .map((id) => this.store.require<Note>("dreamNote", id))
        .filter((note) => note.mode !== "reference");
      if (action === "renew") {
        if (row.until <= this.store.now()) throw denied();
        this.archive.journal.review(row.synthesis);
        const renewed = Math.min(row.until, this.store.now() + 900000);
        this.store.put("dreamReview", key, { ...row, expires: renewed });
        for (const note of notes) this.store.put("dreamNote", note.key, { ...note, due: renewed });
        return;
      }
      if (action === "reject") {
        for (const note of notes)
          this.store.put("dreamNote", note.key, { ...note, state: "excluded", reason: "rejected" });
        this.store.drop("dreamReview", key);
        this.store.put("dreamCandidate", key, {
          state: "rejected",
          refs: row.refs,
          at: this.store.now(),
        });
        return;
      }
      if (
        action !== "approve" ||
        !row.claims.length ||
        row.expires <= this.store.now() ||
        this.store.get("dreamClaim", row.claimKey) ||
        (row.slot && this.store.get("dreamReplacing", row.slot))
      )
        throw denied();
      const proposal = this.archive.journal.review(row.synthesis);
      const layout: Layout = row.layout ?? { format: "footer-v1" };
      const summary = dreamBody(row.claims, row.refs, layout);
      const { source } = registry.register("daily", keyOf("approval", key, row.synthesis), {
        target: this.target,
        readers: [this.store.principal],
        onlineOnly: true,
        until: row.until,
        rights: ["read", "retain", "publish", "query", "search"],
      });
      this.store.put<Origin>("dreamOrigin", source, {
        grant: row.grant,
        notes: row.refs,
        documents: row.documents,
      });
      const result = registry.evidence(registry.revise(source, digest(summary)), summary, key);
      this.store.put("derived", result.key, { refs: proposal.refs });
      const bytes = payload(summary, result);
      const job = this.archive.jobs.approve(
        "knowledge",
        [result],
        digest(bytes),
        this.store.principal,
        row.expires,
      );
      this.store.put("dreamOutput", job.key, { evidence: result.key, layout });
      this.store.put("dreamClaim", row.claimKey, job.key);
      this.store.put("dreamClaims", job.key, row.claims);
      for (const claim of row.claims)
        this.store.put("generatedKnowledge", digest(claim.trim()), true);
      if (row.slot) {
        this.store.put("dreamReplacing", row.slot, job.key);
        this.store.put("dreamReplacement", job.key, { slot: row.slot, previous: row.previous });
      }
      for (const note of notes)
        this.store.put("dreamNote", note.key, { ...note, state: "submitted", job: job.key });
      this.store.put("dreamCandidate", key, {
        state: "submitted",
        refs: row.refs,
        at: this.store.now(),
        job: job.key,
        synthesis: row.synthesis,
      });
      this.store.drop("dreamReview", key);
      return { job, bytes, source };
    });
    if (!delivery) return action === "reject" ? "rejected" : "pending";
    const { job, bytes, source } = delivery;
    const valid = () =>
      !!this.archive.options.access?.().detail &&
      this.valid(this.store.require<Source>("source", source)) &&
      expires > this.store.now();
    await dwsGuard.run(valid, () => gateway.send(job.key, () => bytes));
    if (this.store.require<Job>("job", job.key).state === "pending") await gateway.poll(job.key);
    return this.store.require<Job>("job", job.key).state;
  }
  history(latest = false) {
    const auth = this.archive.options.access?.();
    const policy = this.policy();
    if (!auth?.detail || !this.archive.registry.scopeValid() || !policy)
      throw Error("Dream history unavailable / 无权查看归纳历史");
    return history(this.archive.registry, this.target, auth.epoch, policy.grant, latest);
  }
  due(now: number) {
    const grant = this.policy()?.grant;
    return (
      !!grant &&
      !this.store.get("dreamPause", grant) &&
      this.store
        .all<Note>("dreamNote")
        .some((row) => row.grant === grant && row.state === "delay" && (row.due ?? Infinity) <= now)
    );
  }
  lookup?: (
    term: string,
    kind: "knowledge" | "memory",
  ) => Promise<{ key: string; content: string }[]>;
  private visible(key: string) {
    const ref = this.store.all<Reference>("ref").find((row) => row.key === key);
    return !!ref && ref.target === this.target && this.archive.gateway?.visible(ref);
  }
  private index() {
    return this.store.all<Index>("dreamReference").filter((row) => {
      const limits = access(this.store, row.source, row.parents, row.sent);
      return (
        limits.sync &&
        !limits.private &&
        row.audience === "default" &&
        (!row.parents?.length ||
          this.store.get<{ result: string }>("privacyRecord", row.parents.at(-1)!)?.result ===
            "ordinary") &&
        limits.dream !== "off" &&
        limits.generation === row.generation &&
        this.visible(row.job)
      );
    });
  }
  private noteReason(run: Run, reason: string, amount = 1) {
    run.reasons[reason] = (run.reasons[reason] ?? 0) + amount;
  }
  async run(
    preview: boolean,
    _legacyLimit: number,
    window?: string,
    retry = false,
  ): Promise<{
    state: string;
    count: number;
    job?: string;
    jointCandidates?: number;
    duplicateBySource?: Record<string, number>;
    legacyBySource?: Record<string, number>;
    coveredBySource?: Record<string, number>;
  }> {
    const policy = this.policy();
    if (!policy || !this.archive.gateway) return { state: "disabled", count: 0 };
    const run = preview
      ? undefined
      : beginRun(this.store, this.target, this.engine.getConfig().v3!.epoch, window);
    if (!preview && !run) return { state: "claimed", count: 0 };
    if (run) run.grant = policy.grant;
    const snapshot = this.store.all<Note>("dreamNote").map((note) => note.key);
    const heartbeat = run
      ? setInterval(() => {
          try {
            this.store.atomic(() => {
              if (!owned(this.store, run)) return;
              this.store.put("dreamLock", run.target, {
                owner: run.id,
                until: this.store.now() + 300000,
              });
              this.store.put("dreamRun", run.id, run);
            });
          } catch {
            /* Expired leases fail the outbound guard. */
          }
        }, 60000)
      : undefined;
    try {
      if (run && !retry)
        this.store.atomic(() => {
          const count = this.store.get<number>("dreamFiltered", policy.grant);
          if (count) {
            this.noteReason(run, "before_discovery_journal", count);
            this.store.put("dreamRun", run.id, run);
            this.store.drop("dreamFiltered", policy.grant);
          }
        });
      const transient = retry
        ? []
        : await this.collectHosts(policy.grant, policy.since, preview, run);
      const active: Input[] = [],
        references: Note[] = [];
      const now = this.store.now();
      const index = this.index();
      const pendingNotes = snapshot
        .flatMap((key) => this.store.get<Note>("dreamNote", key) ?? [])
        .concat(transient)
        .filter((note) => note.grant === policy.grant)
        .sort((left, right) => left.at - right.at || left.key.localeCompare(right.key));
      const queue = retry
        ? pendingNotes
        : reconsiderSupport(pendingNotes, (note) => {
            const state = knowledgeSupport(this.archive.registry, note.evidence!);
            if (state === undefined) return;
            return state && this.permitted(note, preview);
          });
      if (run)
        for (const [position, note] of queue.entries()) {
          if (note === pendingNotes[position]) continue;
          this.store.put("dreamNote", note.key, note);
          this.noteReason(run, "support_changed");
        }
      // Rebuild from current authorization and revisions on every pass. A review
      // or pending delivery can reserve evidence but cannot certify coverage.
      const legacyBySource: Record<string, number> = {};
      const coveredBySource: Record<string, number> = {};
      const reserved = new Set<string>();
      const prior = new Map<string, Note[]>();
      for (const note of queue) {
        if (
          note.mode === "reference" ||
          !["submitted", "review", "processing", "paused", "delay"].includes(note.state)
        )
          continue;
        if (note.state === "delay" && (note.due ?? Infinity) <= now) continue;
        if (retry && note.state === "review") continue;
        const rows = prior.get(note.hash) ?? [];
        rows.push(note);
        prior.set(note.hash, rows);
      }
      for (const note of queue) {
        if (note.state === "submitted" || note.state === "linked" || note.state === "excluded")
          continue;
        if (run) {
          run.counts.discovered++;
          const source = note.sourceName ?? "daily";
          run.sources[source] = (run.sources[source] ?? 0) + 1;
        }
        if (retry && note.state === "waiting" && note.mode !== "reference") continue;
        const expired =
          note.state === "review" &&
          (["expired", "interrupted", "truncated", "invalid_format", "invalid_evidence"].includes(
            note.reason ?? "",
          ) ||
            (["update", "conflict"].includes(note.reason ?? "") && (note.due ?? Infinity) <= now));
        if (
          note.state !== "waiting" &&
          !(note.state === "delay" && (note.due ?? Infinity) <= now) &&
          !(retry && expired)
        ) {
          if (run) {
            const held = "prior_" + note.state;
            this.noteReason(run, held);
            const step = traceGroup(run, [note], "queue", held);
            if (step) {
              const known = [
                "expired",
                "interrupted",
                "truncated",
                "invalid_format",
                "invalid_evidence",
                "conflict",
                "update",
                "temporary",
                "denied",
                "receipt_pending",
                "oversized",
              ];
              step.checks.push(
                "prior/" + (note.reason && known.includes(note.reason) ? note.reason : "unknown"),
              );
            }
          }
          continue;
        }
        if (!this.permitted(note, preview && transient.includes(note))) {
          if (run) {
            this.noteReason(run, "invalid_grant_or_revision");
            traceGroup(run, [note], "policy", "invalid_grant_or_revision");
            this.store.put("dreamNote", note.key, {
              ...note,
              state: "excluded",
              reason: "invalid_grant_or_revision",
            });
          }
          continue;
        }
        if (note.mode === "reference") {
          references.push(note);
          continue;
        }
        const text = this.read(note);
        const knowledgeKey = this.knowledgeKey(note);
        const proof = knowledgeKey ? this.store.get<Evidence>("evidence", knowledgeKey) : undefined;
        const eventFacts = proof && text ? episode(this.archive.registry, proof, text) : undefined;
        if (
          knowledgeKey &&
          (!proof || knowledgeSupport(this.archive.registry, knowledgeKey) === false)
        ) {
          if (run) {
            this.noteReason(run, "inactive_fact");
            traceGroup(run, [note], "filter", "inactive_fact");
          }
          continue;
        }
        if (
          text &&
          (originalTurn(text) !== text ||
            !text.split(/[。；;\n]/u).some((line) => {
              const part = line.replace(/^【[^】]+】/u, "").trim();
              return (
                part && !transientClaim(part) && !this.store.get("generatedKnowledge", digest(part))
              );
            }))
        ) {
          if (run) {
            this.noteReason(run, "transient");
            traceGroup(run, [note], "filter", "transient");
            this.store.put("dreamNote", note.key, {
              ...note,
              state: "excluded",
              reason: "transient",
            });
          }
          continue;
        }
        if (!text || personalSignal.test(text) || this.store.get("generatedKnowledge", note.hash)) {
          if (run) {
            const reason = text ? "derived_or_personal" : "invalid_grant_or_revision";
            this.noteReason(run, reason);
            traceGroup(run, [note], "filter", reason);
            this.store.put("dreamNote", note.key, { ...note, state: "excluded", reason });
            if (note.journal === "dws") this.store.drop("dreamBody", note.key);
          }
          continue;
        }

        const key = evidenceKey({ note, text });
        let previous: string | undefined;
        for (const hash of factHashes(text)) {
          for (const candidate of prior.get(hash) ?? []) {
            const original = this.permitted(candidate) && this.read(candidate);
            if (!original || evidenceKey({ note: candidate, text: original }) !== key) continue;
            if (
              candidate.state === "submitted" &&
              candidate.job &&
              this.visible(candidate.job) &&
              deliveryView(this.archive.registry, candidate.job, this.target).state === "done"
            )
              previous = candidate.job;
            else reserved.add(key);
          }
        }
        const match = previous
          ? { job: previous }
          : index.find((entry) => covered(text, entry.hashes));
        if (match) {
          const source = note.sourceName ?? "daily";
          coveredBySource[source] = (coveredBySource[source] ?? 0) + 1;
          if (run) {
            run.coveredBySource = coveredBySource;
            this.store.put("dreamNote", note.key, {
              ...note,
              state: "linked",
              job: match.job,
              reason: "covered",
            });
            this.store.put("dreamLink", keyOf(note.key, match.job), {
              note: note.key,
              job: match.job,
            });
            run.counts.linked++;
            this.noteReason(run, "covered");
            traceGroup(run, [note], "coverage", "covered");
          }
          continue;
        }
        if (index.some((entry) => legacyCoverage(text, entry.hashes))) {
          // Legacy matches remain local until the document is reindexed or withdrawn.
          const source = note.sourceName ?? "daily";
          legacyBySource[source] = (legacyBySource[source] ?? 0) + 1;
          if (run) {
            run.legacyBySource = legacyBySource;
            this.noteReason(run, "legacy_coverage");
            traceGroup(run, [note], "coverage", "legacy_coverage");
            if (
              note.state === "waiting" &&
              !["insufficient", "legacy_coverage"].includes(note.reason ?? "")
            )
              this.store.put("dreamNote", note.key, { ...note, reason: "legacy_coverage" });
          }
          continue;
        }
        const kind = role(text);
        if (kind === "relay" || kind === "receipt") {
          if (run) {
            this.noteReason(run, kind);
            traceGroup(run, [note], "filter", kind);
            this.store.put("dreamNote", note.key, { ...note, state: "excluded", reason: kind });
          }
          continue;
        }
        active.push({ note, text, episodeKey: eventFacts?.handle });
      }
      const duplicates: Note[] = [];
      // Resolve lineage before limiting history so a bridge cannot create new roots.
      const groups = groupTopics(active, duplicates, reserved).map((group) => {
        const old = group.filter((item) => item.note.reason === "insufficient");
        if (old.length <= 32 || unchanged(group)) return group;
        const deferred = new Set(old.slice(0, -32));
        if (run) {
          traceGroup(
            run,
            [...deferred].map((item) => item.note),
            "queue",
            "history_limit",
          );
          this.noteReason(run, "history_limit", deferred.size);
        }
        return group.filter((item) => !deferred.has(item));
      });
      const eligible = groups.flat();
      const duplicateBySource: Record<string, number> = {};
      for (const note of duplicates) {
        const source = note.sourceName ?? "daily";
        duplicateBySource[source] = (duplicateBySource[source] ?? 0) + 1;
        if (run) traceGroup(run, [note], "filter", "duplicate");
        if (
          run &&
          note.state === "waiting" &&
          !["insufficient", "duplicate"].includes(note.reason ?? "")
        )
          this.store.put("dreamNote", note.key, { ...note, reason: "duplicate" });
      }
      const jointCandidates = groups.filter(
        (group) => independent(group) && mixed(group.map((item) => item.note)) && !unchanged(group),
      ).length;
      if (run) run.counts.jointCandidates = jointCandidates;
      const details = {
        ...(jointCandidates ? { jointCandidates } : {}),
        ...(Object.keys(legacyBySource).length ? { legacyBySource } : {}),
        ...(duplicates.length ? { duplicateBySource } : {}),
        ...(Object.keys(coveredBySource).length ? { coveredBySource } : {}),
      };
      if (!run) return { state: "preview", count: eligible.length, ...details };
      const incidents = new Set(eligible.flatMap((item) => (item.event ? [item.event.id] : [])));
      if (incidents.size) run.counts.incidents = incidents.size;
      const copies = eligible.filter((item) => !item.event && item.root !== item.note.key).length;
      if (copies) run.counts.relatedCopies = copies;
      if (duplicates.length) {
        run.duplicateBySource = duplicateBySource;
        this.noteReason(run, "duplicate", duplicates.length);
      }
      run.counts.eligible = eligible.length;
      for (const { note } of eligible) {
        if (note.reason === "duplicate" || note.reason === "legacy_coverage") {
          note.reason = undefined;
          this.store.put("dreamNote", note.key, note);
        }
        const source = note.sourceName ?? "daily";
        run.eligibleBySource![source] = (run.eligibleBySource![source] ?? 0) + 1;
      }
      let result: { state: string; count: number; job?: string } = {
        state: "waiting",
        count: eligible.length,
      };
      const outcomes = new Set<string>();
      for (const group of groups) {
        if (!independent(group) || unchanged(group)) {
          const why = unchanged(group)
            ? "unchanged_evidence"
            : group.some((item) => item.event)
              ? "incident_only"
              : group.length < 2
                ? "single_evidence"
                : group.some((item) => item.root !== item.note.key)
                  ? "same_origin"
                  : "insufficient";
          traceGroup(
            run,
            group.map((item) => item.note),
            basisOf(group),
            why,
          );
          this.noteReason(run, why, group.length);
          for (const { note } of group) {
            const source = note.sourceName ?? "daily";
            run.waitingBySource![source] = (run.waitingBySource![source] ?? 0) + 1;
          }
          continue;
        }
        if (!owned(this.store, run)) break;
        const batch = group;
        if (this.store.get("dreamPause", policy.grant)) {
          this.noteReason(run, "domain_paused", batch.length);
          traceGroup(
            run,
            batch.map((item) => item.note),
            basisOf(batch),
            "domain_paused",
          );
          result = { state: "paused", count: eligible.length };
          break;
        }
        const relatedRefs: Input[] = [];
        for (const note of references) {
          if (relatedRefs.length >= 2) break;

          if (
            note.confirmation &&
            !batch.some(
              (input) =>
                input.note.segment === note.confirmation &&
                input.note.host === note.host &&
                input.note.parents?.at(-2) === note.parents?.at(-2),
            )
          )
            continue;
          const original = this.read(note);
          if (
            !original ||
            personalSignal.test(original) ||
            this.store.get("generatedKnowledge", note.hash)
          )
            continue;
          const fragment = note.confirmation
            ? original
            : original
                .split(/[。！？\n]/u)
                .find(
                  (part) =>
                    part.length >= 4 &&
                    part.length <= 240 &&
                    !!sharedTopic([...batch, { note, text: part }]),
                );
          if (
            fragment &&
            ![...batch, ...relatedRefs].some(
              (item) => originalFact(item.text) === originalFact(fragment),
            )
          )
            relatedRefs.push({ note, text: fragment });
        }
        run.counts.references += relatedRefs.length;
        for (const ref of relatedRefs)
          this.store.put(
            "dreamAssociation",
            keyOf(
              ref.note.key,
              batch.map((input) => input.note.key),
            ),
            { reference: ref.note.key, notes: batch.map((input) => input.note.key) },
          );
        run.counts.topics++;
        const attempt = await this.process(batch, run, policy, relatedRefs);
        outcomes.add(attempt.state);
        if (result.state !== "done" || attempt.state === "done")
          result = { ...attempt, count: eligible.length };
      }
      if (!active.length && run.counts.linked && !run.legacyBySource) result.state = "linked";
      run.state =
        result.state === "paused"
          ? "paused"
          : (run.counts.review && run.jobs.length) || outcomes.size > 1
            ? "partial"
            : !active.length && !run.counts.linked && !run.legacyBySource
              ? run.counts.discovered
                ? "excluded"
                : "empty"
              : result.state;
      if (run.counts.discovered === 0) this.noteReason(run, "no_input");
      return run.counts.topics > 1
        ? { state: run.state, count: eligible.length, ...details }
        : { ...result, ...details };
    } catch (error) {
      if (run) run.state = "failed";
      throw error;
    } finally {
      clearInterval(heartbeat);
      if (run) endRun(this.store, run);
    }
  }
  failedBatches(at: number) {
    const policy = this.policy(),
      auth = this.archive.options.access?.();
    if (!policy || !auth?.detail) return [];
    const rows = this.store
      .all<Run>("dreamRun")
      .filter(
        (run) =>
          run.at === at &&
          run.ended &&
          run.target === this.target &&
          run.scope === this.store.scope &&
          run.epoch === auth.epoch,
      );
    if (rows.length !== 1) return [];
    return this.store
      .all<{ state: string; kind: string; refs: string[]; synthesis: string }>("dreamCandidate")
      .flatMap((row) => {
        if (
          row.state !== "review" ||
          !["invalid_format", "invalid_evidence"].includes(row.kind) ||
          !row.synthesis ||
          this.store.get("dreamRecovery", row.synthesis)
        )
          return [];
        if (
          !row.refs.every((key) => {
            const note = this.store.get<Note>("dreamNote", key);
            return (
              note?.run === rows[0].id &&
              note.state === "review" &&
              note.reason === row.kind &&
              note.grant === policy.grant &&
              !note.job
            );
          })
        )
          return [];
        return [{ id: row.synthesis, count: row.refs.length, reason: row.kind }];
      });
  }
  async recover(
    at: number,
    size: number,
    execute = false,
    reviewAt?: number,
    originalAt?: number,
    batch?: string,
  ) {
    const blocked = { state: "blocked", count: 0 };
    const plan = this.store.atomic(() => {
      const policy = this.policy();
      if (
        !policy ||
        !this.archive.gateway ||
        this.store.get("dreamLock", this.target) ||
        this.store.get("dreamPause", policy.grant)
      )
        return;
      const matches = this.store
        .all<Run>("dreamRun")
        .filter((row) => row.at === at && row.target === this.target);
      const original = matches[0];
      if (
        matches.length !== 1 ||
        original.epoch !== this.engine.getConfig().v3?.epoch ||
        !original.ended ||
        original.scope !== this.store.scope ||
        !Number.isSafeInteger(size) ||
        size < 2 ||
        (batch !== undefined
          ? !/^[a-f0-9]{64}$/u.test(batch) ||
            reviewAt !== undefined ||
            originalAt !== undefined ||
            !["partial", "review"].includes(original.state) ||
            original.counts.review < size ||
            !this.archive.options.access?.().detail
          : original.state !== "review" ||
            original.jobs.length ||
            (original.counts.model !== 1 &&
              !(original.counts.model === 2 && original.validation?.length)) ||
            original.counts.references ||
            original.counts.review !== size ||
            original.reasons.invalid_format !== size)
      )
        return;
      const notes = this.store.all<Note>("dreamNote");
      if (
        originalAt !== undefined &&
        (reviewAt !== undefined ||
          automation(this.engine.getConfig()) !== "auto" ||
          !this.archive.options.access?.().detail)
      )
        return;
      const reviews =
        reviewAt === undefined
          ? []
          : this.store.all<Review>("dreamReview").filter((row) => row.at === reviewAt);
      const review = reviews[0];
      const recovered =
        review &&
        this.store.get<{ original: string; run: string }>("dreamRecovery", review.synthesis);
      const priorRun = recovered && this.store.get<Run>("dreamRun", recovered.run);
      if (
        reviewAt !== undefined &&
        (automation(this.engine.getConfig()) !== "auto" ||
          reviews.length !== 1 ||
          review.kind !== "update" ||
          review.documents.length ||
          !this.currentReview(review) ||
          review.id !== keyOf(policy.grant, review.refs) ||
          recovered?.original !== original.id ||
          !priorRun?.ended ||
          priorRun.target !== this.target ||
          priorRun.epoch !== original.epoch ||
          priorRun.jobs.length ||
          priorRun.reasons.update !== size ||
          this.store.get("dreamClaim", review.claimKey) ||
          this.store.get("dreamRederived", review.synthesis))
      )
        return;
      const allCandidates = this.store.all<{
        state: string;
        kind: string;
        refs: string[];
        synthesis: string;
      }>("dreamCandidate");
      const selected =
        batch === undefined ? undefined : allCandidates.filter((row) => row.synthesis === batch);
      if (selected && selected.length !== 1) return;
      const members = notes.filter(
        (note) =>
          note.run === (priorRun?.id ?? original.id) &&
          (!selected || selected[0].refs.includes(note.key)),
      );
      if (
        members.length !== size ||
        this.store
          .all<Job>("job")
          .some(
            (job) =>
              job.state !== "done" &&
              (job.state !== "ready" || job.attempts > 0 || job.action === "knowledge"),
          )
      )
        return;
      const candidates = allCandidates.filter((row) =>
        row.refs?.some((ref) => members.some((note) => note.key === ref)),
      );
      const candidate = candidates[0];
      if (
        candidates.length !== 1 ||
        candidate.state !== "review" ||
        (batch
          ? candidate.synthesis !== batch ||
            !["invalid_format", "invalid_evidence"].includes(candidate.kind) ||
            (original.reasons[candidate.kind] ?? 0) < size ||
            !this.validOrigins(members) ||
            this.store.get("dreamReview", keyOf(policy.grant, candidate.refs)) ||
            this.store.get<{ synthesis: string }>(
              "dreamCandidate",
              keyOf(policy.grant, candidate.refs),
            )?.synthesis !== batch
          : candidate.kind !== (review ? "update" : "invalid_format")) ||
        (review &&
          (candidate.synthesis !== review.synthesis ||
            keyOf(candidate.refs) !== keyOf(review.refs))) ||
        candidate.refs.length !== size ||
        new Set(candidate.refs).size !== size
      )
        return;
      const key = candidate.synthesis;
      const hold = this.store.get<{
        state: string;
        reason: string;
        refs: string[];
        diagnostic?: Record<string, string>;
      }>("synthesis", key);
      if (
        !hold ||
        (review
          ? hold.state !== "review"
          : hold.state !== "hold" || hold.reason !== candidate.kind) ||
        (batch &&
          hold.reason === "invalid_evidence" &&
          (hold.diagnostic?.field !== "conclusions.evidence" ||
            hold.diagnostic.stage !== "validation")) ||
        hold.refs.length !== size ||
        keyOf([...hold.refs].sort(), "synthesis-v1") !== key ||
        (!review && originalAt === undefined && this.store.get("dreamRecovery", key))
      )
        return;
      if (originalAt !== undefined) {
        const audit = this.store.get<{
          state: string;
          run: string;
          original: string;
          recovered: string;
          review: Review;
          hold: { refs: string[] };
        }>("dreamRederived", key);
        const first = audit && this.store.get<Run>("dreamRun", audit.original);
        const recovery = this.store.get<{ original: string; run: string }>("dreamRecovery", key);
        const detail = original.diagnostics?.[0];
        if (
          !audit ||
          audit.state !== "superseded" ||
          audit.run !== original.id ||
          !first ||
          first.at !== originalAt ||
          first.target !== original.target ||
          first.epoch !== original.epoch ||
          first.jobs.length ||
          first.reasons.invalid_format !== size ||
          !recovery ||
          recovery.original !== first.id ||
          recovery.run !== audit.recovered ||
          audit.review.synthesis !== key ||
          audit.review.grant !== policy.grant ||
          audit.review.id !== keyOf(policy.grant, candidate.refs) ||
          keyOf(audit.review.refs) !== keyOf(candidate.refs) ||
          keyOf(audit.hold.refs) !== keyOf(hold.refs) ||
          this.store.get("dreamClaim", audit.review.claimKey) ||
          this.store.get("dreamReview", audit.review.id) ||
          this.store.get("dreamSchemaRecovery", key) ||
          original.diagnostics?.length !== 1 ||
          detail?.stage !== "schema" ||
          detail.code !== "extra" ||
          detail.field !== "conclusions" ||
          detail.expected !== "object" ||
          detail.actual !== "object"
        )
          return;
      }
      const inputs: Input[] = [];
      for (const [position, ref] of hold.refs.entries()) {
        const proof = this.store.require<Evidence>("evidence", ref);
        const origin = this.store.require<Origin>("dreamOrigin", proof.source);
        const note = members.find((item) => item.key === candidate.refs[position]);
        if (
          !note ||
          note.state !== "review" ||
          note.job ||
          note.reason !== candidate.kind ||
          note.grant !== policy.grant ||
          note.mode === "reference" ||
          origin.grant !== policy.grant ||
          origin.notes.length !== 1 ||
          origin.notes[0] !== note.key ||
          proof.hash !== note.hash
        )
          return;
        try {
          this.archive.registry.verify(proof, ["read", "synthesis"]);
        } catch {
          return;
        }
        const text = this.read(note);
        if (
          !text ||
          personalSignal.test(text) ||
          this.store.get("generatedKnowledge", note.hash) ||
          notes.some((other) => other.job && other.hash === note.hash) ||
          this.index().some(
            (entry) => covered(text, entry.hashes) || legacyCoverage(text, entry.hashes),
          )
        )
          return;
        inputs.push({ note, text });
      }
      if (
        !this.validOrigins(members) ||
        groupTopics(inputs).length !== 1 ||
        !independent(inputs) ||
        new Set(inputs.map(evidenceKey)).size !== size
      )
        return;
      if (!execute) return { inputs, policy, key };
      if (!review && this.store.get("dreamReview", keyOf(policy.grant, candidate.refs))) return;
      const run = beginRun(this.store, this.target, original.epoch);
      if (!run) return;
      if (review) {
        this.store.put("dreamRederived", key, {
          run: run.id,
          original: original.id,
          recovered: priorRun?.id,
          review,
          candidate,
          hold,
          state: "superseded",
          at: this.store.now(),
        });
        this.store.drop("dreamReview", review.id);
        this.store.put("dreamCandidate", review.id, { ...candidate, state: "superseded" });
        for (const input of inputs) {
          input.note = { ...input.note, reason: undefined, due: undefined };
          this.store.put("dreamNote", input.note.key, {
            ...input.note,
            state: "processing",
            run: run.id,
          });
        }
      } else if (originalAt !== undefined) {
        this.store.put("dreamSchemaRecovery", key, {
          run: run.id,
          failed: original.id,
          originalAt,
          candidate,
          hold,
          at: this.store.now(),
        });
      } else
        this.store.put("dreamRecovery", key, {
          run: run.id,
          original: original.id,
          candidate,
          hold,
        });
      return { inputs, policy, key, run };
    });
    if (!plan) return blocked;
    const { run, inputs, policy, key } = plan;
    if (!run) return { state: "preview", count: size };
    try {
      run.grant = policy.grant;
      Object.assign(run.counts, {
        eligible: size,
        discovered: size,
        topics: 1,
        jointCandidates: Number(mixed(inputs.map((item) => item.note))),
      });
      for (const { note } of inputs) {
        const source = note.sourceName ?? "daily";
        run.sources[source] = (run.sources[source] ?? 0) + 1;
        run.eligibleBySource![source] = (run.eligibleBySource![source] ?? 0) + 1;
      }
      const result = await this.process(inputs, run, policy, [], key, reviewAt !== undefined);
      run.state = result.state;
      return {
        state: result.state,
        count: size,
        at: run.at,
        model: run.counts.model,
        sent: run.sentBySource,
        validation: run.validation,
        diagnostic: this.store.get<{ diagnostic?: unknown }>("synthesis", key)?.diagnostic,
      };
    } catch {
      run.state = "failed";
      return blocked;
    } finally {
      endRun(this.store, run);
    }
  }
  private async process(
    inputs: Input[],
    run: Run,
    policy: { grant: string; since: number },
    references: Input[],
    recovery?: string,
    rederive = false,
  ) {
    const { registry, gateway } = this.archive;
    const count = inputs.length;
    if (recovery) inputs = lineage(events(inputs));
    const notes = inputs.map((item) => item.note);
    const subject = sharedTopic(inputs);
    const topicScope = keyOf("public-topic-v2", policy.grant, subject);
    const auto = automation(this.engine.getConfig()) === "auto";
    const documents: string[] = [];
    const valid = () =>
      owned(this.store, run) &&
      (!auto || automation(this.engine.getConfig()) === "auto") &&
      this.policy()?.grant === policy.grant &&
      documents.every((job) => this.index().some((entry) => entry.job === job)) &&
      !!subject &&
      independent(inputs) &&
      this.validOrigins([...notes, ...references.map((item) => item.note)]) &&
      inputs.every(({ note, text }) => this.read(note) === text) &&
      references.every(({ note, text }) => this.read(note)?.includes(text));
    const mark = (state: Note["state"], job?: string, reason?: string, due?: number) =>
      this.store.atomic(() => {
        if (!owned(this.store, run)) throw Error("lost_lease");
        for (const { note } of inputs)
          this.store.put("dreamNote", note.key, {
            ...note,
            state,
            job,
            reason,
            due,
            run: run.id,
            attempts: (note.attempts ?? 0) + 1,
          });
      });
    if (!gateway || !valid()) return { state: "excluded", count };
    const step = traceGroup(run, notes, recovery ? "recovery" : basisOf(inputs), "unknown");
    mark("processing");
    let job: Job | undefined;
    let failure = "invalid_evidence";
    let priorHold = false;
    let retryAt = 0;
    let failedSlice: number[] | undefined;
    let synthesis = "";
    const refs = [...inputs, ...references].map((item) => item.note.key);
    const candidate = keyOf(policy.grant, refs);
    try {
      this.store.drop("dreamReview", candidate);
      const grant = { target: this.target, readers: [this.store.principal], onlineOnly: true };
      const bind = (
        key: string,
        notes: string[],
        text: string,
        output = false,
        until = Number.MAX_SAFE_INTEGER,
      ) => {
        const { source } = registry.register("daily", key, {
          ...grant,
          until,
          rights: output
            ? ["read", "retain", "publish", "query", "search"]
            : ["read", "retain", "synthesis"],
        });
        this.store.put<Origin>("dreamOrigin", source, { grant: policy.grant, notes, documents });
        return registry.evidence(registry.revise(source, digest(text)), text, key);
      };
      const families = new Map(inputs.map((item, index) => [item.note.key, index]));
      const material = inputs.map(({ note, text, event, root }) => ({
        originalKey: this.knowledgeKey(note),
        family: families.get(root ?? note.key),
        origin: event ? "incident" : role(text),
        text,
        evidence: bind(note.key, [note.key], text),
      }));
      const context = references.map(({ note, text }) => ({
        text,
        evidence: bind(keyOf(note.key, digest(text)), [note.key], text),
      }));

      const check = inputs.map((item) => item.text).join("\n");
      // Only a short, shared topic is a search term. Results lacking current provenance
      // may not participate, including as an implicit duplicate signal.
      const historical = /(?:历史|原有|已有|旧版|之前|上次)/u.test(check);
      const label = subject;
      const allowedDocs = label
        ? this.index().filter(
            (entry) =>
              entry.parents?.length && entry.excerpts?.some((part) => part.topic === digest(label)),
          )
        : [];
      if (!recovery && this.lookup && (historical || allowedDocs.length)) {
        const term = subject?.length && subject.length <= 60 ? subject : undefined;
        if (term && !unsafe(term, this.engine.getConfig())) {
          for (const kind of ["knowledge", "memory"] as const) {
            if (kind === "memory" && !historical) continue;
            if (!valid()) throw Error("revoked");
            const hits = await dwsGuard.run(valid, () => this.lookup!(term, kind));
            const match = hits.find(
              (hit) =>
                this.visible(hit.key) && inputs.every((item) => hit.content.includes(item.text)),
            );
            if (match && valid()) {
              if (step) step.outcome = "historical_coverage";
              mark("linked", match.key, "historical_coverage");
              run.counts.linked += count;
              this.noteReason(run, "historical_coverage", count);
              return { state: "linked", count };
            }
            if (kind === "knowledge" && label && allowedDocs.length) {
              for (const hit of hits) {
                const document = allowedDocs.find((entry) => entry.job === hit.key);
                if (!document) continue;
                const fragment = hit.content
                  .split(/[\n。！？]+/u)
                  .map((part) => part.trim())
                  .find((part) =>
                    document.excerpts?.some(
                      (entry) => entry.topic === digest(label) && entry.hash === digest(part),
                    ),
                  );
                if (
                  !fragment ||
                  unsafe(fragment, this.engine.getConfig()) ||
                  personalSignal.test(fragment)
                )
                  continue;
                documents.push(hit.key);
                if (!valid()) throw Error("revoked");
                context.push({
                  text: fragment,
                  evidence: bind(keyOf(hit.key, digest(fragment), refs), refs, fragment),
                });
                run.counts.references++;
                break;
              }
            }
          }
        }
      }
      if (!valid()) throw Error("revoked");
      const trace = id();
      synthesis = keyOf(
        [...material, ...context].map((item) => item.evidence.key).sort(),
        "synthesis-v1",
      );
      const prior = this.store.get<{ state: string; reason?: string; until?: number }>(
        "synthesis",
        synthesis,
      );
      if (
        recovery &&
        (recovery !== synthesis ||
          (rederive
            ? prior?.state !== "review"
            : prior?.state !== "hold" ||
              !["invalid_format", "invalid_evidence"].includes(prior.reason ?? "") ||
              !inputs.every((item) => item.note.reason === prior.reason)))
      )
        throw Error("changed");
      if (
        prior &&
        (recovery || !this.store.get("dreamRecovery", synthesis)) &&
        (rederive ||
          prior.state === "hold" ||
          (prior.state === "review" &&
            inputs.every(
              ({ note }) =>
                ["update", "conflict"].includes(note.reason ?? "") &&
                (note.due ?? Infinity) <= this.store.now(),
            ))) &&
        inputs.every((input) => input.note.state === "delay" || input.note.state === "review") &&
        !inputs.some((item) => item.note.job)
      ) {
        this.store.put("dreamPrior", keyOf(synthesis, run.id), {
          state: prior.state,
          until: prior.until,
          reason: prior.reason,
        });
        this.store.drop("synthesis", synthesis);
      }
      priorHold = !!this.store.get("synthesis", synthesis);
      const sent = new Set<number>();
      const answer = await dwsGuard.run(valid, () =>
        this.archive.synthesize(material, trace, context, (indices) => {
          if (!valid()) throw Error("revoked");
          run.counts.model++;
          if (mixed(indices.map((index) => inputs[index].note)))
            run.counts.jointRequests = (run.counts.jointRequests ?? 0) + 1;
          for (const index of indices) {
            if (sent.has(index)) continue;
            sent.add(index);
            const source = inputs[index].note.sourceName ?? "daily";
            const totals = (run.sentBySource ??= {});
            totals[source] = (totals[source] ?? 0) + 1;
          }
          if (step) {
            step.requests++;
            step.sent = sent.size;
            step.sentPositions = [...sent].filter((index) => index < step.materials.length);
          }
          this.store.put("dreamRun", run.id, run);
        }),
      );

      const attempt = this.store.get<{
        reason?: string;
        retryAt?: number;
        diagnostic?: Record<string, string>;
        checks?: Record<string, string>[];
        failedSlice?: number[];
        events?: Step["events"];
      }>("synthesis", synthesis);
      if (step && attempt?.events) step.events = attempt.events;
      if (step && sent.size) {
        step.rejected =
          attempt?.checks?.filter(
            (check) => check.stage === "validation" && check.conclusionIndex !== undefined,
          ).length ?? 0;
        for (const check of [
          ...(attempt?.checks ?? []),
          ...(attempt?.diagnostic ? [attempt.diagnostic] : []),
        ]) {
          const code = check.stage + "/" + check.code;
          if (step.checks.length < 12 && !step.checks.includes(code)) step.checks.push(code);
        }
      }
      if (sent.size && attempt?.checks?.length)
        (run.validation ??= []).push(
          ...attempt.checks.map((check) => ({
            ...check,
            topic: String(run.counts.topics),
            sent: String(sent.size),
            total: String(count),
          })),
        );
      if (!answer) {
        if (attempt?.reason === "invalid_format" && attempt.failedSlice?.length && sent.size)
          failedSlice = attempt.failedSlice;
        failure = attempt?.reason ?? failure;
        if (sent.size && attempt?.diagnostic) (run.diagnostics ??= []).push(attempt.diagnostic);
        retryAt = attempt?.retryAt ?? 0;
      } else if (answer.result.conflicts.length) failure = "conflict";
      if (!valid()) throw Error("revoked");
      if (
        !answer ||
        answer.result.scope !== "default" ||
        (!answer.result.conflicts.length && !answer.result.conclusions.length) ||
        !Number.isSafeInteger(answer.result.until) ||
        answer.result.conclusions.some(
          (c) =>
            unsafe(c.claim, this.engine.getConfig()) ||
            personalSignal.test(c.claim) ||
            !c.claim.trim() ||
            /[\r\n<>]|!\[|https?:\/\/|(?:待确认|尚未决定|权限推测)/iu.test(c.claim) ||
            material.some((m) => m.text === c.claim),
        )
      ) {
        if (answer && step) {
          step.checks.push("claim_safety");
          step.rejected += answer.result.conclusions.length;
        }
        throw Error("review");
      }
      this.archive.journal.review(answer.key);
      const candidates = answer.result.conclusions.filter(
        (item) =>
          !transientClaim(item.claim) &&
          new Set(item.evidence.map((index) => templateKey(originalFact(inputs[index].text))))
            .size >= 2 &&
          new Set(
            item.evidence.map((index) => inputs[index].note.evidence ?? inputs[index].note.segment),
          ).size >= 2 &&
          item.evidence.filter((index) =>
            material[index].text.split(/[。；;\n]/u).some((part) => {
              const content = part.replace(/^【[^】]+】/u, "").trim();
              return content && !transientClaim(content);
            }),
          ).length >= 2 &&
          (!/(?:已启用|已开启|已生效|is enabled)/iu.test(item.claim) ||
            item.evidence.every((index) => material[index].text.includes(item.claim))),
      );
      let held: string | undefined;
      const useful = candidates.filter((item) => {
        const cited = item.evidence.map((index) => inputs[index]);
        const reason = independent(cited)
          ? this.claimIssue(item.claim, cited)
          : "insufficient_origin";
        if (reason) {
          held = reason;
          if (step && step.checks.length < 12 && !step.checks.includes(reason))
            step.checks.push(reason);
          this.noteReason(run, reason);
        }
        return !reason;
      });
      if (step) {
        step.accepted = useful.length;
        step.rejected += answer.result.conclusions.length - useful.length;
        if (candidates.length < answer.result.conclusions.length) step.checks.push("claim_filter");
      }
      if (!useful.length && !answer.result.conflicts.length) {
        failure = held ? "insufficient" : "transient";
        throw Error("skip");
      }
      const revision =
        /(?:更改为|改为|替代|取代|作废|撤回|不再|修订为|supersedes?|replaces? the previous)/iu;
      const change =
        (!auto && /(?:更改为|改为|替代|取代|作废|撤回|不再|修订)/u.test(check)) ||
        inputs.some(({ note }) => note.reason === "conflict" || note.reason === "update") ||
        useful.some((item) => revision.test(item.claim)) ||
        inputs.filter((item) =>
          /^(?:【[^】]+】)?[^。\n]{0,40}(?:改为|修订为|取代旧版)/u.test(item.text),
        ).length >= 2;
      const claimKey = keyOf(
        this.target,
        topicScope,
        useful.map((item) => digest(item.claim.trim())).sort(),
      );
      const canonical = keyOf(
        this.target,
        topicScope,
        useful.map((item) => equivalentClaim(item.claim)).sort(),
      );
      const priorJob =
        this.store.get<string>("dreamClaim", claimKey) ??
        (auto ? this.store.get<string>("dreamEquivalent", canonical) : undefined);
      if (priorJob && !answer.result.conflicts.length && this.visible(priorJob)) {
        this.store.put("dreamSupport", keyOf(priorJob, synthesis), {
          job: priorJob,
          synthesis,
          refs: useful.map((item) => item.evidence.map((index) => material[index].evidence.key)),
        });
        if (step) step.outcome = "same_conclusion";
        mark("linked", priorJob, "same_conclusion");
        run.counts.linked += count;
        this.noteReason(run, "same_conclusion", count);
        return { state: "linked", count };
      }
      if (
        priorJob &&
        ["pending", "sent", "unknown", "leased"].includes(
          this.store.require<Job>("job", priorJob).state,
        )
      ) {
        failure = "receipt_pending";
        throw Error("reconcile");
      }
      const slot = subject ? keyOf(this.target, topicScope) : undefined;
      const previous = slot ? this.store.get<string>("dreamHead", slot) : undefined;
      const claims = useful.map((item) => item.claim);
      const old =
        previous && this.visible(previous)
          ? this.store.get<string[]>("dreamClaims", previous)
          : undefined;
      const replacement =
        auto &&
        old?.length === 1 &&
        useful.length === 1 &&
        useful[0].claim !== old[0] &&
        useful[0].evidence.every((index) =>
          ["修订为", "更改为", "改为", "替换为"].some((verb) =>
            ["将", "把", ""].some((prefix) => {
              const content = material[index].text.replace(/^【[^】]+】/u, "").trim();
              return (
                content === prefix + "「" + old[0] + "」" + verb + "「" + useful[0].claim + "」" ||
                content === prefix + old[0] + verb + useful[0].claim
              );
            }),
          ),
        );
      const addition =
        auto &&
        old &&
        !change &&
        useful.every((item) =>
          item.evidence.every((index) => {
            const field = item.claim.match(/^([\p{L}]{2,24})[：:]/u)?.[1];
            return (
              field &&
              old.every((prior) => !prior.includes(field) && /^[\p{L}]{2,24}[：:]/u.test(prior)) &&
              material[index].text.replace(/^【[^】]+】(?:补充[：:])?/u, "").trim() === item.claim
            );
          }),
        ) &&
        useful.every((item) => !/(?:禁止|必须|不得|仅限|不|否|改|取消|例外|\d)/u.test(item.claim));
      if (
        ((change || previous) && !replacement && !addition) ||
        answer.result.conflicts.length ||
        (slot && this.store.get("dreamReplacing", slot))
      ) {
        failure = answer.result.conflicts.length ? "conflict" : "update";
        this.store.put<Review>("dreamReview", candidate, {
          id: candidate,
          kind: answer.result.conflicts.length ? "conflict" : "update",
          grant: policy.grant,
          refs,
          documents,
          synthesis,
          claims,
          layout: {
            format: "inline-v1",
            citations: useful.map((item) => item.evidence.map((index) => inputs[index].note.key)),
          },
          claimKey,
          slot,
          previous,
          until: answer.result.until,
          at: this.store.now(),
          expires: Math.min(answer.result.until, this.store.now() + 900000),
        });
        throw Error("requires_review");
      }
      this.store.put("dreamCandidate", candidate, {
        kind: "new",
        state: "approved",
        refs,
        until: answer.result.until,
        synthesis,
      });
      const notes = inputs.map((i) => i.note.key);
      const layout: Layout = {
        format: "inline-v1",
        citations: useful.map((c) => c.evidence.map((i) => notes[i])),
      };
      const summary = dreamBody(claims, notes, layout);
      job = this.store.atomic(() => {
        const result = bind(answer.key, refs, summary, true, answer.result.until);
        this.store.put("derived", result.key, {
          refs: [...material, ...context].map((item) => item.evidence.key),
        });
        this.store.put("evidenceTrace", result.key, trace);
        const task = this.archive.jobs.approve(
          "knowledge",
          [result],
          digest(payload(summary, result)),
          "dream-policy",
          Math.min(this.store.now() + 86400000, answer.result.until),
        );
        for (const conclusion of useful)
          this.store.put("generatedKnowledge", digest(conclusion.claim.trim()), true);
        this.store.put("dreamOutput", task.key, { evidence: result.key, layout });
        this.store.put("dreamClaim", claimKey, task.key);
        this.store.put("dreamClaims", task.key, claims);
        this.store.put("dreamEquivalent", canonical, task.key);
        if (addition) this.store.put("dreamSupplement", task.key, { previous, slot });
        if (slot && !addition) {
          this.store.put("dreamReplacing", slot, task.key);
          this.store.put("dreamReplacement", task.key, { slot, previous });
        }
        this.store.put("dreamCandidate", candidate, {
          kind: "new",
          state: "submitted",
          refs,
          job: task.key,
          synthesis,
        });
        run.counts.jointClaims =
          (run.counts.jointClaims ?? 0) +
          layout.citations.filter((ids) =>
            mixed(ids.map((key) => this.store.require<Note>("dreamNote", key))),
          ).length;
        if (step) {
          step.outcome = "submitted";
          step.jobIndex = run.jobs.length;
        }
        run.jobs.push(task.key);
        mark("submitted", task.key);
        return task;
      });
      const evidence = this.store.require<Evidence>("evidence", job.evidence[0]);
      await dwsGuard.run(valid, () => gateway.send(job!.key, () => payload(summary, evidence)));
      if (this.store.require<Job>("job", job.key).state === "pending") await gateway.poll(job.key);
    } catch (error) {
      if (!job && owned(this.store, run)) {
        if (!valid()) failure = "invalid_evidence";
        else if (error instanceof Error && error.message === "expired") failure = "expired";
        else if (error instanceof ContextError && [401, 403].includes(error.statusCode))
          failure = "denied";
        else if (error instanceof ContextError && [429, 502, 503, 504].includes(error.statusCode)) {
          failure = "temporary";
          retryAt = (error.details as { retryAt?: number } | undefined)?.retryAt ?? 0;
        }
        const attempts = Math.max(...inputs.map((item) => item.note.attempts ?? 0));
        const minutes = [1, 5, 15, 60][attempts];
        const state =
          failure === "insufficient"
            ? "waiting"
            : failure === "no_conclusion" || failure === "transient"
              ? "excluded"
              : failure === "denied"
                ? "paused"
                : failure === "temporary" && minutes
                  ? "delay"
                  : "review";
        if (state === "paused")
          this.store.put("dreamPause", policy.grant, { reason: "denied", at: this.store.now() });
        let affected = count;
        this.store.atomic(() => {
          mark(
            state,
            undefined,
            failure,
            state === "delay"
              ? Math.max(retryAt, this.store.now() + minutes * 60000)
              : state === "review"
                ? this.store.now() + 900000
                : undefined,
          );
          this.store.put("dreamCandidate", candidate, {
            kind: failure,
            state,
            refs,
            synthesis,
            until: this.store.now() + 900000,
          });
          // An extraction failure invalidates only the originals touching that slice.
          // Other inputs must be regrouped, never published against incomplete context.
          if (failedSlice && state === "review" && failure === "invalid_format") {
            for (const [index, { note }] of inputs.entries()) {
              if (failedSlice.includes(index)) continue;
              affected--;
              const source = note.sourceName ?? "daily";
              run.waitingBySource![source] = (run.waitingBySource![source] ?? 0) + 1;
              this.store.put("dreamNote", note.key, {
                ...note,
                state: "waiting",
                run: run.id,
                job: undefined,
                reason: "slice_deferred",
                due: undefined,
              });
            }
            if (affected < count) this.noteReason(run, "slice_deferred", count - affected);
          }
        });
        const outcome = priorHold ? "prior_hold" : failure;
        if (step) step.outcome = outcome;
        this.noteReason(run, outcome, affected);
        if (state === "waiting") {
          for (const { note } of inputs) {
            const source = note.sourceName ?? "daily";
            const totals = (run.waitingBySource ??= {});
            totals[source] = (totals[source] ?? 0) + 1;
          }
        } else if (state !== "excluded") run.counts.review += affected;
        return { state, count };
      }
    }
    return {
      state: job ? this.store.require<Job>("job", job.key).state : "review",
      count,
      job: job?.key,
    };
  }
}
