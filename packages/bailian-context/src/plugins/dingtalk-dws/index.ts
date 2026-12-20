import { identify, openIdentity } from "./identity.ts";
import { z } from "zod";
import { download, attachmentsOf, restrictedMessage, restricted } from "./attachments.ts";
import { DwsHistory } from "./history.ts";
import { sha256Text, toWholeSecondIso } from "../../shared/index.ts";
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

const DirectChatSchema = z.object({
  userId: z.string().min(1),
  conversationId: z.string().min(1),
  since: z.iso.datetime({ offset: true }).optional(),
});

export interface DingtalkDwsConfig {
  directChat?: z.infer<typeof DirectChatSchema>;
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
  event_time?: number;
  create_time?: string;
  type?: string;
  eventType?: string;
  event_type?: string;
  status?: string;
  retryable?: boolean;
  retry_after_seconds?: number;
  next_retry_at?: string;
  conversationId?: string;
  conversation_id?: string;
  openConversationId?: string;
  conversationName?: string;
  cid?: string;
  messageId?: string;
  text?: string;
  content?: string;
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
    directChat: DirectChatSchema.optional().parse(raw["directChat"]),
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

function unwrapDwsList(parsed: unknown, keys: string[]): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== "object") return [];
  const root = parsed as Record<string, unknown>;
  for (const key of keys) {
    if (Array.isArray(root[key])) return root[key] as unknown[];
  }
  if (Array.isArray(root["data"])) return root["data"] as unknown[];
  if (root["data"] && typeof root["data"] === "object") {
    const inner = root["data"] as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(inner[key])) return inner[key] as unknown[];
    }
  }
  return [];
}

function normalizeWholeSecondRange(
  sinceIso: string,
  untilIso: string,
): { startIso: string; endIso: string } {
  const parsedStart = Date.parse(sinceIso);
  const parsedEnd = Date.parse(untilIso);
  const startSec = Number.isNaN(parsedStart)
    ? Math.floor((Date.now() - 3600_000) / 1000)
    : Math.floor(parsedStart / 1000);
  const rawEndSec = Number.isNaN(parsedEnd)
    ? Math.floor(Date.now() / 1000)
    : Math.floor(parsedEnd / 1000);
  // dws chat strictly requires end > start and whole-second ISO timestamps (no .xxxZ)
  const endSec = Math.max(startSec + 1, rawEndSec);
  return {
    startIso: toWholeSecondIso(new Date(startSec * 1000)),
    endIso: toWholeSecondIso(new Date(endSec * 1000)),
  };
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
  let history: DwsHistory | undefined;
  let pinnedProfile: string | undefined;
  let changeMode: ((mode: "poll" | "live") => Promise<void>) | undefined;
  let streamGeneration = 0;

  async function closeStream() {
    streamGeneration++;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    const handle = streamHandle;
    streamHandle = undefined;
    await handle?.stop();
  }

  async function listAtMeConversationsSince(
    sinceIso: string,
    cfg: DingtalkDwsConfig,
  ): Promise<string[]> {
    const startIso = toWholeSecondIso(
      Number.isNaN(Date.parse(sinceIso)) ? new Date(Date.now() - 3600_000) : new Date(sinceIso),
    );
    const args = ["chat", "+at-me", "--start", startIso, "--format", "json"];
    if (cfg.profile) args.push("--profile", cfg.profile);
    const res = await runner.exec(args).catch(() => ({ exitCode: 1, stdout: "", stderr: "" }));
    if (res.exitCode !== 0) return [];
    const parsed = safeJsonParse(res.stdout);
    const rows = unwrapDwsList(parsed, ["messages", "items", "conversations"]);
    const cids = new Set<string>();
    for (const item of rows) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const cid = rec["openConversationId"] ?? rec["conversationId"] ?? rec["cid"];
      if (typeof cid === "string" && cid) cids.add(cid);
    }
    return [...cids];
  }

  const plugin: ContextSourcePlugin = defineContextPlugin({
    id: "dingtalk-dws",
    version: "0.4.0",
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
      let onReady: (() => void) | undefined;
      let onFailure: ((error: Error) => void) | undefined;
      let streamReady = false;
      const getHistory = async () => {
        if (history) return history;
        let profile = cfg.profile;
        if (!profile || profile === "default") {
          const result = await runner.exec(["profile", "list", "-f", "json"]);
          const current = z
            .object({ currentProfile: z.string().min(1) })
            .parse(JSON.parse(result.stdout));
          profile = current.currentProfile;
        }
        if (host.localDws) {
          const ignored = cfg.tiers?.tier3Ignore ?? [];
          if (!Array.isArray(ignored) || !ignored.every((id) => typeof id === "string"))
            throw new Error("Invalid DWS ignore list");
          host.localDws.bind(
            profile,
            cfg.directChat?.conversationId,
            ignored,
            !!cfg.directChat ||
              !!cfg.subscriptions?.some((s) => s === "all-messages" || s === "all-direct"),
          );
          pinnedProfile = cfg.profile = profile;
        }
        history = new DwsHistory(
          runner,
          host,
          profile,
          (cid) =>
            (!cfg.directChat || cid === cfg.directChat.conversationId) &&
            !cfg.tiers?.tier3Ignore?.includes(cid),
          !cfg.directChat &&
            !(host.localDws && cfg.tiers?.tier3Ignore?.length) &&
            Boolean(cfg.subscriptions?.some((s) => s === "minutes" || s === "all-messages")),
        );
        return history;
      };

      const connect = () => {
        if (stopped) return;
        const generation = ++streamGeneration;
        const target = cfg.directChat;
        const allMessages = !target && cfg.subscriptions?.includes("all-messages");
        const directEvent = "user_im_message_receive_o2o_all";
        const groupEvent = "user_im_message_receive_group_all";
        const args = allMessages
          ? ["event", "consume", directEvent, groupEvent, "--flatten", "-f", "ndjson"]
          : ["event", "+listen-im", "-f", "ndjson"];
        if (target) args.push("--kind", "sender", "--user", target.userId);
        if (cfg.profile) args.push("--profile", cfg.profile);

        let readyHandled = false;
        let lastRetryable: boolean | undefined;
        let suggestedRetrySec: number | undefined;
        let nextRetryAtIso: string | undefined;

        const captureRetryHints = (frame: DingtalkEventFrame) => {
          if (typeof frame.retryable === "boolean") {
            lastRetryable = frame.retryable;
          }
          if (typeof frame.retry_after_seconds === "number" && frame.retry_after_seconds >= 0) {
            suggestedRetrySec = frame.retry_after_seconds;
          }
          if (typeof frame.next_retry_at === "string" && frame.next_retry_at) {
            nextRetryAtIso = frame.next_retry_at;
          }
        };

        const handleReady = () => {
          if (readyHandled || stopped || generation !== streamGeneration) return;
          readyHandled = true;
          attempt = 0;
          lastRetryable = undefined;
          suggestedRetrySec = undefined;
          nextRetryAtIso = undefined;
          host.reportHealth("running");
          host.log?.("info", "dws.stream_ready", "DingTalk message stream ready", {
            profile: cfg.profile ?? "default",
            subscriptions: allMessages ? [directEvent, groupEvent] : undefined,
          });

          streamReady = true;
          onReady?.();
          if (allMessages) return;

          if (target) {
            if (!cfg.tiers?.tier3Ignore?.includes(target.conversationId)) {
              host.markDirty(target.conversationId, { since: target.since });
            }
            return;
          }

          // Targeted catch-up while offline: ONLY tier1 whitelist + @me conversations (avoids pull storm!)
          const st = host.getState<{ lastAliveAt?: string }>();
          if (st.lastAliveAt && plugin.listActiveBuckets) {
            const since = st.lastAliveAt;
            const tier1Set = new Set(cfg.tiers?.tier1 ?? []);
            const tier3Set = new Set(cfg.tiers?.tier3Ignore ?? []);

            void Promise.all([
              tier1Set.size > 0
                ? plugin.listActiveBuckets(since, rawCfg).catch(() => [])
                : Promise.resolve([]),
              listAtMeConversationsSince(since, cfg),
            ]).then(([activeCids, atMeCids]) => {
              for (const cid of activeCids) {
                if (tier1Set.has(cid) && !tier3Set.has(cid)) {
                  host.markDirty(cid);
                }
              }
              for (const cid of atMeCids) {
                if (!tier3Set.has(cid)) {
                  host.markDirty(cid, { atMe: true });
                }
              }
            });
          }
          host.setState({ lastAliveAt: new Date().toISOString() });
        };

        streamHandle = runner.spawnEventStream(args, {
          onStderr: (chunk) => {
            if (chunk.includes("[event] ready")) {
              handleReady();
            }
            for (const line of chunk.split(/\r?\n/)) {
              const parsed = safeJsonParse(line.trim());
              if (parsed && typeof parsed === "object") {
                captureRetryHints(parsed as DingtalkEventFrame);
              }
            }
          },
          onLine: (line) => {
            if (stopped || generation !== streamGeneration) return;
            const parsed = safeJsonParse(line);
            if (!parsed || typeof parsed !== "object") return;
            const frame = parsed as DingtalkEventFrame;
            captureRetryHints(frame);

            if (frame.type === "ready" || frame.status === "ready") {
              handleReady();
              return;
            }

            const evKind = (frame.eventType ?? frame.event_type ?? frame.type ?? "").toLowerCase();
            const cid =
              frame.conversation_id ??
              frame.openConversationId ??
              frame.conversationId ??
              frame.cid;
            if (allMessages) {
              if (cid && cfg.tiers?.tier3Ignore?.includes(cid)) return;
              if (cid && (evKind === directEvent || evKind === groupEvent)) {
                const chatType = evKind === directEvent ? "direct" : "group";
                const createdAt = Date.parse(frame.create_time ?? "");
                const eventTime = Number.isFinite(createdAt) ? createdAt : frame.event_time;
                const sinceMs = Math.min(eventTime ?? Date.now(), Date.now());
                host.markDirty(cid, { since: new Date(sinceMs).toISOString() });
                host.log?.(
                  "info",
                  "dws.message_received",
                  `Received a DingTalk ${chatType} message`,
                  { chatType },
                );
              }
              return;
            }
            if (target) {
              if (
                evKind === "user_im_message_receive_user" &&
                cid === target.conversationId &&
                !cfg.tiers?.tier3Ignore?.includes(cid)
              ) {
                host.markDirty(cid, { since: target.since });
                host.log?.(
                  "info",
                  "dws.message_received",
                  "Received a message in the configured direct chat",
                );
              }
              return;
            }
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
                const cid = frame.openConversationId ?? frame.conversationId ?? frame.cid;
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
            if (cid) {
              const mentionsMe =
                evKind === "user_im_message_receive_at" ||
                Boolean(frame.mentionsMe ?? frame.isAtMe);
              const text = frame.text ?? frame.content ?? "";
              if (isMessageAllowedByTiers(cid, text, mentionsMe, cfg)) {
                host.markDirty(cid, { atMe: mentionsMe, bucketName: frame.conversationName });
              }
            }
          },
          onExit: (code, signal) => {
            if (stopped || generation !== streamGeneration) return;
            streamReady = false;
            if (onFailure) {
              onFailure(new Error(`DWS stream closed before handover (code=${code})`));
              return;
            }

            // Strict dws `0/2/1` retry budget to avoid triggering 1-hour `terminal_hold` lock:
            // retryable === false -> 0 retries; retryable === true -> max 2 retries; unknown -> max 1 retry.
            const maxRetries = lastRetryable === false ? 0 : lastRetryable === true ? 2 : 1;

            if (attempt >= maxRetries) {
              host.reportHealth(
                "degraded",
                `dws event exited (code=${String(code)}, signal=${String(signal)}, retryable=${String(lastRetryable)}); halted after ${attempt}/${maxRetries} retries to respect dws 0/2/1 budget.`,
              );
              return;
            }

            attempt += 1;
            let delayMs = Math.min(
              (cfg.reconnectBaseMs ?? 5000) * Math.pow(2, attempt - 1),
              60_000,
            );
            if (nextRetryAtIso) {
              const targetMs = Date.parse(nextRetryAtIso);
              if (!Number.isNaN(targetMs) && targetMs > Date.now()) {
                delayMs = targetMs - Date.now();
              }
            } else if (typeof suggestedRetrySec === "number" && suggestedRetrySec > 0) {
              delayMs = suggestedRetrySec * 1000;
            }

            host.reportHealth(
              "degraded",
              `dws event exited (code=${String(code)}, signal=${String(signal)}); retry ${attempt}/${maxRetries} in ${delayMs}ms`,
            );
            retryTimer = setTimeout(connect, delayMs);
            retryTimer.unref?.();
          },
        });
      };

      changeMode = async (mode) => {
        const poller = await getHistory();
        if (mode === "poll") {
          await poller.probe();
          await closeStream();
          poller.start();
          return;
        }
        streamReady = false;
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          await new Promise<void>((resolve, reject) => {
            onReady = resolve;
            onFailure = reject;
            deadline = setTimeout(() => reject(new Error("DWS stream ready timeout")), 30_000);
            connect();
          });
          await poller.pause();
          await poller.sync();
          if (!streamReady) throw new Error("DWS stream closed during handover");
        } catch (err) {
          await closeStream();
          poller.start();
          throw err;
        } finally {
          clearTimeout(deadline);
          onReady = undefined;
          onFailure = undefined;
        }
      };
      if (rawCfg["mode"] === "poll") {
        (await getHistory()).start();
      } else {
        // Remember when live collection began, for a later history handover.
        if (host.localDws || (cfg.profile && cfg.profile !== "default")) await getHistory();
        connect();
      }
    },

    async switchMode(mode) {
      if (!changeMode) throw new Error("Plugin is not running");
      await changeMode(mode);
    },

    async stop() {
      stopped = true;
      await closeStream();
      await history?.pause();
      history = undefined;
      pinnedProfile = undefined;
      changeMode = undefined;
    },

    async listActiveBuckets(sinceIso, rawCfg): Promise<string[]> {
      const cfg = parseDwsConfig(rawCfg);
      const startDate = Number.isNaN(Date.parse(sinceIso))
        ? new Date(Date.now() - 3600_000)
        : new Date(sinceIso);
      const startIso = toWholeSecondIso(startDate);
      const args = ["chat", "+recent-conversations", "--start", startIso, "--format", "json"];
      if (cfg.profile) args.push("--profile", cfg.profile);

      const res = await runner.exec(args);
      if (res.exitCode !== 0) return [];
      const parsed = safeJsonParse(res.stdout);
      const list = unwrapDwsList(parsed, ["conversations", "items"]);

      const cids: string[] = [];
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const cid = rec["openConversationId"] ?? rec["conversationId"] ?? rec["cid"] ?? rec["id"];
        if (typeof cid === "string" && cid) cids.push(cid);
      }
      return cids;
    },

    readAttachment: (row, att) => download(runner, pinnedProfile, row, att),
    async pullMessages(bucketId, sinceIso, untilIso, rawCfg): Promise<StandardMessage[]> {
      const cfg = parseDwsConfig(rawCfg);
      if (
        cfg.tiers?.tier3Ignore?.includes(bucketId) ||
        (cfg.directChat && bucketId !== cfg.directChat.conversationId)
      )
        return [];
      const { startIso, endIso } = normalizeWholeSecondRange(sinceIso, untilIso);
      if (pinnedProfile) cfg.profile = pinnedProfile;
      const targetArgs =
        cfg.directChat && bucketId === cfg.directChat.conversationId
          ? ["--user", cfg.directChat.userId]
          : bucketId.startsWith("user:")
            ? ["--open-dingtalk-id", bucketId.slice(5)]
            : ["--group", bucketId];
      const args = [
        "chat",
        "+chat-messages",
        ...targetArgs,
        "--start",
        startIso,
        "--end",
        endIso,
        "--page-all",
        "--no-reactions",
        "--format",
        "json",
      ];
      if (cfg.profile) args.push("--profile", cfg.profile);

      const res = await runner.exec(args);
      if (res.exitCode !== 0)
        throw new Error(`dws chat +chat-messages exited with code ${res.exitCode}`);
      const parsed = safeJsonParse(res.stdout);
      if (
        !parsed ||
        typeof parsed !== "object" ||
        ("complete" in parsed && parsed.complete === false)
      ) {
        throw new Error("dws chat +chat-messages returned an invalid or incomplete result");
      }
      const rows = unwrapDwsList(parsed, ["messages", "items"]);
      const ownOpen = await openIdentity(runner, pinnedProfile, rows);
      const denied = [
        parsed,
        ...["result", "data"].map((k) => (parsed as Record<string, unknown>)[k]),
      ].some(
        (item) => !!item && typeof item === "object" && restricted(item as Record<string, unknown>),
      );

      const messages: StandardMessage[] = [];
      for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const r = row as Record<string, unknown>;
        const text =
          typeof r["text"] === "string"
            ? r["text"]
            : typeof r["content"] === "string"
              ? r["content"]
              : r["content"] == null
                ? ""
                : JSON.stringify(r["content"]);
        const rawAtts = Array.isArray(r["attachments"]) ? r["attachments"] : [];
        const attachments = rawAtts
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object"))
          .map((a) => ({
            name: typeof a["name"] === "string" ? a["name"] : "attachment",
            uri: typeof a["uri"] === "string" ? a["uri"] : undefined,
            sizeBytes: typeof a["sizeBytes"] === "number" ? a["sizeBytes"] : undefined,
          }));

        const idVal = r["openMessageId"] ?? r["id"] ?? r["messageId"] ?? r["msgId"];
        const senderVal = r["sender"] ?? r["senderNick"] ?? r["senderName"];
        const tsVal = r["timestamp"] ?? r["createdAt"] ?? r["createTime"] ?? r["createAt"];

        messages.push({
          id:
            typeof idVal === "string" && idVal
              ? idVal
              : sha256Text(
                  JSON.stringify([idVal, tsVal, senderVal, r.senderId, text, attachments]),
                ),
          bucketId,
          sender: typeof senderVal === "string" ? senderVal : "unknown",
          chatKind:
            r.singleChat === false ? "group" : r.singleChat === true ? "private" : "unknown",
          revision: typeof r.revision === "number" ? r.revision : undefined,
          subjectId: typeof r.subjectId === "string" ? r.subjectId : undefined,
          localOnly:
            denied ||
            restrictedMessage(r) ||
            (r.openConversationId != null && r.openConversationId !== bucketId) ||
            typeof idVal !== "string" ||
            typeof tsVal !== "string",
          ...identify(r, cfg.profile, ownOpen),
          profile: cfg.profile,
          timestamp: typeof tsVal === "string" ? tsVal : endIso,
          text,
          mentionsMe: r["mentionsMe"] === true || r["isAtMe"] === true,
          attachments: pinnedProfile
            ? r.openConversationId != null && r.openConversationId !== bucketId
              ? undefined
              : attachmentsOf(r)
            : attachments.length > 0
              ? attachments
              : undefined,
        });
      }
      return messages;
    },

    async pullArtifact(ref: ArtifactRef, rawCfg): Promise<StandardArtifact> {
      const cfg = parseDwsConfig(rawCfg);
      const args = ["minutes", "get", "--id", ref.id, "--format", "json"];
      if (cfg.profile) args.push("--profile", cfg.profile);

      const res = await runner.exec(args);
      const rawParsed =
        res.exitCode === 0
          ? (safeJsonParse(res.stdout) as Record<string, unknown> | undefined)
          : undefined;
      const parsed =
        rawParsed?.["data"] && typeof rawParsed["data"] === "object"
          ? (rawParsed["data"] as Record<string, unknown>)
          : rawParsed;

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
      if (resourceType === "poll-doc" || resourceType === "poll-minutes") {
        if (!history)
          return { unavailable: true, message: "DWS polling account unavailable / 轮询账号不可用" };
        return history.resolveKnowledge(resourceType, resourceId!);
      }

      if (resourceType === "doc") {
        const args = ["doc", "read", "--node-id", resourceId!, "--format", "json"];
        if (cfg.profile) args.push("--profile", cfg.profile);
        const res = await runner.exec(args);
        if (res.exitCode !== 0) {
          return {
            unavailable: true,
            message: `Failed to read DingTalk doc ${resourceId}: ${res.stderr}`,
          };
        }
        const rawParsed = safeJsonParse(res.stdout) as Record<string, unknown> | undefined;
        const parsed =
          rawParsed?.["data"] && typeof rawParsed["data"] === "object"
            ? (rawParsed["data"] as Record<string, unknown>)
            : rawParsed;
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
