import { defineCommand, memoryEntityPath, type MemoryEntity } from "bailian-cli-core";
import { label, managementRequest, libraryId, validateFields, entityText } from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE } from "./shared.ts";

export default defineCommand({
  description: label("Get a memory entity", "查看记忆实体"),
  auth: "apiKey",
  flags: {
    ...WORKSPACE_FLAG,
    libraryId,
    entityId: {
      type: "string",
      required: true,
      valueHint: "<id>",
      description: label("Entity ID", "实体 ID"),
    },
  },
  usageArgs: "--library-id <id> --entity-id <id> [flags]",
  notes: [MEMORY_WORKSPACE_NOTE],
  exampleArgs: ["--library-id lib_xxx --entity-id user_xxx"],
  validate: validateFields,
  async run(ctx) {
    const flags = ctx.flags;

    await managementRequest<MemoryEntity>(
      ctx,
      "GET",
      memoryEntityPath(),
      { query: { memory_library_id: flags.libraryId, entity_id: flags.entityId } },
      entityText,
    );
  },
});
