import {
  memoryEndpoint,
  type CommandContext,
  type FlagsDef,
  type LocalizedText,
  type MemoryLibrary,
  type MemoryRule,
  type MemoryEntity,
} from "bailian-cli-core";
import { buildQuery } from "../shared/params.ts";
import { resolveWorkspaceId, checkMemoryScopeLengths } from "./shared.ts";

export const label = (en: string, zh: string) => ({ "en-US": en, "zh-CN": zh });
export const nameFlag = {
  type: "string",
  valueHint: "<name>",
  description: label("Name (1–32 characters)", "名称（1–32 个字符）"),
} as const;
export const libraryId = {
  type: "string",
  required: true,
  valueHint: "<id>",
  description: label("Memory library ID (required)", "记忆库 ID（必填）"),
} as const;
export const projectId = {
  type: "string",
  required: true,
  valueHint: "<id>",
  description: label("Extraction rule ID (required)", "抽取规则 ID（必填）"),
} as const;
export const updateDescription = {
  type: "string",
  valueHint: "<text>",
  description: label(
    "Omit to keep the description, pass an empty string to clear it",
    "省略保留原描述，传空字符串可清空",
  ),
} as const;
export const memoryType = {
  type: "string",
  valueHint: "<type>",
  choices: ["observation", "skill"],
  description: label("Memory type: observation or skill", "记忆类型：observation 或 skill"),
} as const;
export const pageFlags = {
  page: {
    type: "number",
    valueHint: "<n>",
    description: label("Page number (1–2000)", "页码（1–2000）"),
  },
  pageSize: {
    type: "number",
    valueHint: "<n>",
    description: label("Results per page (1–100)", "每页结果数（1–100）"),
  },
} satisfies FlagsDef;

type CommonFields = {
  libraryId?: string;
  projectId?: string;
  entityId?: string;
  name?: string;
  description?: string;
  page?: number;
  pageSize?: number;
};
export function validateFields(
  flags: CommonFields,
  descriptionLimit = 128,
): LocalizedText | undefined {
  for (const [flag, value] of [
    ["--library-id", flags.libraryId],
    ["--project-id", flags.projectId],
    ["--entity-id", flags.entityId],
    ["--name", flags.name],
  ] as const) {
    if ((flag === "--library-id" || flag === "--project-id") && (value === "." || value === ".."))
      return label(flag + " cannot be a URL dot segment.", flag + " 不能是单点或双点路径段。");
    if (value !== undefined && !value.trim())
      return label(
        flag + " must contain a non-whitespace character.",
        flag + " 至少需要一个非空白字符。",
      );
  }
  if (flags.name !== undefined && Array.from(flags.name).length > 32)
    return label("--name accepts up to 32 characters.", "--name 最多 32 个字符。");
  if (flags.description !== undefined && Array.from(flags.description).length > descriptionLimit)
    return label(
      "--description accepts up to " + descriptionLimit + " characters.",
      "--description 最多 " + descriptionLimit + " 个字符。",
    );
  for (const [flag, value, max] of [
    ["--page", flags.page, 2000],
    ["--page-size", flags.pageSize, 100],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > max))
      return label(
        flag + " must be an integer from 1 to " + max + ".",
        flag + " 必须是 1 到 " + max + " 的整数。",
      );
  }
  return checkMemoryScopeLengths(flags);
}
export function pageQuery(flags: CommonFields) {
  return { page_num: flags.page, page_size: flags.pageSize };
}

type Context = Pick<CommandContext, "settings" | "identity" | "output" | "client" | "localize"> & {
  flags: { workspaceId?: string };
};
type Translate = Context["localize"];
export async function managementRequest<T>(
  ctx: Context,
  method: "GET" | "PATCH" | "POST" | "DELETE",
  path: string,
  options: { query?: Record<string, string | number | undefined>; body?: unknown },
  format: (data: T, translate: Translate) => string,
) {
  const endpoint = memoryEndpoint(resolveWorkspaceId(ctx), path) + buildQuery(options.query ?? {});
  if (ctx.settings.dryRun) {
    ctx.output.result({ method, endpoint, request: options.body });
    return;
  }
  const data = await ctx.client.requestJson<T & { request_id: string }>({
    method,
    path: endpoint,
    body: options.body,
  });
  ctx.output.result(
    data,
    ctx.settings.output === "text" ? { text: format(data, ctx.localize) } : undefined,
  );
}
function resourceRow(id: string, item: MemoryLibrary | MemoryRule, translate: Translate) {
  return [
    `[${id}] ${item.name}` + (item.is_default ? translate(label(" (default)", "（默认）")) : ""),
    item.description,
  ]
    .filter(Boolean)
    .join("\n  ");
}
function counts(pairs: [LocalizedText, number | undefined][], translate: Translate) {
  return pairs.flatMap(([key, value]) =>
    value === undefined ? [] : [translate(key) + " " + value],
  );
}
export function libraryText(item: MemoryLibrary, translate: Translate) {
  return [
    resourceRow(item.memory_library_id, item, translate),
    ...counts(
      [
        [label("Observations", "观察节点"), item.observation_count],
        [label("Skills", "技能节点"), item.skill_count],
        [label("Entities", "实体"), item.memory_entity_count],
        [label("Profiles", "画像"), item.user_profile_count],
      ],
      translate,
    ),
  ].join("\n");
}
export function ruleText(item: MemoryRule, translate: Translate) {
  return [resourceRow(item.project_id, item, translate), item.memory_type]
    .filter(Boolean)
    .join("\n  ");
}
export function ruleDetailText(item: MemoryRule, translate: Translate) {
  const fields: [LocalizedText, string | number | boolean | undefined][] = [
    [label("Library", "所属库"), item.memory_library_id],
    [label("Plan", "套餐"), item.plan_version],
    [label("Extraction scene", "抽取场景"), item.extract_scene],
    [label("Multimodal extraction", "多模态抽取"), item.support_multi_modal],
    [label("Instruction mode", "指令模式"), item.instruction_type],
    [label("Custom instruction", "自定义指令"), item.custom_instruction],
    [label("Expiration (days)", "有效期（天）"), item.expired_in_days],
    [label("Refresh on recall", "命中续期"), item.auto_refresh],
  ];
  return [
    ruleText(item, translate),
    ...fields.flatMap(([key, value]) =>
      value === undefined ? [] : [translate(key) + " " + value],
    ),
  ].join("\n");
}
export function entityText(item: MemoryEntity, translate: Translate) {
  return [
    `[${item.entity_id}] ${item.type}`,
    item.memory_library_id,
    item.created_time,
    item.updated_time,
    ...counts(
      [
        [label("Observations", "观察节点"), item.observation_count],
        [label("Skills", "技能节点"), item.skill_count],
        [label("Profiles", "画像"), item.profile_count],
      ],
      translate,
    ),
  ]
    .filter(Boolean)
    .join("\n  ");
}
export function listText<T>(
  rows: T[],
  total: number,
  format: (row: T, translate: Translate) => string,
  translate: Translate,
) {
  return [
    ...rows.map((row) => format(row, translate)),
    translate(label("Total", "总数")) + " " + total,
  ].join("\n");
}
