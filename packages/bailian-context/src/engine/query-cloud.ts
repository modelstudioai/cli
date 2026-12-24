import { ContextError, type QueryMode } from "../shared/index.ts";

export type CloudState = "local" | "denied" | "unavailable" | "success" | "timeout" | "error";
export type QueryCloud = Partial<Record<"memory" | "knowledge", CloudState>>;

export function queryCloud({
  cloud,
  localOnly,
  mode,
  scope,
  topK,
  asOf,
  host,
}: {
  cloud?: unknown;
  localOnly?: unknown;
  mode?: unknown;
  scope?: unknown;
  topK?: unknown;
  asOf?: unknown;
  host?: unknown;
}) {
  if (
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
  return cloud !== false && !localOnly;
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
