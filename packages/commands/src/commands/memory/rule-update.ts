import {
  defineCommand,
  type MemoryRuleUpdate,
  memoryProjectPath,
  type MemoryRule,
} from "bailian-cli-core";
import { label, managementRequest, projectId, ruleText } from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE, MEMORY_LIBRARY_FLAG } from "./shared.ts";
import { ruleFields, instructionType, ruleBody, validateRule } from "./rule-fields.ts";

export default defineCommand({
  description: label("Update an extraction rule", "更新抽取规则"),
  auth: "apiKey",
  flags: {
    ...WORKSPACE_FLAG,
    ...MEMORY_LIBRARY_FLAG,
    projectId,
    ...ruleFields,
    instructionType: { ...instructionType, choices: ["default", "custom", ""] as const },
  },
  usageArgs: "--project-id <id> [flags]",
  notes: [MEMORY_WORKSPACE_NOTE],
  exampleArgs: ["--library-id lib_xxx --project-id project_xxx --auto-refresh false"],
  validate: (flags) => validateRule(flags, false),
  async run(ctx) {
    const flags = ctx.flags;
    const body: MemoryRuleUpdate = ruleBody(flags);
    await managementRequest<MemoryRule>(
      ctx,
      "PATCH",
      memoryProjectPath(flags.projectId),
      { body },
      ruleText,
    );
  },
});
