import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import {
  formatDateYmd,
  getPctxPaths,
  readJsonSafe,
  TraceRecordSchema,
  writeJsonAtomic,
  type PctxPaths,
  type TraceRecord,
} from "../shared/index.ts";

export interface EntryStats {
  hits: number;
  lastHitAt: string;
}

export interface StatsSidecar {
  version: 1;
  entries: Record<string, EntryStats>;
}

export class SidecarStore {
  readonly paths: PctxPaths;

  constructor(homeOverride?: string) {
    this.paths = getPctxPaths(homeOverride);
  }

  appendTrace(record: TraceRecord): void {
    const valid = TraceRecordSchema.parse(record);
    mkdirSync(this.paths.cacheDir, { recursive: true });
    const file = join(this.paths.cacheDir, `trace-${formatDateYmd()}.jsonl`);
    appendFileSync(file, `${JSON.stringify(valid)}\n`, "utf-8");
  }

  readTraces(options: { date?: string; limit?: number } = {}): TraceRecord[] {
    const date = options.date ?? formatDateYmd();
    const file = join(this.paths.cacheDir, `trace-${date}.jsonl`);
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, "utf-8")
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
    const parsed: TraceRecord[] = [];
    for (const line of lines) {
      try {
        parsed.push(TraceRecordSchema.parse(JSON.parse(line)));
      } catch {
        // skip corrupted line
      }
    }
    const limit = options.limit ?? 100;
    return parsed.slice(-limit).reverse();
  }

  recordHits(ids: string[]): void {
    if (ids.length === 0) return;
    mkdirSync(this.paths.cacheDir, { recursive: true });
    const current = readJsonSafe<StatsSidecar>(this.paths.statsFile) ?? {
      version: 1 as const,
      entries: {},
    };
    const now = new Date().toISOString();
    for (const id of ids) {
      const prev = current.entries[id];
      current.entries[id] = {
        hits: (prev?.hits ?? 0) + 1,
        lastHitAt: now,
      };
    }
    writeJsonAtomic(this.paths.statsFile, current);
  }

  readStats(): StatsSidecar {
    return (
      readJsonSafe<StatsSidecar>(this.paths.statsFile) ?? {
        version: 1,
        entries: {},
      }
    );
  }

  pruneOldTraces(retentionDays = 7, now: Date = new Date()): string[] {
    if (!existsSync(this.paths.cacheDir)) return [];
    const removed: string[] = [];
    const cutoffMs = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;

    for (const name of readdirSync(this.paths.cacheDir)) {
      const match = name.match(/^(?:trace|app)-(\d{4}-\d{2}-\d{2})\.jsonl$/);
      if (!match?.[1]) continue;
      const fileMs = Date.parse(`${match[1]}T00:00:00Z`);
      if (!Number.isNaN(fileMs) && fileMs < cutoffMs) {
        const full = join(this.paths.cacheDir, name);
        try {
          unlinkSync(full);
          removed.push(name);
        } catch {
          // ignore cleanup failure
        }
      }
    }
    return removed;
  }
}
