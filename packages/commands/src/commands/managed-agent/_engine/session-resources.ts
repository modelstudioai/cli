import { parseSessionResources } from "@openagentpack/sdk";
import { BailianError, ExitCode, type FlagsDef } from "bailian-cli-core";
import { withAgentErrors } from "./errors.ts";
import { parseJsonInputs } from "./scoped-create.ts";

export const SESSION_RESOURCE_FLAGS = {
  resource: {
    type: "array",
    valueHint: "<json|@path>",
    description: {
      "en-US":
        "Session resource JSON (repeatable). memory_store uses a YAML key. memory_library uses a library ID and entity ID.",
      "zh-CN":
        "Session 资源 JSON（可重复）。memory_store 使用 YAML key。memory_library 使用记忆库 ID 和实体 ID。",
    },
  },
} satisfies FlagsDef;

export async function readSessionResources(values?: string[], memoryStores?: string[]) {
  if (values === undefined) return undefined;
  const decoded = await parseJsonInputs(values, "resource");
  if (
    decoded.some(
      (resource) =>
        resource === null ||
        typeof resource !== "object" ||
        !("type" in resource) ||
        (resource.type !== "memory_store" && resource.type !== "memory_library"),
    )
  ) {
    throw new BailianError(
      "Bailian Session resources only support memory_store and memory_library. / 百炼 Session 资源仅支持 memory_store 和 memory_library。",
      ExitCode.USAGE,
    );
  }
  return withAgentErrors(async () => parseSessionResources(decoded, { memoryStores }));
}
