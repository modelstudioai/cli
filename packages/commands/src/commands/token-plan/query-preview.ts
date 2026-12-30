import type { CommandContext } from "bailian-cli-core";
import { fields, lines, translator } from "./presentation.ts";

type PreviewContext = Pick<CommandContext, "localize" | "output" | "settings">;

export function queryPreview(
  ctx: PreviewContext,
  data: { requests: readonly unknown[] },
  title: string,
  items: (string | false | undefined)[],
  options: {
    edition?: "all" | "team" | "personal";
    region?: string;
  } = {},
) {
  const translate = translator(ctx);
  const scope: [string, string][] = [];
  if (options.edition) {
    const editions = {
      personal: translate("Personal", "个人版"),
      team: translate("Team", "团队版"),
      all: translate("Personal and Team", "个人版、团队版"),
    };
    scope.push([translate("Scope", "查询范围"), editions[options.edition]]);
  }
  if (options.region) scope.push([translate("Region", "服务地域"), options.region]);
  if (ctx.settings.verbose) {
    const actions = data.requests.flatMap((request) => {
      if (!request || typeof request !== "object") return [];
      if ("action" in request && typeof request.action === "string") return [request.action];
      if ("api" in request && typeof request.api === "string") return [request.api];
      return [];
    });
    ctx.output.debug({
      message: translate("Planned requests", "计划请求"),
      details: { actions: [...new Set(actions)], requestCount: data.requests.length },
    });
  }
  ctx.output.result(data, {
    text: lines(
      title,
      scope.length > 0 && fields(scope),
      "",
      translate("Planned checks", "计划查询"),
      ...items.map((item) => item && "  • " + item),
      "",
      translate("Preview only. No requests sent.", "仅预览，尚未发起查询。"),
    ),
  });
}
