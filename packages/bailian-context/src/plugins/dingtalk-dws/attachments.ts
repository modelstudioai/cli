import {
  closeSync,
  constants,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join, extname } from "node:path";
import { tmpdir } from "node:os";
import { byteLimit, eligibleName } from "../../v3/document-check.ts";
import { unsafeText } from "../../v3/privacy.ts";
import type { StandardMessage, StandardAttachment } from "../contract.ts";
import type { DwsCommandRunner } from "./runner.ts";
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
export const restricted = (a: Record<string, unknown>) =>
  (a.scope != null && a.scope !== "default") ||
  a.isPrivate === true ||
  a.private === true ||
  a.confidential === true ||
  a.canDownload === false ||
  a.canShare === false ||
  a.canRead === false ||
  a.canSendExternally === false ||
  a.forbidForward === true ||
  a.disableForward === true ||
  a.canForward === false ||
  a.canShareExternally === false ||
  a.canExport === false ||
  a.canCopy === false ||
  a.localOnly === true ||
  a.isExternal === true ||
  a.isConfidential === true ||
  a.isSecret === true;

export function restrictedMessage(row: Record<string, unknown>) {
  return (
    restricted(row) ||
    !!row.quotedMessage ||
    restricted(object(row.content)) ||
    row.forwarded === true ||
    row.isForward === true ||
    row.isQuoted === true ||
    row.isWithdrawn === true ||
    row.recalled === true
  );
}
const valid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[^-\s][^\s]{0,1023}$/u.test(v) &&
  !v.includes("://") &&
  !v.includes("\0");
export function attachmentsOf(row: Record<string, unknown>) {
  // Message content is sender-controlled, even when it looks like a DWS response.
  const body = object(row.content);
  const raw = Array.isArray(row.attachments) ? row.attachments : [];
  const attachments: StandardAttachment[] = [];
  for (const value of raw) {
    const a = object(value);
    const name = a.fileName ?? a.name;
    const size = a.sizeBytes ?? a.fileSize ?? a.size;
    const sizeBytes = size != null ? Number(size) : undefined;
    const item: StandardAttachment = {
      name: typeof name === "string" ? name : "attachment",
      sizeBytes: Number.isSafeInteger(sizeBytes) ? sizeBytes : undefined,
    };
    attachments.push(item);
    if (
      restricted(row) ||
      row.forwarded === true ||
      row.isForward === true ||
      row.isQuoted === true ||
      row.isWithdrawn === true ||
      row.recalled === true ||
      !valid(row.openMessageId) ||
      unsafeText(JSON.stringify([row.text, row.content, name])) ||
      /[?&][^\s=]+=|禁止上传|仅限本地|私密|机密|保密|不得外传|禁止转发|仅限内部|仅供内部|撤回|转发消息|引用消息|scope["']?\s*[:=]\s*["']?private/iu.test(
        JSON.stringify([row.text, row.content]),
      ) ||
      restricted(body) ||
      restricted(a) ||
      typeof name !== "string" ||
      !eligibleName(name) ||
      /[\\/]/u.test(name) ||
      (sizeBytes !== undefined &&
        (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > byteLimit))
    )
      continue;
    if (a.canShareExternally === true) item.externalShare = true;
    if (valid(a.mediaId)) item.resource = { type: "mediaId", id: a.mediaId };
    else if (valid(a.fileId)) item.resource = { type: "fileId", id: a.fileId };
  }
  return attachments.length ? attachments : undefined;
}
export async function download(
  runner: DwsCommandRunner,
  profile: string | undefined,
  row: StandardMessage,
  att: StandardAttachment,
) {
  const ref = att.resource;
  if (
    !ref ||
    !valid(ref.id) ||
    !valid(profile) ||
    profile.includes(",") ||
    profile !== row.profile ||
    !valid(row.id) ||
    !valid(row.bucketId) ||
    (row.chatKind !== "group" && row.chatKind !== "private") ||
    att.externalShare === false ||
    row.externalShare === false ||
    row.quoted ||
    row.withdrawn ||
    row.localOnly ||
    !eligibleName(att.name) ||
    !["mediaId", "fileId"].includes(ref.type)
  )
    throw Error("restricted");
  const dir = mkdtempSync(join(tmpdir(), "pctx-dws-"));
  try {
    const out = "./payload" + extname(att.name).toLowerCase();
    const response = await runner.exec(
      [
        "chat",
        "+messages-resource-download",
        "--type",
        ref.type,
        "--resource-id",
        ref.id,
        ...(ref.type === "mediaId"
          ? ["--message-id", row.id, "--open-conversation-id", row.bucketId]
          : []),
        "--output",
        out,
        "--profile",
        profile,
        "-f",
        "json",
      ],
      60000,
      dir,
    );
    if (response.exitCode !== 0) throw Error("download_failed");
    const result = object(JSON.parse(response.stdout));
    if (
      !Object.keys(result).length ||
      [result, object(result.data), object(result.result)].some(restricted) ||
      result.success === false ||
      object(result.data).success === false ||
      object(result.result).success === false ||
      result.ok === false ||
      result.complete === false ||
      object(result.data).complete === false ||
      result.error
    )
      throw Error("download_failed");
    const fd = openSync(
      join(dir, out),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = fstatSync(fd);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        !stat.size ||
        stat.size > byteLimit ||
        (att.sizeBytes !== undefined && stat.size !== att.sizeBytes)
      )
        throw Error("invalid_file");
      return readFileSync(fd);
    } finally {
      closeSync(fd);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
