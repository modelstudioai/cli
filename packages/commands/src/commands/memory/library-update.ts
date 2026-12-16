import {
  defineCommand,
  type MemoryLibraryUpdate,
  memoryLibraryPath,
  type MemoryLibrary,
} from "bailian-cli-core";
import {
  label,
  managementRequest,
  libraryId,
  updateDescription,
  nameFlag,
  validateFields,
  libraryText,
} from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE } from "./shared.ts";

export default defineCommand({
  description: label("Update a memory library", "更新记忆库"),
  auth: "apiKey",
  flags: { ...WORKSPACE_FLAG, libraryId, description: updateDescription, name: nameFlag },
  usageArgs: "--library-id <id> [flags]",
  notes: [MEMORY_WORKSPACE_NOTE],
  exampleArgs: ["--library-id lib_xxx --name travel_v2"],
  validate: (flags) =>
    validateFields(flags) ??
    (flags.name === undefined && flags.description === undefined
      ? label("Provide --name or --description.", "请提供 --name 或 --description。")
      : undefined),
  async run(ctx) {
    const flags = ctx.flags;
    const body: MemoryLibraryUpdate = { name: flags.name, description: flags.description };
    await managementRequest<MemoryLibrary>(
      ctx,
      "PATCH",
      memoryLibraryPath(flags.libraryId),
      { body },
      libraryText,
    );
  },
});
