import { keyOf, digest } from "../../v3/store.ts";
import { restricted } from "./attachments.ts";
import { hardRestriction } from "../../v3/privacy.ts";
function protectedData(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(protectedData);
  const record = value as Record<string, unknown>;
  return (
    restricted(record) ||
    record.localOnly === true ||
    record.sensitive === true ||
    ["private", "local", "stop", "confidential"].includes(
      String(record.visibility ?? record.classification),
    ) ||
    Object.values(record).some(protectedData)
  );
}
const sensitive = (text: string) =>
  hardRestriction(text) || /机密|保密|私密|敏感|内部专用|confidential|private/iu.test(text);
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import type { ContextEngine, QueryResponse } from "../../engine/context-engine.ts";
import type { CompactRecallItem } from "../../engine/rrf.ts";
import type { SearchDiagnostics } from "../../engine/query-cloud.ts";
import { estimateTokens } from "../../shared/index.ts";
import { pctxWriter } from "../../v3/usage.ts";
import type { Archive } from "../../v3/runtime.ts";
import { access, scopeId } from "../../v3/source-policy.ts";
import { safeQuery } from "../../v3/recall.ts";

export const switches = ["docSearch", "aiSearch", "keywordRead"] as const;
export function options(config: Record<string, unknown> = {}) {
  return Object.fromEntries(
    switches.map((key) => [key, config[key] === undefined || config[key] === true]),
  );
}
type Phase = "docSearch" | "aiSearch" | "keywordRead";
type Stats = {
  status: string;
  ms: number;
  raw: number;
  filtered: number;
  accepted: number;
  partial?: boolean;
  sent?: boolean;
};
export type DwsStats = Partial<Record<Phase, Stats>> & {
  traceId?: string;
  pre?: number;
  post?: number;
  searchBudget?: number;
  status: string;
  round: "keyword" | "ai";
  returned: number;
  ms: number;
};
type Output = { stats: DwsStats; items: CompactRecallItem[]; valid: () => boolean };
const row = z.object({
  nodeId: z.string().regex(/^[a-zA-Z0-9_-]{4,200}$/),
  url: z.string().regex(/^https:\/\/alidocs\.dingtalk\.com\/[^\s?#]+/),
  name: z.string().optional(),
  title: z.string().optional(),
  docType: z.string().optional(),
  meta: z.object({ doc_type: z.string().optional() }).optional(),
});
const profiles = z.object({
  success: z.literal(true),
  currentProfile: z.string(),
  profiles: z.array(
    z.object({
      profile: z.string(),
      corpId: z.string(),
      userId: z.string(),
      status: z.string(),
      isOrgCurrent: z.boolean(),
      isCurrent: z.boolean(),
    }),
  ),
});
const permissions = /permission|forbidden|unauthor|denied|权限|登录|401|403|scope/i;
let running = 0;
function invoke(
  args: string[],
  deadline: number,
  valid: () => boolean,
  signal?: AbortSignal,
  sent?: () => void,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted || !valid()) return reject(Error("denied"));
    if (Date.now() >= deadline) return reject(Error("timeout"));
    if (running >= 8) return reject(Error("busy"));
    const child = spawn("dws", args, {
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    child.once("spawn", () => sent?.());
    running++;
    let stdout = "",
      stderr = "",
      failure = "";
    const stop = (reason: string) => {
      if (failure) return;
      failure = reason;
      try {
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const cancel = () => stop("cancelled");
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => stop("timeout"), deadline - Date.now());
    const guard = setInterval(() => {
      if (!valid()) stop("denied");
    }, 250);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      if (!failure) stdout += chunk;
      if (stdout.length > 512000) stop("overflow");
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 4096) stderr += chunk;
    });
    child.on("error", () => {
      failure = "unavailable";
    });
    child.on("close", (code) => {
      running--;
      clearTimeout(timer);
      clearInterval(guard);
      signal?.removeEventListener("abort", cancel);
      if (failure || code !== 0)
        return reject(Error(failure || (permissions.test(stderr + stdout) ? "denied" : "error")));
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(Error("error"));
      }
    });
  });
}
function state(error: unknown) {
  return error instanceof Error &&
    /^(timeout|denied|busy|overflow|cancelled|unavailable)$/.test(error.message)
    ? error.message
    : "error";
}
export function keyword(text: string) {
  const term = text
    .trim()
    .replace(/^(?:请问|请帮我|帮我|你知道|如何|怎么|做|查找|查一下|搜索)+/u, "")
    .replace(/[吗呢？?。！!]+$/u, "")
    .trim();
  return /^[\p{L}\d][\p{L}\d ._-]{1,63}$/u.test(term) &&
    /\p{L}/u.test(term) &&
    !/(?:私密|私人|隐私|密码|密钥|机密|保密|身份证|手机号|token|secret|password|credential|api.?key|\d{7}|[a-z\d_-]{32})/iu.test(
      text,
    )
    ? term
    : "";
}
export async function lookup(
  engine: ContextEngine,
  archive: Archive,
  text: string,
  supplement: boolean,
  allowed: () => boolean,
  budget: number,
  signal?: AbortSignal,
  titlesOnly = false,
): Promise<Output> {
  const started = Date.now(),
    deadline = started + budget,
    traceId = randomUUID();
  const stats: DwsStats = {
    traceId,
    round: supplement ? "ai" : "keyword",
    status: "denied",
    returned: 0,
    ms: 0,
  };
  const empty = { stats, items: [], valid: () => false };
  try {
    const term = keyword(text);
    const binding = () => {
      const cfg = engine.stateStore.loadConfig(),
        plugin = cfg.plugins["dingtalk-dws"];
      const history = engine.stateStore.loadState().plugins["dingtalk-dws"]?.history as
        | { profile?: string }
        | undefined;
      const profile = history?.profile;
      if (
        cfg.dingtalkArchive?.mode === "local" ||
        cfg.dingtalkArchive?.documents?.mode === "local" ||
        !term ||
        !profile ||
        !/^[\w.-]+:[\w.-]+$/u.test(profile) ||
        !plugin?.enabled ||
        plugin.source !== "builtin:dingtalk-dws" ||
        plugin.scope !== "default" ||
        cfg.scopes.default !== "default" ||
        cfg.v3?.principal !== "local" ||
        cfg.v3.tenant !== "local" ||
        !archive.registry.scopeValid() ||
        !access(archive.store, "dingtalk.documents").sync ||
        !allowed() ||
        !safeQuery(text, cfg) ||
        !safeQuery(term, cfg) ||
        archive.store.containsDwsCopy(term) ||
        (plugin.config.profile &&
          plugin.config.profile !== "default" &&
          plugin.config.profile !== profile)
      )
        return;
      return { profile, ...options(plugin.config) };
    };
    const initial = binding();
    if (!initial) return empty;
    const { profile } = initial,
      settings = options(engine.getConfig().plugins["dingtalk-dws"]?.config);
    if (!settings[supplement ? "aiSearch" : "docSearch"]) {
      stats.status = "disabled";
      return empty;
    }
    const valid = () => {
      try {
        return !signal?.aborted && JSON.stringify(initial) === JSON.stringify(binding());
      } catch {
        return false;
      }
    };
    const verify = async (stage: "pre" | "post") => {
      const begin = performance.now();
      try {
        const list = profiles.parse(
          await invoke(
            ["profile", "list", "-f", "json"],
            Math.min(deadline, Date.now() + 1250),
            valid,
            signal,
          ),
        );
        const current = list.profiles.filter((entry) => entry.isOrgCurrent);
        if (
          list.currentProfile !== profile ||
          current.length !== 1 ||
          !current[0]?.isCurrent ||
          current[0].status !== "active" ||
          current[0].profile !== profile ||
          current[0].corpId + ":" + current[0].userId !== profile
        )
          throw Error("denied");
      } finally {
        stats[stage] = Math.round(performance.now() - begin);
      }
    };
    await verify("pre");
    async function phase(
      phaseName: Phase,
      args: string[],
      limit: number,
      parse: (data: unknown, counts: Stats) => void,
    ) {
      const startedAt = Date.now(),
        id = randomUUID();
      let requested = false;
      const counts: Stats = { status: "success", ms: 0, raw: 0, filtered: 0, accepted: 0 };
      stats[phaseName] = counts;
      const reserve = budget > 2000 ? Math.min(1250, Math.max(950, (stats.pre ?? 0) + 120)) : 250;
      const until = Math.min(deadline - reserve, startedAt + limit);
      if (phaseName !== "keywordRead") stats.searchBudget = Math.max(0, until - startedAt);
      try {
        const data = await invoke(
          [...args, "--profile", profile, "--format", "json"],
          until,
          valid,
          signal,
          () => {
            requested = true;
          },
        );
        if (!valid()) throw Error("denied");
        if (
          (data as { success?: boolean })?.success === false ||
          (data as { status?: string })?.status === "failed"
        )
          throw Error(permissions.test(JSON.stringify(data)) ? "denied" : "error");
        parse(data, counts);
      } catch (error) {
        counts.status = state(error);
      }
      counts.sent = requested;
      counts.ms = Date.now() - startedAt;
      counts.filtered = counts.raw - counts.accepted;
      const status =
        counts.status === "success" ? "success" : counts.status === "denied" ? "denied" : "failed";
      if (requested)
        archive.usage?.record(
          {
            id,
            traceId,
            kind: "source",
            startedAt,
            status,
            operation: phaseName,
            source: "dingtalk.documents",
            reasons: [counts.status],
            attempts: [{ id, sentAt: startedAt, status, ms: counts.ms }],
            revision: 1,
            producer: "pctx",
            event: id,
          },
          pctxWriter,
        );
    }
    const readable = (node: string) => {
      const store = archive.store;
      const object = keyOf("dingtalk://poll-doc/" + digest(profile) + "/" + node);
      // Existing privacy findings are keyed by the original artifact, body hash and chat parents.
      const findings = store.db
        .prepare(
          "SELECT value FROM records WHERE kind='privacyRecord' AND json_extract(value,'$.source')='dingtalk.documents'",
        )
        .all();
      const inherited: string[] = [];
      for (const record of findings) {
        const finding = JSON.parse(String(record.value));
        if (
          finding.id !==
          keyOf(store.scope, "dingtalk.documents", object, finding.hash, finding.parents)
        )
          continue;
        if (finding.result !== "ordinary") return false;
        inherited.push(finding.id, ...finding.parents);
      }
      const rights = access(archive.store, "dingtalk.documents", [
        ...inherited,
        object,
        scopeId(archive.store, "dingtalk.documents", profile, node),
      ]);
      return rights.sync && !rights.private;
    };
    const documents = new Map<string, CompactRecallItem>();
    let read = false;
    async function search(ai: boolean) {
      const name = ai ? "aiSearch" : "docSearch";
      if (!settings[name]) return;
      let node = "";
      let preferred = false;
      await phase(
        name,
        ai
          ? ["aisearch", "enterprise", "--queries", term, "--types", "document"]
          : ["doc", "+search", "--query", term],
        ai ? 6000 : 2800,
        (data, counts) => {
          const list = ai
            ? z.object({ success: z.literal(true), result: z.array(z.unknown()) }).parse(data)
                .result
            : z
                .object({
                  status: z.enum(["success", "partial_success"]),
                  documents: z.array(z.unknown()),
                })
                .parse(data).documents;
          counts.partial = ai || (data as { complete?: boolean }).complete !== true;
          counts.raw = list.length;
          const excluded = new Set(
            list
              .filter(protectedData)
              .map((candidate) => (candidate as { nodeId?: string })?.nodeId),
          );
          for (const candidate of list.slice(0, 10)) {
            const parsed = row.safeParse(candidate);
            if (!parsed.success) continue;
            const doc = parsed.data;
            const title = (ai ? doc.title : doc.name)
              ?.replace(/<[^>]*>|[\p{C}]/gu, "")
              .trim()
              .slice(0, 120);
            const url = new URL(doc.url);
            if (
              !title ||
              !readable(doc.nodeId) ||
              !url.pathname.split("/").includes(doc.nodeId) ||
              excluded.has(doc.nodeId) ||
              sensitive(title) ||
              !safeQuery(title, engine.getConfig())
            )
              continue;
            if (!/^\/i\/nodes\/[a-zA-Z0-9_-]+\/?$/u.test(url.pathname)) continue;
            const link = url.origin + url.pathname;
            const exact = title.toLowerCase().includes(term.toLowerCase());
            if (documents.has(doc.nodeId) && (ai || documents.get(doc.nodeId)!.score > 1)) continue;
            const item: CompactRecallItem = {
              id:
                "dws-" +
                createHash("sha256")
                  .update(profile + "\0" + doc.nodeId)
                  .digest("hex")
                  .slice(0, 24),
              origin: "dingtalk",
              kind: "observation",
              scope: "default",
              title,
              source: link,
              content:
                (exact ? "标题匹配 / Title only" : "未核实候选 / Unverified candidate") +
                " · " +
                link,
              score: exact ? 0.7 : 0.2,
              expandable: false,
            };
            documents.set(doc.nodeId, item);
            counts.accepted++;
            if (exact && (doc.docType ?? doc.meta?.doc_type) === "adoc") {
              const guide =
                /(?:怎么|如何|步骤|方法|方案|how to)/iu.test(text) &&
                /(?:方案|说明|手册|指南|流程|步骤|教程|实践|guide|tutorial)/iu.test(title);
              if (!node || (!preferred && guide)) {
                node = doc.nodeId;
                preferred = guide;
              }
            }
          }
        },
      );
      if (
        !node ||
        !readable(node) ||
        titlesOnly ||
        !settings.keywordRead ||
        read ||
        !valid() ||
        Date.now() + 1300 >= deadline
      )
        return;
      read = true;
      await phase(
        "keywordRead",
        ["doc", "+fetch", "--node", node, "--scope", "keyword", "--keyword", term],
        2600,
        (data, counts) => {
          const result = z
            .object({
              status: z.literal("success"),
              target: z.object({ canonicalId: z.literal(node), product: z.literal("doc") }),
              content: z.object({ matches: z.array(z.object({ content: z.string() })) }),
            })
            .parse(data);
          if (
            protectedData(data) ||
            result.content.matches.some((match) => sensitive(match.content))
          ) {
            documents.delete(node);
            counts.raw = result.content.matches.length;
            return;
          }
          const item = documents.get(node)!;
          counts.raw = result.content.matches.length;
          for (const match of result.content.matches) {
            const plain = match.content
              .replace(/<[^>]*>/gu, " ")
              .replace(/\s+/gu, " ")
              .trim();
            const offset = plain.toLowerCase().indexOf(term.toLowerCase());
            const excerpt = plain.slice(Math.max(0, offset - 40), offset + 90);
            if (
              offset < 0 ||
              plain === item.title ||
              excerpt === item.title ||
              !safeQuery(excerpt, engine.getConfig())
            )
              continue;
            item.content = "正文节选 / Excerpt · " + excerpt + " · " + item.source;
            item.score = 1.4;
            counts.accepted++;
            break;
          }
        },
      );
    }
    await search(supplement);
    const states = switches.flatMap((key) => stats[key]?.status ?? []);
    stats.status = states.every((value) => value === "success")
      ? "success"
      : states.includes("success")
        ? "partial"
        : (states[0] ?? "error");
    if (stats.keywordRead && stats.keywordRead.status !== "success") documents.clear();
    if (!documents.size) return empty;
    if (states.includes("denied")) {
      stats.status = "denied";
      return empty;
    }
    await verify("post");
    return {
      stats,
      items: [...documents.values()],
      valid: () => valid() && [...documents.keys()].every(readable),
    };
  } catch (error) {
    stats.status = state(error);
    return empty;
  } finally {
    stats.ms = Date.now() - started;
  }
}
export function mergeDocuments(
  response: QueryResponse,
  output: Output | undefined,
  limit: number,
  diagnostics: SearchDiagnostics,
  rrfK: number,
) {
  if (!output) return response;
  const { stats, items, valid } = output;
  diagnostics.dingtalk = stats;
  if (!items.length || !valid()) return { ...response, dingtalk: stats };
  const merged = [...response.items];
  const canonical = (source?: string) => source?.split(/[?#]/u)[0]?.replace(/\/$/u, "");
  for (const item of items.sort((left, right) => right.score - left.score).slice(0, 2)) {
    const index = merged.findIndex(
      (prior) => canonical(prior.source) === canonical(item.source) || prior.id === item.id,
    );
    if (index >= 0) merged.splice(index, 1);
    // Align live documents to reciprocal ranks. Keep a leading verified hit ahead of snippets.
    const rank = item.score > 1 ? 1.5 : item.score > 0.5 ? 3.5 : stats.round === "ai" ? 4.5 : 6.5;
    const score =
      response.tier === "T2"
        ? 1 / (rrfK + rank)
        : (response.items[Math.floor(rank) - 1]?.score ?? 0) * 0.99;
    merged.push({ ...item, score: Number(score.toFixed(5)) });
  }
  merged.sort((left, right) => right.score - left.score);
  const selected = merged.slice(0, limit);
  stats.returned = selected.filter((item) => item.origin === "dingtalk").length;
  return {
    ...response,
    dingtalk: stats,
    items: selected,
    approxTokens: estimateTokens(JSON.stringify(selected)),
  };
}
