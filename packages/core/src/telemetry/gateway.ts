import { AsyncLocalStorage } from "node:async_hooks";
import { ONLINE_BATCH_DASHSCOPE_HOST, PRE_BATCH_DASHSCOPE_HOST } from "../config/control-plane.ts";
import { modelGateway, type ModelGateway } from "../config/model-endpoints.ts";

export interface GatewayUsage {
  gatewayKind?: ModelGateway["kind"] | "mixed";
}

// A command can use several Clients and SDK transports. Keep only the verdict,
// scoped to the invocation, independent of site routing and URL previews.
export const commandGateways = new AsyncLocalStorage<GatewayUsage>();

export function recordModelGateway(url: string, source: "model" | "sdk" = "model"): void {
  const usage = commandGateways.getStore();
  if (!usage || usage.gatewayKind === "mixed") return;
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) return;
  const target = new URL(url);
  const host = target.hostname;
  if (host === ONLINE_BATCH_DASHSCOPE_HOST || host === PRE_BATCH_DASHSCOPE_HOST) return;
  const { kind } = modelGateway(host);
  // SDKs can also call third-party providers and unrelated control planes.
  if (source === "sdk" && kind === "custom") return;
  usage.gatewayKind = usage.gatewayKind && usage.gatewayKind !== kind ? "mixed" : kind;
}
