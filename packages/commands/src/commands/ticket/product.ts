import { defineCommand, type FlagsDef } from "bailian-cli-core";
import {
  TICKET_LANG_FLAG,
  TICKET_OPENAPI_AUTH_NOTES,
  callTicketApi,
  emitDryRun,
  resolveLanguage,
} from "./utils.ts";
import type { WorkorderListResponse, WorkorderProductDirectory } from "bailian-cli-core";

export default defineCommand({
  description: {
    "en-US": "List Alibaba Cloud products that accept tickets, grouped by product directory",
    "zh-CN": "列出可提交工单的阿里云产品，按产品目录分组",
  },
  auth: "openapi",
  usageArgs: "[flags]",
  flags: {
    name: {
      type: "string",
      valueHint: "<keyword>",
      description: {
        "en-US": "Fuzzy match on product name",
        "zh-CN": "按产品名称模糊搜索",
      },
    },
    ...TICKET_LANG_FLAG,
  } satisfies FlagsDef,
  exampleArgs: ["", "--name 百炼", "--name bailian --lang en", "--output json"],
  notes: TICKET_OPENAPI_AUTH_NOTES,
  async run(ctx) {
    const { settings, flags } = ctx;
    const queryParams: Record<string, string> = { Language: resolveLanguage(ctx.localize, flags) };
    if (flags.name) queryParams.Name = flags.name;

    const call = { action: "ListProducts", queryParams };
    if (settings.dryRun) return emitDryRun(ctx, call);

    const data = await callTicketApi<WorkorderListResponse<WorkorderProductDirectory>>(ctx, call);
    ctx.output.result(
      data,
      settings.output === "text" ? { text: renderProducts(data.Data ?? []) } : undefined,
    );
  },
});

function renderProducts(directories: WorkorderProductDirectory[]): string {
  if (directories.length === 0) return "No products found.";
  const lines: string[] = [];
  for (const directory of directories) {
    const products = directory.ProductList ?? [];
    if (products.length === 0) continue;
    lines.push(`${directory.DirectoryName ?? directory.DirectoryId ?? "-"}`);
    for (const product of products) {
      lines.push(`  ${product.ProductName ?? "-"} (${product.ProductId ?? "-"})`);
    }
  }
  return lines.length > 0 ? lines.join("\n") : "No products found.";
}
