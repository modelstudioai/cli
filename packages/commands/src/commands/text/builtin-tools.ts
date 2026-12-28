import type { ChatRequest, LocalizedText } from "bailian-cli-core";

export const BUILTIN_TOOL_NAMES = [
  "web_search",
  "web_extractor",
  "code_interpreter",
  "web_search_image",
  "image_search",
] as const;

export type BuiltinToolName = (typeof BUILTIN_TOOL_NAMES)[number];

export type BuiltinChatSupport = "map" | "reject";

export interface BuiltinToolSpec {
  name: BuiltinToolName;
  chat: BuiltinChatSupport;
  /** Tools auto-injected on Responses when this tool is selected via --builtin-tool. */
  autoAdd?: readonly BuiltinToolName[];
  requiresImage?: boolean;
}

export const BUILTIN_TOOL_SPECS: Record<BuiltinToolName, BuiltinToolSpec> = {
  web_search: { name: "web_search", chat: "map" },
  web_extractor: {
    name: "web_extractor",
    chat: "reject",
    autoAdd: ["web_search"],
  },
  code_interpreter: { name: "code_interpreter", chat: "map" },
  web_search_image: { name: "web_search_image", chat: "reject" },
  image_search: { name: "image_search", chat: "reject", requiresImage: true },
};

const BUILTIN_TOOL_NAME_SET = new Set<string>(BUILTIN_TOOL_NAMES);

export function isBuiltinToolName(value: string): value is BuiltinToolName {
  return BUILTIN_TOOL_NAME_SET.has(value);
}

/** Deduplicate while preserving first-seen order. */
export function dedupeBuiltinTools(names: string[] | undefined): BuiltinToolName[] {
  if (!names || names.length === 0) return [];
  const selected: BuiltinToolName[] = [];
  const seen = new Set<BuiltinToolName>();
  for (const name of names) {
    if (!isBuiltinToolName(name) || seen.has(name)) continue;
    seen.add(name);
    selected.push(name);
  }
  return selected;
}

export function builtinRequiresImage(tools: readonly BuiltinToolName[]): boolean {
  return tools.some((toolName) => BUILTIN_TOOL_SPECS[toolName].requiresImage);
}

export function builtinWantsThinking(tools: readonly BuiltinToolName[]): boolean {
  return tools.includes("web_extractor") || tools.includes("code_interpreter");
}

function customToolTypes(customTools: Array<Record<string, unknown>>): Set<string> {
  const types = new Set<string>();
  for (const tool of customTools) {
    if (typeof tool.type === "string") types.add(tool.type);
  }
  return types;
}

/**
 * --tool path does not auto-add companions. Reject bare web_extractor without web_search
 * unless --builtin-tool already supplies extractor (which auto-adds search) or search.
 */
export function validateWebExtractorCompanion(
  builtinTools: readonly BuiltinToolName[],
  customTools: Array<Record<string, unknown>>,
): LocalizedText | undefined {
  const customTypes = customToolTypes(customTools);
  const customHasExtractor = customTypes.has("web_extractor");
  if (!customHasExtractor) return undefined;

  // --builtin-tool web_extractor auto-adds web_search in mergeResponsesTools.
  if (builtinTools.includes("web_extractor")) return undefined;

  const hasSearch = builtinTools.includes("web_search") || customTypes.has("web_search");
  if (hasSearch) return undefined;

  return {
    "en-US":
      '--tool {"type":"web_extractor"} requires an explicit web_search tool (or use --builtin-tool web_extractor, which auto-adds web_search). The --tool path does not auto-add companions.',
    "zh-CN":
      '--tool {"type":"web_extractor"} 需要同时提供 web_search（或改用 --builtin-tool web_extractor，它会自动补 web_search）。--tool 路径不会自动补齐依赖工具。',
  };
}

export interface BuiltinToolFlagState {
  api: "chat" | "responses";
  builtinTools: BuiltinToolName[];
  enableSearch?: boolean;
  enableThinking?: boolean;
  batch?: boolean;
  prime?: boolean;
  hasImageFlag?: boolean;
  hasMessagesFile?: boolean;
}

export function validateBuiltinToolFlags(state: BuiltinToolFlagState): LocalizedText | undefined {
  const { api, builtinTools } = state;
  if (builtinTools.length === 0) return undefined;

  if (api === "chat") {
    for (const toolName of builtinTools) {
      if (BUILTIN_TOOL_SPECS[toolName].chat === "reject") {
        return {
          "en-US": `--builtin-tool ${toolName} requires --api responses.`,
          "zh-CN": `--builtin-tool ${toolName} 需要 --api responses。`,
        };
      }
    }
  }

  if (state.batch) {
    const disallowed = builtinTools.filter((toolName) => toolName !== "web_search");
    if (disallowed.length > 0) {
      return {
        "en-US": `--batch only supports --builtin-tool web_search (got ${disallowed.join(", ")}).`,
        "zh-CN": `--batch 仅支持 --builtin-tool web_search（收到 ${disallowed.join(", ")}）。`,
      };
    }
  }

  if (state.prime) {
    const disallowed = builtinTools.filter(
      (toolName) => toolName !== "web_search" && toolName !== "code_interpreter",
    );
    if (disallowed.length > 0) {
      return {
        "en-US": `--prime only supports --builtin-tool web_search or code_interpreter (got ${disallowed.join(", ")}).`,
        "zh-CN": `--prime 仅支持 --builtin-tool web_search 或 code_interpreter（收到 ${disallowed.join(", ")}）。`,
      };
    }
  }

  if (api === "chat" && builtinTools.includes("web_search") && state.enableSearch === false) {
    return {
      "en-US":
        "--builtin-tool web_search conflicts with --enable-search false. Remove one of them.",
      "zh-CN": "--builtin-tool web_search 与 --enable-search false 冲突。请移除其中一个。",
    };
  }

  if (
    api === "chat" &&
    builtinTools.includes("code_interpreter") &&
    state.enableThinking === false
  ) {
    return {
      "en-US":
        "--builtin-tool code_interpreter conflicts with --enable-thinking false. Code interpreter requires thinking mode.",
      "zh-CN":
        "--builtin-tool code_interpreter 与 --enable-thinking false 冲突。代码解释器需要思考模式。",
    };
  }

  if (api === "chat" && builtinTools.includes("code_interpreter") && state.batch) {
    return {
      "en-US":
        "--builtin-tool code_interpreter requires streaming and cannot combine with --batch.",
      "zh-CN": "--builtin-tool code_interpreter 需要流式输出，不能与 --batch 同用。",
    };
  }

  if (builtinRequiresImage(builtinTools) && !state.hasImageFlag && !state.hasMessagesFile) {
    return {
      "en-US":
        "--builtin-tool image_search requires --image or a --messages-file that already contains input_image.",
      "zh-CN":
        "--builtin-tool image_search 需要 --image，或在 --messages-file 中提供含 input_image 的消息。",
    };
  }

  return undefined;
}

export function parseCustomTools(
  toolValues: string[] | undefined,
  readFile: (path: string) => string,
) {
  if (!toolValues || toolValues.length === 0) return [] as Array<Record<string, unknown>>;
  return toolValues.map((toolValue) => {
    try {
      return JSON.parse(toolValue) as Record<string, unknown>;
    } catch {
      const raw = readFile(toolValue);
      return JSON.parse(raw) as Record<string, unknown>;
    }
  });
}

/**
 * Merge builtin tool types with custom --tool JSON.
 * Builtin entries come first. Only builtin types may be overridden by a custom object
 * of the same type; all other custom tools are appended in original order (including
 * multiple `{type:"function"}` entries).
 * Companion auto-add applies only to --builtin-tool selections, not to --tool.
 */
export function mergeResponsesTools(
  builtinTools: readonly BuiltinToolName[],
  customTools: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const expanded: BuiltinToolName[] = [];
  const seen = new Set<BuiltinToolName>();
  for (const toolName of builtinTools) {
    for (const autoAdd of BUILTIN_TOOL_SPECS[toolName].autoAdd ?? []) {
      if (!seen.has(autoAdd)) {
        seen.add(autoAdd);
        expanded.push(autoAdd);
      }
    }
    if (!seen.has(toolName)) {
      seen.add(toolName);
      expanded.push(toolName);
    }
  }

  const expandedSet = new Set<string>(expanded);
  const customOverrideByBuiltinType = new Map<string, Record<string, unknown>>();
  const passthroughCustomTools: Array<Record<string, unknown>> = [];
  for (const tool of customTools) {
    const toolType = typeof tool.type === "string" ? tool.type : undefined;
    // Only consume a custom tool as an override when that builtin was selected
    // (or auto-added). Otherwise keep it in original order as passthrough.
    if (toolType && isBuiltinToolName(toolType) && expandedSet.has(toolType)) {
      customOverrideByBuiltinType.set(toolType, tool);
      continue;
    }
    passthroughCustomTools.push(tool);
  }

  const merged: Array<Record<string, unknown>> = [];
  for (const toolName of expanded) {
    const custom = customOverrideByBuiltinType.get(toolName);
    merged.push(custom ?? { type: toolName });
  }
  merged.push(...passthroughCustomTools);
  return merged;
}

export interface ApplyChatBuiltinResult {
  forceStream: boolean;
}

/** Apply Chat Completions mappings for supported builtin tools. */
export function applyChatBuiltinTools(
  body: ChatRequest,
  builtinTools: readonly BuiltinToolName[],
  flags: { enableSearch?: boolean; enableThinking?: boolean },
): ApplyChatBuiltinResult {
  let forceStream = false;

  if (builtinTools.includes("web_search") && flags.enableSearch === undefined) {
    body.enable_search = true;
  }

  if (builtinTools.includes("code_interpreter")) {
    body.enable_code_interpreter = true;
    forceStream = true;
    if (flags.enableThinking === undefined) {
      body.enable_thinking = true;
    }
  }

  return { forceStream };
}

/** Ensure Responses thinking defaults for tools that officially recommend it. */
export function applyResponsesThinkingDefault(
  body: { enable_thinking?: boolean },
  builtinTools: readonly BuiltinToolName[],
  enableThinking: boolean | undefined,
): void {
  if (enableThinking !== undefined) return;
  if (!builtinWantsThinking(builtinTools)) return;
  body.enable_thinking = true;
}
