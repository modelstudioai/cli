/**
 * Training-unit (MTU) HTTP API wrappers.
 *
 * Thin functions over `requestJson` for DashScope `/api/v1/fine-tunes/mtu`.
 * They return the parsed body verbatim (snake_case) so callers decide how to
 * surface fields. API contract: docs/research/mtu-cli-landing.md.
 *
 * Note — these training-plane APIs are distinct from the billing-plane MTU
 * quote APIs in `price.ts` (`LIST_TRAIN_UNIT_SPECS_API` et al.), which go
 * through the console gateway with camelCase fields.
 */
import {
  finetuneMtuSpecsPath,
  finetuneMtuInstancesPath,
  finetuneMtuInstancePath,
  finetuneMtuInstanceActionPath,
  finetuneMtuUsageQueryPath,
} from "../client/endpoints.ts";
import type { Client } from "../client/client.ts";

/** Append defined, non-empty params as a query string. */
function withQuery(base: string, params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") qs.set(key, String(value));
  }
  return qs.toString() ? `${base}?${qs.toString()}` : base;
}

// ---------------------------------------------------------------------------
// Types — request params snake_case (verified live); response envelope
// (request_id / total / page_no / page_size) snake_case, business fields
// camelCase (verified 2026-12, differs from the interface doc).
// ---------------------------------------------------------------------------

/**
 * One training-unit spec (GET /mtu/specs entry); only enabled specs are
 * returned. Live responses use camelCase business fields (verified 2026-12).
 */
export interface MtuSpec {
  /** Spec code, e.g. MTU4. */
  specCode?: string;
  displayName?: string;
  description?: string;
  capacityStep?: number;
  /** Models the spec supports, derived server-side from training templates. */
  supportedModels?: string[];
  /** Available stock = min(quota, resource pool); null means unlimited. */
  stock?: number | null;
  /** Whether the caller owns an active prepaid instance of this spec. */
  purchased?: boolean;
  adapted?: boolean;
  [key: string]: unknown;
}

/**
 * One MTU prepaid instance. Live responses carry camelCase fields with a
 * single `instanceId` (always present, the id every action takes); the
 * interface doc's `mtu_instance_id` / `order_id` / `instance_id` spelling
 * does not appear (kept as optional legacy fallbacks). `status` is
 * server-owned and may carry values outside the documented enum (e.g. renew
 * responses may be overwritten to `pending_payment`), so callers must surface
 * unknown values verbatim. Purchases settle to `active` immediately when
 * account balance covers the order — `wait_to_pay` is not guaranteed.
 */
export interface MtuInstance {
  /** Instance id — always present; the id every action takes. */
  instanceId?: string;
  /** Legacy doc spellings; live field is `instanceId`. */
  mtuInstanceId?: string;
  mtu_instance_id?: string;
  orderId?: string;
  workspaceId?: string;
  specCode?: string;
  displayName?: string;
  description?: string;
  capacityStep?: number;
  capacity?: number;
  /** Capacity currently occupied by running training jobs. */
  usedCapacity?: number;
  availableCapacity?: number;
  duration?: number;
  /** Server-side default is month, not the documented week. */
  billingCycle?: string;
  /** Observed value: PRE_PAY. */
  chargeType?: string;
  autoRenewal?: boolean;
  startTime?: string | null;
  expireTime?: string | null;
  poolCode?: string;
  status?: string;
  stock?: number | null;
  adapted?: boolean;
  gmtCreate?: string;
  gmtModified?: string;
  [key: string]: unknown;
}

export interface ListMtuSpecsResponse {
  request_id?: string;
  output?: MtuSpec[];
  data?: MtuSpec[];
}

export interface ListMtuInstancesResponse {
  request_id?: string;
  output?: MtuInstance[];
  data?: MtuInstance[];
}

export interface GetMtuInstanceResponse {
  request_id?: string;
  /** Null when the instance does not exist. */
  output?: MtuInstance | null;
  data?: MtuInstance | null;
}

export interface PurchaseMtuInstanceResponse {
  request_id?: string;
  output?: MtuInstance;
  data?: MtuInstance;
}

export interface MtuInstanceActionResponse {
  request_id?: string;
  /** scale / renew return the updated instance; unsubscribe returns null. */
  output?: MtuInstance | null;
  data?: MtuInstance | null;
}

/**
 * One usage record (query_type=records entry); business fields are camelCase
 * (verified 2026-12). Timestamps are millisecond epochs.
 */
export interface MtuUsageRecord {
  recordId?: string;
  workspaceId?: string;
  jobId?: string;
  /** Observed values: token / mtu_prepaid / mtu_postpaid. */
  chargeType?: string;
  instanceId?: string;
  specCode?: string;
  capacity?: number;
  startTimeMs?: number;
  endTimeMs?: number;
  durationSeconds?: number;
  status?: string;
  baseModel?: string;
  trainingType?: string;
  tokensConsumed?: number;
  amount?: number;
  amountType?: string;
  billingInstanceId?: string;
  gmtCreateMs?: number;
  gmtModifiedMs?: number;
  [key: string]: unknown;
}

export interface QueryMtuUsageRecordsResponse {
  request_id?: string;
  /** Pagination envelope keys are snake_case (verified live). */
  output?: {
    total?: number;
    page_no?: number;
    page_size?: number;
    records?: MtuUsageRecord[];
    [key: string]: unknown;
  };
  data?: {
    total?: number;
    page_no?: number;
    page_size?: number;
    records?: MtuUsageRecord[];
    [key: string]: unknown;
  };
}

export interface QueryMtuUsageTotalResponse {
  request_id?: string;
  /** Live field is camelCase; the snake_case spelling is kept as a fallback. */
  output?: {
    totalDurationSeconds?: number;
    total_duration_seconds?: number;
    [key: string]: unknown;
  };
  data?: {
    totalDurationSeconds?: number;
    total_duration_seconds?: number;
    [key: string]: unknown;
  };
}

export interface QueryMtuUsageSummaryResponse {
  request_id?: string;
  /** Live field is camelCase; the snake_case spelling is kept as a fallback. */
  output?: {
    totalDurationSeconds?: number;
    total_duration_seconds?: number;
    totalJobCount?: number;
    total_job_count?: number;
    completedJobCount?: number;
    completed_job_count?: number;
    failedJobCount?: number;
    failed_job_count?: number;
    [key: string]: unknown;
  };
  data?: {
    totalDurationSeconds?: number;
    total_duration_seconds?: number;
    totalJobCount?: number;
    total_job_count?: number;
    completedJobCount?: number;
    completed_job_count?: number;
    failedJobCount?: number;
    failed_job_count?: number;
    [key: string]: unknown;
  };
}

// ---------------------------------------------------------------------------
// Wrappers
// ---------------------------------------------------------------------------

export interface ListMtuInstancesParams {
  /** wait_to_pay | active | suspended | expired | unsubscribed. */
  status?: string;
  specCode?: string;
  /** all (default) | current | history. */
  scope?: string;
  signal?: AbortSignal;
}

/** GET /api/v1/fine-tunes/mtu/specs */
export async function listMtuSpecs(
  client: Client,
  signal?: AbortSignal,
): Promise<ListMtuSpecsResponse> {
  return client.requestJson<ListMtuSpecsResponse>({
    path: finetuneMtuSpecsPath(),
    method: "GET",
    signal,
  });
}

/** GET /api/v1/fine-tunes/mtu/instances */
export async function listMtuInstances(
  client: Client,
  params: ListMtuInstancesParams = {},
): Promise<ListMtuInstancesResponse> {
  return client.requestJson<ListMtuInstancesResponse>({
    path: withQuery(finetuneMtuInstancesPath(), {
      status: params.status,
      spec_code: params.specCode,
      instance_scope: params.scope,
    }),
    method: "GET",
    signal: params.signal,
  });
}

/** GET /api/v1/fine-tunes/mtu/instances/{instance_id} */
export async function getMtuInstance(
  client: Client,
  instanceId: string,
  signal?: AbortSignal,
): Promise<GetMtuInstanceResponse> {
  return client.requestJson<GetMtuInstanceResponse>({
    path: finetuneMtuInstancePath(instanceId),
    method: "GET",
    signal,
  });
}

export interface PurchaseMtuInstanceParams {
  specCode: string;
  capacity: number;
  duration: number;
  /** week (default) | month. */
  billingCycle?: "week" | "month";
  autoRenewal?: boolean;
  signal?: AbortSignal;
}

/**
 * POST /api/v1/fine-tunes/mtu/instances — async order placement. The request
 * body is snake_case (verified live). The response instance settles to
 * `active` immediately when account balance covers the order; only otherwise
 * does it carry `wait_to_pay` — poll the instance until `active` / `cancelled`
 * for the final state.
 */
export async function purchaseMtuInstance(
  client: Client,
  params: PurchaseMtuInstanceParams,
): Promise<PurchaseMtuInstanceResponse> {
  return client.requestJson<PurchaseMtuInstanceResponse>({
    path: finetuneMtuInstancesPath(),
    method: "POST",
    body: {
      spec_code: params.specCode,
      capacity: params.capacity,
      duration: params.duration,
      ...(params.billingCycle !== undefined ? { billing_cycle: params.billingCycle } : {}),
      ...(params.autoRenewal !== undefined ? { auto_renewal: params.autoRenewal } : {}),
    },
    signal: params.signal,
  });
}

export interface ScaleMtuInstanceParams {
  targetCapacity: number;
  signal?: AbortSignal;
}

/** POST /api/v1/fine-tunes/mtu/instances/{instance_id}/scale */
export async function scaleMtuInstance(
  client: Client,
  instanceId: string,
  params: ScaleMtuInstanceParams,
): Promise<MtuInstanceActionResponse> {
  return client.requestJson<MtuInstanceActionResponse>({
    path: finetuneMtuInstanceActionPath(instanceId, "scale"),
    method: "POST",
    body: { target_capacity: params.targetCapacity },
    signal: params.signal,
  });
}

export interface RenewMtuInstanceParams {
  duration: number;
  /** week (default) | month. */
  billingCycle?: "week" | "month";
  signal?: AbortSignal;
}

/** POST /api/v1/fine-tunes/mtu/instances/{instance_id}/renew */
export async function renewMtuInstance(
  client: Client,
  instanceId: string,
  params: RenewMtuInstanceParams,
): Promise<MtuInstanceActionResponse> {
  return client.requestJson<MtuInstanceActionResponse>({
    path: finetuneMtuInstanceActionPath(instanceId, "renew"),
    method: "POST",
    body: {
      duration: params.duration,
      ...(params.billingCycle !== undefined ? { billing_cycle: params.billingCycle } : {}),
    },
    signal: params.signal,
  });
}

/**
 * POST /api/v1/fine-tunes/mtu/instances/{instance_id}/unsubscribe — output is
 * null on success; the server rejects instances with running training jobs.
 */
export async function unsubscribeMtuInstance(
  client: Client,
  instanceId: string,
  signal?: AbortSignal,
): Promise<MtuInstanceActionResponse> {
  return client.requestJson<MtuInstanceActionResponse>({
    path: finetuneMtuInstanceActionPath(instanceId, "unsubscribe"),
    method: "POST",
    signal,
  });
}

/** Filter set shared by all three usage-query types. */
export interface MtuUsageFilterParams {
  jobId?: string;
  instanceId?: string;
  specCode?: string;
  /** mtu_prepaid | mtu_postpaid. */
  chargeType?: string;
  /** ISO 8601; filters the record start time. */
  startTime?: string;
  endTime?: string;
  signal?: AbortSignal;
}

export interface QueryMtuUsageRecordsParams extends MtuUsageFilterParams {
  /** running | completed (records only). */
  status?: string;
  pageNo?: number;
  pageSize?: number;
}

export interface QueryMtuUsageTotalParams extends MtuUsageFilterParams {
  /** Required by the server for query_type=total. */
  specCode: string;
}

function buildMtuUsageFilterBody(params: MtuUsageFilterParams): Record<string, unknown> {
  return {
    ...(params.jobId !== undefined ? { job_id: params.jobId } : {}),
    ...(params.instanceId !== undefined ? { instance_id: params.instanceId } : {}),
    ...(params.specCode !== undefined ? { spec_code: params.specCode } : {}),
    ...(params.chargeType !== undefined ? { charge_type: params.chargeType } : {}),
    ...(params.startTime !== undefined ? { start_time: params.startTime } : {}),
    ...(params.endTime !== undefined ? { end_time: params.endTime } : {}),
  };
}

/** POST /api/v1/fine-tunes/mtu/usage-query (query_type=records) — paginated usage records. */
export async function queryMtuUsageRecords(
  client: Client,
  params: QueryMtuUsageRecordsParams = {},
): Promise<QueryMtuUsageRecordsResponse> {
  return client.requestJson<QueryMtuUsageRecordsResponse>({
    path: finetuneMtuUsageQueryPath(),
    method: "POST",
    body: {
      query_type: "records",
      ...buildMtuUsageFilterBody(params),
      ...(params.status !== undefined ? { status: params.status } : {}),
      ...(params.pageNo !== undefined ? { page_no: params.pageNo } : {}),
      ...(params.pageSize !== undefined ? { page_size: params.pageSize } : {}),
    },
    signal: params.signal,
  });
}

/** POST /api/v1/fine-tunes/mtu/usage-query (query_type=total) — cumulative usage duration. */
export async function queryMtuUsageTotal(
  client: Client,
  params: QueryMtuUsageTotalParams,
): Promise<QueryMtuUsageTotalResponse> {
  return client.requestJson<QueryMtuUsageTotalResponse>({
    path: finetuneMtuUsageQueryPath(),
    method: "POST",
    body: { query_type: "total", ...buildMtuUsageFilterBody(params) },
    signal: params.signal,
  });
}

/** POST /api/v1/fine-tunes/mtu/usage-query (query_type=summary) — GPU duration summary. */
export async function queryMtuUsageSummary(
  client: Client,
  params: MtuUsageFilterParams = {},
): Promise<QueryMtuUsageSummaryResponse> {
  return client.requestJson<QueryMtuUsageSummaryResponse>({
    path: finetuneMtuUsageQueryPath(),
    method: "POST",
    body: { query_type: "summary", ...buildMtuUsageFilterBody(params) },
    signal: params.signal,
  });
}
