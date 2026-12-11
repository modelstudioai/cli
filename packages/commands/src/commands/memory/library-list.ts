import { defineCommand, memoryLibraryPath, type MemoryLibraryList } from "bailian-cli-core";
import {
  label,
  managementRequest,
  pageFlags,
  pageQuery,
  listText,
  validateFields,
  libraryText,
} from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE } from "./shared.ts";

export default defineCommand({
  description: label("List memory libraries", "列出记忆库"),
  auth: "apiKey",
  flags: {
    ...WORKSPACE_FLAG,
    ...pageFlags,
    keyword: {
      type: "string",
      valueHint: "<text>",
      description: label("Match library name, ID or description", "按库名称、ID 或描述匹配"),
    },
  },
  usageArgs: "[flags]",
  notes: [MEMORY_WORKSPACE_NOTE],
  exampleArgs: ["--page 2 --page-size 10"],
  validate: validateFields,
  async run(ctx) {
    const flags = ctx.flags;

    await managementRequest<MemoryLibraryList>(
      ctx,
      "GET",
      memoryLibraryPath(),
      { query: { ...pageQuery(flags), keyword: flags.keyword } },
      (data, translate) => listText(data.memory_libraries, data.total, libraryText, translate),
    );
  },
});
