import {
  CONSOLE_AUTH_FLAGS,
  UsageError,
  commandRef,
  defineCommand,
  renderCommandText,
  type LocalizedText,
  type CommandContext,
} from "bailian-cli-core";

// Accept legacy invocations, including Console flags, without resolving credentials.
// The OpenAPI replacements have different time windows, metrics and output shapes.
const legacyFlags = {
  ...CONSOLE_AUTH_FLAGS,
  days: {
    type: "string",
    valueHint: "<days>",
    description: { "en-US": "Legacy day count", "zh-CN": "旧版查询天数" },
  },
} as const;

const overview = commandRef("usage overview --workspace-id <id>");
const models = commandRef("usage models --workspace-id <id>");
const quota = commandRef("benefit free-tier");
const statsGuide = {
  "en-US": `This command is retired. For totals use \`${overview}\`. For model rows use \`${models}\` with --model or --model-category. Both require OpenAPI credentials.`,
  "zh-CN": `此命令已停用。查合计请用 \`${overview}\`，查模型明细请用 \`${models}\` 并按需传入 --model 或 --model-category。两者均需 OpenAPI 凭证。`,
};
const summaryGuide = {
  "en-US": `This command is retired. Query usage with \`${overview}\` (OpenAPI) and free quota with \`${quota}\` (Console).`,
  "zh-CN": `此命令已停用。查用量请用 \`${overview}\`（OpenAPI），查免费额度请用 \`${quota}\`（Console）。`,
};

function migration(guide: LocalizedText) {
  return {
    auth: "none" as const,
    offline: true,
    notes: [guide],
    async run({ localize, identity }: CommandContext) {
      throw new UsageError(renderCommandText(localize(guide), identity));
    },
  };
}

export const usageStats = defineCommand({
  ...migration(statsGuide),
  description: {
    "en-US": "[Retired] Use usage overview or usage models",
    "zh-CN": "[已停用] 请用 usage overview 或 usage models",
  },
  flags: {
    ...legacyFlags,
    model: {
      type: "string",
      valueHint: "<model>",
      description: { "en-US": "Legacy model filter", "zh-CN": "旧版模型筛选" },
    },
    type: {
      type: "string",
      valueHint: "<type>",
      description: { "en-US": "Legacy model type", "zh-CN": "旧版模型类型" },
    },
  },
});

export const usageSummary = defineCommand({
  ...migration(summaryGuide),
  description: {
    "en-US": "[Retired] Use usage overview and benefit free-tier",
    "zh-CN": "[已停用] 请分别使用 usage overview 和 benefit free-tier",
  },
  flags: legacyFlags,
});
