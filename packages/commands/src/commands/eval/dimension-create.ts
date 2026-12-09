import {
  DIMENSION_DESCRIPTION_FLAG,
  DIMENSION_GRADER_TYPES,
  DIMENSION_TYPE_FLAGS,
  DIMENSION_TYPE_REQUIRED_FLAG,
  type DimensionSpec,
  applyTemplateDefaults,
  buildCreateGraderGroupRequest,
  specFromFlags,
  validateDimensionFlags,
} from "./dimension-config.ts";
import {
  CONFIG_FILE_FLAG,
  GRADER_API,
  nameInputFlag,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  findGraderTemplate,
  graderRequest,
  readConfigRecord,
  validateNameFlag,
} from "./shared.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default defineEvalCommand({
  description: {
    "en-US": "Create a dimension group with its first draft version",
    "zh-CN": "创建维度组及其首个草稿版本",
  },
  usageArgs:
    "--name <name> --type <type> [type options] [--template-code <code>] [--config-file <json|path|@file>] [--description <text>]",
  flags: {
    ...nameInputFlag("Dimension group name (max 50 characters)", "维度组名称（最多 50 字符）"),
    ...DIMENSION_TYPE_REQUIRED_FLAG,
    ...DIMENSION_TYPE_FLAGS,
    ...DIMENSION_DESCRIPTION_FLAG,
    templateCode: {
      type: "string",
      valueHint: "<code>",
      description: {
        "en-US":
          "Start from a preset template's graderConfig; explicit options override its fields",
        "zh-CN": "以预置模板的 graderConfig 打底；显式选项覆盖同名字段",
      },
    },
    ...CONFIG_FILE_FLAG,
  },
  exampleArgs: [
    '--name answer-quality --type llm-score --judge-target-id qwen-plus --prompt "Rate the answer." --min-score 0 --max-score 5 --pass-threshold 3',
    '--name useful --type llm-classify --judge-target-id qwen-plus --prompt "Is it useful?" --pass-labels "Yes" --fail-labels "No"',
    '--name manual-quality --type manual --pass-labels "优秀,可用" --fail-labels "不可用"',
    `--name exact --type rule --code "def grade(completion, output): return 1 if completion.strip() == output.strip() else 0" --min-score 0 --max-score 1 --pass-threshold 1`,
  ],
  notes: [
    {
      "en-US":
        "Only llm-score (score_model), llm-classify (label_model), rule (rule_script) and manual can be created. The new version is a DRAFT; run dimension publish to release it.",
      "zh-CN":
        "仅可创建 llm-score（score_model）、llm-classify（label_model）、rule（rule_script）和 manual。新版本为草稿（DRAFT），需执行 dimension publish 发布。",
    },
    {
      "en-US":
        "--config-file accepts either a full request object {name, description, graderType, graderConfig, paramsSamples} or a bare graderConfig; explicit options override the same-named fields. dry-run does not fetch the template, so the preview shows explicit options only.",
      "zh-CN":
        "--config-file 可为完整请求对象 {name, description, graderType, graderConfig, paramsSamples} 或单独的 graderConfig；显式选项覆盖同名字段。dry-run 不请求模板，预览仅含显式选项。",
    },
  ],
  validate(flags) {
    const nameError = validateNameFlag(flags);
    if (nameError) return nameError;
    return validateDimensionFlags(flags);
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const { type, configFile, templateCode, ...rest } = flags;
    const graderType = DIMENSION_GRADER_TYPES[type];
    const spec = specFromFlags(rest, graderType);
    let baseConfig: Record<string, unknown> | undefined;

    if (configFile !== undefined) {
      const config = readConfigRecord(configFile, "--config-file");
      if (isRecord(config.graderConfig)) {
        baseConfig = config.graderConfig;
        if (spec.description === undefined && typeof config.description === "string") {
          spec.description = config.description;
        }
      } else {
        baseConfig = config;
      }
    }

    if (settings.dryRun) {
      emitJson(ctx, {
        ...evalPreview(
          settings,
          GRADER_API.createGroup,
          graderRequest(settings.workspaceId, buildRequest(spec, baseConfig)),
        ),
        ...(templateCode !== undefined ? { template_code: templateCode } : {}),
      });
      return;
    }

    if (templateCode !== undefined) {
      const template = await findGraderTemplate(ctx.client, settings.workspaceId, templateCode, [
        graderType,
      ]);
      baseConfig = isRecord(template.graderConfig) ? template.graderConfig : {};
      applyTemplateDefaults(spec, baseConfig);
    }

    const data = graderRequest(settings.workspaceId, buildRequest(spec, baseConfig));
    emitJson(ctx, await evalConsole(ctx.client, GRADER_API.createGroup, data));
  },
});

function buildRequest(spec: DimensionSpec, baseConfig?: Record<string, unknown>) {
  return buildCreateGraderGroupRequest(spec, baseConfig);
}
