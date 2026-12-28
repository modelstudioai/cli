import {
  BailianError,
  defineCommand,
  ExitCode,
  type AcsQueryParams,
  type FlagsDef,
} from "bailian-cli-core";
import {
  TICKET_ID_POSITIONAL,
  TICKET_OPENAPI_AUTH_NOTES,
  TICKET_UID_FLAG,
  appendUid,
  callTicketApi,
  emitDryRun,
  requireTicketId,
  requireYesNo,
} from "./utils.ts";
import type { WorkorderResponse } from "bailian-cli-core";

export default defineCommand({
  description: {
    "en-US": "Evaluate a finished Alibaba Cloud ticket",
    "zh-CN": "评价已完成的阿里云工单",
  },
  auth: "openapi",
  risk: {
    level: "high",
    message: {
      "en-US": "This submits a real rating for the ticket to Alibaba Cloud support.",
      "zh-CN": "该操作会向阿里云提交这条工单的真实评价。",
    },
  },
  usageArgs: "<ticket-id> --solved <true|false> --score <1-5> [flags]",
  positionals: [TICKET_ID_POSITIONAL],
  flags: {
    solved: {
      type: "string",
      valueHint: "<true|false>",
      required: true,
      description: {
        "en-US": "Whether the ticket solved your problem",
        "zh-CN": "工单是否解决了问题",
      },
    },
    score: {
      type: "number",
      valueHint: "<1-5>",
      required: true,
      description: { "en-US": "Star rating from 1 to 5", "zh-CN": "星级评分，1 到 5" },
    },
    content: {
      type: "string",
      valueHint: "<text>",
      description: { "en-US": "Evaluation text", "zh-CN": "评价内容" },
    },
    ...TICKET_UID_FLAG,
  } satisfies FlagsDef,
  exampleArgs: [
    '0005PYGCW --solved true --score 5 --content "Thanks" --dry-run',
    {
      "en-US": "0005PYGCW --solved true --score 5 --yes  # Execute only after confirming",
      "zh-CN": "0005PYGCW --solved true --score 5 --yes  # 仅在确认后执行",
    },
  ],
  notes: TICKET_OPENAPI_AUTH_NOTES,
  async run(ctx) {
    const { settings, flags } = ctx;
    const ticketId = requireTicketId(ctx.positionals);
    if (
      flags.score === undefined ||
      !Number.isInteger(flags.score) ||
      flags.score < 1 ||
      flags.score > 5
    ) {
      throw new BailianError(
        "--score must be an integer from 1 to 5. / --score 必须是 1 到 5 的整数。",
        ExitCode.USAGE,
      );
    }
    const body: AcsQueryParams = {
      TicketId: ticketId,
      Solved: requireYesNo(flags.solved, "--solved") ? "true" : "false",
      Score: String(flags.score),
    };
    if (flags.content) body.Content = flags.content;
    appendUid(body, flags);

    const call = { action: "EvaluateTicket", body };
    if (settings.dryRun) return emitDryRun(ctx, call);

    const data = await callTicketApi<WorkorderResponse>(ctx, call);
    ctx.output.result(
      data,
      settings.output === "text"
        ? {
            text: `${ctx.localize({ "en-US": "Evaluated ticket", "zh-CN": "已评价工单" })} ${ticketId}`,
          }
        : undefined,
    );
  },
});
