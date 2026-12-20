import type { BailianHttpRequest, BailianTransport } from "../adapters/bailian/client.ts";
import { ContextError, type PctxConfig } from "../shared/index.ts";
import type { Catalog } from "./store.ts";

type Totals = { reservedMilli: number; requests: number; blocked: number };
const empty = (): Totals => ({ reservedMilli: 0, requests: 0, blocked: 0 });
const monthKey = (store: Catalog) => new Date(store.now()).toISOString().slice(0, 7);
export function budgetStatus(store: Catalog, cfg: PctxConfig) {
  const month = monthKey(store),
    limit = cfg.controls?.cloudLimitFen ?? null;
  const row = store.get<Totals>("cloudBudget", month) ?? empty();
  return {
    month,
    timezone: "UTC",
    basis: "reservation_only",
    limitFen: limit,
    reserveFen: cfg.controls?.reserveFen ?? 1,
    reservedFen: row.reservedMilli / 10,
    remainingFen: limit === null ? null : Math.max(0, limit * 10 - row.reservedMilli) / 10,
    requests: row.requests,
    blocked: row.blocked,
  };
}
// Local planning weights in milli-yuan. A reservation is not a provider charge.
// Keep a non-zero floor for lookups, retransmissions, uploads and unknown operations.
function weight(req: BailianHttpRequest | undefined, cfg: PctxConfig) {
  if (!req) return 0;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const path = new URL(req.url).pathname;
  if (path.endsWith("/memory/add-async")) {
    const projects = Array.isArray(body.project_ids) ? body.project_ids : [body.project_id];
    const profile = body.profile_schema ? 25 : 0;
    if (body.extract_mode === "profile_only") return profile;
    return (
      profile +
      projects.reduce<number>(
        (n, id) => n + (id && id === cfg.bailian.memory.skillProjectId ? 300 : 18),
        0,
      )
    );
  }
  if (path.endsWith("/systemone") || path.endsWith("/chat/completions")) {
    const bytes = Buffer.byteLength(JSON.stringify(body));
    return Math.ceil(
      path.endsWith("/systemone")
        ? bytes * 0.0003
        : bytes * 0.0008 + Number(body.max_tokens ?? 512) * 0.002,
    );
  }
  return 0;
}
export class BudgetDenied extends ContextError {
  constructor() {
    super("SCOPE_DENIED", "云端预留额度不足或预算不可用，请检查 pctx budget", 403);
  }
}
// Install once, under logical operation metering and above the real transport.
export function budgetTransport(
  raw: BailianTransport,
  config: () => PctxConfig,
  catalog: () => Catalog | undefined,
): BailianTransport {
  function reserve(req?: BailianHttpRequest) {
    const cfg = config();
    const limit = cfg.controls?.cloudLimitFen;
    if (limit == null) return;
    const store = catalog();
    if (!store || !cfg.v3 || cfg.v3.mode !== "shadow") throw new BudgetDenied();
    const cost = Math.max((cfg.controls?.reserveFen ?? 1) * 10, weight(req, cfg));
    if (!Number.isSafeInteger(cost) || cost <= 0) throw new BudgetDenied();
    const allowed = store.atomic(() => {
      const month = monthKey(store);
      const row = store.get<Totals>("cloudBudget", month) ?? empty();
      const ok = row.reservedMilli + cost <= limit * 10;
      if (ok) {
        row.requests++;
        row.reservedMilli += cost;
      } else row.blocked++;
      store.put("cloudBudget", month, row);
      return ok;
    });
    if (!allowed) throw new BudgetDenied();
  }
  return {
    async requestJson<T>(req: BailianHttpRequest) {
      reserve(req);
      return raw.requestJson<T>(req);
    },
    async putRaw(url, data, headers) {
      reserve();
      return raw.putRaw(url, data, headers);
    },
  };
}
