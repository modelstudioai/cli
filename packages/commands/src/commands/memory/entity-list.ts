import { defineCommand, memoryEntitiesPath, type MemoryEntityList } from "bailian-cli-core";
import {
  label,
  managementRequest,
  pageFlags,
  pageQuery,
  listText,
  validateFields,
  entityText,
} from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE, MEMORY_LIBRARY_FLAG } from "./shared.ts";

export default defineCommand({
  description: label("List memory entities", "列出记忆实体"),
  auth: "apiKey",
  flags: {
    ...WORKSPACE_FLAG,
    ...MEMORY_LIBRARY_FLAG,
    ...pageFlags,
    keyword: {
      type: "string",
      valueHint: "<text>",
      description: label("Match part of the entity ID", "按实体 ID 部分匹配"),
    },
    entityType: {
      type: "string",
      valueHint: "<type>",
      choices: ["user"] as const,
      description: label("Entity type (user)", "实体类型（user）"),
    },
  },
  usageArgs: "[flags]",
  notes: [MEMORY_WORKSPACE_NOTE],
  exampleArgs: ["--library-id lib_xxx --page 2 --page-size 10"],
  validate: validateFields,
  async run(ctx) {
    const flags = ctx.flags;

    await managementRequest<MemoryEntityList>(
      ctx,
      "GET",
      memoryEntitiesPath(),
      {
        query: {
          ...pageQuery(flags),
          keyword: flags.keyword,
          entity_type: flags.entityType,
          memory_library_id: flags.libraryId,
        },
      },
      (data, translate) => listText(data.memory_entities, data.total, entityText, translate),
    );
  },
});
