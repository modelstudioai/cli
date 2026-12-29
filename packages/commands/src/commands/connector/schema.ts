import { UsageError, defineCommand } from "bailian-cli-core";
import { invoke, runConnector, parseArray, selectionFlags } from "./shared.ts";

export default defineCommand({
  description: {
    "en-US": "Inspect connector input schemas for the selected account",
    "zh-CN": "查看所选账号下连接器工具的入参定义",
  },
  auth: "apiKey",
  usageArgs: "(--tool <toolRef> | --tool-refs '<array>') --instance <instanceId> [--trace-id <id>]",
  flags: {
    ...selectionFlags,
    tool: { ...selectionFlags.tool, required: false },
    toolRefs: {
      type: "string",
      valueHint: "<array>",
      description: {
        "en-US": "Non-empty JSON array of tool references on this instance",
        "zh-CN": "同一实例的工具引用列表（非空 JSON 数组）",
      },
    },
  },
  exampleArgs: ["--tool <toolRef> --instance <instanceId> --output json"],
  async run(ctx) {
    const name = "CONNECTOR_GET_TOOL_SCHEMAS";
    const { tool, toolRefs, instance, traceId } = ctx.flags;
    if ((tool === undefined) === (toolRefs === undefined) || !instance.trim())
      throw new UsageError(
        ctx.localize({
          "en-US": "Provide a non-empty --instance and exactly one of --tool or --tool-refs.",
          "zh-CN": "请提供非空 --instance，并在 --tool 和 --tool-refs 中二选一。",
        }),
      );
    const message = ctx.localize({
      "en-US":
        "Use a non-empty --tool or a non-empty JSON array of non-blank strings for --tool-refs.",
      "zh-CN": "--tool 不能为空，--tool-refs 须为非空 JSON 数组，每项为非空字符串。",
    });
    const refs = toolRefs === undefined ? [tool] : parseArray(toolRefs, message);
    if (!refs.every((ref) => typeof ref === "string" && ref.trim())) throw new UsageError(message);
    const args = { toolRefs: refs, instanceId: instance, ...(traceId ? { traceId } : {}) };
    await runConnector(ctx, { tool: name, arguments: args }, (client) =>
      invoke(client, name, args),
    );
  },
});
