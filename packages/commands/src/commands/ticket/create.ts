import { defineCommand, type AcsQueryParams, type FlagsDef } from "bailian-cli-core";
import {
  TICKET_LANG_FLAG,
  TICKET_UID_FLAG,
  TICKET_OPENAPI_AUTH_NOTES,
  appendUid,
  callTicketApi,
  emitDryRun,
  resolveCategory,
  resolveLanguage,
  resolveProduct,
  resolveSeverity,
} from "./utils.ts";
import type { WorkorderActionResponse } from "bailian-cli-core";

const CREATE_FLAGS = {
  product: {
    type: "string",
    valueHint: "<id|name>",
    required: true,
    description: {
      "en-US": "Product ID or exact product name from `ticket product`",
      "zh-CN": "产品 ID 或 `ticket product` 列出的完整产品名",
    },
  },
  category: {
    type: "string",
    valueHint: "<id|name>",
    required: true,
    description: {
      "en-US": "Problem category ID or exact name from `ticket category`",
      "zh-CN": "问题分类 ID 或 `ticket category` 列出的完整分类名",
    },
  },
  title: {
    type: "string",
    valueHint: "<title>",
    required: true,
    description: { "en-US": "Ticket title", "zh-CN": "工单标题" },
  },
  description: {
    type: "string",
    valueHint: "<text>",
    required: true,
    description: {
      "en-US": "Ticket description (plain text)",
      "zh-CN": "工单问题描述（纯文本）",
    },
  },
  severity: {
    type: "string",
    valueHint: "<normal|urgent>",
    description: {
      "en-US": "Severity: normal (default) or urgent",
      "zh-CN": "紧急程度：normal（默认）或 urgent",
    },
  },
  email: {
    type: "string",
    valueHint: "<email>",
    description: {
      "en-US": "Contact email for this ticket",
      "zh-CN": "本工单的联系邮箱",
    },
  },
  creatorId: {
    type: "string",
    valueHint: "<uid>",
    description: {
      "en-US": "UID of the submitting account (only for reseller scenarios)",
      "zh-CN": "提交账号的阿里云 UID（仅虚商场景需要）",
    },
  },
  ...TICKET_UID_FLAG,
  ...TICKET_LANG_FLAG,
} satisfies FlagsDef;

export default defineCommand({
  description: {
    "en-US": "Create an Alibaba Cloud ticket",
    "zh-CN": "创建阿里云工单",
  },
  auth: "openapi",
  risk: {
    level: "high",
    message: {
      "en-US":
        "This submits a real ticket to Alibaba Cloud support; support staff will see and act on it.",
      "zh-CN": "该操作会向阿里云提交一个真实工单，支持人员将看到并处理它。",
    },
  },
  usageArgs:
    "--product <id|name> --category <id|name> --title <title> --description <text> [flags]",
  flags: CREATE_FLAGS,
  exampleArgs: [
    '--product 18550 --category 53812 --title "ECS backup failed" --description "Backup failed at 02:00" --dry-run',
    {
      "en-US":
        '--product 18550 --category 53812 --title "..." --description "..." --severity urgent --yes  # Execute only after confirming',
      "zh-CN":
        '--product 18550 --category 53812 --title "..." --description "..." --severity urgent --yes  # 仅在确认后执行',
    },
  ],
  notes: [
    ...TICKET_OPENAPI_AUTH_NOTES,
    {
      "en-US":
        "The service allows at most 5 CreateTicket calls per minute. Attachments are not supported by this command yet.",
      "zh-CN": "服务端限制每分钟最多创建 5 个工单；本命令暂不支持附件。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const body: AcsQueryParams = {
      Title: flags.title,
      Description: flags.description,
      Severity: resolveSeverity(flags.severity),
      CategoryId: flags.category,
    };
    if (flags.email) body.Email = flags.email;
    if (flags.creatorId) body.CreatorId = flags.creatorId;
    appendUid(body, flags);

    if (settings.dryRun) return emitDryRun(ctx, { action: "CreateTicket", body });

    const language = resolveLanguage(ctx.localize, flags);
    const product = await resolveProduct(ctx, language, flags.product);
    body.CategoryId = await resolveCategory(ctx, language, product.productId, flags.category);
    const data = await callTicketApi<WorkorderActionResponse>(ctx, {
      action: "CreateTicket",
      body,
    });
    ctx.output.result(
      data,
      settings.output === "text"
        ? {
            text: `${ctx.localize({ "en-US": "Ticket created", "zh-CN": "工单已创建" })}: ${data.Data ?? "-"}`,
          }
        : undefined,
    );
  },
});
