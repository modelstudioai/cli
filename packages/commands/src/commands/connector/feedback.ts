import { defineCommand, UsageError } from "bailian-cli-core";
import { WORKSPACE_FLAG } from "../shared/workspace.ts";
import { invoke, runConnector } from "./shared.ts";

export default defineCommand({
  description: {
    "en-US": "Submit connector feedback once with permission to share",
    "zh-CN": "在获准分享后提交一次连接器反馈",
  },
  auth: "apiKey",
  usageArgs: "--description <text> [--affected-meta-tool <name>] [--related-request-id <id>]",
  flags: {
    ...WORKSPACE_FLAG,
    description: {
      type: "string",
      valueHint: "<text>",
      required: true,
      description: {
        "en-US":
          "1–2048 characters. Omit credentials, links, personal or business data, raw requests, responses, headers and logs.",
        "zh-CN":
          "1–2048 个字符。请勿包含凭据、链接、个人或业务数据、原始请求、响应、请求头和日志。",
      },
    },
    affectedMetaTool: {
      type: "string",
      valueHint: "<name>",
      choices: [
        "CONNECTOR_SEARCH_TOOL",
        "CONNECTOR_GET_TOOL_SCHEMAS",
        "CONNECTOR_MULTI_EXECUTE_TOOL",
        "CONNECTOR_MANAGE_CONNECTION",
      ] as const,
      description: {
        "en-US": "Affected Connector MCP tool, if applicable",
        "zh-CN": "涉及的 Connector MCP 工具（如适用）",
      },
    },
    relatedRequestId: {
      type: "string",
      valueHint: "<id>",
      description: {
        "en-US": "Original requestId, distinct from traceId",
        "zh-CN": "原调用的 requestId，不能用 traceId 代替",
      },
    },
  },
  exampleArgs: ['--description "Improve discovery ranking" --dry-run'],
  async run(ctx) {
    const { description, affectedMetaTool, relatedRequestId } = ctx.flags;
    if (!description.trim() || Array.from(description).length > 2048)
      throw new UsageError(
        ctx.localize({
          "en-US": "--description must contain 1–2048 characters and cannot be blank.",
          "zh-CN": "--description 需要 1–2048 个字符，不能全为空白。",
        }),
      );
    if (relatedRequestId !== undefined && !/^[A-Za-z0-9_.-]{1,128}$/.test(relatedRequestId))
      throw new UsageError(
        ctx.localize({
          "en-US": "--related-request-id must match [A-Za-z0-9_.-]{1,128}.",
          "zh-CN": "--related-request-id 须符合 [A-Za-z0-9_.-]{1,128}。",
        }),
      );
    const args = {
      description,
      ...(affectedMetaTool ? { affectedMetaTool } : {}),
      ...(relatedRequestId ? { relatedRequestId } : {}),
    };
    const name = "CONNECTOR_REPORT_FEEDBACK";
    await runConnector(ctx, { tool: name, arguments: args }, (client) =>
      invoke(client, name, args),
    );
  },
});
