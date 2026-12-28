import { WORKSPACE_FLAG, workspaceApiSite } from "../shared/workspace.ts";
import { defineSkillCommand } from "./update-check.ts";
import { BailianError, type CommandContext } from "bailian-cli-core";
import { runSkillLifecycle, useTargetRecords, withSkillMutation } from "./lifecycle.ts";
import { runRegistryLifecycle } from "./registry-lifecycle.ts";
import { SkillAddPackages } from "./mcp-dependencies.ts";
import { selectorFlags, sourceFlag, targetFlags, validateSelection } from "./targets.ts";

const flags = {
  ...WORKSPACE_FLAG,
  source: sourceFlag,
  ...targetFlags,
  skillVersion: {
    type: "string",
    valueHint: "<version>",
    description: { "en-US": "Install and pin this exact version", "zh-CN": "安装并固定指定版本" },
  },
  withMcp: {
    type: "boolean",
    implicitValue: true,
    valueHint: "<bool>",
    description: {
      "en-US":
        "Activate MCP dependencies declared in mcp-config.json. Defaults to false for international public OSS installs and true otherwise.",
      "zh-CN":
        "开通 mcp-config.json 声明的 MCP 依赖。国际站安装公开 OSS 包时默认关闭，其他情况默认开启。",
    },
  },
  all: {
    type: "switch",
    description: {
      "en-US": "Install all skills from the public OSS registry",
      "zh-CN": "安装公开 OSS Registry 中的全部 Skill",
    },
  },
  ...selectorFlags,
} as const;

type AddContext = Pick<
  CommandContext<typeof flags>,
  "client" | "settings" | "output" | "localize" | "identity" | "flags"
>;
type AddReport = Awaited<ReturnType<typeof install>>;
async function install(ctx: AddContext, staged?: SkillAddPackages) {
  return useTargetRecords(ctx.flags)
    ? runSkillLifecycle("add", ctx, ctx.flags, staged)
    : runRegistryLifecycle("add", ctx, ctx.flags, staged);
}
function successfulSkills(report: AddReport) {
  return new Set(
    report.data.results.filter((row) => row.status !== "failed").map((row) => row.code),
  );
}
async function dependencyReport(
  ctx: AddContext,
  report: AddReport,
  staged: SkillAddPackages | undefined,
  preview: boolean,
) {
  return staged
    ? staged.report(ctx, successfulSkills(report), preview, ctx.flags.withMcp === true)
    : { fields: { mcp_dep_results: [], mcp_dependency_status: "disabled" }, firstError: undefined };
}
function outputReport(
  ctx: AddContext,
  report: AddReport,
  deps: Awaited<ReturnType<typeof dependencyReport>>,
) {
  if (deps.fields.mcp_dependency_status === "skipped") {
    ctx.output.warning({
      code: "MCP_CREDENTIALS_MISSING",
      message: {
        "en-US":
          "Skipping MCP activation. Set DASHSCOPE_API_KEY and DASHSCOPE_BASE_URL together to activate dependencies.",
        "zh-CN":
          "已跳过 MCP 开通。如需开通依赖，请同时设置 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。",
      },
    });
  }
  const text =
    "text" in report && !deps.fields.mcp_dep_results.length ? { text: report.text } : undefined;
  ctx.output.result(
    {
      ...report.data,
      dry_run: ctx.settings.dryRun,
      ...deps.fields,
    },
    text,
  );
  if (report.firstError || deps.firstError) throw report.firstError ?? deps.firstError;
}

export default defineSkillCommand<typeof flags, SkillAddPackages | undefined>({
  description: {
    "en-US": "Install skills from the Bailian skill registry into local agents",
    "zh-CN": "将百炼 Skill Registry 中的 Skill 安装到本地 Agent",
  },
  auth: "apiKey",
  resolveApiTarget(target) {
    if (target.flags.withMcp === undefined && workspaceApiSite(target) === "international") {
      return { flags: { ...target.flags, withMcp: false } };
    }
  },
  requiresApiKey: (values) => values.code !== undefined || (values.withMcp !== false && "optional"),
  defaultOutput: "json",
  usageArgs:
    "(--name <name,...> | --code <code,...> | --all) [--agent <agent|all>] [--scope user|project] [--skill-version <version>] [--with-mcp <bool>]",
  flags,
  notes: [
    {
      "en-US":
        "Use --dry-run to inspect the selected package versions and preview MCP activation. Activating dependencies may incur charges. International OSS installs skip activation unless you pass --with-mcp true. Public OSS packages install without a key. Missing credentials skip MCP activation unless explicitly requested with --with-mcp true. Use --with-mcp false to install only.",
      "zh-CN":
        "用 --dry-run 查看所选版本声明的依赖及开通计划。开通依赖可能产生费用。国际站安装 OSS 包时默认跳过，需开通可加 --with-mcp true。公开 OSS 包可免鉴权安装，凭证不全时默认跳过 MCP 开通，显式指定 --with-mcp true 则报错。只安装 Skill 可用 --with-mcp false。",
    },
  ],
  validate(flags) {
    return validateSelection(flags, "add");
  },
  exampleArgs: [
    "--all",
    "--name spark-video,bailian-model-recommend",
    "--code skill_example --agent cursor --scope project --skill-version 1.0 --dry-run",
  ],

  async prepare(ctx) {
    const staged = ctx.flags.withMcp === false ? undefined : new SkillAddPackages(ctx.localize);
    try {
      if (!staged && !ctx.settings.dryRun)
        return { data: undefined, preview: {}, risk: null, notices: [] };
      const report = await install({ ...ctx, settings: { ...ctx.settings, dryRun: true } }, staged);
      const skills = successfulSkills(report);
      await staged?.plan(ctx, skills);
      const deps = await dependencyReport(ctx, report, staged, true);
      if (!ctx.settings.dryRun && !skills.size && report.firstError)
        outputReport(ctx, report, deps);
      return {
        data: staged,
        preview: { ...report.data, ...deps.fields },
        renderDryRun: () => outputReport(ctx, report, deps),
        risk: null,
        notices: [],
        dispose: () => staged?.dispose(),
      };
    } catch (error) {
      staged?.dispose();
      throw error;
    }
  },
  async run(ctx) {
    if (ctx.flags.withMcp !== false && !ctx.prepared)
      throw new BailianError(
        ctx.localize({
          "en-US": "Missing Skill dependency plan.",
          "zh-CN": "缺少 Skill 依赖计划。",
        }),
      );
    const report = await withSkillMutation(ctx, () => install(ctx, ctx.prepared));
    outputReport(ctx, report, await dependencyReport(ctx, report, ctx.prepared, false));
  },
});
