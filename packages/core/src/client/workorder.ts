import type { Settings } from "../config/schema.ts";
import { buildAcsCanonicalQuery, type AcsQueryParams } from "./acs.ts";
import type { Client, OpenApiResponse } from "./client.ts";

export const WORKORDER_API_VERSION = "2021-06-10";

// The Workorder product is site-split: the China site and the international
// site are separate endpoints and each rejects requests meant for the other.
const WORKORDER_HOSTS: Record<NonNullable<Settings["consoleSite"]>, string> = {
  domestic: "workorder.aliyuncs.com",
  international: "workorder.ap-southeast-1.aliyuncs.com",
};

export function workorderHost(settings: Pick<Settings, "consoleSite">): string {
  return WORKORDER_HOSTS[settings.consoleSite ?? "domestic"];
}

export interface WorkorderEnumValue {
  Label?: string;
  Value?: string;
}

export type WorkorderResponse = OpenApiResponse;

export interface WorkorderTicketSummary {
  TicketId?: string;
  Title?: string;
  Status?: WorkorderEnumValue;
  Severity?: WorkorderEnumValue;
  CreateTime?: number;
  CategoryId?: string;
}

export interface WorkorderTicket extends WorkorderTicketSummary {
  Description?: string;
  CreatorId?: string;
  CreatorName?: string;
}

export interface WorkorderTicketListResponse extends WorkorderResponse {
  PageNumber?: number;
  PageSize?: number;
  TotalCount?: number;
  Data?: WorkorderTicketSummary[];
}

export interface WorkorderTicketResponse extends WorkorderResponse {
  Data?: WorkorderTicket;
}

export interface WorkorderProduct {
  ProductId?: number;
  ProductName?: string;
}

export interface WorkorderProductDirectory {
  DirectoryId?: number;
  DirectoryName?: string;
  ProductList?: WorkorderProduct[];
}

export interface WorkorderListResponse<T> extends WorkorderResponse {
  Data?: T[];
}

export interface WorkorderCategory {
  CategoryId?: number;
  CategoryName?: string;
}

export interface WorkorderNote {
  Type?: number;
  Status?: number;
  Tip?: string;
  DialogId?: number;
  CreateTime?: number;
  Dialog?: { Schema?: string; Content?: string };
  User?: { Role?: number; Name?: string };
  Attachments?: Array<{ Name?: string; Url?: string }>;
}

export interface WorkorderActionResponse extends WorkorderResponse {
  Data?: string;
}

export interface WorkorderCall {
  action: string;
  method?: "GET" | "POST";
  queryParams?: AcsQueryParams;
  /** `formData` parameters; sent as a form body because the gateway ignores JSON bodies. */
  body?: AcsQueryParams;
}

export type WorkorderRequestPlan = Omit<WorkorderCall, "method" | "queryParams"> & {
  method: "GET" | "POST";
  queryParams: AcsQueryParams;
  host: string;
  endpoint: string;
  version: string;
};

export function planWorkorderRequest(
  client: Client,
  settings: Pick<Settings, "consoleSite">,
  call: WorkorderCall,
): WorkorderRequestPlan {
  const queryParams = call.queryParams ?? {};
  const host = client.resolveOpenApiHost(workorderHost(settings));
  const queryString = buildAcsCanonicalQuery(queryParams);
  const method = call.method ?? "POST";
  return {
    ...call,
    method,
    queryParams,
    host,
    version: WORKORDER_API_VERSION,
    endpoint: `https://${host}/${queryString ? `?${queryString}` : ""}`,
  };
}

export async function callWorkorderApi<T extends OpenApiResponse>(
  client: Client,
  settings: Pick<Settings, "consoleSite">,
  call: WorkorderCall,
): Promise<T> {
  const plan = planWorkorderRequest(client, settings, call);
  return client.openApiJson<T>({
    host: plan.host,
    path: "/",
    action: plan.action,
    version: plan.version,
    method: plan.method,
    queryParams: plan.queryParams,
    formBody: plan.body,
  });
}
