/**
 * Local snapshot of the dataset type configuration.
 *
 * Validation and type detection must work without a console login, so the
 * configuration is cached under the config dir. Resolution order: a fresh
 * enough snapshot is used as-is; otherwise the configuration is fetched and
 * persisted. When the fetch fails the last snapshot is reused and flagged
 * stale; without any snapshot the caller learns that pre-validation cannot run.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getConfigDir } from "../../config/paths.ts";
import { BailianError } from "../../errors/base.ts";
import { ExitCode } from "../../errors/codes.ts";
import { fetchDatasetTypeConfig, parseDatasetTypeConfig } from "./fetch.ts";
import type { DatasetTypeConfigResolution, DatasetTypeConfigSnapshot } from "./types.ts";

export const DATASET_TYPE_CONFIG_SNAPSHOT_FILE = "dataset-type-config.json";

/** Snapshots older than this are refreshed when a console call is available. */
export const DATASET_TYPE_CONFIG_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function datasetTypeConfigSnapshotPath(configDir: string = getConfigDir()): string {
  return join(configDir, DATASET_TYPE_CONFIG_SNAPSHOT_FILE);
}

/** `undefined` when absent or unreadable; a corrupt snapshot never fails the caller. */
export function loadDatasetTypeConfigSnapshot(
  configDir: string = getConfigDir(),
): DatasetTypeConfigSnapshot | undefined {
  const path = datasetTypeConfigSnapshotPath(configDir);
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<DatasetTypeConfigSnapshot>;
    if (typeof parsed.fetchedAt !== "string") return undefined;
    return { fetchedAt: parsed.fetchedAt, config: parseDatasetTypeConfig(parsed.config) };
  } catch {
    return undefined;
  }
}

/** Best-effort atomic write; persistence failures are reported by the caller's return. */
export function saveDatasetTypeConfigSnapshot(
  snapshot: DatasetTypeConfigSnapshot,
  configDir: string = getConfigDir(),
): void {
  const path = datasetTypeConfigSnapshotPath(configDir);
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, JSON.stringify(snapshot, null, 2));
  renameSync(temporaryPath, path);
}

export interface ResolveDatasetTypeConfigOptions {
  /** Console call; absent means offline (snapshot only). */
  call?: ConsoleCallLike;
  configDir?: string;
  /** Force a network refresh. */
  refresh?: boolean;
  maxAgeMs?: number;
  now?: () => Date;
}

type ConsoleCallLike = (api: string, data: Record<string, unknown>) => Promise<unknown>;

/**
 * Resolve the configuration for this invocation. Returns `undefined` only when
 * no snapshot exists and no fetch succeeded (offline first run); never throws
 * for a failed refresh when a snapshot exists.
 */
export async function resolveDatasetTypeConfig(
  options: ResolveDatasetTypeConfigOptions = {},
): Promise<DatasetTypeConfigResolution | undefined> {
  const configDir = options.configDir ?? getConfigDir();
  const now = (options.now ?? (() => new Date()))();
  const cached = loadDatasetTypeConfigSnapshot(configDir);
  const maxAgeMs = options.maxAgeMs ?? DATASET_TYPE_CONFIG_MAX_AGE_MS;
  const cacheAge = cached ? now.getTime() - Date.parse(cached.fetchedAt) : Number.POSITIVE_INFINITY;
  const cacheUsable = cached !== undefined && Number.isFinite(cacheAge);
  if (cacheUsable && !options.refresh && cacheAge <= maxAgeMs) {
    return { config: cached.config, snapshot: cached, source: "cache" };
  }
  if (!options.call) {
    return cached ? { config: cached.config, snapshot: cached, source: "cache" } : undefined;
  }
  try {
    const config = await fetchDatasetTypeConfig(options.call);
    const snapshot: DatasetTypeConfigSnapshot = {
      fetchedAt: now.toISOString(),
      config,
    };
    saveDatasetTypeConfigSnapshot(snapshot, configDir);
    return { config, snapshot, source: "network" };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (cached) {
      return {
        config: cached.config,
        snapshot: cached,
        source: "cache",
        stale: true,
        staleReason: reason,
      };
    }
    throw new BailianError(
      `Dataset type configuration is unavailable: ${reason}`,
      ExitCode.GENERAL,
      "Run bl auth login --console once so the configuration can be cached locally, then retry; local pre-validation needs it to recognize dataset types. / 无法获取数据集类型配置：请先执行 bl auth login --console 登录控制台以缓存配置后重试；本地预检需要该配置识别数据集类型。",
    );
  }
}
