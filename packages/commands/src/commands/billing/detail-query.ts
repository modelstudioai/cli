import { BailianError, ExitCode, type CommandContext } from "bailian-cli-core";
import { resolveModelStudioTarget } from "../shared/modelstudio-openapi.ts";
import { BILLING_DETAILS_QUERY_FLAGS, resolveBillingQuery } from "./query.ts";

// Export inherits all detail filters and sorting, never a list cursor or page size.
export const BILLING_ROW_FLAGS = {
  sort: {
    type: "string",
    valueHint: "<period:asc|period:desc>",
    choices: ["period:asc", "period:desc"],
    description: {
      "en-US": "Sort order (default: period:desc)",
      "zh-CN": "排序（默认：period:desc）",
    },
  },
  zeroFilter: {
    type: "string",
    valueHint: "<true|false>",
    choices: ["true", "false"],
    description: {
      "en-US": "Filter zero-amount rows (default: false)",
      "zh-CN": "是否过滤 0 金额行（默认：false）",
    },
  },
  ...BILLING_DETAILS_QUERY_FLAGS,
} as const;

export function billingRowRequest(
  ctx: Pick<CommandContext<typeof BILLING_ROW_FLAGS>, "flags" | "client" | "localize">,
) {
  const query = resolveBillingQuery({
    flags: ctx.flags,
    language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
  });
  const target = resolveModelStudioTarget(ctx.client, query.regionOverride);
  const sortRaw = ctx.flags.sort || "period:desc";
  const [, sortOrder] = sortRaw.split(":");
  if (sortRaw !== "period:asc" && sortRaw !== "period:desc") {
    throw new BailianError("--sort must be period:asc or period:desc.", ExitCode.USAGE);
  }
  const zeroFilter = ctx.flags.zeroFilter === "true";
  const { regionId } = target;

  const body: Record<string, unknown> = {
    locale: query.locale,
    regionId,
    granularity: query.granularity,
    timePeriod: query.timePeriod,
    zeroFilter,
    sort: { field: "PERIOD", order: sortOrder.toUpperCase() },
  };
  if (query.filter) body.filter = query.filter;

  return { query, target, body };
}
