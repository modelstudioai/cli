import {
  defineCommand,
  type MemoryLibraryCreate,
  memoryLibraryPath,
  type MemoryLibrary,
} from "bailian-cli-core";
import { label, managementRequest, nameFlag, validateFields, libraryText } from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE } from "./shared.ts";

export default defineCommand({
  description: label("Create a memory library", "创建记忆库"),
  auth: "apiKey",
  flags: {
    ...WORKSPACE_FLAG,
    name: { ...nameFlag, required: true },
    description: {
      type: "string",
      valueHint: "<text>",
      description: label(
        "Optional, recommended: describe the business purpose and data scope",
        "可选，建议填写业务用途与数据范围",
      ),
    },
  },
  usageArgs: "--name <name> [flags]",
  notes: [MEMORY_WORKSPACE_NOTE],
  exampleArgs: [
    label(
      '--name travel --description "Travel assistant passenger preferences"',
      '--name travel --description "行程助手的旅客偏好"',
    ),
  ],
  validate: validateFields,
  async run(ctx) {
    const flags = ctx.flags;
    const body: MemoryLibraryCreate = { name: flags.name, description: flags.description };
    await managementRequest<MemoryLibrary>(ctx, "POST", memoryLibraryPath(), { body }, libraryText);
  },
});
