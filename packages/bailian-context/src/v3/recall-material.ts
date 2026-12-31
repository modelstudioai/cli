import { realpathSync, lstatSync } from "node:fs";
import { join } from "node:path";
import type { ContextEngine } from "../engine/context-engine.ts";
import { digest, keyOf, type Catalog } from "./store.ts";
import { access, agentSource, pathScopes, scopeId, readPolicy } from "./source-policy.ts";
import { excludedFromArchive, externalChatReference } from "./privacy.ts";
import { originalTurn } from "./origin.ts";
import type { Item } from "./recall.ts";

type Material = {
  file: string;
  id: string;
  kind: string;
  hash: string;
  version: string;
  grant: string;
  owner?: string;
  parents?: string[];
};
function grant(
  store: Catalog,
  engine: ContextEngine,
  host: string,
  cwd: string,
  kind: string,
  id: string,
  hash: string,
) {
  const cfg = engine.getConfig();
  const install = store.get<{ token: string }>("hostInstall", host);
  const source = agentSource(host);
  const limits = access(store, source, [
    ...pathScopes(store, source, cwd),
    scopeId(store, source, host, cwd),
  ]);
  const local = kind === "wiki" ? "wiki" : "daily";
  const object = kind === "daily" ? id.slice(6) : keyOf(hash);
  const record = keyOf(store.scope, local, object, hash, []);
  const rule = access(store, local, [record]);
  const verdict = store.get<{ result: string }>("privacyRecord", record);
  const privacy = readPolicy(store).privacy;
  if (
    !install ||
    !limits.collect ||
    limits.private ||
    !rule.collect ||
    rule.private ||
    (verdict ? verdict.result !== "ordinary" : privacy.enabled && privacy.semantic)
  )
    return;
  return keyOf(
    store.scope,
    host,
    cwd,
    install.token,
    cfg.v3?.epoch,
    store.get("hostGeneration", host),
    limits.version,
    limits.generation,
    rule.generation,
  );
}
// File content is never an authority for its own audience. Only the local
// process which actually created a scoped item can bind this digest.
export function recordMaterial(
  store: Catalog,
  engine: ContextEngine,
  host: string,
  cwd: string,
  file: string,
  id: string,
  kind: string,
  text: string,
) {
  const cfg = engine.getConfig();
  if (
    !["daily", "wiki", "skill"].includes(kind) ||
    excludedFromArchive(text, cfg) ||
    externalChatReference(text) ||
    originalTurn(text) !== text ||
    store.containsDwsCopy(text) ||
    store.get("generatedKnowledge", digest(text))
  )
    return;
  const path = realpathSync(cwd),
    hash = digest(text);
  const stamp = grant(store, engine, host, path, kind, id, hash);
  if (!stamp) return;
  const doc = engine.mdStore.loadDocument(join(engine.mdStore.paths.home, file));
  const version = kind === "daily" ? keyOf(doc.frontmatter) : digest(doc.raw);
  store.put<Material>("projectMaterial", keyOf(stamp, id), {
    file,
    id,
    kind,
    hash,
    version,
    grant: stamp,
    owner: host,
    parents: [
      ...pathScopes(store, agentSource(host), path),
      scopeId(store, agentSource(host), host, path),
    ],
  });
}
export function readMaterials(
  store: Catalog,
  engine: ContextEngine,
  host: string,
  cwd: string,
  publicOnly = false,
): Item[] {
  const root = realpathSync(engine.mdStore.paths.home),
    path = realpathSync(cwd);
  const results: Item[] = [];
  for (const entry of store.all<Material>("projectMaterial")) {
    try {
      const { id, kind, hash, file } = entry;
      if (kind === "daily" && publicOnly) continue;
      const bound = entry.grant === grant(store, engine, host, path, kind, id, hash);
      if (!bound && !["wiki", "skill"].includes(kind)) continue;
      if (entry.owner && entry.parents) {
        const source = access(store, agentSource(entry.owner), entry.parents);
        if (!source.collect || source.private) continue;
      }
      const absolute = join(root, file);
      if (
        !/^(?:daily\/[\d-]+|(?:digest\/wiki|skills)\/[a-f\d-]+)\.md$/u.test(file) ||
        realpathSync(absolute) !== absolute ||
        !lstatSync(absolute).isFile()
      )
        continue;
      const doc = engine.mdStore.loadDocument(absolute),
        meta = doc.frontmatter;
      if (
        doc.scope !== "default" ||
        (kind !== "daily" && !engine.currentDocument(doc)) ||
        doc.kind !== kind ||
        meta.superseded_by ||
        (meta.valid_from && !(Date.parse(meta.valid_from) <= store.now())) ||
        (meta.valid_until && !(Date.parse(meta.valid_until) > store.now()))
      )
        continue;
      let text = doc.body.trim();
      if (kind === "daily") {
        if (keyOf(meta) !== entry.version) continue;
        const matches = text
          .split(/^### /mu)
          .filter((chunk) => chunk.includes("segmentId: " + id.slice(6)));
        if (matches.length !== 1) continue;
        const [, line, blank, ...lines] = matches[0].split("\n");
        if (
          blank !== "" ||
          !line.startsWith("> scope: default | segmentId: " + id.slice(6) + " | source: agent:")
        )
          continue;
        text = lines.join("\n").trim();
      } else {
        if (doc.id !== id || digest(doc.raw) !== entry.version) continue;
        if (digest(text) !== hash) text = text.replace(/^# [^\n]+\n\n/u, "");
      }
      if (
        digest(text) !== hash ||
        excludedFromArchive(text, engine.getConfig()) ||
        store.containsDwsCopy(text)
      )
        continue;
      if (kind !== "daily") {
        const originalHost = meta.source?.match(/^agent:([\w.-]+)$/u)?.[1];
        if (originalHost && !access(store, agentSource(originalHost)).collect) continue;
        const local = kind === "wiki" ? "wiki" : "daily";
        const record = keyOf(store.scope, local, keyOf(text), hash, []);
        const rule = access(store, local, [record]);
        const decision = store.get<{ result: string }>("privacyRecord", record);
        if (
          !rule.collect ||
          rule.private ||
          (decision && decision.result !== "ordinary") ||
          (!bound && !decision && !entry.owner && !/^agent:[\w.-]+$/u.test(meta.source ?? ""))
        )
          continue;
      }
      results.push({
        ref: "pctx-ref-" + keyOf(entry),
        source: kind,
        // Never expose a title-derived id or local path. Use the managed file UUID.
        materialId:
          kind === "daily"
            ? /^daily:[a-f0-9-]{8,64}$/u.test(id)
              ? id
              : undefined
            : file.match(/\/([a-f0-9-]+)\.md$/u)?.[1],
        text,
        score: 0,
      });
    } catch {
      continue;
    }
  }
  return results;
}
