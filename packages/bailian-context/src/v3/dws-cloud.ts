import { AsyncLocalStorage } from "node:async_hooks";
import type { PctxConfig } from "../shared/index.ts";
import type { Archive } from "./runtime.ts";
import type { Evidence, Source } from "./registry.ts";
import { keyOf } from "./store.ts";
import { dwsAuto } from "./permissions.ts";

export type GroupReference = {
  chatKind?: "group" | "private";
  conversationId: string;
  messageId: string;
  time: string;
};
export interface DwsInput {
  reply?: string;
  message?: string;
  sourceName?: import("./source-policy.ts").SourceName;
  parents?: string[];
  kind: "message" | "document" | "minutes";
  object: string;
  original: Evidence;
  sent: number;
  text: string;
  self: boolean;
  valid: () => boolean;
}
export interface DwsBinding {
  original: string;
  version?: number;
  policy: string;
}
export const dwsGuard = new AsyncLocalStorage<() => boolean>();
export function dwsPolicyKey(cfg: PctxConfig) {
  return keyOf(cfg.plugins["dingtalk-dws"], cfg.dingtalkArchive);
}
// The local message stays read-only. The derived grant is valid only for this account,
// collector configuration and exact message revision, including linked artifacts.
export function validDws(archive: Archive, cfg: PctxConfig, row: Source) {
  const link = archive.store.get<DwsBinding>("dwsLink", row.source);
  if (
    !link ||
    (link.version ?? 0) !==
      (archive.store.get<{ version: number }>("settings", "privacy-v1")?.version ?? 0) ||
    !dwsAuto(cfg) ||
    link.policy !== dwsPolicyKey(cfg)
  )
    return false;
  try {
    const evidence = archive.store.require<Evidence>("evidence", link.original);
    const parent = archive.store.require<Source>("source", evidence.source);
    if (parent.origin !== "dws" || parent.target !== "local" || parent.onlineOnly) return false;
    archive.registry.verify(evidence, ["read", "retain"]);
    return true;
  } catch {
    return false;
  }
}
// Card metadata, download links, quoted material and identifiers are not model inputs.
export function messageBody(text: string): string {
  let plain = text.trim();
  if (/^[{[]/u.test(plain)) {
    try {
      const obj = JSON.parse(plain);
      if (
        !obj ||
        Object.keys(obj).some((k) => !["text", "content", "type"].includes(k)) ||
        (obj.type !== undefined && obj.type !== "text")
      )
        return "";
      const value = obj.text ?? obj.content;
      if (typeof value !== "string" || (obj.text !== undefined && obj.content !== undefined))
        return "";
      plain = value.trim();
    } catch {
      return "";
    }
  }
  if (
    /^[{[]|https?:\/\/|^>|^@|引用消息|转发消息|撤回|待议|草案|草稿|暂未确认|待确认|尚未确定|提议|暂定|临时待办|仅本次|^(?:ok|好的?|收到|谢谢|嗯+|明白|赞|辛苦了)[！!。~]*$/imu.test(
      plain,
    ) ||
    !/[a-z0-9\p{L}]/iu.test(plain)
  )
    return "";
  return plain;
}
