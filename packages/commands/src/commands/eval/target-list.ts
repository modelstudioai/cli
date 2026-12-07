import {
  DEPLOYED_MODELS_API,
  FOUNDATION_MODELS_API,
  GRADER_API,
  SCENARIO_CHOICES,
  emitJson,
  evalConsole,
  evalPreview,
  graderRequest,
  PAGE_FLAGS,
  NAME_FLAG,
  recordsOf,
  defineEvalCommand,
  validatePageFlags,
} from "./shared.ts";
import {
  OFFICIAL_TARGET_PAGE_SIZE,
  SCENARIO_CAPABILITIES,
  listDeployedTargets,
  listOfficialTargets,
  officialTargetsRequest,
} from "./task-shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "List models eligible for evaluation, or available judge models",
    "zh-CN": "列出可评测的模型，或可用的裁判模型",
  },
  usageArgs:
    "[--source official|deployed] [--scenario <scenario>] [--capability judge-score|judge-classify] [--name <name>] [--page <n>] [--page-size <n>]",
  flags: {
    source: {
      type: "string",
      valueHint: "<source>",
      choices: ["official", "deployed"] as const,
      description: {
        "en-US":
          "official: server-paged foundation models; deployed: up to 100 deployed models, not paged; omit to merge both",
        "zh-CN":
          "official 为服务端分页的官方模型；deployed 为最多 100 条的已部署模型，不分页；省略时合并两类",
      },
    },
    scenario: {
      type: "string",
      valueHint: "<scenario>",
      choices: SCENARIO_CHOICES,
      description: {
        "en-US": "Only models whose capabilities match this evaluation scenario",
        "zh-CN": "仅返回能力匹配该评测场景的模型",
      },
    },
    capability: {
      type: "string",
      valueHint: "<capability>",
      choices: ["judge-score", "judge-classify"] as const,
      description: {
        "en-US":
          "List judge models for LLM dimensions instead of evaluation targets; ignores --source",
        "zh-CN": "改为查询大模型维度可用的裁判模型；忽略 --source",
      },
    },
    ...NAME_FLAG,
    ...PAGE_FLAGS,
  },
  exampleArgs: [
    "--scenario text-generation",
    "--source deployed",
    "--capability judge-score",
    "--name qwen --page 1 --page-size 20",
  ],
  notes: [
    {
      "en-US":
        "Deployed models are fetched once (up to 100) and only those with supportEval=true are returned, like the console. Official models are paged by the server with --page/--page-size (at most 50 per page).",
      "zh-CN":
        "已部署模型一次拉取最多 100 条，仅保留 supportEval=true 的项，与控制台一致；官方模型由服务端按 --page/--page-size 分页（每页最多 50 条）。",
    },
  ],
  validate(flags) {
    const pageError = validatePageFlags(flags, OFFICIAL_TARGET_PAGE_SIZE);
    if (pageError) return pageError;
    if (flags.capability !== undefined && flags.source !== undefined) {
      return {
        "en-US": "--capability cannot be combined with --source.",
        "zh-CN": "--capability 不能与 --source 同时使用。",
      };
    }
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const page = flags.page ?? 1;
    const pageSize = flags.pageSize ?? 10;
    const capabilities = flags.scenario ? SCENARIO_CAPABILITIES[flags.scenario] : undefined;

    if (flags.capability !== undefined) {
      const graderType = flags.capability === "judge-score" ? "score_model" : "label_model";
      const data = graderRequest(settings.workspaceId, { reqDTO: { graderType } });
      if (settings.dryRun) {
        emitJson(ctx, evalPreview(settings, GRADER_API.listModels, data));
        return;
      }
      const payload = await evalConsole(ctx.client, GRADER_API.listModels, data);
      emitJson(ctx, { graderType, models: recordsOf(payload) });
      return;
    }

    if (flags.source !== "official") {
      const request = {
        input: { modelType: "TM", page: 1, itemsPerPage: 100, supports: { eval: true } },
      };
      if (settings.dryRun) {
        emitJson(ctx, evalPreview(settings, DEPLOYED_MODELS_API, request));
        return;
      }
      const deployed = await listDeployedTargets(ctx.client, capabilities);
      if (flags.source === "deployed") {
        emitJson(ctx, deployed);
        return;
      }
      const official = await listOfficialTargets(ctx.client, {
        page,
        pageSize,
        name: flags.name,
        capabilities,
      });
      emitJson(ctx, { official, deployed });
      return;
    }

    const request = officialTargetsRequest({ page, pageSize, name: flags.name, capabilities });
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, FOUNDATION_MODELS_API, request));
      return;
    }
    emitJson(
      ctx,
      await listOfficialTargets(ctx.client, { page, pageSize, name: flags.name, capabilities }),
    );
  },
});
