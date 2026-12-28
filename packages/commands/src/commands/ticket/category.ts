import { defineCommand, type AcsQueryParams, type FlagsDef } from "bailian-cli-core";
import {
  TICKET_LANG_FLAG,
  TICKET_OPENAPI_AUTH_NOTES,
  callTicketApi,
  emitDryRun,
  resolveLanguage,
  resolveProduct,
} from "./utils.ts";
import type { WorkorderListResponse, WorkorderCategory } from "bailian-cli-core";

export default defineCommand({
  description: {
    "en-US":
      "List the problem categories of an Alibaba Cloud product; a category is required to create a ticket",
    "zh-CN": "列出某个阿里云产品的问题分类；创建工单时需要指定分类",
  },
  auth: "openapi",
  usageArgs: "[--product <id|name>] [flags]",
  flags: {
    product: {
      type: "string",
      valueHint: "<id|name>",
      description: {
        "en-US": "Product ID or exact product name from `ticket product`",
        "zh-CN": "产品 ID 或 `ticket product` 列出的完整产品名",
      },
    },
    name: {
      type: "string",
      valueHint: "<keyword>",
      description: {
        "en-US": "Fuzzy match on category name",
        "zh-CN": "按分类名称模糊搜索",
      },
    },
    ...TICKET_LANG_FLAG,
  } satisfies FlagsDef,
  exampleArgs: ["--product 18550", "--product 百炼", "--product 百炼 --name 欠费", "--output json"],
  notes: TICKET_OPENAPI_AUTH_NOTES,
  async run(ctx) {
    const { settings, flags } = ctx;
    const language = resolveLanguage(ctx.localize, flags);
    const body: AcsQueryParams = {};
    const queryParams: Record<string, string> = { Language: language };
    if (flags.name) body.Name = flags.name;

    if (settings.dryRun) {
      if (flags.product) body.ProductId = flags.product;
      return emitDryRun(ctx, { action: "ListCategories", queryParams, body });
    }

    const product = flags.product ? await resolveProduct(ctx, language, flags.product) : undefined;
    if (product) body.ProductId = product.productId;
    const data = await callTicketApi<WorkorderListResponse<WorkorderCategory>>(ctx, {
      action: "ListCategories",
      queryParams,
      body,
    });
    ctx.output.result(
      data,
      settings.output === "text"
        ? { text: renderCategories(data.Data ?? [], product?.productName ?? product?.productId) }
        : undefined,
    );
  },
});

function renderCategories(categories: WorkorderCategory[], product: string | undefined): string {
  if (categories.length === 0) return `No categories found${product ? ` for ${product}` : ""}.`;
  const lines = [`Categories${product ? ` of ${product}` : ""}: ${categories.length}`];
  for (const category of categories) {
    lines.push(`  ${category.CategoryName ?? "-"} (${category.CategoryId ?? "-"})`);
  }
  return lines.join("\n");
}
