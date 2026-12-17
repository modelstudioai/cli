/**
 * Evidence store: every tool result becomes a numbered, query-annotated record.
 * Missing data is recorded explicitly (never as zero) and sensitive fields are
 * redacted before anything is persisted or exported.
 */
import type { CoverageMeta, Evidence, EvidenceQuery, ToolCallResult, ToolStatus } from "./types.ts";

export interface EvidenceStore {
  add(result: ToolCallResult, coverage?: Partial<CoverageMeta>): Evidence;
  all(): Evidence[];
  get(id: string): Evidence | undefined;
}

function defaultCoverage(status: ToolStatus, raw: unknown): CoverageMeta {
  const sampleCount = Array.isArray(raw) ? raw.length : undefined;
  switch (status) {
    case "ok":
      return {
        coverage: "unknown",
        ...(sampleCount !== undefined ? { sampleCount } : {}),
        missing: [],
      };
    case "no_data":
      return { coverage: "unknown", sampleCount: 0, missing: ["data"] };
    case "not_run":
      return { coverage: "unknown", missing: ["credential"] };
    case "no_permission":
      return { coverage: "unknown", missing: ["permission"] };
    case "timeout":
      return { coverage: "unknown", missing: ["timeout"] };
    case "error":
      return { coverage: "unknown", missing: ["error"] };
  }
}

export function createEvidenceStore(
  now: () => string = () => new Date().toISOString(),
): EvidenceStore {
  const records: Evidence[] = [];
  const byId = new Map<string, Evidence>();
  return {
    add(result, coverage) {
      const id = `ev-${records.length + 1}`;
      const base = defaultCoverage(result.status, result.raw);
      const evidence: Evidence = {
        id,
        tool: result.tool,
        query: result.query,
        raw: redactSensitive(result.raw),
        coverage: {
          ...base,
          ...coverage,
          missing: coverage?.missing ?? base.missing,
        },
        collectedAt: now(),
      };
      records.push(evidence);
      byId.set(id, evidence);
      return evidence;
    },
    all() {
      return [...records];
    },
    get(id) {
      return byId.get(id);
    },
  };
}

const SENSITIVE_KEY =
  /api[-_]?key|authorization|auth[-_]?header|token|secret|password|credential|access[-_]?key/i;
const SENSITIVE_VALUE = /\bsk-[A-Za-z0-9_-]{8,}\b|\bBearer\s+[A-Za-z0-9._-]{8,}/gi;
const REDACTED = "[REDACTED]";

/** Deep-copy with credential keys/values masked; cycles and depth are bounded. */
export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 12) return REDACTED;
  if (typeof value === "string") return value.replace(SENSITIVE_VALUE, REDACTED);
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item, depth + 1));
  if (value !== null && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      output[key] = SENSITIVE_KEY.test(key) ? REDACTED : redactSensitive(entry, depth + 1);
    }
    return output;
  }
  return value;
}

/** Collect distinct string values under the given keys across evidence raw payloads. */
export function collectEvidenceStrings(
  evidence: readonly Evidence[],
  keys: readonly string[],
): string[] {
  const wanted = new Set(keys.map((key) => key.toLowerCase()));
  const found = new Set<string>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > 12 || found.size >= 200) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (value !== null && typeof value === "object") {
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (wanted.has(key.toLowerCase()) && typeof entry === "string" && entry.trim()) {
          found.add(entry);
        }
        visit(entry, depth + 1);
      }
    }
  };
  for (const record of evidence) visit(record.raw, 0);
  return [...found];
}

/** Build the query record for a tool invocation (entry + params + window). */
export function evidenceQuery(
  entry: string,
  params: Record<string, unknown>,
  resolvedWindow?: EvidenceQuery["resolvedWindow"],
): EvidenceQuery {
  return { entry, params, ...(resolvedWindow ? { resolvedWindow } : {}) };
}
