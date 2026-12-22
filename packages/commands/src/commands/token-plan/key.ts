import { defineCommand, BailianError, unwrapConsoleResponse, type Client } from "bailian-cli-core";
import { plainTokenPlanKey } from "./privacy.ts";
import {
  submitOnce,
  secretPreview,
  sensitiveRead,
  deliver,
  label,
  report,
  risk,
  secretFlag,
} from "./execution.ts";
const root = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/api-keys/";
const paths = { get: "getKeyByUid", create: "create", reset: "resetByUid" };
interface Key {
  key_id?: number | string;
  id?: string | number;
  apikey?: string;
  key?: string;
  mask_apikey?: string;
}
async function read(client: Client, operation: keyof typeof paths) {
  const row = (await sensitiveRead(async () =>
    unwrapConsoleResponse(await client.console(root + paths[operation], {})),
  )) as Key | null;
  const id = row?.key_id ?? row?.id;
  if (
    row !== null &&
    (!row ||
      typeof row !== "object" ||
      Array.isArray(row) ||
      (operation === "get" && id == null && Object.keys(row).length))
  )
    throw new BailianError("Unrecognized key response / 无法识别密钥状态");
  if (
    id != null &&
    !(typeof id === "number" && Number.isSafeInteger(id)) &&
    !(typeof id === "string" && /^[0-9]+$/.test(id))
  )
    throw new BailianError("Invalid key ID / 密钥 ID 无效");
  return {
    id: id === 0 || id === "0" ? null : (id ?? null),
    secret: row?.apikey || row?.key || "",
    mask: row?.mask_apikey,
  };
}
// A mismatch rules the key out. A matching prefix/suffix cannot prove ownership.
export async function comparePersonalKey(client: Client, key: string) {
  const current = await read(client, "get").catch(() => null);
  if (!current) return "unverified";
  if (current.id === null) return "missing";
  const match =
    typeof current.mask === "string" && /^(sk-[\w.-]*)\*+(?:-\*+)*([\w.-]{4,})$/.exec(current.mask);
  if (!match) return "unverified";
  return key.startsWith(match[1]) && key.endsWith(match[2]) ? "mask_consistent" : "mismatch";
}
export function personalKey(operation: keyof typeof paths) {
  const write = operation !== "get";
  const description =
    operation === "get"
      ? label("Read personal key ID only", "仅查看个人密钥 ID")
      : operation === "create"
        ? label("Create a personal key in a new private file", "创建个人密钥并保存到新私有文件")
        : label(
            "Reset personal key. The old key stops working immediately.",
            "重置个人密钥，旧密钥立即失效，无法撤销。",
          );
  return defineCommand({
    description,
    auth: "console",
    risk: write ? risk(description) : undefined,
    flags: write ? { secretFile: { ...secretFlag.secretFile, required: true } } : {},
    usageArgs: write ? "--secret-file <path> [--yes]" : "[flags]",
    exampleArgs: write ? ["--secret-file ./personal.key --dry-run"] : ["--output json"],
    async run(ctx) {
      const destination =
        typeof ctx.flags.secretFile === "string" ? ctx.flags.secretFile : undefined;
      const api = root + paths[operation];
      if (ctx.settings.dryRun) {
        ctx.output.result({
          api,
          ...(write ? { preflight: secretPreview(destination) } : {}),
          readback: write ? root + paths.get : undefined,
        });
        return;
      }
      if (!write) {
        const { id } = await read(ctx.client, "get");
        return report(ctx, "personal", paths.get, { keyId: id, exists: id !== null });
      }
      secretPreview(destination);
      const id = await submitOnce(ctx, "personal", paths[operation], "key get", () =>
        deliver(destination, async () => {
          const value = await read(ctx.client, operation);
          return { secret: plainTokenPlanKey(value.secret), result: value.id };
        }),
      );
      const current = await read(ctx.client, "get").catch(() => null);
      const verified = id !== null && current?.id != null && String(current.id) === String(id);
      report(
        ctx,
        "personal",
        paths[operation],
        { keyId: id, delivered: true, idMatched: verified, invocation: "not_run" },
        verified ? "ok" : "pending",
        verified
          ? ""
          : ctx.localize(
              label(
                "Keep the private file and run key get. Do not repeat the write.",
                "保留私有文件，运行 key get 核对，勿重复写入。",
              ),
            ),
        true,
      );
    },
  });
}
