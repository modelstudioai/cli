import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { formatDateYmd, getPctxPaths, type PctxPaths } from "./paths.ts";
import {
  LogLevelSchema,
  LogRecordSchema,
  type LogLevel,
  type LogModule,
  type LogRecord,
} from "./schemas.ts";

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_RE =
  /^(authorization|api[_-]?key|x-pctx-token|token|access[_-]?token|secret|password|cookie|set-cookie)$/i;

const SENSITIVE_QUERY_KEYS = new Set([
  "signature",
  "ossaccesskeyid",
  "security-token",
  "x-oss-signature",
  "x-oss-credential",
  "x-oss-security-token",
  "x-amz-signature",
  "x-amz-credential",
  "x-amz-security-token",
  "token",
  "access_token",
  "api_key",
  "apikey",
]);

/**
 * Redacts API keys (`sk-...`), Bearer tokens, `x-pctx-token`, and signed OSS query params from free text or URLs.
 */
export function redactLogText(input: string): string {
  if (!input) return input;
  let out = input;

  // 1. Redact URLs containing sensitive query params (e.g. OSS pre-signed URLs)
  out = out.replace(/https?:\/\/[^\s"'<>]+/gi, (rawUrl) => redactSensitiveUrl(rawUrl));

  // 2. Redact Bearer tokens
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]");

  // 3. Redact DashScope / OpenAI-style sk-... keys
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[REDACTED]");

  // 4. Redact explicit header / JSON key-value snippets in error messages
  out = out.replace(
    /\b(x-pctx-token|api[_-]?key|access[_-]?token|authorization)(["']?\s*[:=]\s*["']?)([^"'\s,}]+)/gi,
    "$1$2[REDACTED]",
  );

  return out;
}

export function redactSensitiveUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const keysToRedact: string[] = [];
    for (const key of parsed.searchParams.keys()) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        keysToRedact.push(key);
      }
    }
    if (keysToRedact.length === 0) return rawUrl;
    for (const key of keysToRedact) {
      parsed.searchParams.set(key, "[REDACTED]");
    }
    // Preserve readable `[REDACTED]` instead of `%5BREDACTED%5D`
    return parsed.toString().replace(/%5BREDACTED%5D/g, "[REDACTED]");
  } catch {
    return rawUrl.replace(
      /([?&](?:Signature|OSSAccessKeyId|security-token|x-oss-signature|token|api_key)=)[^&\s]+/gi,
      "$1[REDACTED]",
    );
  }
}

export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    const redacted = redactLogText(value);
    return redacted.length > 1000 ? `${redacted.slice(0, 1000)}…` : redacted;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactLogText(value.message),
    };
  }
  if (depth >= 4) {
    return "[MaxDepth]";
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeLogValue(v, depth + 1);
      }
    }
    return out;
  }
  if (typeof value === "bigint" || typeof value === "symbol") {
    return value.toString();
  }
  return `[${typeof value}]`;
}

export function isLogLevelAtLeast(level: LogLevel, minLevel: LogLevel): boolean {
  return LEVEL_RANK[level] >= LEVEL_RANK[minLevel];
}

export interface LogEntryInput {
  module: LogModule;
  event: string;
  message: string;
  durationMs?: number;
  requestId?: string;
  meta?: Record<string, unknown>;
}

export interface ReadLogsOptions {
  date?: string;
  level?: LogLevel;
  module?: string;
  limit?: number;
}

export function formatLogLineHuman(rec: LogRecord, useColor = false): string {
  const time = rec.ts.length >= 19 ? rec.ts.slice(0, 19).replace("T", " ") : rec.ts;
  const lvl = rec.level.toUpperCase().padEnd(5, " ");
  const coloredLvl = !useColor
    ? lvl
    : rec.level === "error"
      ? `\x1b[31m${lvl}\x1b[0m`
      : rec.level === "warn"
        ? `\x1b[33m${lvl}\x1b[0m`
        : rec.level === "debug"
          ? `\x1b[90m${lvl}\x1b[0m`
          : `\x1b[36m${lvl}\x1b[0m`;

  const extras: string[] = [];
  if (rec.durationMs !== undefined) extras.push(`${Math.round(rec.durationMs)}ms`);
  if (rec.requestId) extras.push(`req=${rec.requestId}`);
  extras.push(`pid=${rec.pid}`);

  const metaPairs = rec.meta
    ? Object.entries(rec.meta)
        .filter(([k, v]) => v !== undefined && v !== null && k !== "pid")
        .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    : [];
  const suffixParts = [...extras, ...metaPairs];
  const suffix = suffixParts.length > 0 ? ` (${suffixParts.join(", ")})` : "";
  return `${time} ${coloredLvl} [${rec.module}] ${rec.event}: ${rec.message}${suffix}`;
}

export class PctxLogger {
  readonly paths: PctxPaths;
  private debugStderr: boolean;
  private readonly persistToDisk: boolean;

  constructor(options: { home?: string; debugStderr?: boolean; persistToDisk?: boolean } = {}) {
    this.paths = getPctxPaths(options.home);
    this.debugStderr = options.debugStderr ?? process.env["PCTX_DEBUG"] === "1";
    this.persistToDisk = options.persistToDisk ?? true;
  }

  setDebugStderr(enabled: boolean): void {
    this.debugStderr = enabled;
  }

  isDebugEnabled(): boolean {
    return this.debugStderr;
  }

  debug(entry: LogEntryInput): void {
    // Only record `debug` entries when debug mode is explicitly active to avoid noisy disk writes
    if (!this.debugStderr) return;
    this.write("debug", entry);
  }

  info(entry: LogEntryInput): void {
    this.write("info", entry);
  }

  warn(entry: LogEntryInput): void {
    this.write("warn", entry);
  }

  error(entry: LogEntryInput): void {
    this.write("error", entry);
  }

  write(level: LogLevel, entry: LogEntryInput, now: Date = new Date()): LogRecord | undefined {
    const sanitizedMeta = entry.meta
      ? (sanitizeLogValue(entry.meta) as Record<string, unknown>)
      : undefined;

    const record: LogRecord = {
      ts: now.toISOString(),
      level,
      pid: process.pid,
      module: entry.module,
      event: entry.event,
      message: redactLogText(entry.message),
      ...(entry.durationMs !== undefined ? { durationMs: Math.max(0, entry.durationMs) } : {}),
      ...(entry.requestId ? { requestId: redactLogText(entry.requestId) } : {}),
      ...(sanitizedMeta && Object.keys(sanitizedMeta).length > 0 ? { meta: sanitizedMeta } : {}),
    };

    if (this.debugStderr) {
      try {
        const useColor = Boolean(process.stderr.isTTY);
        process.stderr.write(`${formatLogLineHuman(record, useColor)}\n`);
      } catch {
        // never crash caller on stderr failure
      }
    }

    if (this.persistToDisk && existsSync(this.paths.home)) {
      try {
        mkdirSync(this.paths.cacheDir, { recursive: true });
        const file = this.getLogFilePath(formatDateYmd(now));
        const isNew = !existsSync(file);
        appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: "utf-8", mode: 0o600 });
        if (isNew) {
          try {
            chmodSync(file, 0o600);
          } catch {
            // ignore on filesystems without POSIX permissions
          }
        }
      } catch {
        // logging must never break primary request flow
      }
    }

    return record;
  }

  getLogFilePath(dateYmd: string = formatDateYmd()): string {
    return join(this.paths.cacheDir, `app-${dateYmd}.jsonl`);
  }

  listLogFiles(): Array<{ date: string; path: string }> {
    if (!existsSync(this.paths.cacheDir)) return [];
    const items: Array<{ date: string; path: string }> = [];
    for (const name of readdirSync(this.paths.cacheDir)) {
      const match = name.match(/^app-(\d{4}-\d{2}-\d{2})\.jsonl$/);
      if (match?.[1]) {
        items.push({ date: match[1], path: join(this.paths.cacheDir, name) });
      }
    }
    items.sort((a, b) => a.date.localeCompare(b.date));
    return items;
  }

  /**
   * Reads structured logs in chronological order (oldest -> newest within the tail `limit` window).
   * If `date` is omitted, scans recent `app-YYYY-MM-DD.jsonl` files from newest to oldest until `limit` matches are collected.
   */
  readLogs(options: ReadLogsOptions = {}): LogRecord[] {
    const limit = Math.max(1, Math.min(options.limit ?? 50, 1000));
    const minLevel = options.level ? LogLevelSchema.parse(options.level) : undefined;
    const moduleFilter = options.module?.trim().toLowerCase() || undefined;

    const files = options.date
      ? [{ date: options.date, path: this.getLogFilePath(options.date) }].filter((f) =>
          existsSync(f.path),
        )
      : this.listLogFiles().reverse();

    if (files.length === 0) return [];

    const collectedNewestFirst: LogRecord[] = [];

    for (const f of files) {
      let raw: string;
      try {
        raw = readFileSync(f.path, "utf-8");
      } catch {
        continue;
      }
      const lines = raw.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i]?.trim();
        if (!line) continue;
        try {
          const rec = LogRecordSchema.parse(JSON.parse(line));
          if (minLevel && !isLogLevelAtLeast(rec.level, minLevel)) continue;
          if (moduleFilter && rec.module.toLowerCase() !== moduleFilter) continue;
          collectedNewestFirst.push(rec);
          if (collectedNewestFirst.length >= limit) break;
        } catch {
          // skip malformed line
        }
      }
      if (collectedNewestFirst.length >= limit) break;
    }

    return collectedNewestFirst.reverse();
  }

  pruneOldLogs(retentionDays = 7, now: Date = new Date()): string[] {
    if (!existsSync(this.paths.cacheDir)) return [];
    const removed: string[] = [];
    const cutoffMs = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;

    for (const name of readdirSync(this.paths.cacheDir)) {
      const match = name.match(/^app-(\d{4}-\d{2}-\d{2})\.jsonl$/);
      if (!match?.[1]) continue;
      const fileMs = Date.parse(`${match[1]}T00:00:00Z`);
      if (!Number.isNaN(fileMs) && fileMs < cutoffMs) {
        try {
          unlinkSync(join(this.paths.cacheDir, name));
          removed.push(name);
        } catch {
          // ignore
        }
      }
    }
    return removed;
  }
}

/**
 * Truncates `daemon.log` to its tail half if it exceeds `maxBytes` (default 5MB) before spawning a daemon.
 */
export function rotateDaemonLogIfOversized(
  daemonLogPath: string,
  maxBytes = 5 * 1024 * 1024,
): boolean {
  if (!existsSync(daemonLogPath)) return false;
  try {
    const st = statSync(daemonLogPath);
    if (st.size <= maxBytes) return false;
    const keepBytes = Math.max(64 * 1024, Math.floor(maxBytes / 2));
    const buf = readFileSync(daemonLogPath);
    const tail = buf.subarray(Math.max(0, buf.length - keepBytes));
    const header = Buffer.from(
      `--- [pctx daemon.log truncated at ${new Date().toISOString()} from ${st.size} bytes] ---\n`,
      "utf-8",
    );
    writeFileSync(daemonLogPath, Buffer.concat([header, tail]), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
