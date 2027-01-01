import { restricted } from "./attachments.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../../shared/index.ts";
import type { PluginHostContext } from "../contract.ts";
import type { DwsCommandRunner } from "./runner.ts";

const scanInterval = 5 * 60_000;
const week = 7 * 24 * 3600_000;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

type Candidate = {
  group?: import("../../v3/dws-cloud.ts").GroupReference;
  taskUuid: string;
  title?: string;
  conversationId?: string;
};
interface Pending extends Candidate {
  attempts: number;
  retryAt: number;
  needsActions?: boolean;
}
interface MinutesState {
  lastScan?: number;
  pending: Record<string, Pending>;
}
const listSchema = z.object({
  complete: z.literal(true),
  minutes: z.array(z.object({ taskUuid: z.string().min(1), title: z.string().optional() })),
});

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function stringValue(...values: unknown[]): string | undefined {
  return values.find((v): v is string => typeof v === "string" && Boolean(v.trim()));
}

// Inspect the original card before chat summarization can truncate its link.
export function notificationMinutes(message: unknown): string[] {
  const ids = new Set<string>();
  function visit(value: unknown, depth: number) {
    if (depth > 12 || value == null) return;
    if (typeof value === "string") {
      if (value.startsWith("{") || value.startsWith("[")) {
        try {
          visit(JSON.parse(value), depth + 1);
          return;
        } catch {
          /* ordinary chat text */
        }
      }
      for (const match of value.matchAll(/https:\/\/shanji\.dingtalk\.com\/[^\s<>"'）)\]]+/gi)) {
        const url = match[0];
        const id =
          /[?&](?:taskUuid|minutesId)=([^&#\s]+)/.exec(url)?.[1] ??
          /\/transcribes\/([^/?#]+)/.exec(url)?.[1];
        if (id) ids.add(id);
      }
    } else if (typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (
          (key === "minutesId" ||
            (key === "taskUuid" &&
              /minutes|听记|纪要/i.test(
                stringValue(record(value).type, record(value).title) ?? "",
              ))) &&
          typeof child === "string" &&
          child.trim()
        )
          ids.add(child);
        else visit(child, depth + 1);
      }
    }
  }
  visit(message, 0);
  return [...ids];
}

export class DwsMinutes {
  private readonly dir: string;
  private readonly stateKey: string;
  private readonly state: MinutesState;

  constructor(
    private readonly runner: DwsCommandRunner,
    private readonly host: PluginHostContext,
    private readonly profile: string,
  ) {
    const account = digest(profile);
    this.dir = join(host.dataDir, account, "minutes");
    this.stateKey = "minutes_" + account;
    this.state = host.getState<Record<string, MinutesState>>()[this.stateKey] ?? { pending: {} };
  }

  remember(items: Candidate[]) {
    let changed = false;
    for (const item of items) {
      const key = digest(item.taskUuid);
      if (existsSync(join(this.dir, key + ".md"))) continue;
      const prev = this.state.pending[key];
      if (!prev) {
        this.state.pending[key] = { ...item, attempts: 0, retryAt: 0 };
        changed = true;
      } else if (item.title && prev.title !== item.title) {
        prev.title = item.title;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  private save() {
    this.host.setState({ [this.stateKey]: this.state });
  }

  private async read(args: string[]) {
    const res = await this.runner.exec([
      "minutes",
      ...args,
      "--profile",
      this.profile,
      "-f",
      "json",
    ]);
    if (res.exitCode !== 0)
      throw new Error("DWS minutes " + args[0] + " failed (" + res.exitCode + ")");
    const body = record(JSON.parse(res.stdout));
    if (body.error || body.success === false) throw new Error("DWS minutes returned an error");
    const data = record(body.data ?? body);
    return restricted(body) ? { ...data, localOnly: true } : data;
  }

  private async actions(id: string) {
    const todos = await this.read(["+action-items", "--id", id]);
    if (todos.complete !== true || !["ready", "known_empty"].includes(String(todos.state)))
      throw new Error("DWS minutes actions incomplete");
    if (
      restricted(todos) ||
      (Array.isArray(todos.items) && todos.items.some((item) => restricted(record(item))))
    )
      return [];
    return todos.state === "known_empty"
      ? []
      : z
          .array(z.unknown())
          .min(1)
          .parse(todos.items)
          .map((action) => {
            const fields = record(action);
            const text = stringValue(
              action,
              fields.content,
              fields.title,
              fields.text,
              fields.action,
            );
            if (!text) throw new Error("Unrecognized DWS minutes action");
            return "- " + text;
          });
  }

  async readApproved(id: string) {
    const result = await this.read(["get", "summary", "--id", id]);
    const fields = record(result.result ?? result);
    const summary = stringValue(result.result, fields.fullSummary, fields.summary, fields.content);
    const text = readFileSync(join(this.dir, digest(id) + ".md"), "utf8");
    if (!summary || !text.includes(summary))
      throw new Error("Minutes unavailable or changed / 纪要不可用或已变更");
    return text;
  }

  private async collect(item: Pending, key: string) {
    const check = () => {
      this.host.localDws?.check();
      if (
        this.host.localDws?.canCollect?.("minutes") === false ||
        (this.host.localDws &&
          item.conversationId &&
          !this.host.acceptsChat?.(item.conversationId, item.group?.chatKind ?? "group"))
      )
        throw Error("collection_disabled");
    };
    check();
    const path = join(this.dir, key + ".md");
    if (existsSync(path) && !item.needsActions) return false;
    const summaryResult = await this.read(["get", "summary", "--id", item.taskUuid]);
    const summaryBody = record(summaryResult.result ?? summaryResult);
    const summary = stringValue(
      summaryResult.result,
      summaryBody.fullSummary,
      summaryBody.summary,
      summaryBody.content,
    );
    if (!summary) throw new Error("DWS minutes summary is not ready");

    const decisions = z.array(z.string()).catch([]).parse(summaryBody.decisions);
    const blocks = [
      "# " + (item.title ?? stringValue(summaryBody.title) ?? "钉钉会议纪要"),
      "来源：https://shanji.dingtalk.com/meeting/minutes?taskUuid=" + item.taskUuid,
      summary,
      ...(decisions.length ? ["## 决定", decisions.map((d) => "- " + d).join("\n")] : []),
    ];
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    let actions: string[];
    try {
      check();
      actions = await this.actions(item.taskUuid);
    } catch (err) {
      // Keep a readable summary even when DingTalk generates the separate todo artifact later.
      check();
      item.needsActions = true;
      this.save();
      writeFileAtomic(path, [...blocks, "行动项尚未读取。"].join("\n\n") + "\n", { mode: 0o600 });
      throw err;
    }
    check();
    if (actions.length) blocks.push("## 行动项", actions.join("\n"));
    writeFileAtomic(path, blocks.join("\n\n") + "\n", { mode: 0o600 });
    return restricted(summaryResult) || restricted(summaryBody)
      ? false
      : summaryResult.canShareExternally === true
        ? true
        : undefined;
  }

  async sync(isCurrent: () => boolean, scanAccount: boolean) {
    if (this.host.localDws?.canCollect?.("minutes") === false) return;
    const now = Date.now();
    this.host.localDws?.check();
    let discovered = 0;
    let scanned = false;
    let scanFailed = false;
    if (scanAccount && now - (this.state.lastScan ?? 0) >= scanInterval) {
      try {
        const pluginState = this.host.getState<{
          history?: { since?: string };
          historyStart?: { since?: string };
        }>();
        const floorMs = Date.parse(
          pluginState.history?.since ?? pluginState.historyStart?.since ?? "",
        );
        const lookbackStartMs = Math.min(now, this.state.lastScan ?? now) - week;
        const clampedStartMs = Number.isFinite(floorMs)
          ? Math.max(floorMs, lookbackStartMs)
          : lookbackStartMs;
        const start = new Date(Math.min(clampedStartMs, now)).toISOString();
        const result = await this.read([
          "+search",
          "--scope",
          "all",
          "--start",
          start,
          "--end",
          new Date(now).toISOString(),
          "--page-all",
        ]);
        if (!isCurrent()) return;
        const { minutes } = listSchema.parse(result);
        this.host.localDws?.check();
        this.remember(minutes);
        discovered = minutes.length;
        this.state.lastScan = now;
        this.save();
        scanned = true;
      } catch {
        scanFailed = true;
      }
    }
    let stored = 0;
    let deferred = 0;
    for (const [key, item] of Object.entries(this.state.pending)) {
      if (!isCurrent()) return;
      if (item.retryAt > now) continue;
      if (this.host.localDws) {
        this.host.localDws.check();
        if (
          item.conversationId
            ? !this.host.acceptsChat?.(item.conversationId, item.group?.chatKind ?? "group")
            : !scanAccount
        )
          continue;
      }
      try {
        const externalShare = await this.collect(item, key);
        if (!isCurrent()) return;
        const markdown = readFileSync(join(this.dir, key + ".md"), "utf8");
        await this.host.offerKnowledge?.(
          `dingtalk://poll-minutes/${digest(this.profile)}/${encodeURIComponent(item.taskUuid)}`,
          item.title ?? markdown.split("\n")[0]!.slice(2),
          markdown,
          item.conversationId,
          item.group ? [item.group] : undefined,
          externalShare,
        );
        delete this.state.pending[key];
        stored++;
      } catch {
        item.attempts++;
        item.retryAt = now + Math.min(24 * 3600_000, 60_000 * 2 ** Math.min(item.attempts - 1, 11));
        deferred++;
      }
      this.save();
    }
    if (scanned || stored || deferred || scanFailed) {
      this.host.log?.(
        scanFailed || deferred ? "warn" : "info",
        "dws.minutes_polled",
        "DingTalk minutes collection",
        {
          scanned,
          discovered,
          stored,
          deferred,
          scanFailed,
          pending: Object.keys(this.state.pending).length,
        },
      );
    }
    if (scanFailed) throw new Error("DWS minutes search failed or incomplete");
  }
}
