import { identify, openIdentity } from "./identity.ts";
import { z } from "zod";
import { attachmentsOf, restrictedMessage, restricted } from "./attachments.ts";
import type { PluginHostContext, StandardMessage } from "../contract.ts";
import { sha256Text, toWholeSecondIso } from "../../shared/index.ts";
import type { DwsCommandRunner } from "./runner.ts";

import { DwsDocuments, linksIn } from "./documents.ts";
import { DwsMinutes, notificationMinutes } from "./minutes.ts";

const pageSchema = z.object({
  success: z.literal(true),
  result: z.object({
    hasMore: z.boolean(),
    nextCursor: z.string().nullish(),
    conversationMessagesList: z.array(
      z
        .object({
          openConversationId: z.string().min(1),
          title: z.string().optional(),
          singleChat: z.boolean().nullish(),
          messages: z.array(
            z
              .object({
                openMessageId: z.string().min(1),
                createTime: z.string().min(1),
                content: z.unknown(),
                sender: z.string().nullish(),
              })
              .passthrough(),
          ),
        })
        .passthrough(),
    ),
  }),
});

export interface HistoryProgress {
  profile: string;
  since: string;
  through: string;
  lastPollAt?: string;
}

const intervalMs = 60_000;
const overlapMs = 30_000;
const maxWindowMs = 3_600_000;

export class DwsHistory {
  private readonly documents: DwsDocuments;
  private readonly minutes: DwsMinutes;
  private timer?: ReturnType<typeof setTimeout>;
  private work?: Promise<void>;
  private scheduled = false;
  private generation = 0;
  private progress: HistoryProgress;

  constructor(
    private readonly runner: DwsCommandRunner,
    private readonly host: PluginHostContext,
    private readonly profile: string,
    private readonly accepts: (id: string) => boolean,
    private readonly accountMinutes: boolean,
  ) {
    this.documents = new DwsDocuments(runner, host, profile);
    this.minutes = new DwsMinutes(runner, host, profile);
    const { history: saved, historyStart } = host.getState<{
      history?: HistoryProgress;
      historyStart?: { profile?: string; since: string };
    }>();
    const since = toWholeSecondIso(
      !saved &&
        historyStart &&
        (historyStart.profile === profile ||
          !historyStart.profile ||
          historyStart.profile === "default")
        ? historyStart.since
        : new Date(),
    );
    this.progress = saved?.profile === profile ? saved : { profile, since, through: since };
    host.setState({ history: this.progress });
  }

  async resolveKnowledge(kind: string, resource: string) {
    const [account, id] = resource.split("/");
    if (account !== sha256Text(this.profile) || !id)
      throw new Error("DWS profile mismatch / 账号不匹配");
    if (kind === "poll-doc") {
      if (!/^[a-zA-Z0-9_-]{1,256}$/.test(id)) throw new Error("Invalid document / 文档标识无效");
      const { body } = await this.documents.fetchBody(id);
      return { text: body };
    }
    return { text: await this.minutes.readApproved(decodeURIComponent(id)) };
  }

  private page(start: string, end: string, cursor?: string) {
    return readHistoryPage(this.runner, this.profile, start, end, cursor);
  }
  async probe() {
    const now = Date.now();
    await this.page(toWholeSecondIso(new Date(now - 1000)), toWholeSecondIso(new Date(now)));
  }

  async sync(includeMinutes = false) {
    if (this.work) return this.work;
    this.host.localDws?.check();
    const localArtifacts = !this.host.acceptsChat || !!this.host.localDws;
    const generation = this.generation;
    this.work = this.readWindows(generation)
      .finally(async () => {
        if (localArtifacts && includeMinutes && generation === this.generation)
          await this.minutes.sync(() => generation === this.generation, this.accountMinutes);
      })
      .finally(async () => {
        if (localArtifacts && generation === this.generation)
          await this.documents.sync(() => generation === this.generation);
      })
      .finally(() => {
        this.work = undefined;
      });
    return this.work;
  }

  private async readWindows(generation: number) {
    const until = Math.floor(Date.now() / 1000) * 1000;
    const floor = Date.parse(this.progress.since);
    let start = Math.max(floor, Date.parse(this.progress.through) - overlapMs);
    if (start >= until) return;
    let count = 0;
    let newDocumentRefs = 0;
    while (start < until) {
      const end = Math.min(start + maxWindowMs, until);
      const endIso = toWholeSecondIso(new Date(end));
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        this.host.localDws?.check();
        const page = await this.page(toWholeSecondIso(new Date(start)), endIso, cursor);
        if (generation !== this.generation) return;
        this.host.localDws?.check();
        for (const group of page.conversationMessagesList) {
          if (generation !== this.generation) return;
          if (!this.accepts(group.openConversationId)) continue;
          this.host.localDws?.check();
          const chatKind =
            group.singleChat === false
              ? "group"
              : group.singleChat === true
                ? "private"
                : "unknown";
          if (this.host.acceptsChat && !this.host.acceptsChat(group.openConversationId, chatKind))
            continue;
          if (this.host.acceptsChat && chatKind === "group") {
            for (const message of group.messages) {
              if (message.withdrawn === true) continue;
              for (const { id } of linksIn(message.content))
                this.host.emitArtifactReady({
                  id,
                  kind: "document",
                  bucketId: group.openConversationId,
                });
              for (const id of notificationMinutes(message))
                if (/^[a-zA-Z0-9_-]{1,256}$/.test(id))
                  this.host.emitArtifactReady({
                    id,
                    kind: "minutes",
                    bucketId: group.openConversationId,
                  });
            }
          }
          const ownOpen = await openIdentity(
            this.runner,
            this.host.localDws ? this.profile : undefined,
            group.messages,
          );
          if (generation !== this.generation) return;
          this.host.localDws?.check();
          const notices = group.messages.filter((row) => {
            const identity = identify(row, this.profile, ownOpen);
            return (
              !identity.withdrawn &&
              !identity.quoted &&
              !restricted(group) &&
              !restrictedMessage(row) &&
              (row.openConversationId == null ||
                row.openConversationId === group.openConversationId) &&
              (row.singleChat == null || row.singleChat === group.singleChat)
            );
          });
          if (
            this.host.localDws?.canCollect?.("documents") !== false &&
            (chatKind === "group" ||
              (this.host.localDws?.directArtifacts?.() && chatKind === "private")) &&
            (!this.host.acceptsChat || this.host.localDws)
          )
            newDocumentRefs += this.documents.remember(group.openConversationId, notices, chatKind);
          if (
            (!this.host.acceptsChat || this.host.localDws) &&
            this.host.localDws?.canCollect?.("minutes") !== false
          )
            this.minutes.remember(
              notices.flatMap((row) =>
                notificationMinutes(row).map((taskUuid) => ({
                  taskUuid,
                  conversationId: group.openConversationId,
                  group:
                    chatKind !== "unknown"
                      ? {
                          chatKind,
                          conversationId: group.openConversationId,
                          messageId: row.openMessageId,
                          time: row.createTime,
                        }
                      : undefined,
                })),
              ),
            );
          const messages: StandardMessage[] = group.messages.map((row) => ({
            chatKind,
            revision: typeof row.revision === "number" ? row.revision : undefined,
            subjectId: typeof row.subjectId === "string" ? row.subjectId : undefined,
            localOnly:
              restricted(group) ||
              restrictedMessage(row) ||
              (row.openConversationId != null &&
                row.openConversationId !== group.openConversationId) ||
              (row.singleChat != null && row.singleChat !== group.singleChat),
            attachments:
              this.host.localDws?.canCollect?.("attachments") !== false &&
              (row.openConversationId == null ||
                row.openConversationId === group.openConversationId) &&
              (row.singleChat == null || row.singleChat === group.singleChat)
                ? attachmentsOf(row)
                : undefined,
            bucketId: group.openConversationId,
            bucketName: group.title,
            id: row.openMessageId,
            timestamp: row.createTime,
            text:
              typeof row.content === "string"
                ? row.content
                : row.content == null
                  ? ""
                  : JSON.stringify(row.content),
            sender: row.sender ?? "unknown",
            profile: this.profile,
            ...identify(row, this.profile, ownOpen),
          }));
          if (messages.length) await this.host.ingestMessages(messages);
          count += messages.length;
        }
        cursor = page.hasMore ? (page.nextCursor ?? undefined) : undefined;
        if (page.hasMore && (!cursor || cursors.has(cursor)))
          throw new Error("Invalid DWS history pagination cursor");
        if (cursor) cursors.add(cursor);
      } while (cursor);
      const progress = { ...this.progress, through: endIso, lastPollAt: new Date().toISOString() };
      if (generation !== this.generation) return;
      this.host.localDws?.check();
      this.host.setState({ history: progress });
      this.progress = progress;
      start = end;
    }
    this.host.log?.("info", "dws.history_polled", "DingTalk history window processed", {
      through: this.progress.through,
      messageCount: count,
      newDocumentRefs,
    });
  }

  start() {
    if (this.scheduled) return;
    this.scheduled = true;
    const tick = async () => {
      try {
        await this.sync(true);
        this.host.reportHealth("running");
      } catch (err) {
        this.host.reportHealth(
          "degraded",
          err instanceof Error ? err.message : "DWS history read failed",
        );
      } finally {
        if (this.scheduled) {
          this.timer = setTimeout(() => void tick(), intervalMs);
          this.timer.unref();
        }
      }
    };
    void tick();
  }

  async pause() {
    this.scheduled = false;
    this.generation++;
    clearTimeout(this.timer);
    await this.work?.catch(() => undefined);
  }
}

export async function readHistoryPage(
  runner: DwsCommandRunner,
  profile: string,
  start: string,
  end: string,
  cursor?: string,
) {
  const args = [
    "chat",
    "message",
    "list-all",
    "--start",
    start,
    "--end",
    end,
    "--limit",
    "100",
    "--profile",
    profile,
    "-f",
    "json",
  ];
  if (cursor) args.push("--cursor", cursor);
  const res = await runner.exec(args);
  if (res.exitCode !== 0)
    throw new Error(`dws chat message list-all exited with code ${res.exitCode}`);
  let payload: unknown;
  try {
    payload = JSON.parse(res.stdout);
  } catch {
    throw new Error("Malformed JSON from DWS history");
  }
  const parsed = pageSchema.safeParse(payload);
  if (!parsed.success) throw new Error("Invalid DWS history page");
  const page = parsed.data.result;
  if (
    restricted(payload as Record<string, unknown>) ||
    restricted((payload as { result: Record<string, unknown> }).result)
  )
    for (const chat of page.conversationMessagesList) chat.localOnly = true;
  return page;
}
