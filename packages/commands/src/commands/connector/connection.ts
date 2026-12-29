import { defineCommand, UsageError } from "bailian-cli-core";
import { WORKSPACE_FLAG } from "../shared/workspace.ts";
import { invoke, runConnector } from "./shared.ts";

export default defineCommand({
  description: {
    "en-US": "Start connector authorization or check its status",
    "zh-CN": "发起连接器授权或查询授权状态",
  },
  auth: "apiKey",
  usageArgs:
    "--action authorize --toolkit-code <code> [--auth-config-id <id>] | --action status --authorize-id <id>",
  flags: {
    ...WORKSPACE_FLAG,
    action: {
      type: "string",
      valueHint: "<authorize|status>",
      required: true,
      choices: ["authorize", "status"] as const,
      description: { "en-US": "Authorization action", "zh-CN": "授权操作" },
    },
    toolkitCode: {
      type: "string",
      valueHint: "<code>",
      description: {
        "en-US": "Toolkit code from discovery for authorize",
        "zh-CN": "发起授权时使用工具发现返回的 toolkitCode",
      },
    },
    authConfigId: {
      type: "string",
      valueHint: "<id>",
      description: {
        "en-US": "Omit initially. Only pass a configuration explicitly chosen by the user.",
        "zh-CN": "首次授权请省略，仅传入用户明确选择的配置 ID。",
      },
    },
    authorizeId: {
      type: "string",
      valueHint: "<id>",
      description: { "en-US": "Authorization ID for status", "zh-CN": "查询状态时使用的授权 ID" },
    },
  },
  exampleArgs: [
    "--action authorize --toolkit-code <code> --dry-run",
    "--action status --authorize-id <id>",
  ],
  async run(ctx) {
    const { action, toolkitCode, authConfigId, authorizeId } = ctx.flags;
    if (action === "authorize") {
      if (
        !toolkitCode?.trim() ||
        authorizeId !== undefined ||
        (authConfigId !== undefined && !authConfigId.trim())
      )
        throw new UsageError(
          ctx.localize({
            "en-US":
              "authorize requires --toolkit-code and accepts only an optional non-empty --auth-config-id as an additional authorization parameter.",
            "zh-CN": "authorize 需要 --toolkit-code，授权参数仅可另传非空的 --auth-config-id。",
          }),
        );
    } else if (!authorizeId?.trim() || toolkitCode !== undefined || authConfigId !== undefined)
      throw new UsageError(
        ctx.localize({
          "en-US": "status requires --authorize-id without --toolkit-code or --auth-config-id.",
          "zh-CN": "status 需要 --authorize-id，不能同时指定 --toolkit-code 或 --auth-config-id。",
        }),
      );
    const args =
      action === "authorize"
        ? { action, toolkitCode, ...(authConfigId ? { authConfigId } : {}) }
        : { action, authorizeId };
    const name = "CONNECTOR_MANAGE_CONNECTION";
    await runConnector(ctx, { tool: name, arguments: args }, (client) =>
      invoke(client, name, args),
    );
  },
});
