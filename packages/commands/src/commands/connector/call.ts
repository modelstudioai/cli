import { Ajv } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import { BailianError, defineCommand, UsageError } from "bailian-cli-core";
import { isObject, invoke, runConnector, parseArray, selectionFlags } from "./shared.ts";

type Execution = { toolRef: string; instanceId: string; arguments: Record<string, unknown> };
export default defineCommand({
  description: {
    "en-US": "Validate arguments and execute one or more independent connector calls",
    "zh-CN": "校验入参并执行一个或多个互相独立的连接器调用",
  },
  auth: "apiKey",
  usageArgs:
    "(--tool <toolRef> --instance <instanceId> --json '<object>' | --executions '<array>') [--trace-id <id>]",
  flags: {
    ...selectionFlags,
    tool: { ...selectionFlags.tool, required: false },
    instance: { ...selectionFlags.instance, required: false },
    executions: {
      type: "string",
      valueHint: "<array>",
      description: {
        "en-US":
          "JSON array of {toolRef, instanceId, arguments}. Runs serially. Failures do not stop later calls or roll back successes.",
        "zh-CN":
          "由 {toolRef, instanceId, arguments} 组成的 JSON 数组。依次执行，失败后继续，成功项不回滚。",
      },
    },
    json: {
      type: "string",
      valueHint: "<object>",
      description: {
        "en-US": "JSON object matching the selected tool schema",
        "zh-CN": "与所选工具入参定义匹配的 JSON 对象",
      },
    },
  },
  exampleArgs: [
    "--tool <toolRef> --instance <instanceId> --json '{}' --dry-run",
    `--executions '[{"toolRef":"<toolRef>","instanceId":"<instanceId>","arguments":{}}]' --dry-run`,
  ],
  async run(ctx) {
    const { tool, instance, traceId, json, executions: batch } = ctx.flags;
    const executions: Execution[] = [];
    if (batch !== undefined) {
      if (tool !== undefined || instance !== undefined || json !== undefined)
        throw new UsageError(
          ctx.localize({
            "en-US": "Do not combine --executions with --tool, --instance or --json.",
            "zh-CN": "--executions 不可与 --tool、--instance 或 --json 一起使用。",
          }),
        );
      const message = ctx.localize({
        "en-US":
          "--executions requires a non-empty JSON array of {toolRef, instanceId, arguments} with non-blank IDs and object arguments.",
        "zh-CN":
          "--executions 须为非空 JSON 数组，每项仅含非空字符串 toolRef、instanceId 和对象 arguments。",
      });
      for (const item of parseArray(batch, message)) {
        if (
          !isObject(item) ||
          Object.keys(item).length !== 3 ||
          typeof item.toolRef !== "string" ||
          !item.toolRef.trim() ||
          typeof item.instanceId !== "string" ||
          !item.instanceId.trim() ||
          !isObject(item.arguments)
        )
          throw new UsageError(message);
        executions.push({
          toolRef: item.toolRef,
          instanceId: item.instanceId,
          arguments: item.arguments,
        });
      }
    } else {
      if (!tool?.trim() || !instance?.trim() || json === undefined)
        throw new UsageError(
          ctx.localize({
            "en-US": "Provide --tool, --instance and --json together or use --executions.",
            "zh-CN": "请同时提供 --tool、--instance 和 --json，或使用 --executions。",
          }),
        );
      let args: unknown;
      try {
        args = JSON.parse(json);
      } catch {
        throw new UsageError(
          ctx.localize({
            "en-US": "--json must contain valid JSON.",
            "zh-CN": "--json 须为合法 JSON。",
          }),
        );
      }
      if (!isObject(args))
        throw new UsageError(
          ctx.localize({ "en-US": "--json must be an object.", "zh-CN": "--json 须为对象。" }),
        );
      executions.push({ toolRef: tool, instanceId: instance, arguments: args });
    }
    const trace = traceId ? { traceId } : {};
    const payload = { executions, ...trace };
    const name = "CONNECTOR_MULTI_EXECUTE_TOOL";
    await runConnector(ctx, { tool: name, arguments: payload }, async (client) => {
      const groups = new Map<string, Execution[]>();
      for (const execution of executions) {
        const group = groups.get(execution.instanceId) ?? [];
        group.push(execution);
        groups.set(execution.instanceId, group);
      }
      for (const [instanceId, group] of groups) {
        const toolRefs = [...new Set(group.map((item) => item.toolRef))];
        const data = await invoke(client, "CONNECTOR_GET_TOOL_SCHEMAS", {
          instanceId,
          toolRefs,
          ...trace,
        });
        for (const { toolRef, arguments: args } of group) {
          const entries = Array.isArray(data.schemas)
            ? data.schemas.filter((row) => isObject(row) && row.toolRef === toolRef)
            : [];
          const schema = entries[0]?.inputSchema;
          if (data.instanceId !== instanceId || entries.length !== 1 || !isObject(schema))
            throw new BailianError(
              "Missing matching input schema for the selected connector tool and instance.",
            );
          const options = { ownProperties: true, strict: false };
          const validator =
            schema.$schema === "https://json-schema.org/draft/2020-12/schema"
              ? new Ajv2020(options)
              : new Ajv(options);
          const validate = validator.compile(schema);
          if ("$async" in validate)
            throw new BailianError("Unsupported async connector input schema.");
          if (!validate(args)) throw new UsageError(validator.errorsText(validate.errors));
        }
      }
      const result = await invoke(client, name, payload);
      if (Array.isArray(result.errors) && result.errors.length)
        throw new BailianError(JSON.stringify(batch === undefined ? result.errors : result));
      if (!Array.isArray(result.results) || result.results.length !== executions.length)
        throw new BailianError(
          ctx.localize({
            "en-US": "Expected one result per connector execution.",
            "zh-CN": "每项连接器调用应返回一个结果。",
          }),
        );
      return result;
    });
  },
});
