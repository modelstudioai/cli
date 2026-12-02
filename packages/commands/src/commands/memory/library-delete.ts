import { defineCommand, memoryLibraryPath } from "bailian-cli-core";
import { label, managementRequest, libraryId, validateFields } from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE } from "./shared.ts";

const riskMessage = label(
  "Permanently delete this library and its nodes, profiles, templates, entities and rules.",
  "永久删除该记忆库及库内节点、画像、模板、实体与规则。",
);

export default defineCommand({
  description: label("Delete a memory library", "删除记忆库"),
  auth: "apiKey",
  risk: { level: "high", message: riskMessage },
  flags: { ...WORKSPACE_FLAG, libraryId },
  usageArgs: "--library-id <id> [flags]",
  notes: [MEMORY_WORKSPACE_NOTE, riskMessage],
  exampleArgs: ["--library-id lib_xxx --yes"],
  validate: validateFields,
  async run(ctx) {
    const flags = ctx.flags;

    await managementRequest<{ request_id: string }>(
      ctx,
      "DELETE",
      memoryLibraryPath(flags.libraryId),
      {},
      (_data, translate) =>
        translate(label("Deleted library " + flags.libraryId, "已删除记忆库 " + flags.libraryId)),
    );
  },
});
