import {
  readTextFromPathOrStdin,
  parseVocabularyEntries,
  UsageError,
  type FlagsDef,
  type ParsedFlags,
  type VocabularyEntry,
} from "bailian-cli-core";

/** Shared --id flag for get / update / delete. */
export const VOCABULARY_ID_FLAG = {
  id: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Hot-word vocabulary ID (required)",
      "zh-CN": "热词表 ID（必填）",
    },
    required: true,
  },
} satisfies FlagsDef;

/** Shared hot-word body flags for create / update. */
export const VOCABULARY_BODY_FLAGS = {
  words: {
    type: "string",
    valueHint: "<json>",
    description: {
      "en-US":
        "JSON word-to-weight map, e.g. '{\"Fendouzhe\":4}', or an API entry array for per-entry lang. Use weights 1–5 (4 recommended) or weight 50 for super hot words on supported Qwen-Audio-ASR models. Alternatively, use --words-file",
      "zh-CN":
        "热词 JSON 对象「热词→权重」，例如 '{\"奋斗者\":4}'。逐条指定语言时可传 API 条目数组。权重为 1–5（推荐 4），支持超级热词的 Qwen-Audio-ASR 模型还可使用权重 50。也可使用 --words-file",
    },
  },
  wordsFile: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "JSON file with the hot words (use - for stdin)",
      "zh-CN": "包含热词的 JSON 文件（使用 - 从 stdin 读取）",
    },
  },
  lang: {
    type: "string",
    valueHint: "<code>",
    description: {
      "en-US":
        "Language code applied to every hot word when using object form (optional; ignored for array form). Paraformer: zh/en/ja/yue/ko/de/fr/ru; Fun-ASR: zh/en/ja",
      "zh-CN":
        "对象形态时应用到所有热词的语言代码（选填；数组形态忽略）。Paraformer 支持 zh/en/ja/yue/ko/de/fr/ru；Fun-ASR 支持 zh/en/ja",
    },
  },
} satisfies FlagsDef;

type VocabularySourceFlags = ParsedFlags<typeof VOCABULARY_BODY_FLAGS>;

/** Cross-flag validation for --words / --words-file. */
export function validateVocabularySource(flags: VocabularySourceFlags): string | undefined {
  if (!flags.words && !flags.wordsFile) {
    return "Provide --words or --words-file.";
  }
  if (flags.words && flags.wordsFile) {
    return "Use either --words or --words-file, not both.";
  }
  if (!flags.words) {
    return undefined;
  }
  try {
    parseVocabularyEntries(flags.words, flags.lang);
  } catch (error) {
    if (error instanceof UsageError) {
      return error.message;
    }
    throw error;
  }
  return undefined;
}

/** Read and parse vocabulary entries from flag or file. */
export function readVocabularyEntries(flags: VocabularySourceFlags): VocabularyEntry[] {
  const raw = flags.wordsFile ? readTextFromPathOrStdin(flags.wordsFile) : (flags.words as string);
  return parseVocabularyEntries(raw, flags.lang);
}

/** Shared notes covering account limits and silent-failure pitfalls. */
export const VOCABULARY_LIMIT_NOTES = [
  {
    "en-US":
      "Each account can have up to 50 precompiled vocabularies across all models. Wait at least 5 minutes between updates. See improve-asr-accuracy for full limits.",
    "zh-CN":
      "每个账号的所有模型共用 50 个预编译热词表的额度。两次更新间隔至少 5 分钟。完整限制见 improve-asr-accuracy。",
  },
  {
    "en-US":
      "Hot-word vocabularies are not supported in Singapore sub-workspaces; the server error is passed through as-is.",
    "zh-CN": "新加坡子业务空间不支持热词表；服务端错误会原样透传。",
  },
  {
    "en-US":
      "Each vocabulary can contain up to 50 super hot words (weight 50). Check precompiled vocabulary support for your model and region. For qwen-audio-4-asr, use instant hot words with speech recognize --vocabulary.",
    "zh-CN":
      "每个热词表最多包含 50 个超级热词（权重 50）。请确认目标模型和地域支持预编译热词。qwen-audio-4-asr 请用 speech recognize --vocabulary 传入即时热词。",
  },
] as const;
