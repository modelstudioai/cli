import {
  getUsageSummary,
  getUsageTrend,
  type UsageSummaryRequest,
  type UsageTrendDimension,
  type UsageTrendRequest,
} from "@openagentpack/sdk";
import {
  BailianError,
  defineCommand,
  ExitCode,
  type FlagsDef,
  type ParsedFlags,
  UsageError,
} from "bailian-cli-core";
import { withStdoutProtected } from "./_engine/console-capture.ts";
import { withAgentErrors } from "./_engine/errors.ts";
import {
  buildManagedApiContext,
  type ManagedApiHost,
  resolveManagedApiBaseUrl,
} from "./_engine/managed-api-context.ts";
import { renderUsageSummary, renderUsageTrend } from "./usage-output.ts";

const WINDOW_FLAGS = {
  workspaceId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Workspace ID (optional with an AgentStudio Base URL)",
      "zh-CN": "工作空间 ID（已配置 AgentStudio Base URL 时可省略）",
    },
  },
  agentId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Remote Agent ID for the agent dimension",
      "zh-CN": "agent 维度的远端 Agent ID",
    },
  },
  agentVersion: {
    type: "string",
    valueHint: "<version>",
    description: {
      "en-US": "Exact Agent version (omit to combine all versions)",
      "zh-CN": "精确匹配的 Agent 版本（省略时汇总全部版本）",
    },
  },
  startTime: {
    type: "string",
    valueHint: "<timestamp>",
    description: {
      "en-US": "Range start in RFC 3339 seconds with time zone",
      "zh-CN": "区间起点，使用带时区的秒级 RFC 3339 时间",
    },
  },
  endTime: {
    type: "string",
    valueHint: "<timestamp>",
    description: {
      "en-US": "Range end in RFC 3339 seconds with time zone",
      "zh-CN": "区间终点，使用带时区的秒级 RFC 3339 时间",
    },
  },
  granularity: {
    type: "string",
    valueHint: "<hour|day|month>",
    choices: ["hour", "day", "month"],
    description: {
      "en-US": "Bucket size (automatically selected when omitted)",
      "zh-CN": "统计粒度（省略时由服务自动选择）",
    },
  },
} as const satisfies FlagsDef;

const DIMENSION_FLAG = {
  type: "string",
  valueHint: "<dimension>",
  required: true,
  description: { "en-US": "Usage query dimension", "zh-CN": "用量查询维度" },
} as const;
const SUMMARY_FLAGS = {
  dimension: { ...DIMENSION_FLAG, choices: ["workspace", "agent", "session"] },
  ...WINDOW_FLAGS,
  sessionId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Remote Session ID for the session dimension",
      "zh-CN": "session 维度的远端 Session ID",
    },
  },
} as const satisfies FlagsDef;
const TREND_FLAGS = {
  dimension: { ...DIMENSION_FLAG, choices: ["workspace", "agent"] },
  ...WINDOW_FLAGS,
  pageSize: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Time buckets per page (1–100, default 100)",
      "zh-CN": "每页时间桶数量（1–100，默认 100）",
    },
  },
  pageToken: {
    type: "string",
    valueHint: "<cursor>",
    description: {
      "en-US": "Exact next_page_token from the previous response",
      "zh-CN": "上次响应中的 next_page_token 原值",
    },
  },
} as const satisfies FlagsDef;

const TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function timestampMillis(value: string): number {
  const datePart = TIMESTAMP.exec(value)?.[1];
  if (!datePart) return NaN;
  // V8 normalizes calendar overflows such as February 30. Verify the local date before applying its offset.
  const midnight = new Date(`${datePart}T00:00:00Z`);
  if (Number.isNaN(midnight.getTime()) || !midnight.toISOString().startsWith(datePart)) return NaN;
  return Date.parse(value);
}

function buildWindowRequest(
  dimension: UsageTrendDimension,
  flags: ParsedFlags<typeof WINDOW_FLAGS>,
): UsageTrendRequest {
  const { startTime, endTime, agentId, agentVersion, granularity } = flags;
  if (!startTime || !endTime) {
    throw new UsageError(
      "Provide --start-time and --end-time. / 请同时提供 --start-time 和 --end-time。",
    );
  }
  const start = timestampMillis(startTime);
  const end = timestampMillis(endTime);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    throw new UsageError(
      "--start-time and --end-time require valid second-precision RFC 3339 timestamps with a time zone. / --start-time 与 --end-time 必须为带时区的有效秒级 RFC 3339 时间。",
    );
  }
  if (start >= end) {
    throw new UsageError(
      "--end-time must be later than --start-time. / --end-time 必须晚于 --start-time。",
    );
  }
  const window = { time_range: { start_time: startTime, end_time: endTime }, granularity };
  if (dimension === "agent") {
    if (!agentId?.trim())
      throw new UsageError(
        "The agent dimension requires --agent-id. / agent 维度必须提供非空 --agent-id。",
      );
    if (agentVersion !== undefined && !agentVersion.trim())
      throw new UsageError("--agent-version must not be blank. / --agent-version 不能为空。");
    return { dimension, ...window, agent_id: agentId, agent_version: agentVersion };
  }
  if (agentId !== undefined || agentVersion !== undefined) {
    throw new UsageError(
      "The workspace dimension does not accept --agent-id or --agent-version. / workspace 维度不接受 --agent-id 或 --agent-version。",
    );
  }
  return { dimension, ...window };
}

function buildSummaryRequest(flags: ParsedFlags<typeof SUMMARY_FLAGS>): UsageSummaryRequest {
  if (flags.dimension === "session") {
    if (!flags.sessionId?.trim())
      throw new UsageError(
        "The session dimension requires --session-id. / session 维度必须提供非空 --session-id。",
      );
    if (
      flags.startTime !== undefined ||
      flags.endTime !== undefined ||
      flags.granularity !== undefined ||
      flags.agentId !== undefined ||
      flags.agentVersion !== undefined
    ) {
      throw new UsageError(
        "The session dimension only accepts the --session-id query filter. / session 维度的查询条件仅支持 --session-id。",
      );
    }
    return { dimension: "session", session_id: flags.sessionId };
  }
  if (flags.sessionId !== undefined)
    throw new UsageError(
      "--session-id requires the session dimension. / --session-id 仅可用于 session 维度。",
    );
  return buildWindowRequest(flags.dimension, flags);
}

function buildTrendRequest(flags: ParsedFlags<typeof TREND_FLAGS>): UsageTrendRequest {
  if (
    flags.pageSize !== undefined &&
    (!Number.isInteger(flags.pageSize) || flags.pageSize < 1 || flags.pageSize > 100)
  ) {
    throw new UsageError(
      "--page-size must be an integer from 1 to 100. / --page-size 必须是 1–100 的整数。",
    );
  }
  if (flags.pageToken !== undefined && !flags.pageToken.trim())
    throw new UsageError("--page-token must not be blank. / --page-token 不能为空。");
  return {
    ...buildWindowRequest(flags.dimension, flags),
    page_size: flags.pageSize,
    page_token: flags.pageToken,
  };
}

function validateUsageFlags<Flags extends { workspaceId?: string }>(
  flags: Flags,
  buildRequest: (flags: Flags) => UsageSummaryRequest | UsageTrendRequest,
): undefined {
  if (flags.workspaceId !== undefined && !flags.workspaceId.trim())
    throw new UsageError("--workspace-id must not be blank. / --workspace-id 不能为空。");
  buildRequest(flags);
  return undefined;
}

async function runUsageQuery<Request extends UsageSummaryRequest | UsageTrendRequest, Response>(
  host: ManagedApiHost,
  operation: "usage.summary" | "usage.trend",
  request: Request,
  query: (
    context: ReturnType<typeof buildManagedApiContext>,
    request: Request,
    options: { signal: AbortSignal },
  ) => Promise<Response>,
  renderText: (result: Response) => string,
): Promise<void> {
  const textOutput = host.settings.output === "text";
  const baseUrl = resolveManagedApiBaseUrl(host, { workspaceScoped: true });
  if (host.settings.dryRun) {
    const preview = {
      operation,
      provider: "bailian",
      base_url: baseUrl,
      request,
    };
    host.output.result(preview, {
      text: textOutput ? JSON.stringify(preview, null, 2) : undefined,
    });
    return;
  }

  const timeoutMs = Math.ceil(host.settings.timeout * 1000);
  if (timeoutMs > 2_147_483_647)
    throw new UsageError(
      "--timeout exceeds 2147483.647 seconds. / --timeout 超过 2147483.647 秒。",
    );
  const result = await withAgentErrors(() =>
    withStdoutProtected(host, async () => {
      const context = buildManagedApiContext(host, baseUrl);
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        return await query(context, request, { signal });
      } catch (error) {
        if (signal.aborted)
          throw new BailianError("The usage query timed out. / 用量查询超时。", ExitCode.TIMEOUT);
        throw error;
      }
    }),
  );
  host.output.result(result, { text: textOutput ? renderText(result) : undefined });
}

const WINDOW_EXAMPLE =
  "--start-time 2026-11-02T10:15:30+08:00 --end-time 2026-11-02T14:00:01+08:00";
const WORKSPACE_ENDPOINT_NOTE = {
  "en-US":
    "Use --workspace-id, BAILIAN_WORKSPACE_ID, or workspace_id to select a workspace. The default AgentStudio endpoint is in Beijing. A configured AgentStudio workspace hostname must match the selected workspace ID.",
  "zh-CN":
    "通过 --workspace-id、BAILIAN_WORKSPACE_ID 或 workspace_id 选择工作空间。默认使用北京地域的 AgentStudio 端点。已配置的 AgentStudio 工作空间域名须与所选工作空间 ID 一致。",
};
export const managedAgentUsageSummary = defineCommand({
  description: {
    "en-US": "Query workspace, Agent, or Session usage totals and model/tool breakdowns",
    "zh-CN": "查询工作空间、Agent 或 Session 用量汇总及模型和工具明细",
  },
  auth: "apiKey",
  flags: SUMMARY_FLAGS,
  usageArgs: "--dimension <workspace|agent|session> [flags]",
  exampleArgs: [
    `--dimension workspace ${WINDOW_EXAMPLE}`,
    `--dimension agent --agent-id agent_example --agent-version 1 ${WINDOW_EXAMPLE} --granularity hour`,
    "--workspace-id ws-example --dimension session --session-id sesn_example --output json",
  ],
  notes: [
    {
      "en-US":
        "Workspace and Agent queries require a time range. Session queries cover the Session's lifetime.",
      "zh-CN": "工作空间和 Agent 查询需要时间范围。Session 查询覆盖整个会话生命周期。",
    },
    WORKSPACE_ENDPOINT_NOTE,
  ],
  validate: (flags) => validateUsageFlags(flags, buildSummaryRequest),
  async run(ctx) {
    await runUsageQuery(
      ctx,
      "usage.summary",
      buildSummaryRequest(ctx.flags),
      getUsageSummary,
      (result) => renderUsageSummary(result, ctx.localize),
    );
  },
});

export const managedAgentUsageTrend = defineCommand({
  description: {
    "en-US": "Query one page of workspace or Agent usage by time bucket",
    "zh-CN": "按时间桶查询工作空间或 Agent 的一页用量趋势",
  },
  auth: "apiKey",
  flags: TREND_FLAGS,
  usageArgs:
    "--dimension <workspace|agent> --start-time <timestamp> --end-time <timestamp> [flags]",
  exampleArgs: [
    `--dimension workspace ${WINDOW_EXAMPLE} --granularity hour --page-size 1 --output json`,
    `--dimension agent --agent-id agent_example ${WINDOW_EXAMPLE} --page-size 1 --page-token <cursor>`,
  ],
  notes: [
    WORKSPACE_ENDPOINT_NOTE,
    {
      "en-US":
        "To continue, pass next_page_token to --page-token with the original query and page size.",
      "zh-CN": "翻页时保持原查询条件及每页大小，将返回的 next_page_token 原样传给 --page-token。",
    },
  ],
  validate: (flags) => validateUsageFlags(flags, buildTrendRequest),
  async run(ctx) {
    await runUsageQuery(ctx, "usage.trend", buildTrendRequest(ctx.flags), getUsageTrend, (result) =>
      renderUsageTrend(result, ctx.localize),
    );
  },
});
