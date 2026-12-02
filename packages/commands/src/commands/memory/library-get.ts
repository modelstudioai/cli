import { defineCommand, memoryLibraryPath, type MemoryLibrary } from "bailian-cli-core";
import { label, managementRequest, libraryId, validateFields, libraryText } from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE } from "./shared.ts";

export default defineCommand({
  description: label("Get a memory library", "查看记忆库"),
  auth: "apiKey",
  flags: {
    ...WORKSPACE_FLAG,
    libraryId,
    statistics: {
      type: "switch",
      description: label("Include node, entity and profile counts", "显示节点、实体和画像数量"),
    },
  },
  usageArgs: "--library-id <id> [flags]",
  notes: [MEMORY_WORKSPACE_NOTE],
  exampleArgs: ["--library-id lib_xxx --statistics"],
  validate: validateFields,
  async run(ctx) {
    const flags = ctx.flags;

    await managementRequest<MemoryLibrary>(
      ctx,
      "GET",
      memoryLibraryPath(flags.libraryId),
      { query: { need_statistics: flags.statistics ? "true" : undefined } },
      libraryText,
    );
  },
});
