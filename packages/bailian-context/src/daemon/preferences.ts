import { readFileSync, existsSync } from "node:fs";
import { createHmac, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { applySetupPatch, type SetupPatch } from "../adapters/bailian/cloud-init.ts";
import { ConfigSchema, ContextError, writeJsonAtomic, type PctxConfig } from "../shared/index.ts";
import type { StateStore } from "../store/state-store.ts";
import { automation, targetOf, resources } from "../v3/permissions.ts";

const options = z.strictObject({
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/u)
    .optional(),
  enabled: z.boolean().optional(),
  cloud: z.boolean().optional(),
  defaultTopK: z.number().int().min(1).max(50).optional(),
  t1MinScore: z.number().min(0).max(1000).optional(),
  t1ScoreGap: z.number().min(0).max(1000).optional(),
});
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
// Only overwrite changed schema fields. Preserve unrecognised keys from newer clients.
function merge(raw: unknown, before: unknown, after: unknown): unknown {
  if (isDeepStrictEqual(before, after)) return raw;
  if (!record(before) || !record(after) || !record(raw)) return after;
  const result = { ...raw };
  for (const key of Object.keys(before)) if (!Object.hasOwn(after, key)) delete result[key];
  for (const [key, value] of Object.entries(after)) {
    if (!isDeepStrictEqual(before[key], value)) result[key] = merge(raw[key], before[key], value);
  }
  return result;
}
export function preferences(state: StateStore, canBind: () => boolean) {
  const secret = randomBytes(32);
  const read = () => readFileSync(state.paths.config, "utf8");
  const version = (data: string) => createHmac("sha256", secret).update(data).digest("hex");
  const initial = existsSync(state.paths.config) ? version(read()) : "";
  function view() {
    const data = read();
    const cfg = ConfigSchema.parse(JSON.parse(data));
    const clock = /^(\d{1,2}) (\d{1,2}) \* \* \*$/u.exec(cfg.dream.cron);
    return {
      revision: version(data),
      pending: initial !== version(data),
      enabled: cfg.dream.enabled,
      cron: cfg.dream.cron,
      time: clock ? clock[2].padStart(2, "0") + ":" + clock[1].padStart(2, "0") : "",
      cloud:
        !!cfg.dream.autoKnowledge &&
        cfg.dream.autoKnowledge.target === targetOf(cfg) &&
        !!cfg.dream.synthesisEnabled,
      defaultTopK: cfg.retrieval.defaultTopK,
      t1MinScore: cfg.retrieval.t1MinScore,
      t1ScoreGap: cfg.retrieval.t1ScoreGap,
    };
  }
  function save(expected: unknown, patch: SetupPatch, extra: unknown) {
    const parsed = options.safeParse(extra ?? {});
    if (!parsed.success) throw new ContextError("INVALID_INPUT", "无效时间或检索参数", 400);
    const data = read();
    const conflict = () => new ContextError("INVALID_INPUT", "配置已变化，请重新载入后再保存", 409);
    if (version(data) !== expected) throw conflict();
    const raw: unknown = JSON.parse(data);
    const before = ConfigSchema.parse(raw);
    if (
      before.v3 &&
      (before.v3.mode !== "shadow" ||
        before.v3.tenant !== "local" ||
        before.v3.principal !== "local")
    )
      throw new ContextError("SCOPE_DENIED", "当前身份不可修改", 403);
    let draft = structuredClone(before);
    if (Object.keys(patch).length) {
      const staged = Object.create(state) as StateStore;
      staged.loadConfig = () => draft;
      staged.saveConfig = (value: PctxConfig) => {
        draft = ConfigSchema.parse(value);
      };
      applySetupPatch(staged, patch);
    }
    const { time, enabled, cloud, ...retrieval } = parsed.data;
    Object.assign(draft.retrieval, retrieval);
    if (time) {
      const [hour, minute] = time.split(":").map(Number);
      draft.dream.cron = minute + " " + hour + " * * *";
    }
    if (enabled !== undefined) draft.dream.enabled = enabled;
    if (cloud === undefined && !before.dream.autoKnowledge && draft.dream.autoKnowledge) {
      draft.dream.synthesisEnabled = before.dream.synthesisEnabled;
      delete draft.dream.autoKnowledge;
    }
    if (cloud === false) {
      draft.dream.synthesisEnabled = false;
      delete draft.dream.autoKnowledge;
    } else if (cloud === true) {
      if (
        !canBind() ||
        !draft.models ||
        !draft.dream.enabled ||
        !resources(draft).knowledge ||
        !["auto", "manual"].includes(automation(draft)) ||
        draft.scopes.default === "private" ||
        targetOf(draft) !== targetOf(before)
      )
        throw new ContextError("SCOPE_DENIED", "请检查模型、知识库、模式和默认范围", 403);
      draft.dream.synthesisEnabled = true;
      if (!before.dream.synthesisEnabled || before.dream.autoKnowledge?.target !== targetOf(draft))
        draft.dream.autoKnowledge = { target: targetOf(draft), since: Date.now() };
      else draft.dream.autoKnowledge = before.dream.autoKnowledge;
    }
    const valid = ConfigSchema.parse(draft);
    const result = merge(raw, before, valid);
    if (!isDeepStrictEqual(ConfigSchema.parse(result), valid) || read() !== data) throw conflict();
    writeJsonAtomic(state.paths.config, result, { mode: 0o600 });
    return view();
  }
  return { view, save };
}
