import { access, agentSource } from "./source-policy.ts";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { Catalog, keyOf, digest } from "./store.ts";
import { automation, parseMode, documentAuto, targetOf, resources } from "./permissions.ts";
import type { PctxConfig } from "../shared/index.ts";
import { archiveRestriction, externalChatReference } from "./privacy.ts";
import type { Archive } from "./runtime.ts";
import type { ManualArchive } from "./manual.ts";
import type { Evidence } from "./registry.ts";
type Policy = { mode?: string; chat?: string; documents?: string };

export function policy(
  store: Catalog,
  host: string,
  cfg: PctxConfig,
  flags: Record<string, unknown> = {},
  preview = false,
) {
  let value = store.get<Policy>("hostPolicy", host) ?? {};
  const previous = { ...value };
  if (flags.inherit) {
    if (["mode", "chat", "documents"].some((key) => key in flags))
      throw Error("Conflicting flags / 参数冲突");
    value = {};
    if (!preview && Object.keys(previous).length) {
      store.drop("hostPolicy", host);
      store.put("hostGeneration", host, randomUUID());
      store.put("hostRevision", host, randomUUID());
    }
  }
  if ("mode" in flags) value.mode = parseMode(flags.mode);
  for (const key of ["chat", "documents"] as const)
    if (key in flags) {
      const setting = flags[key];
      if (setting !== "on" && setting !== "off") throw Error("Expected on/off / 请选择 on 或 off");
      value[key] = setting;
    }
  if (
    !preview &&
    !isDeepStrictEqual(value, previous) &&
    ["mode", "chat", "documents"].some((key) => key in flags)
  ) {
    store.put("hostRevision", host, randomUUID());
    store.put("hostPolicy", host, value);
    if (flags.chat === "off") store.put("hostGeneration", host, randomUUID());
  }
  const modes = ["local", "search", "manual", "auto"];
  const global = automation(cfg);
  const mode = modes[Math.min(modes.indexOf(global), modes.indexOf(value.mode ?? global))];
  const allowed =
    cfg.scopes.default === "default" &&
    cfg.v3?.mode === "shadow" &&
    (cfg.scopes.profiles[host === "claude" ? "claude-code" : host] ?? ["default"]).includes(
      "default",
    );
  return {
    override: value,
    mode,
    chat: allowed && value.chat !== "off" && access(store, agentSource(host)).collect,
    documents:
      allowed &&
      access(store, "agents.documents").sync &&
      mode === "auto" &&
      value.documents !== "off" &&
      documentAuto(cfg, "agent"),
  };
}
const accessForHost = (store: Catalog, host: string) => access(store, agentSource(host));
export function hostGrant(
  store: Catalog,
  cfg: PctxConfig,
  host: string,
  text: string,
  night = false,
) {
  const install = store.get<{ token: string }>("hostInstall", host);
  const access = policy(store, host, cfg);
  const accessPolicy = accessForHost(store, host);
  if (
    !install ||
    !accessPolicy.sync ||
    !access.chat ||
    access.mode !== "auto" ||
    (night
      ? accessPolicy.dream === "off" ||
        !cfg.dream.enabled ||
        !cfg.dream.synthesisEnabled ||
        cfg.dream.autoKnowledge?.target !== targetOf(cfg)
      : cfg.controls?.daily === "local") ||
    !cfg.bailian.workspaceId ||
    !resources(cfg).knowledge ||
    (!night && (externalChatReference(text) || store.hasDwsRevision(digest(text.trim())))) ||
    archiveRestriction(text) ||
    Buffer.byteLength(text) > 8192
  )
    return;
  return keyOf(
    install.token,
    ...(night ? [cfg.dream.autoKnowledge] : []),
    ...(accessPolicy.generation ? [accessPolicy.generation] : []),
    store.get("hostGeneration", host),
    access.override,
    targetOf(cfg),
    cfg.v3?.epoch,
    night ? undefined : cfg.controls,
  );
}
type Ticket = { object: string; grant: string };
export async function drainHost(archive: Archive, manual: ManualArchive, live: () => PctxConfig) {
  const store = archive.store;
  for (const ticket of store.all<Ticket>("hostQueue").slice(0, 8)) {
    const { object, grant } = ticket;
    const row = store.get<{ host: string; text: string; evidence: string; parents?: string[] }>(
      "hostMessage",
      object,
    );
    if (!row) continue;
    const valid = () => {
      if (hostGrant(store, live(), row.host, row.text) !== grant) return false;
      const proof = store.require<Evidence>("evidence", row.evidence);
      archive.registry.verify(proof, ["read", "retain", "publish"]);
      return proof.hash === digest(row.text);
    };
    // Claim before invoking a model. Interrupted or ambiguous sends remain review-only.
    const claimed = store.atomic(() => {
      if (store.get<Ticket>("hostQueue", object)?.grant !== grant) return false;
      store.drop("hostQueue", object);
      store.put("hostReview", object, ticket);
      return true;
    });
    if (!claimed) continue;
    try {
      if (!valid()) continue;
      await manual.autoDaily(row.text, false, valid, {
        source: agentSource(row.host),
        object,
        parents: row.parents,
      });
      store.drop("hostReview", object);
    } catch {
      continue;
    }
  }
}
