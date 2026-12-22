import { z } from "zod";
import type { ContextEngine } from "../engine/context-engine.ts";
import type { Archive } from "./runtime.ts";
import { ContextError } from "../shared/index.ts";

const request = z.union([
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({
    action: z.literal("configure"),
    kind: z.enum(["interest", "focus"]),
    enabled: z.boolean(),
  }),
  z.strictObject({
    action: z.enum(["approve", "reject", "renew"]),
    id: z.string().regex(/^[a-f0-9]{64}$/u),
    expires: z.number().int().positive(),
  }),
]);
export async function reviewAction(
  engine: ContextEngine,
  archive: Archive | undefined,
  input: unknown,
) {
  const local = engine.localContext;
  if (!local || !archive?.registry.scopeValid() || !archive.options.access?.().detail)
    throw new ContextError("SCOPE_DENIED", "Access denied / 无审核权限", 403);
  const parsed = request.safeParse(input);
  if (!parsed.success)
    throw new ContextError("INVALID_INPUT", "Invalid review / 审核参数无效", 400);
  const body = parsed.data;
  const cloud = archive.cloudDream;
  if (body.action === "configure") return local.configure(body.kind, body.enabled);
  if (body.action === "list")
    return { settings: local.preferences(), items: [...(cloud?.reviews() ?? []), ...local.list()] };
  const { id, action, expires } = body;
  const state =
    cloud && archive.store.get("dreamReview", id)
      ? await cloud.decide(id, action, expires)
      : local.decide(id, action, expires);
  return { state };
}
