import { restricted } from "./attachments.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Text, writeJsonAtomic } from "../../shared/index.ts";
import type { PluginHostContext } from "../contract.ts";
import type { DwsCommandRunner } from "./runner.ts";

const nodeUrl = (id: string) => "https://alidocs.dingtalk.com/i/nodes/" + encodeURIComponent(id);
const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(id);
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const firstText = (...values: unknown[]) =>
  values.find((v): v is string => typeof v === "string" && !!v.trim());
type Link = { id: string; url: string; direct: boolean };
type Source = {
  chatKind?: "group" | "private";
  conversationId: string;
  messageId: string;
  time: string;
  url: string;
};
interface Pending {
  link: Link;
  sources: Source[];
  attempts: number;
  after: number;
}
interface State {
  pending: Record<string, Pending>;
  seen: Record<string, number>;
}
interface Archive {
  nodeId: string;
  title: string;
  revision?: string | number;
  contentHash: string;
  summary: string;
  sources: Source[];
}

export function linksIn(row: unknown): Link[] {
  const links = new Map<string, Link>();
  function visit(value: unknown, depth: number) {
    if (depth > 12) return;
    if (typeof value === "string") {
      if (/^\s*[[{]/.test(value)) {
        try {
          visit(JSON.parse(value), depth + 1);
          return;
        } catch {
          /* plain text */
        }
      }
      for (const match of value.matchAll(
        /https:\/\/alidocs\.dingtalk\.com\/[^\s<>"'）)\]，。；]+/gi,
      )) {
        const url = new URL(match[0].replace(/[.,;:!?]+$/, "").replaceAll("&amp;", "&"));
        const node = /^\/i\/nodes\/([\w-]+)\/?$/.exec(url.pathname)?.[1];
        if (validId(node)) links.set(node, { id: node, url: nodeUrl(node), direct: false });
        else if (/^\/document\/(edit|preview)\/?$/.test(url.pathname)) {
          const id = url.searchParams.get("dentryKey");
          if (validId(id))
            links.set(id, {
              id,
              url: url.origin + url.pathname + "?dentryKey=" + encodeURIComponent(id),
              direct: true,
            });
        }
      }
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
    } else if (value && typeof value === "object") {
      const card = object(value);
      const id = card.nodeId ?? card.dentryUuid;
      if (card.extension === "adoc" && validId(id))
        links.set(id, { id, url: nodeUrl(id), direct: false });
      for (const item of Object.values(card)) visit(item, depth + 1);
    }
  }
  visit(row, 0);
  return [...links.values()];
}

function documentText(result: unknown): string | undefined {
  const fields = object(result);
  const text = firstText(
    result,
    fields.markdown,
    fields.markdownContent,
    fields.content,
    fields.text,
  );
  if (text) return text;
  if (Array.isArray(result)) {
    const parts = result.map((part) =>
      firstText(part, object(part).text, object(part).markdown, object(part).content),
    );
    if (parts.length && parts.every((part): part is string => part !== undefined))
      return parts.join("\n");
  }
  return undefined;
}

// Extract representative sentences locally. Sample across sections and prefer explicit decisions and next steps.
function summarize(markdown: string) {
  const text = markdown
    .replace(
      /^[ \t]*:{3,}(?:[ \t]*(?:info|note|tip|warning|danger|caution|important|details)\b[^\r\n]*)?[ \t]*\r?$/gim,
      "",
    )
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^`{3}[^\n]*\n[\s\S]*?^`{3}\s*$/gm, "")
    .replace(/^\s{0,3}#{1,6}\s+.*$/gm, "")
    .replace(/^[\s>*#|-]+/gm, "")
    .replace(/[*`]/g, "");
  const sentences = [
    ...new Set(
      text
        .split(/\n+|(?<=[。！？])|(?<=[.!?])\s+/u)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (!sentences.length) return "";
  const chosen = new Set([0]);
  for (const [i, s] of sentences.entries()) {
    if (chosen.size >= 3) break;
    if (/决定|结论|目标|风险|下一步|需[要在]|decision|next steps?|must\b/i.test(s)) chosen.add(i);
  }
  for (let i = 1; i <= 4 && chosen.size < 5; i++)
    chosen.add(Math.round((i * (sentences.length - 1)) / 4));
  return [...chosen]
    .sort((a, b) => a - b)
    .map((i) => {
      const s = sentences[i]!;
      return s.length > 140 ? s.slice(0, 139) + "…" : s;
    })
    .join("\n");
}

class Denied extends Error {}
function sourceKey(id: string, source: Source) {
  return sha256Text(JSON.stringify([id, source.conversationId, source.messageId]));
}

export class DwsDocuments {
  private readonly dir: string;
  private readonly stateKey: string;
  private readonly state: State;
  constructor(
    private readonly runner: DwsCommandRunner,
    private readonly host: PluginHostContext,
    private readonly profile: string,
  ) {
    const account = sha256Text(profile);
    this.dir = join(host.dataDir, account, "documents");
    this.stateKey = "documents_" + account;
    this.state = host.getState<Record<string, State>>()[this.stateKey] ?? { pending: {}, seen: {} };
  }

  remember(
    cid: string,
    rows: { openMessageId: string; createTime: string }[],
    chatKind: "group" | "private" = "group",
  ) {
    let added = 0;
    for (const row of rows)
      for (const link of linksIn(row)) {
        const source: Source = {
          chatKind,
          conversationId: cid,
          messageId: row.openMessageId,
          time: row.createTime,
          url: link.url,
        };
        const key = sha256Text(link.id);
        if (this.state.seen[sourceKey(link.id, source)]) continue;
        const pending = (this.state.pending[key] ??= { link, sources: [], attempts: 0, after: 0 });
        if (
          pending.sources.some((s) => s.messageId === source.messageId && s.conversationId === cid)
        )
          continue;
        pending.sources.push(source);
        added++;
      }
    if (added) this.save();
    return added;
  }
  private save() {
    this.host.setState({ [this.stateKey]: this.state });
  }

  private async read(args: string[]) {
    const res = await this.runner.exec([...args, "--profile", this.profile, "-f", "json"]);
    function parse(raw: string) {
      try {
        return object(JSON.parse(raw));
      } catch {
        return {};
      }
    }
    const out = parse(res.stdout);
    const error = object(out.error ?? parse(res.stderr).error);
    if (res.exitCode !== 0 || out.success === false || out.error || out.status === "error") {
      if (
        /permission|forbidden|access.denied|无权|无权限|没有权限|不支持跨组织|403/i.test(
          JSON.stringify(error) + " " + res.stderr,
        )
      )
        throw new Denied();
      throw new Error("DWS read failed");
    }
    if (!Object.keys(out).length || out.complete === false) throw new Error("Incomplete DWS read");
    const data = object(out.data ?? out);
    return restricted(out) ? { ...data, localOnly: true } : data;
  }

  async fetchBody(target: string) {
    const fetched = await this.read(["doc", "+fetch", "--node", target, "--scope", "full"]);
    if (fetched.complete !== true || fetched.status !== "success")
      throw new Error("Incomplete document");
    const payload = object(fetched.content);
    if (payload.success === false || payload.error) throw new Error("Document content unavailable");
    const result = payload.result ?? fetched.content;
    const fields = object(result);
    const body = documentText(result);
    if (!body) throw new Error("Missing document body");
    return { fetched, payload, fields, body };
  }

  private async collect({ link, sources }: Pending) {
    const check = () => {
      this.host.localDws?.check();
      if (
        this.host.localDws?.canCollect?.("documents") === false ||
        (this.host.localDws &&
          !sources.some((source) =>
            this.host.acceptsChat?.(source.conversationId, source.chatKind ?? "group"),
          ))
      )
        throw new Denied();
    };
    check();
    let target = link.url;
    let title: string | undefined;
    let blocked = false;
    if (!link.direct) {
      const info = await this.read(["drive", "info", "--node", target]);
      let node = object(info.result ?? info);
      blocked = restricted(info) || restricted(node);
      let id: unknown = node.fileId ?? link.id;
      const visited = new Set<string>();
      while (node.extension === "dlink") {
        if (!validId(id) || visited.has(id) || visited.size >= 8) return "skipped";
        visited.add(id);
        const shortcut = await this.read(["doc", "info", "--node", id]);
        node = object(object(shortcut.result ?? shortcut).linkSourceInfo);
        blocked ||= restricted(shortcut) || restricted(node);
        id = node.nodeId;
      }
      if (node.extension !== "adoc" || !validId(id)) return "skipped";
      target = id;
      title = firstText(node.name, node.title);
    }
    check();
    const { fetched, payload, fields, body } = await this.fetchBody(target);
    const summary = summarize(body);
    const canonical = object(fetched.target).canonicalId;
    const id = validId(canonical) ? canonical : link.direct ? link.id : target;
    if (!validId(id)) throw new Error("Invalid canonical document id");
    const path = join(this.dir, sha256Text(id) + ".json");
    const prior: Archive | undefined = existsSync(path)
      ? JSON.parse(readFileSync(path, "utf8"))
      : undefined;
    const refs = new Map((prior?.sources ?? []).map((s) => [sourceKey(id, s), s]));
    for (const s of sources) refs.set(sourceKey(id, s), s);
    const revision = fields.revision ?? payload.revision ?? fetched.revision;
    const archive: Archive = {
      nodeId: id,
      title: firstText(fields.title, title, body.match(/^#\s+(.+)$/m)?.[1]) ?? "钉钉文档",
      revision: typeof revision === "number" || typeof revision === "string" ? revision : undefined,
      contentHash: sha256Text(body),
      summary,
      sources: [...refs.values()],
    };
    check();
    writeJsonAtomic(path, archive, { mode: 0o600 });
    await this.host.offerKnowledge?.(
      `dingtalk://poll-doc/${sha256Text(this.profile)}/${id}`,
      archive.title,
      body,
      undefined,
      sources,
      blocked || [fetched, object(fetched.target), payload, fields].some(restricted)
        ? false
        : fetched.canShareExternally === true
          ? true
          : undefined,
    );
    return "stored";
  }

  async sync(isCurrent: () => boolean) {
    if (this.host.localDws?.canCollect?.("documents") === false) return;
    const now = Date.now();
    const counts = { stored: 0, denied: 0, skipped: 0, deferred: 0, failed: 0 };
    let pruned = false;
    for (const [key, time] of Object.entries(this.state.seen))
      if (time < now - 7 * 86400_000) {
        delete this.state.seen[key];
        pruned = true;
      }
    if (pruned) this.save();
    for (const [key, item] of Object.entries(this.state.pending)
      .filter(
        ([, p]) =>
          p.after <= now &&
          (!this.host.localDws ||
            p.sources.some((s) =>
              this.host.acceptsChat?.(s.conversationId, s.chatKind ?? "group"),
            )),
      )
      .slice(0, 12)) {
      if (!isCurrent()) return;
      this.host.localDws?.check();
      try {
        counts[await this.collect(item)]++;
      } catch (error) {
        if (error instanceof Denied) counts.denied++;
        else if (++item.attempts < 5) {
          counts.deferred++;
          item.after = now + 60_000 * 2 ** (item.attempts - 1);
          this.save();
          continue;
        } else counts.failed++;
      }
      for (const source of item.sources) this.state.seen[sourceKey(item.link.id, source)] = now;
      delete this.state.pending[key];
      this.save();
    }
    if (Object.values(counts).some(Boolean))
      this.host.log?.(
        counts.failed || counts.deferred ? "warn" : "info",
        "dws.documents_polled",
        "DingTalk group documents processed",
        counts,
      );
  }
}
