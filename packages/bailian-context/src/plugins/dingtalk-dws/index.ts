import {
  defineContextPlugin,
  type ArtifactRef,
  type ContextSourcePlugin,
  type PluginHostContext,
  type PointerResolution,
  type StandardArtifact,
  type StandardMessage,
} from "../contract.ts";
import { SystemDwsRunner, type DwsCommandRunner, type DwsEventStreamHandle } from "./runner.ts";

export interface DingtalkDwsConfig {
  profile?: string;
  subscriptions?: string[];
  tiers?: {
    tier1?: string[];
    tier2Keywords?: string[];
    tier3Ignore?: string[];
  };
  minutesAutoKb?: string[];
  reconnectBaseMs?: number;
}

interface DingtalkEventFrame {
  type?: string;
  eventType?: string;
  event_type?: string;
  status?: string;
  retry_after_seconds?: number;
  conversationId?: string;
  conversationName?: string;
  cid?: string;
  messageId?: string;
  text?: string;
  mentionsMe?: boolean;
  isAtMe?: boolean;
  title?: string;
  detail?: string;
  dueAt?: string;
  id?: string;
  minutesId?: string;
  uri?: string;
}

function parseDwsConfig(raw: Record<string, unknown>): DingtalkDwsConfig {
  const tiers =
    raw["tiers"] && typeof raw["tiers"] === "object"
      ? (raw["tiers"] as DingtalkDwsConfig["tiers"])
      : undefined;
  return {
    profile: typeof raw["profile"] === "string" ? raw["profile"] : undefined,
    subscriptions: Array.isArray(raw["subscriptions"])
      ? raw["subscriptions"].map(String)
      : ["at-me", "all-direct", "calendar", "todo", "minutes"],
    tiers,
    minutesAutoKb: Array.isArray(raw["minutesAutoKb"]) ? raw["minutesAutoKb"].map(String) : [],
    reconnectBaseMs: typeof raw["reconnectBaseMs"] === "number" ? raw["reconnectBaseMs"] : 5000,
  };
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function isMessageAllowedByTiers(
  cid: string,
  text: string,
  mentionsMe: boolean,
  cfg: DingtalkDwsConfig,
): boolean {
  const tier3 = cfg.tiers?.tier3Ignore ?? [];
  if (tier3.includes(cid)) return false;

  const tier1 = cfg.tiers?.tier1 ?? [];
  if (tier1.includes(cid)) return true;

  if (mentionsMe) return true;

  const keywords = cfg.tiers?.tier2Keywords ?? [];
  if (keywords.length > 0) {
    const lower = text.toLowerCase();
    return keywords.some((kw) => kw.trim() && lower.includes(kw.toLowerCase()));
  }

  // If no explicit tier1/tier2 filters configured, accept direct/@me messages only
  return false;
}

export function createDingtalkDwsPlugin(
  runner: DwsCommandRunner = new SystemDwsRunner(),
): ContextSourcePlugin {
  let streamHandle: DwsEventStreamHandle | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const plugin: ContextSourcePlugin = defineContextPlugin({
    id: "dingtalk-dws",
    version: "0.3.0",
    description:
      "Optional DingTalk office stream plugin powered by local `dws` CLI (dirty-flag event watch + targeted two-way chat pull + AI minutes + lazy pointer resolve).",
    schemes: ["dingtalk"],

    async doctor(rawCfg) {
      const details: string[] = [];
      const cfg = parseDwsConfig(rawCfg);
      const ver = await runner.exec(["--version"], 5000);
      if (ver.exitCode !== 0) {
        return {
          ok: false,
          details: [
            "Local `dws` binary not found or failed to execute.",
            ver.stderr.trim() || "Install DingTalk Workspace CLI (`dws`) and sign in first.",
          ],
        };
      }
      details.push(`dws binary ready: ${ver.stdout.trim() || "ok"}`);
      if (cfg.profile) details.push(`configured profile: ${cfg.profile}`);
      return { ok: true, details };
    },

    async start(host: PluginHostContext, rawCfg) {
      stopped = false;
      const cfg = parseDwsConfig(rawCfg);
      let attempt = 0;

      const connect = () => {
        if (stopped) return;
        const args = ["event", "+listen-im", "--format", "json"];
        if (cfg.profile) args.push("--profile", cfg.profile);

        let suggestedRetrySec: number | undefined;

        streamHandle = runner.spawnEventStream(args, {
          onLine: (line) => {
            const parsed = safeJsonParse(line);
            if (!parsed || typeof parsed !== "object") return;
            const frame = parsed as DingtalkEventFrame;

            if (typeof frame.retry_after_seconds === "number") {
              suggestedRetrySec = frame.retry_after_seconds;
            }

            if (frame.type === "ready" || frame.status === "ready") {
              attempt = 0;
              host.reportHealth("running");
              // Catch up buckets active while laptop slept / disconnected
              const st = host.getState<{ lastAliveAt?: string }>();
              if (st.lastAliveAt && plugin.listActiveBuckets) {
                void plugin
                  .listActiveBuckets(st.lastAliveAt, rawCfg)
                  .then((cids) => {
                    for (const cid of cids) {
                      if (!(cfg.tiers?.tier3Ignore ?? []).includes(cid)) {
                        host.markDirty(cid);
                      }
                    }
                  })
                  .catch(() => undefined);
              }
              host.setState({ lastAliveAt: new Date().toISOString() });
              return;
            }

            const evKind = (frame.eventType ?? frame.event_type ?? frame.type ?? "").toLowerCase();
            host.setState({ lastAliveAt: new Date().toISOString() });

            // 1. Structured calendar / todo / approval -> 0-LLM rule write to active.md
            if (
              evKind.includes("calendar") ||
              evKind.includes("todo") ||
              evKind.includes("oa") ||
              evKind.includes("approval")
            ) {
              const category = evKind.includes("calendar")
                ? "calendar"
                : evKind.includes("todo")
                  ? "todo"
                  : "approval";
              host.emitActiveSignal({
                id: frame.id ?? `${category}_${Date.now()}`,
                category,
                title: frame.title ?? frame.text ?? `${category} update`,
                detail: frame.detail,
                dueAt: frame.dueAt,
                sourceUri: frame.uri ?? `dingtalk://${category}/${frame.id ?? "latest"}`,
              });
              return;
            }

            // 2. AI Minutes summary ready -> trigger artifact pipeline
            if (evKind.includes("minutes") && evKind.includes("summary")) {
              const minutesId = frame.minutesId ?? frame.id;
              if (minutesId) {
                const cid = frame.conversationId ?? frame.cid;
                host.emitArtifactReady({
                  id: minutesId,
                  kind: "minutes",
                  bucketId: cid,
                  title: frame.title,
                  uri: `dingtalk://minutes/${minutesId}`,
                  autoKb: Boolean(cid && (cfg.minutesAutoKb ?? []).includes(cid)),
                });
              }
              return;
            }

            // 3. IM message -> never store raw chat text; mark bucket dirty if allowed by tiers
            const cid = frame.conversationId ?? frame.cid;
            if (cid) {
              const mentionsMe = Boolean(frame.mentionsMe ?? frame.isAtMe);
              const text = frame.text ?? "";
              if (isMessageAllowedByTiers(cid, text, mentionsMe, cfg)) {
                host.markDirty(cid, { atMe: mentionsMe, bucketName: frame.conversationName });
              }
            }
          },
          onExit: (code, signal) => {
            if (stopped) return;
            attempt += 1;
            const delayMs = suggestedRetrySec
              ? suggestedRetrySec * 1000
              : Math.min((cfg.reconnectBaseMs ?? 5000) * Math.pow(2, attempt - 1), 60_000);
            host.reportHealth(
              "degraded",
              `dws event exited (code=${String(code)}, signal=${String(signal)}); retrying in ${delayMs}ms`,
            );
            retryTimer = setTimeout(connect, delayMs);
            retryTimer.unref?.();
          },
        });
      };

      connect();
    },

    async stop() {
      stopped = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      if (streamHandle) {
        const handle = streamHandle;
        streamHandle = undefined;
        await handle.stop();
      }
    },

    async listActiveBuckets(sinceIso, rawCfg): Promise<string[]> {
      const cfg = parseDwsConfig(rawCfg);
      const args = ["chat", "+recent-conversations", "--start", sinceIso, "-f", "json"];
      if (cfg.profile) args.push("--profile", cfg.profile);

      const res = await runner.exec(args);
      if (res.exitCode !== 0) return [];
      const parsed = safeJsonParse(res.stdout);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === "object" &&
            Array.isArray((parsed as { items?: unknown[] }).items)
          ? (parsed as { items: unknown[] }).items
          : [];

      const cids: string[] = [];
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const cid = rec["conversationId"] ?? rec["cid"] ?? rec["id"];
        if (typeof cid === "string" && cid) cids.push(cid);
      }
      return cids;
    },

    async pullMessages(bucketId, sinceIso, untilIso, rawCfg): Promise<StandardMessage[]> {
      const cfg = parseDwsConfig(rawCfg);
      const args = [
        "chat",
        "+chat-messages",
        "--conversation-id",
        bucketId,
        "--start",
        sinceIso,
        "--end",
        untilIso,
        "--no-reactions",
        "-f",
        "json",
      ];
      if (cfg.profile) args.push("--profile", cfg.profile);

      const res = await runner.exec(args);
      if (res.exitCode !== 0) return [];
      const parsed = safeJsonParse(res.stdout);
      const rows = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === "object" &&
            Array.isArray((parsed as { messages?: unknown[] }).messages)
          ? (parsed as { messages: unknown[] }).messages
          : [];

      const messages: StandardMessage[] = [];
      for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const r = row as Record<string, unknown>;
        const text =
          typeof r["text"] === "string"
            ? r["text"]
            : typeof r["content"] === "string"
              ? r["content"]
              : "";
        const rawAtts = Array.isArray(r["attachments"]) ? r["attachments"] : [];
        const attachments = rawAtts
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object"))
          .map((a) => ({
            name: typeof a["name"] === "string" ? a["name"] : "attachment",
            uri: typeof a["uri"] === "string" ? a["uri"] : undefined,
            sizeBytes: typeof a["sizeBytes"] === "number" ? a["sizeBytes"] : undefined,
          }));

        messages.push({
          id: typeof r["id"] === "string" ? r["id"] : `msg_${messages.length}`,
          bucketId,
          sender: typeof r["sender"] === "string" ? r["sender"] : "unknown",
          isSelf: r["isSelf"] === true,
          timestamp: typeof r["timestamp"] === "string" ? r["timestamp"] : untilIso,
          text,
          mentionsMe: r["mentionsMe"] === true,
          attachments: attachments.length > 0 ? attachments : undefined,
        });
      }
      return messages;
    },

    async pullArtifact(ref: ArtifactRef, rawCfg): Promise<StandardArtifact> {
      const cfg = parseDwsConfig(rawCfg);
      const args = ["minutes", "get", "--id", ref.id, "-f", "json"];
      if (cfg.profile) args.push("--profile", cfg.profile);

      const res = await runner.exec(args);
      const parsed =
        res.exitCode === 0
          ? (safeJsonParse(res.stdout) as Record<string, unknown> | undefined)
          : undefined;

      const title =
        (typeof parsed?.["title"] === "string" ? parsed["title"] : undefined) ??
        ref.title ??
        `Meeting Minutes ${ref.id}`;
      const summary =
        typeof parsed?.["summary"] === "string" ? parsed["summary"] : "(No summary available)";
      const actionItems = Array.isArray(parsed?.["actionItems"])
        ? parsed["actionItems"].map(String)
        : [];
      const decisions = Array.isArray(parsed?.["decisions"]) ? parsed["decisions"].map(String) : [];
      const fullText = typeof parsed?.["fullText"] === "string" ? parsed["fullText"] : undefined;

      return {
        id: ref.id,
        kind: ref.kind,
        title,
        summary,
        actionItems,
        decisions,
        fullText,
        sourceUri: ref.uri ?? `dingtalk://minutes/${ref.id}`,
        createdAt: new Date().toISOString(),
        autoKb: ref.autoKb,
      };
    },

    async resolvePointer(uri: string, rawCfg): Promise<PointerResolution> {
      const cfg = parseDwsConfig(rawCfg);
      const match = uri.match(/^dingtalk:\/\/([^/]+)\/(.+)$/);
      if (!match) {
        return { unavailable: true, message: `Unsupported DingTalk URI format: ${uri}` };
      }
      const [, resourceType, resourceId] = match;

      if (resourceType === "doc") {
        const args = ["doc", "read", "--node-id", resourceId!, "-f", "json"];
        if (cfg.profile) args.push("--profile", cfg.profile);
        const res = await runner.exec(args);
        if (res.exitCode !== 0) {
          return {
            unavailable: true,
            message: `Failed to read DingTalk doc ${resourceId}: ${res.stderr}`,
          };
        }
        const parsed = safeJsonParse(res.stdout) as Record<string, unknown> | undefined;
        return {
          title: typeof parsed?.["title"] === "string" ? parsed["title"] : resourceId,
          text: typeof parsed?.["content"] === "string" ? parsed["content"] : res.stdout.trim(),
        };
      }

      if (resourceType === "minutes") {
        const art = await plugin.pullArtifact!({ id: resourceId!, kind: "minutes", uri }, rawCfg);
        return {
          title: art.title,
          text:
            art.fullText ??
            `${art.summary}\n\nAction Items:\n${art.actionItems.map((a) => `- ${a}`).join("\n")}`,
        };
      }

      return {
        unavailable: true,
        message: `Lazy resolution for dingtalk://${resourceType} is not yet configured.`,
      };
    },
  });

  return plugin;
}

export const dingtalkDwsPlugin = createDingtalkDwsPlugin();
export default dingtalkDwsPlugin;
