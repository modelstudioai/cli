import { stripVTControlCharacters } from "node:util";
import {
  formatCommand,
  fetchModelListAll,
  BailianError,
  ExitCode,
  unwrapResponse,
  type Client,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import { WORKSPACE_CONFIG_ARGS } from "../shared/workspace.ts";

import {
  renderTableHeader,
  renderGauge,
  ansi,
  renderBoxTable,
  displayWidth,
  padEnd,
} from "bailian-cli-runtime";
import { cell, wrapLines } from "../shared/usage-display.ts";
import { formatNumber } from "../shared/format.ts";
import { pollConsoleUntilDone } from "../shared/telemetry.ts";

// ---------------------------------------------------------------------------
// Common formatters
// ---------------------------------------------------------------------------

export function formatDate(ts: number): string {
  const date = new Date(ts);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatDateTime(ts: number): string {
  const date = new Date(ts);
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  const second = String(date.getSeconds()).padStart(2, "0");
  return `${formatDate(ts)} ${hour}:${minute}:${second}`;
}

export function requireWorkspaceId(settings: Settings, commandPrefix: string): string {
  if (settings.workspaceId) return settings.workspaceId;

  throw new BailianError(
    `workspace-id is required. Set via --workspace-id, BAILIAN_WORKSPACE_ID, or \`${formatCommand(commandPrefix, WORKSPACE_CONFIG_ARGS)}\`.`,
    ExitCode.GENERAL,
    `Run \`${formatCommand(commandPrefix, "workspace list")}\` to view available workspaces.`,
  );
}

/**
 * @deprecated Use `unwrapResponse` from bailian-cli-core instead.
 * Kept here only for internal backward-compat with callers that already import this.
 */
export function extractResponseData(result: Record<string, unknown>): Record<string, unknown> {
  return unwrapResponse(result);
}

// ---------------------------------------------------------------------------
// Model catalog + capability → type mapping
// ---------------------------------------------------------------------------

const CAPABILITY_TO_TYPE: Record<string, string> = {
  Reasoning: "Text",
  TG: "Text",
  VU: "Text",
  IG: "Vision",
  VG: "Vision",
  "Realtime-Omni": "Multimodal",
  "Multimodal-Omni": "Multimodal",
  ASR: "Audio",
  TTS: "Audio",
  "Voice-Replication": "Audio",
  "Realtime-Text-to-Speech": "Audio",
  "Realtime-Voice-Replication": "Audio",
  "Realtime-ASR": "Audio",
  "Realtime-Audio-Translate": "Audio",
  ME: "Embedding",
  TR: "Embedding",
};

export function resolveModelType(capabilities: string[]): string {
  for (const capability of capabilities) {
    const type = CAPABILITY_TO_TYPE[capability];
    if (type) return type;
  }
  return "-";
}

export interface ModelInfo {
  name: string;
  type: string;
}

export async function fetchAllModels(client: Client): Promise<ModelInfo[]> {
  const allModels = await fetchModelListAll((api, data) =>
    client.console(api, data, { readOnly: true }),
  );
  return allModels
    .filter((item) => typeof item.model === "string" && item.model)
    .map((item) => ({
      name: item.model as string,
      type: resolveModelType((item.capabilities as string[]) || []),
    }));
}

// ---------------------------------------------------------------------------
// Free-tier quota
// ---------------------------------------------------------------------------

/** @deprecated Sync quota API; prefer FREE_TIER_QUOTA_ASYN_API (Web-aligned). */
export const FREE_TIER_API = "zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuota";
/** Async quota API used by the console Web (poll with taskId until freeTierQuotas). */
export const FREE_TIER_QUOTA_ASYN_API =
  "zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuotaAsyn";
/** @deprecated Prefer needFreeTierOnlyStatus on the Asyn query. */
export const FREE_TIER_ONLY_STATUS_API =
  "zeldaEasy.bailian-commerce.freeTrial.queryFreeTierOnlyStatus";

/** Web free-tier tabs; one Asyn request per type avoids the 400+ model status batch. */
export const FREE_TIER_MODEL_TYPES = [
  "Text",
  "Vision",
  "Multimodal",
  "Audio",
  "Embedding",
] as const;
export type FreeTierModelType = (typeof FREE_TIER_MODEL_TYPES)[number];

/** ~60s budget at 500ms poll interval (matches Web free-tier timeout). */
const FREE_TIER_ASYN_MAX_POLLS = 120;

export interface FreeTierQuota {
  model: string;
  quotaInitTotal: number;
  quotaTotal: number;
  quotaTotalPercentage?: number;
  quotaValidityPeriod: number;
  quotaStatus: string;
  /** Present when needFreeTierOnlyStatus was requested on Asyn. */
  freeTierOnly?: boolean;
}

export interface FreeTierOnlyStatus {
  model: string;
  freeTierOnly: boolean;
}

export type QueryFreeTierQuotaAsynOptions = {
  signal?: AbortSignal;
  needOverviewInfo?: boolean;
  needFreeTierOnlyStatus?: boolean;
  returnUnissuedModels?: boolean;
} & (
  | { models: string[]; modelType?: never }
  | { modelType: FreeTierModelType; models?: never; localize: (text: LocalizedText) => string }
);

export interface FreeTierQuotaBundle {
  quotas: FreeTierQuota[];
  typeMap: Map<string, string>;
  stopMap: Map<string, boolean>;
}

function isFreeTierQuota(row: unknown): row is FreeTierQuota {
  const quota = row as Partial<FreeTierQuota> | null;
  return (
    typeof quota?.model === "string" &&
    quota.model.trim().length > 0 &&
    typeof quota.quotaStatus === "string" &&
    quota.quotaStatus.trim().length > 0 &&
    Number.isFinite(quota.quotaInitTotal) &&
    Number.isFinite(quota.quotaTotal) &&
    Number.isFinite(quota.quotaValidityPeriod) &&
    (quota.quotaTotalPercentage == null || Number.isFinite(quota.quotaTotalPercentage)) &&
    (quota.freeTierOnly === undefined || typeof quota.freeTierOnly === "boolean")
  );
}

export function extractQuotas(
  result: unknown,
  options?: QueryFreeTierQuotaAsynOptions,
): FreeTierQuota[] {
  const rows = result && unwrapResponse(result as Record<string, unknown>).freeTierQuotas;
  // The legacy synchronous API can return unissued models without balances.
  if (
    !Array.isArray(rows) ||
    !rows.every((row) =>
      options ? isFreeTierQuota(row) : typeof row?.model === "string" && row.model.trim(),
    )
  ) {
    throw new BailianError(
      options?.modelType
        ? options.localize({
            "en-US": `Invalid free quota list for model type "${options.modelType}".`,
            "zh-CN": `模型分类“${options.modelType}”返回的免费额度列表缺失或格式异常。`,
          })
        : "Missing or invalid free quota list for the requested models. / 指定模型的免费额度列表缺失或格式异常。",
      ExitCode.GENERAL,
    );
  }
  return rows;
}

export function extractFreeTierOnlyStatuses(result: unknown): FreeTierOnlyStatus[] {
  const rows = result && unwrapResponse(result as Record<string, unknown>).freeTierOnlyStatuses;
  if (
    !Array.isArray(rows) ||
    !rows.every(
      (row) =>
        typeof row?.model === "string" && row.model.trim() && typeof row.freeTierOnly === "boolean",
    )
  ) {
    throw new BailianError(
      "Missing or invalid free quota only status list. / 用完即停状态列表缺失或格式异常。",
      ExitCode.GENERAL,
    );
  }
  return rows;
}

/**
 * Query free-tier quotas the same way as the console Web:
 * `queryFreeTierQuotaAsyn` + taskId poll, optionally with auto-stop status inline.
 */
export async function queryFreeTierQuotaAsyn(
  client: Client,
  options: QueryFreeTierQuotaAsynOptions,
): Promise<FreeTierQuota[]> {
  const returnUnissuedModels = options.returnUnissuedModels ?? false;
  const needFreeTierOnlyStatus = options.needFreeTierOnlyStatus ?? false;
  const needOverviewInfo = options.needOverviewInfo ?? false;

  const raw = await pollConsoleUntilDone(
    client,
    FREE_TIER_QUOTA_ASYN_API,
    (taskId) => ({
      queryFreeTierQuotaRequest: taskId
        ? { taskId, returnUnissuedModels }
        : {
            ...(options.models ? { models: options.models } : {}),
            ...(options.modelType ? { modelType: options.modelType } : {}),
            needOverviewInfo,
            needFreeTierOnlyStatus,
            returnUnissuedModels,
          },
    }),
    FREE_TIER_ASYN_MAX_POLLS,
    options.signal,
    { readOnly: true },
  );

  if (!raw) {
    throw new BailianError("Timed out waiting for free-tier quota query.", ExitCode.TIMEOUT);
  }

  return extractQuotas(raw, options);
}

/**
 * Fetch issued free-tier quotas across the five Web model-type tabs in parallel.
 * Dedupes by model and builds typeMap / stopMap from the Asyn payload.
 */
export async function fetchFreeTierQuotasByModelTypes(
  client: Client,
  options: {
    localize: (text: LocalizedText) => string;
    modelTypes?: readonly FreeTierModelType[];
    needFreeTierOnlyStatus?: boolean;
    returnUnissuedModels?: boolean;
  },
): Promise<FreeTierQuotaBundle> {
  const needFreeTierOnlyStatus = options.needFreeTierOnlyStatus ?? true;
  const returnUnissuedModels = options.returnUnissuedModels ?? false;

  const controller = new AbortController();
  const groups = await Promise.all(
    (options.modelTypes ?? FREE_TIER_MODEL_TYPES).map(async (modelType) => ({
      modelType,
      quotas: await queryFreeTierQuotaAsyn(client, {
        modelType,
        signal: controller.signal,
        localize: options.localize,
        needFreeTierOnlyStatus,
        returnUnissuedModels,
      }),
    })),
  ).catch((error: unknown) => {
    controller.abort(error);
    throw error;
  });

  const quotas: FreeTierQuota[] = [];
  const typeMap = new Map<string, string>();
  const stopMap = new Map<string, boolean>();
  const byModel = new Map<string, FreeTierQuota>();
  for (const group of groups) {
    for (const quota of group.quotas) {
      const previous = byModel.get(quota.model);
      if (typeof quota.freeTierOnly === "boolean") {
        if (previous?.freeTierOnly !== undefined && previous.freeTierOnly !== quota.freeTierOnly) {
          throw new BailianError(
            options.localize({
              "en-US": `Conflicting free quota only states for ${quota.model} in ${typeMap.get(quota.model)} and ${group.modelType}.`,
              "zh-CN": `模型 ${quota.model} 在 ${typeMap.get(quota.model)} 和 ${group.modelType} 分类中的用完即停状态不一致。`,
            }),
            ExitCode.GENERAL,
          );
        }
        if (previous) previous.freeTierOnly = quota.freeTierOnly;
        stopMap.set(quota.model, quota.freeTierOnly);
      }
      if (previous) continue;
      // Merge subsequent categories into an owned copy, never into a response object.
      const entry = { ...quota };
      byModel.set(quota.model, entry);
      quotas.push(entry);
      typeMap.set(quota.model, group.modelType);
    }
  }

  return { quotas, typeMap, stopMap };
}

/** Remaining percentage for a quota row, or null when it is unavailable/expired. */
export function quotaRemainingPercent(quota: FreeTierQuota): number | null {
  if (isExpired(quota)) return null;
  if (quota.quotaInitTotal == null || quota.quotaInitTotal <= 0) return null;
  return Math.round((quota.quotaTotal / quota.quotaInitTotal) * 1000) / 10;
}

function isExpired(quota: FreeTierQuota): boolean {
  return quota.quotaValidityPeriod > 0 && quota.quotaValidityPeriod < Date.now();
}

export interface FreeTierTableOptions {
  quotas: FreeTierQuota[];
  stopMap: ReadonlyMap<string, boolean | "unsupported">;
  typeMap: Map<string, string>;
  /** Optional section title, e.g. "Free Tier Quota · 225 models". */
  title?: string;
  /** Optional dim hint printed below the table, e.g. "+ 215 more · bl usage free". */
  moreHint?: string;
  showExpiry?: boolean;
  zh?: boolean;
}

/** Render a free-tier quota table with a highlighted header and Quota Left gauge. */
export function renderFreeTierTable(options: FreeTierTableOptions): string {
  const textChunks: string[] = [];

  const { quotas, stopMap, typeMap, zh } = options;
  const width = process.stdout.columns || 80;
  const color = ansi(process.stdout);

  if (options.title) {
    textChunks.push(color.purple(wrapLines(stripVTControlCharacters(options.title))) + "\n");
  }

  const headers = zh
    ? ["模型", "类型", "剩余", "总量", "剩余比例", "用完即停"]
    : ["Model", "Type", "Remaining", "Total", "Quota Left", "Auto-Stop"];
  const percents: (number | null)[] = [];
  const barLabels: (string | null)[] = [];
  const autoStopCol = headers.length - 1;

  if (options.showExpiry) headers.push(zh ? "到期日" : "Expires");
  const rows = quotas.map((quota) => {
    const hasQuota = quota.quotaInitTotal != null && quota.quotaTotal != null;
    const expired = isExpired(quota);
    const remaining = hasQuota
      ? `${formatNumber(quota.quotaTotal)}${expired ? (zh ? " (已过期)" : " (expired)") : ""}`
      : "-";
    const total = hasQuota ? formatNumber(quota.quotaInitTotal) : "-";

    const percent = quotaRemainingPercent(quota);
    percents.push(percent);
    barLabels.push(expired ? (zh ? "已过期" : "expired") : percent == null ? "-" : null);

    const stopStatus = stopMap.get(quota.model);
    const autoStop =
      stopStatus === true
        ? "ON"
        : stopStatus === false
          ? "OFF"
          : stopStatus === "unsupported" || quota.quotaStatus === "UNKNOWN"
            ? zh
              ? "不支持"
              : "Unsupported"
            : "-";

    const row = [cell(quota.model), cell(typeMap.get(quota.model)), remaining, total, "", autoStop];
    if (options.showExpiry)
      row.push(quota.quotaValidityPeriod ? formatDate(quota.quotaValidityPeriod) : "-");
    return row;
  });

  const lines = renderBoxTable({
    headers,
    rows,
    align: [
      "left",
      "left",
      "right",
      "right",
      "left",
      "left",
      ...(options.showExpiry ? ["left" as const] : []),
    ],
    barColumns: [{ index: 4, percents, labels: barLabels }],
    cellColor: (_rowIndex, colIndex, value) => {
      if (colIndex !== autoStopCol) return undefined;
      if (value === "ON") return color.green(value);
      if (value === "OFF") return color.yellow(value);
      return undefined;
    },
  });

  if (options.showExpiry && displayWidth(stripVTControlCharacters(lines[0])) > width) {
    rows.forEach(([model, type, remaining, total, , state, expires], index) => {
      const percent = percents[index];
      const label = barLabels[index] ?? `${percent}%`;
      const gauge = renderGauge(
        percent ?? null,
        label,
        Math.max(1, Math.min(20, width - displayWidth(label) - 2)),
      );
      const stop = `${headers[5]}  ${state}`;
      const date = `${headers[6]}  ${expires}`;
      const status = state === "ON" ? color.green : state === "OFF" ? color.yellow : color.dim;
      if (index) textChunks.push("\n");
      textChunks.push(
        renderTableHeader(wrapLines(`${model} · ${type}`)) + "\n",
        wrapLines(`${headers[2]}  ${remaining} / ${total}`) + "\n",
        (displayWidth(gauge.plain) <= width ? gauge.colored : wrapLines(label)) + "\n",
        status(wrapLines(stop)) +
          (displayWidth(stop + "   " + date) <= width ? "   " : "\n") +
          wrapLines(date) +
          "\n",
      );
    });
  } else {
    for (const line of lines) textChunks.push(line + "\n");
  }

  if (options.moreHint) {
    textChunks.push(color.dim(wrapLines(options.moreHint)) + "\n");
  }

  return textChunks.join("").replace(/\n$/, "");
}

// ---------------------------------------------------------------------------
// Usage statistics (telemetry)
// ---------------------------------------------------------------------------

export const OVERVIEW_API = "zeldaEasy.bailian-telemetry.model.getModelUsageStatistic";
export const LIST_API = "zeldaEasy.bailian-telemetry.model.listModelUsageStatisticData";

export interface UsageItem {
  key: string;
  value: number;
  unit: string;
}

export interface OverviewStatistic {
  callCount: number;
  modelCount: number;
  callSuccessCount: number;
  usages: UsageItem[];
}

export interface ModelStatisticItem {
  model: string;
  callSuccessCount: number;
  usages?: UsageItem[];
  usage?: Record<string, number | undefined>;
}

export interface ListStatisticResponse {
  list: ModelStatisticItem[];
  totalCount: number;
  maxResults: number;
}

// Polling primitives live in the shared telemetry module; re-exported here so
// existing usage/* imports keep working.
export { pollConsoleUntilDone, pollTelemetryApi } from "../shared/telemetry.ts";

/** Free-tier batch activate/deactivate wrap the payload in `requestKey` and echo `taskId`. */
export async function pollFreeTierBatch(
  client: Client,
  api: string,
  requestKey: string,
  models: string[],
): Promise<unknown> {
  return pollConsoleUntilDone(
    client,
    api,
    (taskId) => ({ [requestKey]: taskId ? { taskId } : { models } }),
    20,
  );
}

export function extractOverviewData(result: unknown): OverviewStatistic | undefined {
  const resp = extractResponseData(result as Record<string, unknown>);
  if (resp.callSuccessCount !== undefined || resp.usages !== undefined) {
    return resp as unknown as OverviewStatistic;
  }
  return undefined;
}

export function extractListData(result: unknown): ListStatisticResponse {
  const resp = extractResponseData(result as Record<string, unknown>);
  const list = (resp.list as ModelStatisticItem[]) ?? [];
  const totalCount = (resp.totalCount as number) ?? 0;
  const maxResults = (resp.maxResults as number) ?? 0;
  return { list, totalCount, maxResults };
}

export function resolveUsageMap(item: ModelStatisticItem): Record<string, number> {
  const out: Record<string, number> = {};
  if (item.usages && Array.isArray(item.usages)) {
    for (const entry of item.usages) {
      if (entry.key && entry.value != null) out[entry.key] = entry.value;
    }
  }
  if (item.usage && typeof item.usage === "object") {
    for (const [key, val] of Object.entries(item.usage)) {
      if (val != null) out[key] = val;
    }
  }
  return out;
}

interface UsageLabel {
  en: string;
  unit?: string;
}

export const USAGE_KEY_LABELS: Record<string, UsageLabel> = {
  total_token: { en: "Total Tokens", unit: "tokens" },
  input_token: { en: "Input Tokens", unit: "tokens" },
  output_token: { en: "Output Tokens", unit: "tokens" },
  input_token_cache: { en: "Cached Tokens", unit: "tokens" },
  input_token_cache_read: { en: "Cache Read", unit: "tokens" },
  input_token_cache_creation: { en: "Cache Creation", unit: "tokens" },
  thinking_input_token: { en: "Thinking Input", unit: "tokens" },
  thinking_output_token: { en: "Thinking Output", unit: "tokens" },
  text_input_token: { en: "Text Input", unit: "tokens" },
  purein_text_output_token: { en: "Text Output", unit: "tokens" },
  embedding_token: { en: "Embedding", unit: "tokens" },
  image_number: { en: "Images", unit: "images" },
  video_duration: { en: "Video Duration", unit: "sec" },
  content_duration: { en: "Audio Duration", unit: "sec" },
  tts_text_number: { en: "TTS Chars", unit: "chars" },
  total_token_avg: { en: "Avg Tokens/Req" },
};

export function formatUsageLabel(key: string): string {
  const label = USAGE_KEY_LABELS[key];
  if (!label) return key;
  const unitSuffix = label.unit ? ` [${label.unit}]` : "";
  return `${label.en}${unitSuffix}`;
}

/** Render the account usage overview as an aligned key-value block. */
export function renderUsageOverview(
  stat: OverviewStatistic,
  startTime: number,
  endTime: number,
  days: number,
  title = "Usage Overview",
): string {
  const textChunks: string[] = [];

  const color = ansi(process.stdout);

  textChunks.push(
    `${color.purple(title)} ${color.dim("·")} ${formatDate(startTime)} ~ ${formatDate(endTime)} ${color.dim(`(${days} days)`)}\n`,
  );

  const rows: [string, string][] = [
    ["Models Called", formatNumber(stat.modelCount ?? 0)],
    ["Successful Calls", formatNumber(stat.callSuccessCount ?? 0)],
  ];

  for (const usage of stat.usages ?? []) {
    rows.push([formatUsageLabel(usage.key), formatNumber(usage.value)]);
  }

  const maxLabel = Math.max(...rows.map(([label]) => displayWidth(label)));
  for (const [label, value] of rows) {
    textChunks.push(`${color.bold(padEnd(label, maxLabel + 2))}${value}\n`);
  }

  return textChunks.join("").replace(/\n$/, "");
}
