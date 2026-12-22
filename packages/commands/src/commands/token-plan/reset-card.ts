import { readWindows } from "../usage/token-plan.ts";
import { defineCommand, BailianError, unwrapConsoleResponse, type Client } from "bailian-cli-core";
import { cardRef } from "./card-ref.ts";
import { sensitiveRead, label, report, submitOnce, risk, usage } from "./execution.ts";
import { statusRequests } from "./personal-status.ts";

const list = statusRequests(false).resetCards.api;
const use = list.replace(/list$/, "use");
async function cards(client: Client) {
  const raw = (await sensitiveRead(async () =>
    unwrapConsoleResponse(await client.console(list, {})),
  )) as { result?: unknown };
  const rows = Array.isArray(raw) ? raw : raw?.result;
  if (!Array.isArray(rows) || rows.some((row) => typeof row?.cardNo !== "string" || !row.cardNo))
    throw new BailianError("Invalid cards / 重置卡信息不完整");
  return rows as { cardNo: string; effectiveAt?: number; expiresAt?: number }[];
}
const usageApi = statusRequests(false).usage.api;
async function snapshot(client: Client) {
  try {
    const data = unwrapConsoleResponse(await client.console(usageApi, {}));
    if (!data || typeof data !== "object" || Array.isArray(data)) return [];
    return readWindows(data as Record<string, unknown>).filter(
      (row) => row.percentage !== undefined && row.percentage >= 0,
    );
  } catch {
    return [];
  }
}
const description = label(
  "Consume one reset card permanently. Obtain the reference from status.",
  "消耗一张重置卡，无法撤销。请从 status 获取引用。",
);
export default defineCommand({
  auth: "console",
  description,
  risk: risk(description),
  flags: {
    cardRef: {
      type: "string",
      required: true,
      valueHint: "<ref>",
      description: label("Non-secret card reference", "重置卡非秘密引用"),
    },
  },
  usageArgs: "--card-ref <ref> [--yes]",
  exampleArgs: ["--card-ref 0123456789abcdef --dry-run"],
  validate: (flags) =>
    /^[0-9a-f]{16}$/.test(flags.cardRef) ? undefined : "Invalid --card-ref / 引用格式无效",
  async run(ctx) {
    if (ctx.settings.dryRun) {
      ctx.output.result({ requests: [list, usageApi, use, list, usageApi], remote: "not_checked" });
      return;
    }
    const matches = (await cards(ctx.client)).filter(
      (row) => cardRef(row.cardNo) === ctx.flags.cardRef,
    );
    const card = matches[0];
    if (
      !card ||
      matches.length !== 1 ||
      (card.effectiveAt ?? 0) > Date.now() ||
      (card.expiresAt ?? Infinity) <= Date.now()
    )
      usage("Card not uniquely available / 未找到唯一可用的重置卡");
    const before = await snapshot(ctx.client);
    await submitOnce(
      ctx,
      "personal",
      "reset-card/use",
      "status",
      () =>
        sensitiveRead(
          async () => unwrapConsoleResponse(await ctx.client.console(use, { cardNo: card.cardNo })),
          card.cardNo,
        ),
      { cardRef: ctx.flags.cardRef },
    );
    const after = await cards(ctx.client).catch(() => null);
    const consumed = after ? !after.some((row) => row.cardNo === card.cardNo) : null;
    const current = await snapshot(ctx.client);
    const improved = before
      .filter((old) =>
        current.some(
          (row) =>
            row.key === old.key &&
            row.percentage! < old.percentage! &&
            (!old.resetTime || old.resetTime > Date.now()),
        ),
      )
      .map((row) => row.key);
    const verified = consumed && improved.length > 0;
    report(
      ctx,
      "personal",
      "reset-card/use",
      {
        cardRef: ctx.flags.cardRef,
        available: after?.length ?? null,
        cardAbsent: consumed,
        improvedWindows: improved,
        automaticRetry: false,
      },
      verified ? "ok" : "pending",
      verified ? "" : "Do not use another card. Check status / 请勿再次用卡，先回查 status",
      true,
    );
  },
});
