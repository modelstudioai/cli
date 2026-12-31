import { ContextError, type QueryMode } from "../shared/index.ts";

export type CloudState = "local" | "denied" | "unavailable" | "success" | "timeout" | "error";
export type QueryCloud = Partial<Record<"memory" | "knowledge", CloudState>>;

// Request-local counters. Missing values mean the stage wasn't observed.
export type SearchCounts = {
  requested?: boolean;
  raw?: number;
  filtered?: number;
  invalid?: number;
  truncated?: number;
  accepted?: number;
  /** First rejection per adapter row, then outcomes per verified passage. */
  rows?: Partial<
    Record<
      | "adapter"
      | "time"
      | "mapping"
      | "authorization"
      | "safety"
      | "receipt"
      | "empty"
      | "unmatched"
      | "state"
      | "content",
      number
    >
  >;
  fragments?: Partial<
    Record<
      | "accepted"
      | "cache"
      | "citation"
      | "duplicate"
      | "full"
      | "budget"
      | "invalid"
      | "reuse"
      | "returned"
      | "denied",
      number
    >
  >;
};
export type SearchDiagnostics = {
  dingtalk?: import("../plugins/dingtalk-dws/search.ts").DwsStats;
  includePrivate?: boolean;
  status?: QueryCloud;
  memory: SearchCounts;
  knowledge: SearchCounts;
  local?: Record<string, number>;
  localRaw?: Record<string, number>;
  localFiltered?: number;
  unverifiedHistory?: number;
  noiseExcluded?: number;
  chunkHits?: number;
  chunkReturned?: number;
  clueReturned?: boolean;
  followUpLookup?: boolean;
  followUpCount?: number;
  invalid?: number;
  duplicate?: number;
  truncated?: number;
  reused?: number;
  returned?: Record<string, number>;
  written?: number;
  received?: number;
  cited?: number;
  agentCited?: number;
  agentUsed?: number;
  used?: number;
  injected?: number;
};

export function searchDiagnostics(): SearchDiagnostics {
  return { memory: {}, knowledge: {} };
}

export function queryCloud({
  dingtalkAI,
  dingtalk,
  cloud,
  includePrivate,
  localOnly,
  mode,
  scope,
  topK,
  asOf,
  host,
}: {
  dingtalkAI?: unknown;
  dingtalk?: unknown;
  cloud?: unknown;
  includePrivate?: unknown;
  localOnly?: unknown;
  mode?: unknown;
  scope?: unknown;
  topK?: unknown;
  asOf?: unknown;
  host?: unknown;
}) {
  if (
    (dingtalkAI !== undefined && typeof dingtalkAI !== "boolean") ||
    (dingtalk !== undefined && typeof dingtalk !== "boolean") ||
    (includePrivate !== undefined && typeof includePrivate !== "boolean") ||
    (scope === "private" && includePrivate !== true) ||
    (cloud !== undefined && typeof cloud !== "boolean") ||
    (localOnly !== undefined && typeof localOnly !== "boolean") ||
    (cloud === true && localOnly === true) ||
    (topK !== undefined && (typeof topK !== "number" || !Number.isSafeInteger(topK) || topK < 1)) ||
    (asOf !== undefined && (typeof asOf !== "string" || !Number.isFinite(Date.parse(asOf)))) ||
    (host !== undefined && (typeof host !== "string" || !host.trim())) ||
    (scope !== undefined && scope !== "default" && scope !== "private") ||
    (mode !== undefined && mode !== "memories" && mode !== "chunks" && mode !== "hybrid")
  )
    throw new ContextError("INVALID_INPUT", "Invalid query options / 查询参数无效或冲突", 400);
  return includePrivate !== true && cloud !== false && !localOnly;
}

export function cloudState(mode: QueryMode, state: CloudState): QueryCloud {
  return {
    ...(mode !== "chunks" && { memory: state }),
    ...(mode !== "memories" && { knowledge: state }),
  };
}

export async function searchLeg<Result>(
  status: QueryCloud,
  kind: keyof QueryCloud,
  search: (() => Promise<Result[]>) | undefined,
  timeout: number,
): Promise<Result[]> {
  if (!status[kind] || !search) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const hits = await Promise.race([
      search(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeout);
      }),
    ]);
    status[kind] = hits ? "success" : "timeout";
    return hits ?? [];
  } catch (error) {
    status[kind] =
      error instanceof ContextError && [401, 403].includes(error.statusCode)
        ? "denied"
        : error instanceof Error && /timeout|timed out/iu.test(error.name + error.message)
          ? "timeout"
          : "error";
    return [];
  } finally {
    clearTimeout(timer);
  }
}
