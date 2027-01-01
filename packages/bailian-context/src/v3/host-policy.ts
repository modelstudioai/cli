import { access, agentSource, readPolicy } from "./source-policy.ts";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { Catalog, keyOf, digest } from "./store.ts";
import { automation, parseMode, documentAuto, targetOf, resources } from "./permissions.ts";
import type { PctxConfig } from "../shared/index.ts";
import { archiveRestriction, externalChatReference } from "./privacy.ts";
import { isAutomatedTurnText, isCaptureDisabledByEnv } from "../shared/isolation.ts";
import type { Archive } from "./runtime.ts";
import type { ManualArchive } from "./manual.ts";
import type { Evidence } from "./registry.ts";
export const recallRanges = {
  results: [5, 1, 20],
  tokens: [1500, 64, 6000],
  minutes: [15, 1, 60],
  localMs: [450, 10, 2000],
  cloudMs: [1500, 50, 5000],
} as const;
type Policy = { mode?: string; chat?: string; documents?: string; recall?: string } & Partial<
  Record<keyof typeof recallRanges, number>
>;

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
    if (
      ["mode", "chat", "documents", "recall", ...Object.keys(recallRanges)].some(
        (key) => key in flags,
      )
    )
      throw Error("Conflicting flags / 参数冲突");
    value = {};
    if (!preview && Object.keys(previous).length) {
      store.drop("hostPolicy", host);
      store.put("hostGeneration", host, randomUUID());
      store.put("hostRevision", host, randomUUID());
    }
  }
  if ("mode" in flags) value.mode = parseMode(flags.mode);
  for (const key of ["chat", "documents", "recall"] as const)
    if (key in flags) {
      const setting = flags[key];
      if (
        key === "recall" &&
        typeof setting === "string" &&
        ["smart", "parallel", "local"].includes(setting)
      ) {
        value.recall = setting;
        continue;
      }
      if (setting !== "on" && setting !== "off") throw Error("Expected on/off / 请选择 on 或 off");
      value[key] = setting;
    }
  const limits = {} as Record<keyof typeof recallRanges, number>;
  for (const key of Object.keys(recallRanges) as (keyof typeof recallRanges)[]) {
    const [fallback, min, max] = recallRanges[key];
    if (key in flags) {
      const input = flags[key];
      const number = typeof input === "string" && /^\d+$/u.test(input) ? Number(input) : input;
      if (
        typeof number !== "number" ||
        !Number.isSafeInteger(number) ||
        number < min ||
        number > max
      )
        throw Error("Invalid recall limit / 召回上限无效");
      value[key] = number;
    }
    limits[key] = value[key] ?? fallback;
  }
  if (!preview && !isDeepStrictEqual(value, previous) && !flags.inherit) {
    store.put("hostRevision", host, randomUUID());
    store.put("hostPolicy", host, value);
    if (flags.chat === "off") store.put("hostGeneration", host, randomUUID());
  }
  const modes = ["local", "search", "manual", "auto"];
  const global = automation(cfg);
  // Evaluate both capabilities against one freshly read policy per call.
  const rules = readPolicy(store);
  const agent = access(store, agentSource(host), [], undefined, rules);
  const mode = modes[Math.min(modes.indexOf(global), modes.indexOf(value.mode ?? global))];
  const allowed =
    cfg.scopes.default === "default" &&
    cfg.v3?.mode === "shadow" &&
    (cfg.scopes.profiles[host === "claude" ? "claude-code" : host] ?? ["default"]).includes(
      "default",
    );
  return {
    override: value,
    limits,
    strategy:
      !allowed || value.chat === "off" || value.recall === "off" || !agent.collect
        ? "off"
        : mode === "local" ||
            value.recall === "local" ||
            value.recall === "on" ||
            !agent.sync ||
            cfg.controls?.daily === "local"
          ? "local"
          : (value.recall ?? "smart"),
    mode,
    chat: allowed && value.chat !== "off" && agent.collect,
    documents:
      allowed &&
      access(store, "agents.documents", [], undefined, rules).sync &&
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
    (!resources(cfg).knowledge && (night || !resources(cfg).memory)) ||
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
    Object.fromEntries(
      Object.entries(access.override).filter(([key]) => !(key in recallRanges) && key !== "recall"),
    ),
    targetOf(cfg),
    cfg.v3?.epoch,
    night ? undefined : cfg.controls,
  );
}
type Ticket = { object: string; grant: string };
export async function drainHost(archive: Archive, manual: ManualArchive, live: () => PctxConfig) {
  if (isCaptureDisabledByEnv()) return;
  const store = archive.store;
  for (const ticket of store.all<Ticket>("hostQueue").slice(0, 8)) {
    const { object, grant } = ticket;
    const row = store.get<{
      host: string;
      text: string;
      evidence: string;
      parents?: string[];
      traceOnly?: boolean;
    }>("hostMessage", object);
    if (!row) continue;
    if (row.traceOnly || isAutomatedTurnText(row.text)) {
      store.drop("hostQueue", object);
      continue;
    }
    const valid = () => {
      if (hostGrant(store, live(), row.host, row.text) !== grant) return false;
      const proof = store.require<Evidence>("evidence", row.evidence);
      archive.registry.verify(proof, ["read", "retain", "publish"]);
      const permissions = access(store, agentSource(row.host), row.parents);
      return (
        permissions.sync &&
        proof.hash === digest(row.text) &&
        (resources(live()).knowledge ||
          (resources(live()).memory && proof.self === "self" && !permissions.private))
      );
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
