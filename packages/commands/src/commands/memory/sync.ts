import {
  defineCommand,
  BailianError,
  ExitCode,
  memoryAddAsyncPath,
  memoryEndpoint,
  type MemoryAddRequest,
  type MemoryAddAsyncResponse,
  type MemoryEvent,
} from "bailian-cli-core";
import { registerInterruptHandler } from "bailian-cli-runtime";
import {
  MEMORY_LIBRARY_FLAG,
  PROJECT_ID_FLAG,
  WORKSPACE_FLAG,
  checkMemoryScopeLengths,
  resolveWorkspaceId,
} from "./shared.ts";
import { pollMemoryEvents } from "./poll-event.ts";
import { collectAgent, agentNames } from "./sync/agents.ts";
import { collectFiles } from "./sync/files.ts";
import { splitDocument } from "./sync/text.ts";

type Receipt = {
  source: string;
  record?: string | number;
  segment: number;
  line_start?: number;
  line_end?: number;
  status: string;
  request_id?: string;
  event_id?: string;
  events?: MemoryEvent[];
};
const label = (en: string, zh: string) => ({ "en-US": en, "zh-CN": zh });
export function memorySyncForPlatform(platform: NodeJS.Platform) {
  return defineCommand({
    description: label("Sync local memory files to a memory library", "同步本地记忆文件到记忆库"),
    auth: "apiKey",
    usageArgs:
      "(--file <path> | --dir <path> | --agent <name>) --user-id <id> [--extract [true|false]] [flags]",
    exampleArgs: [
      "--file ./preferences.md --user-id demo --dry-run",
      "--agent codex --user-id demo --extract --dry-run",
      '--file "topics/project notes.md" --user-id demo --extract false --dry-run',
    ],
    notes: [
      label(
        "Each invocation syncs the full selected source. Preview the content and number of writes with --dry-run.",
        "每次运行都全量同步所选来源。使用 --dry-run 预览内容和写入次数。",
      ),
      label(
        "Qoder App and IDE automatic discovery requires the international macOS client. If the IDE source account cannot be identified, select a topic with --file after importing it in Qoder App.",
        "Qoder App 和 IDE 自动发现适用于 macOS 国际版。其他平台或无法确认 IDE 来源账号时，在 Qoder App 中导入后用 --file 选择主题文件。",
      ),
    ],
    flags: {
      file: {
        type: "string",
        valueHint: "<path>",
        description: label("Read one UTF-8 memory file", "读取一个 UTF-8 记忆文件"),
      },
      dir: {
        type: "string",
        valueHint: "<path>",
        description: label(
          "Recursively read memory files from a directory",
          "递归读取目录内的记忆文件",
        ),
      },
      agent: {
        type: "string",
        valueHint: "<name>",
        choices: agentNames(platform),
        description: label(
          "Discover the local memory source for this agent",
          "自动查找指定 Agent 的本地记忆来源",
        ),
      },
      userId: {
        type: "string",
        required: true,
        valueHint: "<id>",
        description: label("Target memory entity ID", "目标记忆实体 ID"),
      },
      extract: {
        type: "boolean",
        valueHint: "[true|false]",
        implicitValue: true,
        description: label(
          "Store source text directly by default. Pass --extract to have the service extract facts.",
          "默认按段直存原文。传入 --extract 时由记忆服务重新抽取事实。",
        ),
      },
      ...PROJECT_ID_FLAG,
      ...MEMORY_LIBRARY_FLAG,
      ...WORKSPACE_FLAG,
    },
    validate(flags) {
      if ([flags.file, flags.dir, flags.agent].filter((value) => value !== undefined).length !== 1)
        return "Choose one of --file, --dir or --agent. / 请指定且仅指定一种来源。";
      if (Object.values(flags).some((value) => typeof value === "string" && !value.trim()))
        return "Empty value / 参数值不能为空";
      return checkMemoryScopeLengths(flags);
    },
    async run(ctx) {
      const { flags, settings } = ctx;
      const workspaceId = resolveWorkspaceId(ctx);
      const extract = flags.extract ?? false;
      const selected = flags.agent
        ? await collectAgent(flags.agent)
        : await collectFiles({
            path: flags.file ?? flags.dir!,
            directory: flags.dir !== undefined,
          });
      const target = {
        workspace_id: workspaceId,
        user_id: flags.userId,
        library_id: flags.libraryId,
        project_id: flags.projectId,
      };
      const planned = selected.documents.flatMap((doc) =>
        splitDocument(doc, extract).map((piece, index) => {
          const request: MemoryAddRequest = { user_id: flags.userId };
          if (flags.libraryId) request.memory_library_id = flags.libraryId;
          if (extract) {
            request.messages = [{ role: "user", content: piece.content }];
            if (flags.projectId) request.project_ids = [flags.projectId];
          } else {
            request.custom_content = piece.content;
            if (flags.projectId) request.project_id = flags.projectId;
          }
          return {
            source: doc.source,
            record: doc.record,
            segment: index + 1,
            ...(doc.record === undefined
              ? { line_start: piece.line_start, line_end: piece.line_end }
              : doc.source.toLowerCase().endsWith(".jsonl")
                ? { line_start: doc.line, line_end: doc.line }
                : {}),
            frontmatter: doc.frontmatter,
            request,
          };
        }),
      );
      const result = {
        target,
        extract,
        dry_run: settings.dryRun,
        location: selected.location,
        scope: selected.scope,
        skipped: selected.skipped,
        summary: { planned_adds: planned.length, attempted_adds: 0 },
      };
      if (settings.dryRun) {
        ctx.output.result({ ...result, items: planned });
        return;
      }
      const receipts: Receipt[] = planned.map(
        ({ request: _body, frontmatter: _header, ...item }) => ({
          ...item,
          status: "not_submitted",
        }),
      );
      const controller = new AbortController();
      const detach = registerInterruptHandler(() =>
        controller.abort(
          new BailianError(ctx.localize(label("Interrupted", "操作已中断")), ExitCode.INTERRUPTED),
        ),
      );
      try {
        for (const [index, item] of planned.entries()) {
          controller.signal.throwIfAborted();
          const receipt = receipts[index];
          result.summary.attempted_adds++;
          receipt.status = "unconfirmed";
          let submission;
          try {
            submission = await ctx.client.requestJson<MemoryAddAsyncResponse>({
              path: memoryEndpoint(workspaceId, memoryAddAsyncPath()),
              method: "POST",
              body: item.request,
              signal: controller.signal,
            });
          } catch (error) {
            if (
              error instanceof BailianError &&
              error.api?.httpStatus &&
              error.api.httpStatus >= 400 &&
              error.api.httpStatus < 500
            )
              receipt.status = "failed";
            if (error instanceof BailianError) receipt.request_id = error.api?.requestId;
            throw error;
          }
          receipt.request_id = submission.request_id;
          receipt.event_id = submission.event_id;
          if (!submission.event_id)
            throw new BailianError(
              ctx.localize(
                label(
                  "Missing event ID; check memory list before resubmitting.",
                  "缺少事件 ID，请在重新提交前通过 memory list 核对。",
                ),
              ),
              ExitCode.GENERAL,
            );
          const polled = await pollMemoryEvents({
            client: ctx.client,
            workspaceId,
            eventId: submission.event_id,
            timeoutMs: 120000,
            intervalMs: 1500,
            signal: controller.signal,
          });
          receipt.events = polled.events.map((event) => ({
            ...event,
            result: event.result?.map(
              ({ content: _text, old_content: _previous, ...change }) => change,
            ),
          }));
          if (polled.timedOut)
            throw new BailianError(
              ctx.localize(label("Timed out waiting for memory extraction.", "等待记忆处理超时。")),
              ExitCode.TIMEOUT,
            );
          const failures = receipt.events.filter((event) => event.status === "FAILED");
          if (failures.length) {
            receipt.status = "failed";
            throw new BailianError(JSON.stringify(failures), ExitCode.GENERAL);
          }
          receipt.status = polled.events.every((event) => event.status === "UNRECORDED")
            ? "unchanged"
            : "completed";
        }
      } catch (error) {
        throw controller.signal.aborted ? controller.signal.reason : error;
      } finally {
        detach();
        ctx.output.result({ ...result, items: receipts });
      }
    },
  });
}
export default memorySyncForPlatform(process.platform);
