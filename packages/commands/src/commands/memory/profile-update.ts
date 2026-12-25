import {
  defineCommand,
  UsageError,
  memoryEndpoint,
  profileSchemaItemPath,
  type FlagsDef,
  type MemoryPlanVersion,
  type ProfileSchemaAttributeOperation,
  type ProfileSchemaUpdateRequest,
} from "bailian-cli-core";
import {
  MEMORY_LIBRARY_FLAG,
  MEMORY_WORKSPACE_NOTE,
  PLAN_VERSION_FLAG,
  EXTRACT_SCENE_FLAG,
  WORKSPACE_FLAG,
  assertAttributeFieldLengths,
  checkMemoryScopeLengths,
  checkProfileSchemaTextLengths,
  parseJsonArrayFlag,
} from "./shared.ts";

const PROFILE_UPDATE_FLAGS = {
  schemaId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Profile schema ID (required)",
      "zh-CN": "Profile Schema ID（必填）",
    },
    required: true,
  },
  name: {
    type: "string",
    valueHint: "<name>",
    description: { "en-US": "New schema name", "zh-CN": "新的 Schema 名称" },
  },
  description: {
    type: "string",
    valueHint: "<text>",
    description: { "en-US": "New schema description", "zh-CN": "新的 Schema 描述" },
  },
  attributesOperations: {
    type: "string",
    valueHint: "<json>",
    description: {
      "en-US": 'Attribute operations JSON array: [{"op":"add","name":"plan"}]',
      "zh-CN": '属性操作 JSON 数组：[{"op":"add","name":"plan"}]',
    },
  },
  ...PLAN_VERSION_FLAG,
  ...EXTRACT_SCENE_FLAG,
  ...MEMORY_LIBRARY_FLAG,
  ...WORKSPACE_FLAG,
} satisfies FlagsDef;

const VALID_OPS = ["add", "update", "delete"] as const;

/** Reject operation shapes the API would reject anyway, so the error stays local and precise. */
function validateOperations(operations: ProfileSchemaAttributeOperation[]): void {
  operations.forEach((operation, index) => {
    const position = `--attributes-operations[${index}]`;
    if (!VALID_OPS.includes(operation.op)) {
      throw new UsageError(`${position}.op must be one of ${VALID_OPS.join(" / ")}`);
    }
    if (operation.op === "add" && !operation.name) {
      throw new UsageError(`${position}.name is required when op is "add"`);
    }
    if (operation.op !== "add" && !operation.attribute_id) {
      throw new UsageError(`${position}.attribute_id is required when op is "${operation.op}"`);
    }
    if ("immutable" in operation) {
      throw new UsageError(
        `${position}.immutable is internal and is not supported by the CLI. / immutable 为内部参数，CLI 不支持。`,
      );
    }
    assertAttributeFieldLengths(position, operation);
  });
}

export default defineCommand({
  description: {
    "en-US": "Update a profile schema, extraction scene, or billing tier",
    "zh-CN": "更新画像模板、抽取场景或计费档位",
  },
  auth: "apiKey",
  usageArgs: "--schema-id <id> [flags]",
  flags: PROFILE_UPDATE_FLAGS,
  notes: [
    MEMORY_WORKSPACE_NOTE,
    {
      "en-US":
        "Attribute operations change the shared schema, not one user's profile values. An explicit delete operation removes an attribute definition; inspect the schema and use --dry-run before applying it.",
      "zh-CN":
        "属性操作修改共享模板，不是修改单个用户的画像值。显式 delete 操作会删除属性定义；请先查看模板并用 --dry-run 核对。",
    },
    {
      "en-US":
        'Each operation needs "op": add (requires name), update / delete (require attribute_id). Run `memory profile show` first to get attribute IDs.',
      "zh-CN":
        '每条操作必须带 "op"：add（需要 name）、update / delete（需要 attribute_id）。属性 ID 先用 `memory profile show` 查。',
    },
  ],
  exampleArgs: [
    {
      "en-US":
        '--schema-id schema_xxx --name "user_basic_v2" --base-url https://ws-example.cn-beijing.maas.aliyuncs.com',
      "zh-CN":
        '--schema-id schema_xxx --name "user_basic_v2" --base-url https://ws-example.cn-beijing.maas.aliyuncs.com',
    },
    {
      "en-US":
        '--schema-id schema_xxx --attributes-operations \'[{"op":"add","name":"plan","default_value":"free"},{"op":"delete","attribute_id":"attr_2"}]\'',
      "zh-CN":
        '--schema-id schema_xxx --attributes-operations \'[{"op":"add","name":"plan","default_value":"free"},{"op":"delete","attribute_id":"attr_2"}]\'',
    },
  ],
  validate: (flags) => {
    if (
      !flags.name &&
      flags.description === undefined &&
      !flags.attributesOperations &&
      !flags.planVersion &&
      !flags.extractScene
    )
      return "Provide --name, --description, --plan-version, --extract-scene, or --attributes-operations. / 请至少提供一个模板更新字段。";
    return checkMemoryScopeLengths(flags) ?? checkProfileSchemaTextLengths(flags) ?? undefined;
  },
  async run(ctx) {
    const { settings, flags } = ctx;

    const body: ProfileSchemaUpdateRequest = {};
    if (flags.name) body.name = flags.name;
    if (flags.description !== undefined) body.description = flags.description;
    if (flags.planVersion) body.plan_version = flags.planVersion as MemoryPlanVersion;
    if (flags.attributesOperations) {
      const operations = parseJsonArrayFlag<ProfileSchemaAttributeOperation>(
        "--attributes-operations",
        flags.attributesOperations,
      );
      validateOperations(operations);
      body.attributes_operations = operations;
    }
    if (flags.extractScene) body.extract_scene = flags.extractScene;
    if (flags.libraryId) body.memory_library_id = flags.libraryId;

    const format = settings.output;
    const url = memoryEndpoint(ctx.client, profileSchemaItemPath(flags.schemaId));

    if (settings.dryRun) {
      ctx.output.result({ endpoint: url, method: "PATCH", request: body });
      return;
    }

    const response = await ctx.client.requestJson<{ request_id: string }>({
      path: url,
      method: "PATCH",
      body,
    });

    ctx.output.result(
      response,
      format === "text"
        ? {
            text: ctx.localize({
              "en-US": `Profile schema ${flags.schemaId} updated.`,
              "zh-CN": `画像模板 ${flags.schemaId} 已更新。`,
            }),
          }
        : undefined,
    );
  },
});
