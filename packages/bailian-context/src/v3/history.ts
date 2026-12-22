import { z } from "zod";
import { readHistoryPage } from "../plugins/dingtalk-dws/history.ts";
import { restricted, restrictedMessage } from "../plugins/dingtalk-dws/attachments.ts";
import { identify, openIdentity } from "../plugins/dingtalk-dws/identity.ts";
import { SystemDwsRunner, type DwsCommandRunner } from "../plugins/dingtalk-dws/runner.ts";
import { ContextError, type PctxConfig } from "../shared/index.ts";
import type { StateStore } from "../store/state-store.ts";
import type { Archive } from "./runtime.ts";
import type { Evidence } from "./registry.ts";
import { access, scopeId } from "./source-policy.ts";
import { dwsAuto } from "./permissions.ts";
import { excludedFromArchive } from "./privacy.ts";
import { digest, keyOf } from "./store.ts";
import { messageBody, type DwsInput } from "./dws-cloud.ts";

export interface Range {
  channel: "groups" | "direct";
  from: string;
  to: string;
}
const iso = z.iso.datetime({ offset: true });
const settings = z.object({
  profile: z.string().optional(),
  subscriptions: z.array(z.string()).optional(),
  directChat: z.object({ conversationId: z.string().min(1) }).optional(),
  tiers: z.object({ tier3Ignore: z.array(z.string()).optional() }).optional(),
});
type Seen = {
  blocked?: boolean;
  kind?: string;
  version: number;
  evidence: string;
  sent: number;
  source: string;
};
const denied = () =>
  new ContextError("SCOPE_DENIED", "钉钉历史授权或来源无效，请核对账号、会话及时间范围", 403);
function pinned(state: StateStore) {
  const history = state.loadState().plugins["dingtalk-dws"]?.history as
    | { profile?: string }
    | undefined;
  return history?.profile;
}
// Only re-read a bounded time window from the pinned account. Do not create
// history progress, re-register messages or advance the background cursor.
export async function historicalMessages(
  state: StateStore,
  archive: Archive,
  cfg: PctxConfig,
  range: Range,
  runner: DwsCommandRunner = new SystemDwsRunner(),
) {
  const { channel, from, to } = range;
  const sourceName = channel === "direct" ? "dingtalk.direct" : "dingtalk.group";
  if (!access(archive.store, sourceName).sync) throw denied();
  const start = Date.parse(from),
    end = Date.parse(to);
  const policy = cfg.dingtalkArchive;
  const plugin = cfg.plugins["dingtalk-dws"];
  if (
    !plugin ||
    !dwsAuto(cfg) ||
    cfg.controls?.backfill !== "manual" ||
    policy?.[channel]?.mode !== "auto" ||
    !iso.safeParse(from).success ||
    !iso.safeParse(to).success ||
    !(start < end) ||
    end - start > 3600000 ||
    start % 1000 ||
    end % 1000 ||
    end > Math.min(archive.store.now(), Math.max(policy.since, policy[channel]!.since))
  )
    throw denied();
  const p = settings.safeParse(plugin.config);
  const profile = pinned(state);
  if (
    !p.success ||
    !profile ||
    !/^[^\s,:-][^\s,:]*:[^\s,:]+$/u.test(profile) ||
    (p.data.profile && p.data.profile !== "default" && p.data.profile !== profile)
  )
    throw denied();
  const direct = p.data.directChat?.conversationId,
    ignored = p.data.tiers?.tier3Ignore ?? [];
  const kind = channel === "direct" ? "private" : "group";
  if (
    kind === "private" &&
    !direct &&
    !(p.data.subscriptions ?? ["all-direct"]).some((s) =>
      ["all-direct", "all-messages"].includes(s),
    )
  )
    throw denied();
  const { store, registry } = archive;
  const prior = new Set(store.all<{ original: string }>("dwsLink").map((r) => r.original));
  const results = new Map<string, DwsInput>(),
    cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    if (cursors.size >= 50 || pinned(state) !== profile) throw denied();
    const page = await readHistoryPage(
      runner,
      profile,
      new Date(start).toISOString().replace(".000Z", "Z"),
      new Date(end).toISOString().replace(".000Z", "Z"),
      cursor,
    );
    for (const group of page.conversationMessagesList) {
      const chat = group.openConversationId;
      if (
        group.singleChat !== (kind === "private") ||
        ignored.includes(chat) ||
        (direct && direct !== chat) ||
        restricted(group)
      )
        continue;
      const own = await openIdentity(runner, profile, group.messages);
      for (const row of group.messages) {
        const sent = Date.parse(row.createTime);
        if (
          !(sent >= start && sent < end) ||
          (row.attachments != null &&
            (!Array.isArray(row.attachments) || row.attachments.length)) ||
          (row.singleChat != null && row.singleChat !== group.singleChat) ||
          (row.openConversationId != null && row.openConversationId !== chat) ||
          restrictedMessage(row)
        )
          continue;
        const speaker = identify(row, profile, own);
        if (speaker.quoted || speaker.withdrawn || !speaker.senderId) continue;
        const key = keyOf(archive.options.tenant, profile, chat, row.openMessageId);
        const stored = store.get<Seen>("message", key);
        if (
          !stored ||
          stored.blocked ||
          stored.kind !== kind ||
          stored.sent !== sent ||
          prior.has(stored.evidence) ||
          stored.version !== (row.revision ?? sent) ||
          store.get("retracted", key)
        )
          continue;
        const raw =
          typeof row.content === "string" ? row.content : JSON.stringify(row.content ?? "");
        const text = messageBody(raw);
        const proof = store.get<Evidence>("evidence", stored.evidence);
        if (
          !proof ||
          proof.speaker !== keyOf(archive.options.tenant, speaker.senderId) ||
          proof.hash !== digest(raw) ||
          excludedFromArchive(raw, cfg) ||
          excludedFromArchive(text, cfg) ||
          /未经许可|无权转发/u.test(raw) ||
          Buffer.byteLength(text) > 8192
        )
          continue;
        try {
          registry.verify(proof, ["read", "retain"]);
        } catch {
          continue;
        }
        const source = store.get<{ origin: string; target: string }>("source", stored.source);
        if (source?.origin !== "dws" || source.target !== "local" || proof.source !== stored.source)
          continue;
        const parents = [scopeId(store, sourceName, profile, chat)];
        if (!access(store, sourceName, parents, sent).sync) continue;
        results.set(key, {
          sourceName,
          parents,
          kind: "message",
          sent,
          object: proof.source,
          original: proof,
          text,
          self: speaker.isSelf && (row.subjectId == null || row.subjectId === speaker.senderId),
          valid: () =>
            pinned(state) === profile &&
            !store.get("retracted", key) &&
            store.get<Seen>("message", key)?.evidence === proof.key,
        });
        if (results.size > 100)
          throw new ContextError("INVALID_INPUT", "超过 100 条，请缩短时间窗口", 400);
      }
    }
    cursor = page.hasMore ? (page.nextCursor ?? undefined) : undefined;
    if (page.hasMore && (!cursor || cursors.has(cursor))) throw Error("history_incomplete");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return [...results.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, input]) => input);
}
