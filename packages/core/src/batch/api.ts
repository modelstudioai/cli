import type { Client } from "../client/client.ts";
import {
  batchesPath,
  batchPath,
  batchCancelPath,
  batchFileContentPath,
  batchChatBaseUrl,
  chatPath,
} from "../client/endpoints.ts";
import { isNonBeijingDashScopeEndpoint } from "../config/model-endpoints.ts";
import type { BatchCreateParams, BatchJob, BatchList } from "./types.ts";

export function createBatch(
  client: Client,
  body: BatchCreateParams,
  signal?: AbortSignal,
): Promise<BatchJob> {
  return client.requestJson({ path: batchesPath(), method: "POST", body, signal });
}
export function getBatch(client: Client, batchId: string, signal?: AbortSignal): Promise<BatchJob> {
  return client.requestJson({ path: batchPath(batchId), signal });
}
export function cancelBatch(
  client: Client,
  batchId: string,
  signal?: AbortSignal,
): Promise<BatchJob> {
  return client.requestJson({ path: batchCancelPath(batchId), method: "POST", signal });
}
export interface BatchListParams {
  limit?: number;
  after?: string;
  ds_name?: string;
  input_file_ids?: string[];
  status?: string[];
  create_after?: string;
  create_before?: string;
}
export function listBatches(
  client: Client,
  params: BatchListParams = {},
  signal?: AbortSignal,
): Promise<BatchList> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== undefined) query.set(key, Array.isArray(value) ? value.join(",") : String(value));
  return client.requestJson({
    path: batchesPath() + (query.size ? `?${query.toString()}` : ""),
    signal,
  });
}
export function getBatchFileContent(
  client: Client,
  fileId: string,
  signal?: AbortSignal,
): Promise<Response> {
  return client.request({ path: batchFileContentPath(fileId), signal });
}
// Batch has a separate domestic host. Never move a foreign or plan key to it.
export function resolveBatchChatEndpoint(client: Client): string {
  if (
    client.usesTokenPlanConnection() ||
    isNonBeijingDashScopeEndpoint(client.baseUrl) ||
    /^pre-dashscope-(?:intl|us)\.aliyuncs\.com$/.test(new URL(client.baseUrl).hostname)
  )
    return client.url(chatPath());
  return client.url(chatPath(), batchChatBaseUrl, "mode");
}
