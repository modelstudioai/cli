import {
  DIMENSION_ID_FLAG,
  GRADER_API,
  defineEvalCommand,
  emitJson,
  evalPreview,
  graderConsole,
  graderRequest,
} from "./shared.ts";
import { VERSION_DESCRIPTION_FLAG } from "./dimension-publish.ts";

export default defineEvalCommand({
  description: {
    "en-US": "Update the version record of one published version",
    "zh-CN": "更新某个已发布版本的版本记录",
  },
  usageArgs: "--dimension-id <id> --version-description <text>",
  flags: { ...DIMENSION_ID_FLAG, ...VERSION_DESCRIPTION_FLAG },
  exampleArgs: ['--dimension-id 123 --version-description "首版评分标准"'],
  notes: [
    {
      "en-US":
        "--dimension-id must be the ID of the version itself; pass the id returned by dimension publish or version list.",
      "zh-CN":
        "--dimension-id 必须是该版本自身的 ID；传 dimension publish 或 version list 返回的 id。",
    },
  ],
  validate(flags) {
    if (flags.versionDescription === undefined || !flags.versionDescription.trim()) {
      return {
        "en-US": "--version-description is required.",
        "zh-CN": "必须提供 --version-description。",
      };
    }
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const payload = {
      dimensionId: flags.dimensionId,
      versionDescription: flags.versionDescription,
    };
    if (settings.dryRun) {
      emitJson(
        ctx,
        evalPreview(
          settings,
          GRADER_API.updateVersion,
          graderRequest(settings.workspaceId, { reqDTO: payload }),
        ),
      );
      return;
    }
    emitJson(
      ctx,
      await graderConsole(ctx.client, settings.workspaceId, GRADER_API.updateVersion, {
        reqDTO: payload,
      }),
    );
  },
});
