import { defineCommand, memoryProjectPath } from "bailian-cli-core";
import { label, managementRequest, libraryId, projectId, validateFields } from "./management.ts";
import { WORKSPACE_FLAG, MEMORY_WORKSPACE_NOTE } from "./shared.ts";

const riskMessage = label(
  "Permanently delete this extraction project and its deletable memory nodes.",
  "永久删除该抽取项目及其下可删除的记忆节点。",
);

export default defineCommand({
  description: label("Delete an extraction rule", "删除抽取规则"),
  auth: "apiKey",
  risk: { level: "high", message: riskMessage },
  flags: { ...WORKSPACE_FLAG, libraryId, projectId },
  usageArgs: "--library-id <id> --project-id <id> [flags]",
  notes: [MEMORY_WORKSPACE_NOTE, riskMessage],
  exampleArgs: ["--library-id lib_xxx --project-id project_xxx --yes"],
  validate: validateFields,
  async run(ctx) {
    const flags = ctx.flags;

    await managementRequest<{ request_id: string }>(
      ctx,
      "DELETE",
      memoryProjectPath(flags.projectId),
      { query: { memory_library_id: flags.libraryId } },
      (_data, translate) =>
        translate(label("Deleted rule " + flags.projectId, "已删除抽取规则 " + flags.projectId)),
    );
  },
});
