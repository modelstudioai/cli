import { stripVTControlCharacters } from "node:util";
import {
  fetchModelListAll,
  BailianError,
  ExitCode,
  unwrapConsoleResponse,
  type Client,
} from "bailian-cli-core";

import {
  renderTableHeader,
  renderGauge,
  ansi,
  renderBoxTable,
  displayWidth,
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

export const FREE_TIER_QUOTA_V2_API =
  "zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuotaAsynV2";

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
  quotaValidityPeriod?: number;
  modelTypes?: string[];
  quotaStatus: string;
  /** An absent switch must never be interpreted as disabled. */
  freeTierOnly?: boolean;
}

export function quotaRequest(models?: string[], taskId?: string, needOverviewInfo = false) {
  return {
    queryFreeTierQuotaRequestV2: {
      ...(taskId ? { taskId } : models ? { models } : {}),
      needOverviewInfo,
      needFreeTierOnlyStatus: true,
      returnUnissuedModels: false,
    },
  };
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
    (quota.quotaValidityPeriod == null || Number.isFinite(quota.quotaValidityPeriod)) &&
    (quota.modelTypes === undefined ||
      (Array.isArray(quota.modelTypes) &&
        quota.modelTypes.every((type) => typeof type === "string"))) &&
    (quota.quotaTotalPercentage == null || Number.isFinite(quota.quotaTotalPercentage)) &&
    (quota.freeTierOnly === undefined || typeof quota.freeTierOnly === "boolean")
  );
}

interface QuotaResponse {
  taskId?: unknown;
  freeTierQuotas?: unknown;
  freeTierQuotaOverview?: {
    availableQuotaModelCount?: unknown;
    exhaustedOrExpiredModelCount?: unknown;
  };
}

// Unlike switch writes, V2 can echo taskId alongside a completed list. Check
// every protocol layer before trusting even a well-formed list or task ID.
async function readQuotaRows(
  client: Client,
  models: string[] | undefined,
  needOverviewInfo: boolean,
  signal?: AbortSignal,
) {
  let taskId: string | undefined;
  for (let attempt = 0; attempt < FREE_TIER_ASYN_MAX_POLLS; attempt++) {
    signal?.throwIfAborted();
    const raw = await client.console(
      FREE_TIER_QUOTA_V2_API,
      quotaRequest(models, taskId, needOverviewInfo),
      {
        readOnly: true,
      },
    );
    const result = unwrapConsoleResponse(raw) as QuotaResponse | null;
    const rows = result?.freeTierQuotas;
    if (Array.isArray(rows))
      return { rows: rows as unknown[], overview: result?.freeTierQuotaOverview };
    if (rows !== undefined || typeof result?.taskId !== "string" || !result.taskId.trim()) {
      throw new BailianError(
        "Missing or invalid free quota list. / 免费额度列表缺失或格式异常。",
        ExitCode.GENERAL,
      );
    }
    taskId = result.taskId;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new BailianError(
    "Timed out waiting for free-tier quota query. / 查询免费额度超时。",
    ExitCode.TIMEOUT,
  );
}

// The catalog includes models without a grant. V2 can omit those even with
// returnUnissuedModels enabled. Reconcile the account before intersecting it
// with the catalog so a truncated response cannot authorize a partial disable.
function verifyQuotaCoverage(
  catalog: ModelInfo[],
  byModel: Map<string, FreeTierQuota>,
  overview: QuotaResponse["freeTierQuotaOverview"],
) {
  const missing = catalog.filter(({ name }) => !byModel.has(name));
  if (!missing.length && overview === undefined) return;
  let available = 0;
  let exhaustedOrExpired = 0;
  let unissued = 0;
  for (const quota of byModel.values()) {
    if (quota.quotaStatus === "VALID" && quota.quotaTotal > 0) available++;
    else if (
      quota.quotaStatus === "EXHAUST" ||
      quota.quotaStatus === "EXPIRED" ||
      (quota.quotaStatus === "VALID" && quota.quotaTotal === 0)
    ) {
      exhaustedOrExpired++;
    } else if (
      quota.quotaStatus === "UNKNOWN" &&
      quota.quotaInitTotal === 0 &&
      quota.quotaTotal === 0 &&
      !quota.freeTierOnly
    ) {
      unissued++;
    }
  }
  if (
    available + exhaustedOrExpired + unissued === byModel.size &&
    overview?.availableQuotaModelCount === available &&
    overview.exhaustedOrExpiredModelCount === exhaustedOrExpired
  )
    return;
  const examples = missing
    .slice(0, 5)
    .map(({ name }) => name)
    .join(", ");
  throw new BailianError(
    "Cannot verify the complete free quota list. No changes were made. / 无法核实免费额度列表是否完整，未执行任何修改。" +
      (examples ? ` Missing models / 未返回模型（示例）: ${examples}` : ""),
    ExitCode.GENERAL,
  );
}

/** V2 may return the entire account even when given a list of model names.
 * Apply the requested scope locally before any consumer can select write targets.
 */
export async function queryFreeTierQuotaAsynV2(
  client: Client,
  options: {
    models?: string[];
    /** Restrict a full account response locally without sending names to V2. */
    filterModels?: string[];
    /** Legacy disable-all needs the complete account set before catalog selection. */
    verifyCatalog?: ModelInfo[];
    signal?: AbortSignal;
  } = {},
): Promise<FreeTierQuota[]> {
  const { rows, overview } = await readQuotaRows(
    client,
    options.models,
    !!options.verifyCatalog,
    options.signal,
  );
  const scope = options.models ?? options.filterModels;
  const requested = scope && new Set(scope);
  const byModel = new Map<string, FreeTierQuota>();
  for (const row of rows) {
    const name = (row as { model?: unknown } | null)?.model;
    if (requested && typeof name === "string" && name.trim() && !requested.has(name)) continue;
    if (!isFreeTierQuota(row)) {
      throw new BailianError(
        "Missing or invalid free quota list. / 免费额度列表缺失或格式异常。",
        ExitCode.GENERAL,
      );
    }
    const previous = byModel.get(row.model);
    if (previous) {
      if (
        (previous.freeTierOnly !== undefined &&
          row.freeTierOnly !== undefined &&
          previous.freeTierOnly !== row.freeTierOnly) ||
        previous.quotaStatus !== row.quotaStatus ||
        previous.quotaTotal !== row.quotaTotal ||
        previous.quotaInitTotal !== row.quotaInitTotal ||
        previous.quotaValidityPeriod !== row.quotaValidityPeriod
      ) {
        throw new BailianError(
          `Conflicting free quota records for ${row.model}. / 模型 ${row.model} 的免费额度记录不一致。`,
          ExitCode.GENERAL,
        );
      }
      previous.freeTierOnly ??= row.freeTierOnly;
      previous.modelTypes = [
        ...new Set([...(previous.modelTypes ?? []), ...(row.modelTypes ?? [])]),
      ];
    } else byModel.set(row.model, { ...row });
  }
  if (options.verifyCatalog) verifyQuotaCoverage(options.verifyCatalog, byModel, overview);
  if (!requested) return [...byModel.values()];
  return [...requested].flatMap((model) => byModel.get(model) ?? []);
}

/** Keep the established CLI categories while V2 uses the model center taxonomy. */
export function quotaModelTypes(quota: FreeTierQuota): string[] {
  return (quota.modelTypes ?? []).map((type) => {
    if (type === "Voice") return "Audio";
    if (type === "Vector") return "Embedding";
    if (type === "Realtime")
      return /(?:^|-)omni(?:-|$)/i.test(quota.model) ? "Multimodal" : "Audio";
    return type;
  });
}

/** Remaining percentage for a quota row, or null when it is unavailable/expired. */
export function quotaRemainingPercent(quota: FreeTierQuota): number | null {
  if (isExpired(quota)) return null;
  if (quota.quotaInitTotal == null || quota.quotaInitTotal <= 0) return null;
  return Math.round((quota.quotaTotal / quota.quotaInitTotal) * 1000) / 10;
}

function isExpired(quota: FreeTierQuota): boolean {
  return (
    quota.quotaStatus === "EXPIRED" ||
    (quota.quotaValidityPeriod != null &&
      quota.quotaValidityPeriod > 0 &&
      quota.quotaValidityPeriod < Date.now())
  );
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
