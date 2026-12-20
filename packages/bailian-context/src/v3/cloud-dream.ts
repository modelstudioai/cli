import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { ContextEngine } from "../engine/context-engine.ts";
import type { Archive } from "./runtime.ts";
import type { Job } from "./jobs.ts";
import type { Evidence, Source } from "./registry.ts";
import { digest, id, keyOf } from "./store.ts";
import { excludedFromArchive, personalSignal } from "./privacy.ts";

interface Note {
  key: string;
  journal: string;
  segment: string;
  hash: string;
  grant: string;
  at: number;
  state: "waiting" | "processing" | "review" | "submitted" | "excluded";
  job?: string;
}
interface Origin {
  grant: string;
  notes: string[];
}
function unsafe(text: string, cfg: import("../shared/index.ts").PctxConfig) {
  return (
    excludedFromArchive(text, cfg) ||
    Buffer.byteLength(text) > 8192 ||
    /dingtalk|钉钉|alidocs\.|dingdoc|(?:scope\s*:\s*private|derived:\s*true)|pctx-ref-|(?:^|\n)### |(?:不(?:要|得)外传|禁止上传|仅限本地|私密|密码[：:])|https?:\/\/\S+[?&]/imu.test(
      text,
    )
  );
}

/** Only original entries captured at the trusted curate hook can enter a cloud batch.
 * A journal scan, timestamp, pasted segment id or plugin event alone never grants access. */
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
    return { grant: keyOf(auth.target, auth.since), since: auth.since };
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
        .map(({ key, state, attempts }) => ({ key, state, attempts })),
    };
  }
  validateDaily(journal: string, segment: string, text: string) {
    if (unsafe(text, this.engine.getConfig()) || !/^[a-f0-9-]{36}$/u.test(segment)) return false;
    return !!this.read({ journal, segment, hash: digest(text) });
  }
  register(journal: string, segment: string, text: string) {
    const policy = this.policy(),
      at = this.store.now();
    if (
      !policy ||
      at < policy.since ||
      unsafe(text, this.engine.getConfig()) ||
      !/^[a-f0-9-]{36}$/u.test(segment)
    )
      return;
    const hash = digest(text);
    if (this.store.get("generatedKnowledge", hash) || personalSignal.test(text)) return;
    const key = keyOf(policy.grant, hash);
    if (this.store.get("dreamNote", key)) return;
    const note: Note = { key, journal, segment, grant: policy.grant, hash, at, state: "waiting" };
    if (this.read(note)) this.store.put("dreamNote", key, note);
  }
  private read(note: Pick<Note, "journal" | "segment" | "hash">) {
    try {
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
      if (
        blank !== "" ||
        !title ||
        !meta ||
        unsafe(title, this.engine.getConfig()) ||
        unsafe(meta, this.engine.getConfig()) ||
        unsafe(text, this.engine.getConfig()) ||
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
    return origin.notes.every((k) => {
      const note = this.store.require<Note>("dreamNote", k);
      return note.grant === origin.grant && !!this.read(note);
    });
  }
  async run(
    preview: boolean,
    limit: number,
  ): Promise<{ state: string; count: number; job?: string }> {
    const policy = this.policy(),
      { registry, gateway } = this.archive;
    if (!policy || !gateway) return { state: "disabled", count: 0 };
    const queue = this.store
      .all<Note>("dreamNote")
      .filter((n) => n.grant === policy.grant && n.state === "waiting")
      .sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
    const inputs: { note: Note; text: string }[] = [];
    for (const note of queue) {
      if (inputs.length >= Math.max(2, limit)) break;
      const text = this.read(note);
      if (text && !personalSignal.test(text) && !this.store.get("generatedKnowledge", note.hash))
        inputs.push({ note, text });
      else if (!preview) this.store.put("dreamNote", note.key, { ...note, state: "excluded" });
    }
    const count = inputs.length;
    if (preview || count < 2) return { state: preview ? "preview" : "waiting", count };
    const mark = (state: Note["state"], job?: string) =>
      this.store.atomic(() => {
        for (const { note } of inputs)
          this.store.put("dreamNote", note.key, { ...note, state, job });
      });
    const owned = this.store.atomic(() => {
      if (
        inputs.some(
          ({ note }) => this.store.require<Note>("dreamNote", note.key).state !== "waiting",
        )
      )
        return false;
      mark("processing");
      return true;
    });
    if (!owned) return { state: "claimed", count: 0 };
    let job: Job | undefined;
    try {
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
        this.store.put<Origin>("dreamOrigin", source, { grant: policy.grant, notes });
        return registry.evidence(registry.revise(source, digest(text)), text, key);
      };
      const material = inputs.map(({ note, text }) => ({
        text,
        evidence: bind(note.key, [note.key], text),
      }));
      const trace = id();
      const answer = await this.archive.synthesize(material, trace);
      if (
        !answer ||
        answer.result.scope !== "default" ||
        answer.result.conflicts.length ||
        !Number.isSafeInteger(answer.result.until) ||
        answer.result.conclusions.some(
          (c) =>
            unsafe(c.claim, this.engine.getConfig()) ||
            personalSignal.test(c.claim) ||
            !c.claim.trim() ||
            /[\r\n<>]|!\[|https?:\/\/|(?:待确认|尚未决定|权限推测)/iu.test(c.claim) ||
            material.some((m) => m.text === c.claim),
        )
      )
        throw Error("review");
      this.archive.journal.review(answer.key);
      const notes = inputs.map((i) => i.note.key);
      const summary = [
        "# Dream 知识归纳",
        ...answer.result.conclusions.map(
          (c) =>
            "- " +
            c.claim +
            " （依据 " +
            c.evidence.map((i) => notes[i].slice(0, 12)).join("、") +
            "）",
        ),
      ].join("\n");
      job = this.store.atomic(() => {
        const result = bind(answer.key, notes, summary, true, answer.result.until);
        this.store.put("derived", result.key, { refs: material.map((m) => m.evidence.key) });
        this.store.put("evidenceTrace", result.key, trace);
        const task = this.archive.jobs.approve(
          "knowledge",
          [result],
          digest(payload(summary, result)),
          "dream-policy",
          Math.min(this.store.now() + 86400000, answer.result.until),
        );
        for (const conclusion of answer.result.conclusions)
          this.store.put("generatedKnowledge", digest(conclusion.claim.trim()), true);
        this.store.put("dreamOutput", task.key, { evidence: result.key });
        mark("submitted", task.key);
        return task;
      });
      const evidence = this.store.require<Evidence>("evidence", job.evidence[0]);
      await gateway.send(job.key, () => payload(summary, evidence));
      if (this.store.require<Job>("job", job.key).state === "pending") await gateway.poll(job.key);
    } catch {
      if (!job) mark("review");
    }
    return {
      state: job ? this.store.require<Job>("job", job.key).state : "review",
      count,
      job: job?.key,
    };
  }
}
function payload(text: string, e: Evidence) {
  return Buffer.from(text + "\n\npctx-ref-" + e.key.slice(0, 24) + "\n");
}
