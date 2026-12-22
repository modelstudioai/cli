import { z } from "zod";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { PctxConfig } from "../shared/index.ts";
import { unsafeText } from "./privacy.ts";
import { targetOf } from "./permissions.ts";
import { type Catalog, keyOf } from "./store.ts";
export const sources = [
  "agents.codex",
  "agents.claude",
  "agents.cursor",
  "agents.qoder",
  "agents.antigravity",
  "agents.other",
  "agents.documents",
  "dingtalk.group",
  "dingtalk.direct",
  "dingtalk.documents",
  "dingtalk.attachments",
  "dingtalk.minutes",
  "daily",
  "manual",
  "wiki",
] as const;
export type SourceName = (typeof sources)[number];
export function agentSource(host: string): SourceName {
  const name = "agents." + (host === "claude-code" ? "claude" : host);
  return (
    sources.find((source) => source === name && source !== "agents.documents") ?? "agents.other"
  );
}
const privacy = z.strictObject({
  enabled: z.boolean(),
  logic: z.boolean(),
  semantic: z.boolean(),
  syncPrivate: z.boolean(),
});
const options = z.strictObject({
  collect: z.boolean(),
  sync: z.boolean(),
  dream: z.enum(["active", "reference", "off"]),
});
const mark = z.enum(["private", "local", "stop", "ordinary"]);
const revision = z.string().regex(/^[a-f0-9]{64}$/u);
const schema = z.strictObject({
  version: z.number().int().nonnegative(),
  nightSince: z.partialRecord(z.enum(sources), z.number().int().positive()).default({}),
  generation: z.partialRecord(z.enum(sources), z.number().int().nonnegative()).default({}),
  privacy,
  sources: z.partialRecord(z.enum(sources), options),
  rules: z.record(revision, mark),
  since: z.partialRecord(z.enum(sources), z.number()),
});
type Policy = z.infer<typeof schema>;
const defaults: Policy = {
  version: 0,
  nightSince: {},
  generation: {},
  privacy: { enabled: true, logic: true, semantic: false, syncPrivate: false },
  sources: {},
  rules: {},
  since: {},
};
export function readPolicy(store: Catalog): Policy {
  return schema.parse(store.get("settings", "privacy-v1") ?? defaults);
}
export function scopeId(store: Catalog, source: SourceName, account: string, object: string) {
  if (!account.trim() || !object.trim()) throw Error("missing_identity");
  return keyOf(store.scope, source, account, object);
}
export function pathScopes(store: Catalog, source: SourceName, file: string) {
  const canonical = realpathSync(file);
  if (
    canonical !== resolve(file) &&
    !(process.platform === "darwin" && canonical === "/private" + resolve(file))
  )
    throw Error("unsafe_path");
  const ids: string[] = [];
  for (let current = canonical; current !== dirname(current); current = dirname(current))
    ids.push(scopeId(store, source, "filesystem", current));
  return ids;
}
const referenceSource = (source: SourceName) => /documents|attachments|minutes|wiki/u.test(source);
function configured(policy: Policy, source: SourceName): z.infer<typeof options> {
  return (
    policy.sources[source] ?? {
      collect: true,
      sync: true,
      dream: source === "manual" ? "off" : referenceSource(source) ? "reference" : "active",
    }
  );
}
export function access(
  store: Catalog,
  source: SourceName,
  ids: string[] = [],
  sent?: number,
  policy = readPolicy(store),
) {
  const settings = configured(policy, source);
  const marks = ids.map((id) => policy.rules[id]);
  const collect = settings.collect && !marks.includes("stop");
  const sync =
    collect &&
    settings.sync &&
    !marks.includes("local") &&
    (sent === undefined || sent >= (policy.since[source] ?? 0));
  return {
    collect,
    sync,
    dream: collect ? settings.dream : "off",
    private: marks.includes("private"),
    version: policy.version,
    generation: Math.max(
      policy.generation[source] ?? 0,
      ...ids.map((id) => store.get<number>("scopeRevision", id) ?? 0),
    ),
  };
}
type ObjectHint = {
  id: string;
  source: SourceName;
  kind: string;
  label?: string;
  binding: string;
  evidence?: string;
  at: number;
};
function objectBinding(store: Catalog, cfg: PctxConfig, source: SourceName) {
  const host = source.split(".")[1];
  return keyOf(
    targetOf(cfg),
    source.startsWith("dingtalk.")
      ? cfg.plugins["dingtalk-dws"]
      : [
          store.get("hostGeneration", host),
          store.get<{ token: string }>("hostInstall", host)?.token,
        ],
  );
}
export function rememberObject(
  store: Catalog,
  cfg: PctxConfig,
  source: SourceName,
  id: string,
  kind: string,
  label?: string,
  evidence?: string,
) {
  if (!cfg.v3?.detail || !access(store, source, [id]).collect) return;
  const safe =
    label && label.length <= 56 && !/[<>\r\n]|https?:/iu.test(label) && !unsafeText(label, cfg)
      ? label
      : undefined;
  store.put<ObjectHint>("objectHint", id, {
    id,
    source,
    kind,
    label: safe,
    binding: objectBinding(store, cfg, source),
    evidence,
    at: store.now(),
  });
}
