import { defineCommand, memoryProjectPath, type MemoryRule } from "bailian-cli-core";
import {
  label,
  managementRequest,
  projectId,
  validateFields,
  ruleDetailText,
} from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE, MEMORY_LIBRARY_FLAG } from "./shared.ts";

export default defineCommand({
  description: label("Get an extraction rule", "查看抽取规则"),
  auth: "apiKey",
  flags: { ...WORKSPACE_FLAG, ...MEMORY_LIBRARY_FLAG, projectId },
  usageArgs: "--project-id <id> [flags]",
  notes: [MEMORY_WORKSPACE_NOTE],
  exampleArgs: ["--library-id lib_xxx --project-id project_xxx"],
  validate: validateFields,
  async run(ctx) {
    const flags = ctx.flags;

    await managementRequest<MemoryRule>(
      ctx,
      "GET",
      memoryProjectPath(flags.projectId),
      { query: { memory_library_id: flags.libraryId } },
      ruleDetailText,
    );
  },
});
