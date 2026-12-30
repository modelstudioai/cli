import { BailianError, unwrapConsoleResponse, type Client } from "bailian-cli-core";
import { sensitiveRead } from "../execution.ts";

export const root = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/api-keys/";
export const paths = { get: "getKeyByUid", create: "create", reset: "resetByUid" };
interface Key {
  keyId?: string | number;
  parentKeyId?: string | number;
  childKeyId?: string | number;
  maskApikey?: string;
  key_id?: number | string;
  id?: string | number;
  apikey?: string;
  key?: string;
  mask_apikey?: string;
}
export function positiveId(id: unknown): id is string | number {
  return typeof id === "number"
    ? Number.isSafeInteger(id) && id > 0
    : typeof id === "string" && /^[1-9]\d*$/.test(id);
}
export const derived = (parent: string | number) => root + parent + "/derived-keys";

export async function children(client: Client, parent: string | number) {
  const data = (await sensitiveRead(async () =>
    unwrapConsoleResponse(await client.console(derived(parent) + "/list", {})),
  )) as { items?: Key[] } | null;
  if (!Array.isArray(data?.items))
    throw new BailianError("Unrecognized child key list / 无法识别子密钥列表");
  return data.items.map((row) => {
    if (
      !positiveId(row?.childKeyId) ||
      !positiveId(row.parentKeyId) ||
      String(row.parentKeyId) !== String(parent)
    )
      throw new BailianError("Invalid child key / 子密钥标识无效");
    return { id: row.childKeyId, mask: row.maskApikey };
  });
}

export async function read(client: Client, api: string, params = {}, parent?: string) {
  const row = (await sensitiveRead(async () =>
    unwrapConsoleResponse(await client.console(api, params)),
  )) as Key | null;
  const id = parent
    ? positiveId(row?.parentKeyId) && String(row.parentKeyId) === parent
      ? row?.childKeyId
      : null
    : (row?.keyId ?? row?.key_id ?? row?.id);
  if (
    row !== null &&
    (!row ||
      typeof row !== "object" ||
      Array.isArray(row) ||
      (api === root + paths.get && id == null && Object.keys(row).length))
  )
    throw new BailianError("Unrecognized key response / 无法识别密钥状态");
  if (id != null && id !== 0 && id !== "0" && !positiveId(id))
    throw new BailianError("Invalid key ID / 密钥 ID 无效");
  return {
    id: id === 0 || id === "0" ? null : (id ?? null),
    secret: row?.apikey || row?.key || "",
    mask: row?.maskApikey ?? row?.mask_apikey,
  };
}
