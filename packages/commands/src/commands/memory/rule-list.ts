import { defineCommand, memoryProjectPath, type MemoryRuleList } from "bailian-cli-core";
import {
  label,
  managementRequest,
  pageFlags,
  pageQuery,
  listText,
  memoryType,
  validateFields,
  ruleText,
} from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE, MEMORY_LIBRARY_FLAG } from "./shared.ts";

export default defineCommand({
  description: label("List extraction rules", "列出抽取规则"),
  auth: "apiKey",
  flags: { ...WORKSPACE_FLAG, ...MEMORY_LIBRARY_FLAG, ...pageFlags, memoryType },
  usageArgs: "[flags]",
  notes: [MEMORY_WORKSPACE_NOTE],
  exampleArgs: ["--library-id lib_xxx --page 2 --page-size 10"],
  validate: validateFields,
  async run(ctx) {
    const flags = ctx.flags;

    await managementRequest<MemoryRuleList>(
      ctx,
      "GET",
      memoryProjectPath(),
      {
        query: {
          ...pageQuery(flags),
          memory_library_id: flags.libraryId,
          memory_type: flags.memoryType,
        },
      },
      (data, translate) => listText(data.memory_projects, data.total, ruleText, translate),
    );
  },
});
