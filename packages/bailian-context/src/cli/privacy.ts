import {
  records,
  scopesForReview,
  settings,
  readPolicy,
  pathScopes,
  scopeId,
  sources,
} from "../v3/source-policy.ts";
import type { Catalog } from "../v3/store.ts";
import type { PctxConfig } from "../shared/index.ts";
export function policyCommand(
  catalog: Catalog,
  cfg: PctxConfig,
  command: string,
  args: string[],
  flags: Record<string, unknown>,
) {
  const [target, selected] = args;
  if ("preview" in flags && flags.preview !== true)
    throw Error("Use --preview without a value / 预览参数不接受值");
  const flag = (key: string) => (typeof flags[key] === "string" ? flags[key] : undefined);
  const version = readPolicy(catalog).version;
  const expected = flag("version-id") === undefined ? version : Number(flag("version-id"));
  const toggle = (key: string) => {
    const value = flag(key);
    if (!(key in flags)) return undefined;
    if (value !== "on" && value !== "off") throw Error("Expected on/off / 请选择 on 或 off");
    return value === "on";
  };
  const source = sources.find((name) => name === (selected ?? flag("source")));
  let patch: unknown;
  const defined = (data: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
  if (target === "set" && command === "privacy") {
    patch = {
      privacy: defined({
        enabled: toggle("enabled"),
        logic: toggle("logic"),
        semantic: toggle("semantic"),
        syncPrivate: toggle("sync-private"),
      }),
    };
  } else if (target === "set" && command === "sources" && source) {
    patch = {
      source,
      options: defined({ collect: toggle("collect"), sync: toggle("sync"), dream: flag("dream") }),
    };
  } else if (command === "privacy" && target === "scopes") return scopesForReview(catalog, cfg);
  else if (command === "privacy" && target === "records") {
    if (!cfg.v3?.detail || cfg.v3.mode !== "shadow") throw Error("Access denied / 无明细权限");
    return records(catalog, cfg);
  } else if (command === "privacy" && target === "mark") {
    const record = flag("record");
    const selectedScope = flag("scope-id");
    if (selectedScope && !scopesForReview(catalog, cfg).some((row) => row.id === selectedScope))
      throw Error("Unknown scope / 未知范围");
    if (record && (!cfg.v3?.detail || !catalog.get("privacyRecord", record)))
      throw Error("Invalid record / 记录无效");
    const id =
      selectedScope ??
      record ??
      (source && flag("path")
        ? pathScopes(catalog, source, flag("path")!)[0]
        : source
          ? scopeId(catalog, source, flag("account") ?? "", flag("object") ?? "")
          : "");
    const scope = flag("scope");
    if (!id || (!record && scope === "ordinary")) throw Error("Invalid scope / 无效范围");
    patch = { rule: { id, scope } };
  } else if (target !== (command === "privacy" ? "show" : "list"))
    throw Error("Invalid policy command / 无效策略命令");
  return settings(catalog, cfg, patch, expected, flags.preview === true);
}
