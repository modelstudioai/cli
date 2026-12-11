import {
  defineCommand,
  type MemoryRuleCreate,
  memoryProjectPath,
  type MemoryRule,
} from "bailian-cli-core";
import { label, managementRequest, memoryType, nameFlag, ruleText } from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE, MEMORY_LIBRARY_FLAG } from "./shared.ts";
import { ruleFields, instructionType, ruleBody, validateRule } from "./rule-fields.ts";

export default defineCommand({
  description: label("Create an extraction rule", "创建抽取规则"),
  auth: "apiKey",
  flags: {
    ...WORKSPACE_FLAG,
    ...MEMORY_LIBRARY_FLAG,
    ...ruleFields,
    instructionType,
    memoryType,
    name: { ...nameFlag, required: true },
    description: {
      type: "string",
      valueHint: "<text>",
      description: label(
        "Optional, recommended: describe the inputs and facts to extract",
        "可选，建议填写适用输入与抽取内容",
      ),
    },
  },
  usageArgs: "--name <name> [flags]",
  notes: [MEMORY_WORKSPACE_NOTE],
  exampleArgs: [
    label(
      '--library-id lib_xxx --name preferences --description "Extract travel preferences from booking requests"',
      '--library-id lib_xxx --name preferences --description "从订票对话中抽取旅客偏好"',
    ),
  ],
  validate: (flags) => validateRule(flags, true),
  async run(ctx) {
    const flags = ctx.flags;
    const body: MemoryRuleCreate = {
      ...ruleBody(flags),
      name: flags.name,
      memory_type: flags.memoryType,
    };
    await managementRequest<MemoryRule>(ctx, "POST", memoryProjectPath(), { body }, ruleText);
  },
});
