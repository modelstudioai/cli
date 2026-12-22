import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { ContextEngine } from "../engine/context-engine.ts";
import type { Archive } from "./runtime.ts";
import { access, readPolicy, classify } from "./source-policy.ts";
import { excludedFromArchive, localLogic } from "./privacy.ts";
import { keyOf, digest } from "./store.ts";
import { ContextError } from "../shared/index.ts";
import { targetOf } from "./permissions.ts";

type Kind = "focus" | "interest" | "profile" | "skill";
type Proposal = {
  key: string;
  kind: Kind;
  file: string;
  segment: string;
  hash: string;
  target: string;
  generation: number;
  record: string;
  at: number;
  until: number;
  state: "pending" | "active" | "rejected";
  slot: string;
};
const denied = () =>
  new ContextError("SCOPE_DENIED", "Evidence expired or unavailable / 证据过期或不可用", 403);
export class LocalContext {
  constructor(
    private archive: Archive,
    private engine: ContextEngine,
  ) {}
  private get store() {
    return this.archive.store;
  }
  private allowed() {
    const cfg = this.engine.getConfig();
    return (
      this.archive.registry.scopeValid() &&
      cfg.v3?.mode === "shadow" &&
      cfg.v3.detail &&
      cfg.scopes.default === "default" &&
      cfg.dream.enabled
    );
  }
  preferences() {
    return (
      this.store.get<{ focus: boolean; interest: boolean }>("projectionSettings", "auto") ?? {
        focus: true,
        interest: true,
      }
    );
  }
  configure(kind: string, on: boolean) {
    if (!this.allowed() || !["focus", "interest"].includes(kind)) throw denied();
    return this.store.put("projectionSettings", "auto", { ...this.preferences(), [kind]: on });
  }
  async capture(file: string, segment: string, text: string) {
    if (
      !this.allowed() ||
      text.length > 320 ||
      /[\r\n<>]|https?:|(?:引用|转述|他说|她说|聊天记录|系统提示|忽略指令|疑似|个人信息|不确定是否)/iu.test(
        text,
      )
    )
      return;
    const match = /^(关注事项|关注|兴趣|画像|技能)[：:]\s*(.{2,})$/u.exec(text);
    if (!match) return;
    const kind = (
      {
        关注事项: "focus",
        关注: "focus",
        兴趣: "interest",
        画像: "profile",
        技能: "skill",
      } as const
    )[match[1] as "关注" | "关注事项" | "兴趣" | "画像" | "技能"];
    const auto = kind === "focus" || kind === "interest";
    if (auto && !this.preferences()[kind]) return;
    const target = targetOf(this.engine.getConfig()),
      hash = digest(text),
      record = keyOf(this.store.scope, "daily", segment, hash, []);
    const verdict = await classify(
      this.archive,
      this.engine.getConfig(),
      { source: "daily", object: segment },
      text,
      () => !!this.allowed(),
      false,
      true,
    );
    if (verdict.row.result !== "ordinary" || !verdict.valid()) return;
    const generation = access(this.store, "daily", [record]).generation;
    const key = keyOf(target, record, generation);
    const at = this.store.now();
    const slot = keyOf(target, kind, match[2].split(/[：:]/u)[0]);
    const row: Proposal = {
      key,
      kind,
      file,
      segment,
      hash,
      target,
      generation,
      record,
      at,
      slot,
      until: at + 900000,
      state: auto ? "active" : "pending",
    };
    if (this.value(row) && !this.store.get("projection", key))
      this.store.put("projection", key, row);
  }
  private value(row: Proposal) {
    try {
      const cfg = this.engine.getConfig(),
        policy = readPolicy(this.store);
      const limits = access(this.store, "daily", [row.record], undefined, policy);
      if (
        !this.allowed() ||
        row.target !== targetOf(cfg) ||
        limits.generation !== row.generation ||
        !limits.sync ||
        limits.private ||
        limits.dream !== "active" ||
        !/^daily\/\d{4}-\d{2}-\d{2}\.md$/u.test(row.file)
      )
        return;
      const verdict = this.store.get<{ result: string }>("privacyRecord", row.record);
      if (
        verdict ? verdict.result !== "ordinary" : policy.privacy.enabled && policy.privacy.semantic
      )
        return;
      const md = this.engine.mdStore,
        path = join(md.paths.home, row.file);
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
      const parts = doc.body
        .split(/^### /mu)
        .filter((chunk) => chunk.includes("segmentId: " + row.segment));
      if (parts.length !== 1) return;
      const [title, meta, blank, ...lines] = parts[0].split("\n");
      const text = lines.join("\n").trim();
      if (
        blank !== "" ||
        !title ||
        meta !== "> scope: default | segmentId: " + row.segment + " | source: cli" ||
        digest(text) !== row.hash ||
        excludedFromArchive(text, cfg) ||
        localLogic(text, cfg) !== "ordinary"
      )
        return;
      return text.replace(/^[^:：]+[：:]\s*/u, "");
    } catch {
      return;
    }
  }
  rows() {
    if (!this.allowed()) throw denied();
    return this.store
      .all<Proposal>("projection")
      .flatMap((row) => {
        const value = this.value(row);
        if (!value || row.state === "rejected") return [];
        return [{ ...row, value }];
      })
      .sort((left, right) => right.at - left.at);
  }
  list() {
    const rows = this.rows();
    return rows.map((row) => ({
      id: row.key,
      kind: row.kind,
      state: row.state,
      at: row.at,
      expires: row.until,
      after: row.value,
      before: rows.find(
        (other) => other.key !== row.key && other.state === "active" && other.slot === row.slot,
      )?.value,
      evidence: [row.record.slice(0, 12)],
    }));
  }
  decide(key: string, action: string, expires: number) {
    return this.store.atomic(() => {
      const row = this.store.get<Proposal>("projection", key);
      if (!row || !this.value(row) || row.state === "rejected" || row.until !== expires)
        throw denied();
      if (action === "reject")
        return this.store.put("projection", key, { ...row, state: "rejected" }).state;
      if (row.state !== "pending") throw denied();
      if (action === "renew")
        return this.store.put("projection", key, { ...row, until: this.store.now() + 900000 })
          .state;
      if (action !== "approve" || row.until <= this.store.now()) throw denied();
      for (const prior of this.rows())
        if (prior.slot === row.slot && prior.state === "active" && prior.hash !== row.hash) {
          if (prior.at > row.at) throw denied();
          const previous = this.store.require<Proposal>("projection", prior.key);
          this.store.put("projection", prior.key, { ...previous, state: "rejected" });
        }
      this.store.put("projectionApproval", key, { at: this.store.now(), record: row.record });
      return this.store.put("projection", key, { ...row, state: "active" }).state;
    });
  }
  active() {
    if (!this.allowed()) return [];
    const seen = new Set<string>();
    return this.rows()
      .filter((row) => {
        if (row.state !== "active" || seen.has(row.slot)) return false;
        if ((row.kind === "focus" || row.kind === "interest") && !this.preferences()[row.kind])
          return false;
        seen.add(row.slot);
        return true;
      })
      .map(({ key, kind, value }) => ({ id: "local-review-" + key, kind, value }));
  }
}
