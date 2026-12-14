import type { FlagsDef, MemoryRuleUpdate, MemoryType, ParsedFlags } from "bailian-cli-core";
import { label, nameFlag, validateFields, updateDescription } from "./management.ts";
import { EXTRACT_SCENE_FLAG, PLAN_VERSION_FLAG } from "./shared.ts";

export const instructionType = {
  type: "string",
  valueHint: "<mode>",
  choices: ["default", "custom"],
  description: label("Extraction instruction mode", "抽取指令模式"),
} as const;
export const ruleFields = {
  name: nameFlag,
  description: updateDescription,
  ...PLAN_VERSION_FLAG,
  ...EXTRACT_SCENE_FLAG,
  supportMultiModal: {
    type: "boolean",
    valueHint: "<true|false>",
    description: label(
      "Enable multimodal observation extraction (pro, intelligent)",
      "启用多模态观察抽取（pro、intelligent）",
    ),
  },
  customInstruction: {
    type: "string",
    valueHint: "<text>",
    description: label(
      "Instruction for custom extraction. Pass an empty string to clear it on update",
      "自定义抽取指令，更新时传空字符串可清空",
    ),
  },
  expiredInDays: {
    type: "number",
    valueHint: "<days>",
    description: label(
      "Expiration in days (1–180, or -1 for never)",
      "有效期（1–180 天，-1 为永不过期）",
    ),
  },
  autoRefresh: {
    type: "boolean",
    valueHint: "<true|false>",
    description: label("Refresh expiration when a memory is recalled", "命中记忆时刷新过期时间"),
  },
} satisfies FlagsDef;
type RuleFlags = ParsedFlags<typeof ruleFields> & {
  libraryId?: string;
  projectId?: string;
  instructionType?: MemoryRuleUpdate["instruction_type"];
  memoryType?: MemoryType;
};

export function ruleBody(flags: RuleFlags): MemoryRuleUpdate {
  return {
    name: flags.name,
    description: flags.description,
    plan_version: flags.planVersion,
    extract_scene: flags.extractScene,
    instruction_type: flags.instructionType,
    custom_instruction: flags.customInstruction,
    expired_in_days: flags.expiredInDays,
    auto_refresh: flags.autoRefresh,
    support_multi_modal: flags.supportMultiModal,
    memory_library_id: flags.libraryId,
  };
}
export function validateRule(flags: RuleFlags, create: boolean) {
  const error = validateFields(flags, 512);
  if (error) return error;
  if (
    !create &&
    Object.entries(ruleBody(flags)).every(
      ([key, value]) => key === "memory_library_id" || value === undefined,
    )
  )
    return label("Provide at least one rule field to update.", "请至少提供一个规则更新字段。");
  if (
    flags.expiredInDays !== undefined &&
    flags.expiredInDays !== -1 &&
    (!Number.isInteger(flags.expiredInDays) || flags.expiredInDays < 1 || flags.expiredInDays > 180)
  )
    return label(
      "--expired-in-days must be 1–180 or -1.",
      "--expired-in-days 必须是 1–180 的整数或 -1。",
    );
  if (
    flags.memoryType === "skill" &&
    (flags.planVersion === "lite" ||
      flags.extractScene === "efficient" ||
      flags.instructionType === "custom")
  )
    return label(
      "Skill rules require pro, intelligent extraction and default instructions.",
      "skill 规则仅支持 pro、intelligent 和默认指令。",
    );
  if (flags.planVersion === "lite" && flags.extractScene === "intelligent")
    return label("Lite rules require efficient extraction.", "lite 规则仅支持 efficient。");
  if (
    flags.supportMultiModal &&
    (flags.memoryType === "skill" ||
      flags.planVersion === "lite" ||
      flags.extractScene === "efficient" ||
      (create && flags.extractScene !== "intelligent"))
  )
    return label(
      "Multimodal extraction requires an intelligent pro observation rule.",
      "多模态抽取仅支持 intelligent 场景的 pro 观察规则。",
    );
  return undefined;
}
