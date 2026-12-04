import {
  type CommandContext,
  type FlagsDef,
  CONSOLE_DATASET_BY_ID_API,
  CONSOLE_DATASET_VERSIONS_API,
  buildConsoleDatasetVersionsRequest,
  consoleDatasetStatusAvailability,
  getConsoleDatasetById,
  listConsoleDatasetVersions,
  queryConsoleDatasetVersion,
} from "bailian-cli-core";
import { defineConsoleReadCommand, consoleReadTargetPreview } from "../shared/console-read.ts";
import { pollUntil, withInterrupt } from "../../shared/poll.ts";

const VERSION_FLAGS = {
  datasetGroupId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "List versions of this Console dataset group; mutually exclusive with --dataset-id",
      "zh-CN": "列出此 Console 数据集组的版本；与 --dataset-id 互斥",
    },
  },
  datasetId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Console dataset version ID, not an API file ID",
      "zh-CN": "Console 数据集版本 ID，不是 API 文件 ID",
    },
  },
  includeStatus: {
    type: "switch",
    description: {
      "en-US": "Also query import/release state; only valid with --dataset-id",
      "zh-CN": "追加查询导入和发布状态；仅可与 --dataset-id 一起使用",
    },
  },
  follow: {
    type: "switch",
    description: {
      "en-US":
        "Poll the import task and releaseStatus until both settle (published, release failed, or a draft that stays unpublished); implies --include-status",
      "zh-CN":
        "轮询导入任务与 releaseStatus 直到二者稳定（已发布、发布失败或保持未发布的草稿）；隐含 --include-status",
    },
  },
  interval: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Poll interval in seconds for --follow (default: 5)",
      "zh-CN": "--follow 的轮询间隔，单位秒（默认：5）",
    },
  },
  pollTimeout: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Total wait budget in seconds for --follow (default: 1800); exit 5 on expiry",
      "zh-CN": "--follow 的总等待时限，单位秒（默认：1800）；超时退出 5",
    },
  },
} satisfies FlagsDef;

const FOLLOW_DEFAULTS = { interval: 5, pollTimeout: 1800 } as const;
/** Import taskStatus: 10 failed, 20 succeeded, 23 partially succeeded. */
const IMPORT_TERMINAL_STATUSES = new Set([10, 20, 23]);
/** releaseStatus: 2 published, 3 failed. */
const RELEASE_TERMINAL_STATUSES = new Set([2, 3]);
/** A draft observed this many times after a finished import is treated as settled (no --publish). */
const SETTLED_DRAFT_OBSERVATIONS = 2;

/**
 * Settled when the import task is terminal and the release state is terminal.
 * A draft stays a draft until the user publishes, so it counts as settled only
 * when it persists across polls (releaseAfterImport may flip it right after the import).
 */
export function createSettledDetector() {
  let draftObservations = 0;
  return (version: Record<string, unknown> | null): boolean => {
    if (version === null) {
      draftObservations = 0;
      return false;
    }
    const task = version.datasetTaskDTO;
    const taskStatus =
      typeof task === "object" && task !== null
        ? (task as Record<string, unknown>).taskStatus
        : undefined;
    if (typeof taskStatus !== "number" || !IMPORT_TERMINAL_STATUSES.has(taskStatus)) {
      draftObservations = 0;
      return false;
    }
    const releaseStatus = version.releaseStatus;
    if (typeof releaseStatus === "number" && RELEASE_TERMINAL_STATUSES.has(releaseStatus))
      return true;
    draftObservations += releaseStatus === 0 ? 1 : 0;
    return draftObservations >= SETTLED_DRAFT_OBSERVATIONS;
  };
}

export default defineConsoleReadCommand({
  auth: "console",
  description: {
    "en-US": "List Console dataset versions by group or get one version by ID",
    "zh-CN": "按组列出 Console 数据集版本，或按版本 ID 查询详情",
  },
  usageArgs:
    "(--dataset-group-id <id> | --dataset-id <id> [--include-status] [--follow] [--interval <seconds>] [--poll-timeout <seconds>])",
  flags: VERSION_FLAGS,
  exampleArgs: [
    "--dataset-group-id example-group-id",
    "--dataset-group-id example-group-id --dry-run",
    "--dataset-id example-version-id",
    "--dataset-id example-version-id --include-status --output json",
    "--dataset-id example-version-id --follow",
  ],
  notes: [
    {
      "en-US":
        "Exactly one of --dataset-group-id or --dataset-id is required; they cannot be combined. --include-status is only valid with --dataset-id, not group listing. IDs are never inferred from their format.",
      "zh-CN":
        "--dataset-group-id 与 --dataset-id 必选一个，不能同时传入。--include-status 仅可与 --dataset-id 一起使用，不用于按组列版本。不会根据 ID 格式推断类型。",
    },
    {
      "en-US":
        "Find datasetGroupId with dataset groups, then list versions with --dataset-group-id and get details with a returned datasetId via --dataset-id. An optional fileId belongs to the file/training workflow and cannot substitute for either Console ID; dataset list still returns API file IDs.",
      "zh-CN":
        "先用 dataset groups 获取 datasetGroupId，再用 --dataset-group-id 列版本，将返回的 datasetId 传给 --dataset-id 查详情。可选 fileId 用于文件或训练流程，不能替代这两个 Console ID；dataset list 仍返回 API 文件 ID。",
    },
    {
      "en-US":
        "Group listing returns result and preserves all other service fields; a raw array is wrapped as result. There are no pagination flags and no guarantee of exhaustive results. Version/task fields are included when returned; listing does not issue individual detail queries.",
      "zh-CN":
        "按组查询返回 result 并保留其他服务端字段；原始数组包装为 result。不提供分页选项，也不保证返回全部版本。保留服务端返回的版本和任务字段，不逐条追加详情查询。",
    },
    {
      "en-US":
        "Uses the .m_efm APIs without guessing a corpus suffix. dataset contains metadata; --include-status adds version and status_query. The file query using --file-id remains separate.",
      "zh-CN":
        "使用 .m_efm 接口，不推测语料后缀。dataset 为元信息；--include-status 增加 version 和 status_query。使用 --file-id 的文件查询仍是独立能力。",
    },
    {
      "en-US":
        "Version releaseStatus: 0 draft, 1 publishing, 2 published, 3 failed. Import taskStatus: 0 initializing, 3 importing, 10 failed, 20 succeeded, 23 partially succeeded. Codes are preserved; unknown/missing states never imply success. No separate validation result or training readiness is inferred.",
      "zh-CN":
        "版本 releaseStatus：0 草稿、1 发布中、2 已发布、3 失败。导入 taskStatus：0 初始化、3 导入中、10 失败、20 成功、23 部分成功。原始码保持不变；未知或缺失状态不代表成功，不推导独立校验结果或训练就绪。",
    },
    {
      "en-US":
        "The status query requests one import task; it does not assert that task is the latest or includes all tasks. No exact match means status was not obtained, not that the version does not exist. A second-query failure preserves metadata and exits nonzero; a returned failed resource state is still a successful query.",
      "zh-CN":
        "状态查询请求一条导入任务，不承诺它是最新任务或涵盖全部任务。未精确匹配仅表示未取得状态，不证明版本不存在。第二次查询失败时保留元信息并非零退出；查到失败资源状态仍属于查询成功。",
    },
    {
      "en-US":
        "--follow polls the same two queries until the import taskStatus is 10/20/23 and releaseStatus is 2/3, or the version stays a draft (0) across two polls after the import finished. A draft only leaves that state through dataset publish. The output adds follow {polls, elapsed_ms}; expiry exits 5 and the last observed state is not printed.",
      "zh-CN":
        "--follow 轮询同样两个查询，直到导入 taskStatus 为 10/20/23 且 releaseStatus 为 2/3，或导入结束后版本在两次轮询中保持草稿（0）。草稿只能通过 dataset publish 离开该状态。输出额外带 follow {polls, elapsed_ms}；超时退出 5，不打印最后观察到的状态。",
    },
  ],
  validate(flags) {
    if (flags.interval !== undefined && (!Number.isFinite(flags.interval) || flags.interval <= 0))
      return {
        "en-US": "--interval must be a positive number.",
        "zh-CN": "--interval 必须为正数。",
      };
    if (
      flags.pollTimeout !== undefined &&
      (!Number.isFinite(flags.pollTimeout) || flags.pollTimeout <= 0)
    )
      return {
        "en-US": "--poll-timeout must be a positive number.",
        "zh-CN": "--poll-timeout 必须为正数。",
      };
    if (flags.interval !== undefined && !flags.follow)
      return {
        "en-US": "--interval is only valid with --follow.",
        "zh-CN": "--interval 仅可与 --follow 一起使用。",
      };
    if (flags.pollTimeout !== undefined && !flags.follow)
      return {
        "en-US": "--poll-timeout is only valid with --follow.",
        "zh-CN": "--poll-timeout 仅可与 --follow 一起使用。",
      };
    if (flags.follow && flags.datasetId === undefined)
      return {
        "en-US": "--follow is only valid with --dataset-id.",
        "zh-CN": "--follow 仅可与 --dataset-id 一起使用。",
      };
    if (flags.datasetId !== undefined && !flags.datasetId.trim())
      return { "en-US": "--dataset-id must not be blank.", "zh-CN": "--dataset-id 不能为空。" };
    if (flags.datasetGroupId !== undefined && !flags.datasetGroupId.trim())
      return {
        "en-US": "--dataset-group-id must not be blank.",
        "zh-CN": "--dataset-group-id 不能为空。",
      };
    if ((flags.datasetId === undefined) === (flags.datasetGroupId === undefined))
      return {
        "en-US": "Provide exactly one of --dataset-group-id or --dataset-id.",
        "zh-CN": "--dataset-group-id 与 --dataset-id 必须且只能提供一个。",
      };
    if (flags.includeStatus && flags.datasetId === undefined)
      return {
        "en-US": "--include-status is only valid with --dataset-id.",
        "zh-CN": "--include-status 仅可与 --dataset-id 一起使用。",
      };
    return undefined;
  },
  async run(ctx) {
    if (ctx.flags.datasetGroupId !== undefined) {
      const groupId = ctx.flags.datasetGroupId;
      if (ctx.settings.dryRun) {
        const preview = {
          action: "dataset.version",
          api: CONSOLE_DATASET_VERSIONS_API,
          data: buildConsoleDatasetVersionsRequest(groupId),
          ...consoleReadTargetPreview(ctx.settings),
        };
        ctx.output.result(preview, { text: JSON.stringify(preview, null, 2) });
        return;
      }
      const response = await listConsoleDatasetVersions(ctx.client, groupId);
      ctx.output.result(response, { text: JSON.stringify(response, null, 2) });
      return;
    }
    // validate guarantees a version ID when the group-list branch is not selected.
    const datasetId = ctx.flags.datasetId!;
    const { includeStatus, follow } = ctx.flags;
    if (ctx.settings.dryRun) {
      const plan = {
        action: "dataset.version",
        api: CONSOLE_DATASET_BY_ID_API,
        data: { input: { datasetId } },
        ...consoleReadTargetPreview(ctx.settings),
        ...(includeStatus || follow
          ? {
              status_query: {
                api: CONSOLE_DATASET_VERSIONS_API,
                input: {
                  datasetId,
                  page: 1,
                  itemsPerPage: 1,
                  datasetTaskTypeList: [0],
                  datasetTaskPageSize: 1,
                },
                datasetGroupIdFrom: "dataset.datasetGroupId",
              },
            }
          : {}),
      };
      ctx.output.result(plan, { text: JSON.stringify(plan, null, 2) });
      return;
    }
    const dataset = await getConsoleDatasetById(ctx.client, datasetId);
    if (!includeStatus && !follow) {
      const result = { dataset };
      ctx.output.result(result, { text: JSON.stringify(result, null, 2) });
      return;
    }
    const datasetGroupId = dataset.datasetGroupId;
    if (typeof datasetGroupId !== "string" || !datasetGroupId.trim()) {
      const result = {
        dataset,
        version: null,
        status_query: { state: "unavailable", reason: "missing_dataset_group_id" },
      };
      ctx.output.result(result, { text: JSON.stringify(result, null, 2) });
      return;
    }
    if (follow) {
      await followVersion(ctx, dataset, datasetId, datasetGroupId);
      return;
    }
    let version: Record<string, unknown> | null;
    try {
      version = await queryConsoleDatasetVersion(ctx.client, datasetId, datasetGroupId);
    } catch (error) {
      const result = { dataset, version: null, status_query: { state: "failed" } };
      ctx.output.result(result, { text: JSON.stringify(result, null, 2) });
      throw error;
    }
    const result = {
      dataset,
      version,
      status_query: {
        state: version ? "matched" : "unavailable",
        ...(!version ? { reason: "no_exact_match_in_response" } : {}),
        ...consoleDatasetStatusAvailability(version),
      },
    };
    ctx.output.result(result, { text: JSON.stringify(result, null, 2) });
  },
});

/** Poll one version until its import task and release state settle; output matches --include-status plus follow stats. */
async function followVersion(
  ctx: CommandContext<typeof VERSION_FLAGS>,
  dataset: Record<string, unknown>,
  datasetId: string,
  datasetGroupId: string,
): Promise<void> {
  const { flags } = ctx;
  const startedAt = Date.now();
  let polls = 0;
  const query = async () => {
    polls += 1;
    return queryConsoleDatasetVersion(ctx.client, datasetId, datasetGroupId);
  };
  const first = await query();
  const version = await withInterrupt((signal) =>
    pollUntil(query, createSettledDetector(), {
      intervalSeconds: flags.interval ?? FOLLOW_DEFAULTS.interval,
      pollTimeoutSeconds: flags.pollTimeout ?? FOLLOW_DEFAULTS.pollTimeout,
      signal,
      initial: first,
      timeoutMessage:
        "Version did not settle within --poll-timeout; query it again before retrying any write. / 版本未在 --poll-timeout 内稳定；重试写操作前请先再次查询。",
    }),
  );
  if (version === undefined) return;
  const result = {
    dataset,
    version,
    status_query: {
      state: version ? "matched" : "unavailable",
      ...(!version ? { reason: "no_exact_match_in_response" } : {}),
      ...consoleDatasetStatusAvailability(version),
    },
    follow: { polls, elapsed_ms: Date.now() - startedAt },
  };
  ctx.output.result(result, { text: JSON.stringify(result, null, 2) });
}
