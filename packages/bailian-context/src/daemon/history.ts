import { records as privacyRecords } from "../v3/source-policy.ts";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { ContextEngine } from "../engine/index.ts";
import {
  ContextError,
  LogRecordSchema,
  TraceRecordSchema,
  redactLogText,
  formatDateYmd,
} from "../shared/index.ts";
import { keyOf } from "../v3/store.ts";
import type { Archive } from "../v3/runtime.ts";

type Row = {
  time: number;
  type: number;
  title: string;
  source: string;
  status: string;
  info: string;
  trace?: string;
  docId?: string;
  privacyId?: string;
};
const failed = new Set(["warn", "error", "failed", "denied", "interrupted", "hold", "unknown"]);
const labels: Record<string, string> = {
  success: "成功",
  failed: "失败",
  error: "错误",
  pending: "待审批",
  warn: "警告",
  denied: "拒绝",
  done: "完成",
  polling: "等待回执",
  partial: "部分完成",
  review: "待审核",
  trace: "检索",
  approved: "已批准",
  rejected: "已拒绝",
  info: "信息",
  unknown: "待核验",
};
function collect(engine: ContextEngine, archive?: Archive) {
  const rows: Row[] = [];
  function add(row: Row) {
    if (Number.isFinite(row.time)) rows.push(row);
  }
  const dir = engine.stateStore.paths.cacheDir;
  for (const file of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
    if (!file.isFile() || !/^(app|trace)-\d{4}-\d{2}-\d{2}\.jsonl$/u.test(file.name)) continue;
    let text: string;
    try {
      text = readFileSync(join(dir, file.name), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        if (file.name.startsWith("app-")) {
          const log = LogRecordSchema.parse(JSON.parse(line));
          const type =
            log.module === "dream"
              ? 1
              : /sync/iu.test(log.event)
                ? 3
                : /archive|v3/iu.test(log.event)
                  ? 2
                  : 8;
          const counts =
            log.module === "dream"
              ? ["scanned", "applied", "pending"]
                  .map((key, index) =>
                    typeof log.meta?.[key] === "number"
                      ? ["扫描", "应用", "待审"][index] + " " + log.meta[key]
                      : "",
                  )
                  .filter(Boolean)
              : [];
          add({
            time: Date.parse(log.ts),
            type,
            title: redactLogText(log.event),
            source: log.module,
            status: log.level,
            info: redactLogText(
              [log.message, ...counts, log.requestId].filter(Boolean).join(" · "),
            ).slice(0, 600),
          });
        } else {
          const trace = TraceRecordSchema.parse(JSON.parse(line));
          add({
            time: Date.parse(trace.timestamp),
            type: 7,
            title: trace.kind,
            source: redactLogText(trace.host || "engine"),
            status: "trace",
            info: [
              trace.tier,
              trace.hitCount + " 次命中",
              trace.latencyMs + " ms",
              "约 " + trace.approxTokens + " Token",
              redactLogText(trace.sources.join("、")).slice(0, 120),
              redactLogText(trace.query ?? trace.note ?? "").slice(0, 240),
            ].join(" · "),
          });
        }
      } catch {
        continue;
      }
    }
  }
  for (const item of engine.stateStore.loadInbox().items)
    add({
      time: Date.parse(item.createdAt),
      type: 4,
      title: redactLogText(item.title),
      source: item.trust,
      status: item.status,
      info: item.kind,
    });
  for (const doc of engine.index.listAll()) {
    if (doc.frontmatter.valid_until) continue;
    add({
      time: doc.mtimeMs,
      type: doc.frontmatter.cloud_node_id ? 3 : 0,
      title: redactLogText(doc.title || doc.relPath),
      source: redactLogText(doc.frontmatter.source || doc.kind),
      status: doc.frontmatter.cloud_node_id ? "已关联" : "本机",
      info: doc.kind + " · 文档修改时间",
      docId: doc.id,
    });
  }
  if (archive?.registry.scopeValid() && archive.options.access?.().detail) {
    const dream = archive.cloudDream;
    if (dream?.enabled()) {
      for (const run of dream.history().items) {
        const label = (state: string) =>
          state === "pending" ? labels.polling : (labels[state] ?? state);
        add({
          time: run.at,
          type: 1,
          title: "Dream 归纳",
          source: "dream",
          status: run.state === "pending" ? "polling" : run.state,
          info:
            "结束时 " +
            label(run.originalState) +
            " · 任务 / 回执 " +
            (run.jobs.map((job) => label(job.state) + " / " + label(job.receiptState)).join("、") ||
              "无"),
        });
      }
    }
    if (engine.getConfig().v3?.mode === "shadow")
      for (const finding of privacyRecords(archive.store, engine.getConfig()))
        add({
          time: finding.at,
          type: 2,
          title: "隐私判定",
          source: finding.source,
          status: finding.result,
          info: finding.reason || "未记录",
          privacyId: finding.id,
        });
    for (const job of archive.recentJobs())
      add({
        time: job.time,
        type: 2,
        title: job.action,
        source: job.source,
        status: job.state,
        info: "批准时间 · " + job.attempts + " 次尝试",
        trace: job.trace,
      });
    for (const event of archive.usage.history())
      add({
        time: event.startedAt,
        type:
          event.kind === "model" || event.kind === "decision"
            ? 2
            : event.kind === "knowledge" && !["search", "doc.list"].includes(event.operation)
              ? 3
              : 6,
        title: event.operation,
        source: event.source,
        status: event.status,
        info: event.kind + " · " + event.attempts.length + " 次发送",
        trace: event.traceId,
      });
  }
  return rows.sort((left, right) => right.time - left.time);
}
// Only opaque row fingerprints survive a request. Rebuild visibility before serving every page.
export function historyReader(engine: ContextEngine, archive?: Archive) {
  const snapshots = new Map<string, { until: number; ids: string[]; binding: string }>();
  return (params: URLSearchParams) => {
    const config = engine.getConfig();
    const rows = collect(engine, archive);
    if (params.get("home") === "1")
      return {
        recent: rows
          .filter(
            (row) =>
              ![6, 7, 8].includes(row.type) &&
              row.status !== "pending" &&
              !failed.has(row.status) &&
              (!row.trace || row.info.startsWith("批准时间")),
          )
          .slice(0, 6),
        errors: rows.filter((row) => failed.has(row.status)).slice(0, 2),
        count: rows.filter((row) => failed.has(row.status)).length,
      };
    const cursor = params.get("cursor") || randomUUID();
    const start = Number(params.get("offset") || 0);
    const type = Number(params.get("type") || 0);
    const [from, to, keyword, source, status] = ["from", "to", "keyword", "source", "state"].map(
      (key) => params.get(key)?.trim().toLowerCase() || "",
    );
    const binding = keyOf(
      config.v3,
      config.scopes,
      config.bailian.workspaceId,
      config.bailian.memory.userId,
      type,
      from,
      to,
      keyword,
      source,
      status,
    );
    const current = new Map<string, Row>(),
      seen = new Map<string, number>();
    for (const row of rows) {
      if (
        type &&
        !(type === 5
          ? failed.has(row.status)
          : type === 8
            ? [1, 2, 3, 8].includes(row.type) && !row.trace && !row.docId
            : row.type === type)
      )
        continue;
      const day = formatDateYmd(new Date(row.time));
      if (
        (from && day < from) ||
        (to && day > to) ||
        !row.source.toLowerCase().includes(source) ||
        !(row.status + (labels[row.status] || "")).toLowerCase().includes(status) ||
        ![row.title, row.source, row.info, row.trace, row.status]
          .join(" ")
          .toLowerCase()
          .includes(keyword)
      )
        continue;
      const hash = keyOf(row),
        ordinal = seen.get(hash) ?? 0;
      seen.set(hash, ordinal + 1);
      current.set(hash + "." + ordinal, row);
    }
    const now = Date.now();
    for (const [key, value] of snapshots) if (value.until <= now) snapshots.delete(key);
    if (!params.has("cursor")) {
      if (snapshots.size >= 16) snapshots.delete(snapshots.keys().next().value!);
      snapshots.set(cursor, { until: now + 300000, ids: [...current.keys()], binding });
    }
    const snapshot = snapshots.get(cursor);
    if (!snapshot || snapshot.binding !== binding || !Number.isSafeInteger(start) || start < 0)
      throw new ContextError("INVALID_INPUT", "分页已失效，请重新查询", 410);
    const items = snapshot.ids.slice(start, start + 12).flatMap((key) => current.get(key) ?? []);
    return {
      items,
      count: snapshot.ids.length,
      cursor,
      offset: start,
      more: start + 12 < snapshot.ids.length,
    };
  };
}
