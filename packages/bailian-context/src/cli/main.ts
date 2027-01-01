import { recallGuidance } from "../recall-guidance.ts";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { policyCommand } from "./privacy.ts";
import { Catalog, digest } from "../v3/store.ts";
import { canonical, choose, hosts, manage, mcp, policy, sharedSkill } from "./agents.ts";
import { controlFlags, parseControls } from "./controls.ts";
import { budgetStatus } from "../v3/budget.ts";
import { permissionText, parseMode, targetOf } from "../v3/permissions.ts";
import { StateStore } from "../store/state-store.ts";
import { usageForHome } from "../v3/runtime.ts";
import { pctxEntry } from "../v3/meter.ts";
import {
  recordDreamReceipt,
  hookWritten,
  startupProfile,
  recallStats,
  recordSkip,
} from "../v3/recall.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applySetupPatch,
  inspectSetupStatus,
  type CloudInitType,
  type SetupPatch,
} from "../adapters/bailian/index.ts";
import {
  computeHomeHash,
  probeDaemonHealth,
  readPidFile,
  removePidFile,
  runIsolatedNoopMcpStdio,
  runMcpStdio,
  startBackgroundDaemon,
  startDaemonServer,
  stopDaemonGracefully,
  writePidFile,
} from "../daemon/index.ts";
import type {
  CurateResponse,
  DreamCatchUpResult,
  DreamRunResult,
  ExpandResultItem,
  ForgetResult,
  ProfileResponse,
  QueryResponse,
} from "../engine/index.ts";
import { createRuntimeBundle, type RuntimeBundle } from "../runtime-bundle.ts";
import {
  ContextError,
  formatBytesHuman,
  formatDateYmd,
  formatLogLineHuman,
  getPctxPaths,
  hasExplicitNonDefaultPctxHome,
  isCaptureDisabledByEnv,
  isDefaultProductionHome,
  isEvalMode,
  isLogLevelAtLeast,
  isTruthyEnv,
  LogLevelSchema,
  LogRecordSchema,
  shouldSkipHookForHome,
  type LogLevel,
  type LogRecord,
  type PctxInbox,
  type PctxLogger,
  type QueryMode,
  type Scope,
} from "../shared/index.ts";
import { initPctxHome, type TraverseNode } from "../store/index.ts";
import { renderLocalWebUi } from "../web-ui/index.ts";
import {
  articleLearningPolicy,
  installConnector,
  type SupportedConnectorAgent,
} from "./connectors.ts";
import pkg from "../../package.json" with { type: "json" };

export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};
  const multiFlags = new Set(["f", "file", "tag"]);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const key = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (
        positionals[0] === "query" &&
        [
          "dingtalk-ai",
          "dingtalk",
          "no-dingtalk",
          "cloud",
          "no-cloud",
          "local",
          "include-private",
        ].includes(key)
      ) {
        if (
          eq >= 0 ||
          key in flags ||
          /^(?:true|false|null|0|1)$/iu.test(argv[i + 1] ?? "") ||
          (positionals.length > 1 && argv[i + 1] && !argv[i + 1].startsWith("-"))
        )
          throw new ContextError(
            "INVALID_INPUT",
            "Use bare query switches / 查询开关不接受参数",
            400,
          );
        flags[key] = true;
      } else if (eq >= 0) {
        const val = token.slice(eq + 1);
        appendFlag(flags, key, val, multiFlags.has(key));
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          appendFlag(flags, key, next, multiFlags.has(key));
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (token.startsWith("-") && token.length === 2) {
      const key = token.slice(1);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        appendFlag(flags, key, next, multiFlags.has(key));
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function appendFlag(
  flags: Record<string, string | boolean | string[]>,
  key: string,
  val: string,
  isMulti: boolean,
): void {
  if (!isMulti) {
    flags[key] = val;
    return;
  }
  const prev = flags[key];
  if (Array.isArray(prev)) prev.push(val);
  else if (typeof prev === "string") flags[key] = [prev, val];
  else flags[key] = [val];
}

function strFlag(flags: ParsedArgs["flags"], key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function boolFlag(flags: ParsedArgs["flags"], key: string): boolean {
  return flags[key] === true;
}

function optBoolFlag(
  flags: ParsedArgs["flags"],
  keys: string[],
  negKeys: string[] = [],
): boolean | undefined {
  for (const nk of negKeys) {
    if (flags[nk] === true) return false;
  }
  for (const k of keys) {
    const v = flags[k];
    if (v === undefined) continue;
    if (v === true) return true;
    if (typeof v === "string") {
      if (/^(true|1|yes|on)$/i.test(v)) return true;
      if (/^(false|0|no|off)$/i.test(v)) return false;
      throw new ContextError(
        "INVALID_INPUT",
        `Invalid boolean value "${v}" for --${k}. Expected true or false.`,
        400,
      );
    }
  }
  return undefined;
}

function listFlag(flags: ParsedArgs["flags"], ...keys: string[]): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const v = flags[k];
    if (Array.isArray(v)) out.push(...v);
    else if (typeof v === "string") out.push(v);
  }
  return out;
}

function writeOut(data: unknown, asJson: boolean, humanText: string): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  } else {
    process.stdout.write(`${humanText.trimEnd()}\n`);
  }
}

function isCompiledStandaloneBinary(): boolean {
  return (
    process.env["BAILIAN_COMPILED"] === "1" ||
    import.meta.url.includes("/$bunfs/") ||
    import.meta.url.includes("\\$bunfs\\")
  );
}

function buildSelfSpawnCommand(cliArgs: string[]): { cmd: string; args: string[] } {
  if (isCompiledStandaloneBinary()) {
    return {
      cmd: process.execPath,
      args: [...cliArgs],
    };
  }
  const selfScript = fileURLToPath(import.meta.url);
  if (selfScript.endsWith(".ts")) {
    const tsxLoader = import.meta.resolve("tsx");
    return {
      cmd: process.execPath,
      args: ["--import", tsxLoader, selfScript, ...cliArgs],
    };
  }
  return {
    cmd: process.execPath,
    args: [selfScript, ...cliArgs],
  };
}

interface DaemonClient {
  url: string;
  token?: string;
  request<T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>): Promise<T>;
}

async function resolveMatchingDaemon(
  home: string,
  defaultHost: string,
  defaultPort: number,
  timeoutMs = 300,
): Promise<{ client?: DaemonClient; health?: Awaited<ReturnType<typeof probeDaemonHealth>> }> {
  const pidInfo = readPidFile(home);
  const host = pidInfo?.host ?? defaultHost;
  const port = pidInfo?.port ?? defaultPort;
  const url = `http://${host}:${port}`;
  const health = await probeDaemonHealth(url, timeoutMs);
  const expectedHash = computeHomeHash(home);

  if (!health || (health.homeHash && health.homeHash !== expectedHash)) {
    return {};
  }

  const token = pidInfo?.token;
  const client: DaemonClient = {
    url,
    token,
    async request<T>(
      method: "GET" | "POST",
      path: string,
      body?: Record<string, unknown>,
    ): Promise<T> {
      const headers: Record<string, string> = {};
      if (token) headers["x-pctx-token"] = token;
      if (body !== undefined) headers["Content-Type"] = "application/json";

      const resp =
        method === "GET"
          ? await fetch(`${url}${path}`, { method: "GET", headers })
          : await fetch(`${url}${path}`, {
              method: "POST",
              headers,
              body: body !== undefined ? JSON.stringify(body) : undefined,
            });

      const payload = (await resp.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string; details?: unknown };
      };
      if (!resp.ok) {
        throw new ContextError(
          "INVALID_INPUT",
          payload.error?.message ?? `Daemon HTTP ${resp.status} on ${method} ${path}`,
          resp.status,
          payload.error?.details,
        );
      }
      return payload as T;
    },
  };

  return { client, health };
}

export interface CliRuntimeHooks {
  createBundle?: (home?: string) => RuntimeBundle;
  handleExtendedCommand?: (
    command: string,
    args: ParsedArgs,
    ctx: { home?: string; asJson: boolean; bundle: RuntimeBundle },
  ) => Promise<number | undefined>;
}

const HELP_TEXT = `pctx v${pkg.version} — Bailian Personal Agent Context CLI (packages/bailian-context)

Usage:
  pctx init [--cloud] [--mode local|search|manual|auto] [--home <dir>] [--force] [--json]
  pctx privacy show|records
  pctx privacy set [--enabled on|off] [--logic on|off] [--semantic on|off] [--sync-private on|off] [--preview]
  pctx privacy scopes  Authorized objects / 查看可选范围和稳定标识
  pctx privacy mark --scope-id <id> --scope private|local|stop|inherit [--preview]
  pctx privacy mark --record <id> --scope private|ordinary|local|stop|inherit
  pctx privacy mark --source <source> --account <account> --object <stable-id> --scope private|local|stop|inherit
  pctx privacy mark --source agents.documents|manual --path <path> --scope private|local|stop|inherit
  pctx sources list [--effective]
  pctx sources set <source> [--collect on|off] [--sync on|off] [--dream active|reference|off] [--preview]
  Semantic detection sends fragments to a model and may consume tokens. 待判断片段会先发送给模型，可能消耗 Token，即使结果为私密，本次发送也已发生。
  pctx deliver --host <host> --watch|--unwatch -- <folder>  Auto-submit new files only / 授权或取消仅新建文件自动归档
  Eligible HTML, Mermaid, SVG, formal report JSON/YAML and ZIP are indexed as text / 网页、图源、正式报告及安全压缩包仅索引提取文本
  pctx deliver [--host <host>] [--final] -- <document...>  Register project documents / 登记文档，定稿立即排队，否则等待五分钟
    登记当前项目文档，定稿立即排队，其他等待 5 分钟稳定。
  pctx permissions [--mode local|search|manual|auto] [--dingtalk auto|local] [--groups auto|local] [--direct auto|local] [--dws-documents auto|local] [--minutes auto|local] [--agent auto|local] [--attachments auto|local] [--default-scope default|private] [--json]
    [--wiki auto|local] [--daily auto|local] [--facts auto|manual] [--skill-review auto|manual]
    [--backfill off|manual] [--sensitive-file <terms.json>|off] [--cloud-limit-fen <N>|off] [--reserve-fen <N>]
    Daily = immediate routing only. 日记即时分流与 Dream 独立，技能自动送抽后仍待审批。内置敏感检测始终生效。
  pctx budget [--json]  UTC 月度云请求预留，非平台账单。0 分阻止百炼请求，off 不限。
  pctx archive backfill [--as knowledge|memory] [--self] [--approve <token>] -- <file.md|file.txt>...
  pctx archive backfill --dws groups|direct --from <ISO> --to <ISO> [--approve <token>]
    钉钉按绑定账号只读复核已登记消息，最多一小时，批准后按原策略分流。
    历史文件先本地预览，15 分钟内用同一批文件和批准码复验后投递。默认关闭。
    默认 V3、百炼开启、自动归档。--cloud 创建或复用云端资源，可能产生费用。
    local 仅本地，search 仅云检索，manual 手动分流与批准，auto 对新日记和独立 Wiki 分流。
    Auto checks source and sensitivity before routing. External materials require sharing permission.
    自动归档先核验来源及敏感标记，第三方资料需具备外发权限。技能仍需审批。
    私密记录请加 --scope private。钉钉插件独立启用，新配置默认自动归档群聊和私聊的新消息及关联文档和纪要。--direct local 关闭私聊外发。
    Auto uploads eligible Agent documents and DingTalk attachments as originals. Opt out with --agent local or --attachments local.
    自动模式可向知识库上传交付文档和钉钉附件原件。分别用 --agent local、--attachments local 退出。
  pctx setup [--mode local|search|manual|auto] [--default-scope default|private] [--show] [--import-bl] [--api-key <k>] [--workspace-id <ws>] [--base-url <url>]
             [--user-id <id>] [--library-id <id>] [--obs-project-id <id>] [--skill-project-id <id>]
             [--category-id <id>] [--index-id <id>] [--agent-id <id>]
             [--summary-model <m>] [--dream-model <m>] [--enable-cloud|--disable-cloud]
             [--sync-private <true|false>] [--include-private <true|false>] [--json]
  pctx cloud init [--type <all|memory|knowledge>] [--prefix <name>] [--dry-run] [--json]
    [--profiles on|off] [--schema-id <id> --field-map <JSON>] [--confirm-rule-upgrade] [--monthly-limit-fen <n>]
  pctx memory profile|status
  pctx memory task [--approve-send|--review-only] [--require-global-isolation]  < completed-task.json
  pctx memory review|use|export <job> <node>
  pctx memory approve <job> <node> <version>
  pctx memory revoke <job>
  pctx serve [--foreground|-F] [--home <dir>] [--port <n>] [--host <ip>] [--json]
  pctx stop [--force] [--home <dir>] [--json]
  pctx restart [--home <dir>] [--port <n>] [--host <ip>] [--json]
  pctx status [--home <dir>] [--quiet] [--json]
  pctx logs [-f|--follow] [-n|--limit <n>] [--level <debug|info|warn|error>] [--module <name>] [--date <YYYY-MM-DD>] [--daemon-log] [--stats] [--json]
  pctx logs clean [--keep-days <n>] [--all] [--dry-run] [--json]
  pctx clean [--keep-days <n>] [--all] [--dry-run] [--json]
  pctx profile [--scope <default|private>] [--host <profile>] [--local] [--json]
  pctx query <text> [--mode <memories|chunks|hybrid>] [--scope <default|private>] [--top-k <n>] [--as-of <iso>] [--cloud | --no-cloud | --local] [--dingtalk | --no-dingtalk] [--dingtalk-ai]
    Optional one-time AI follow-up / 仅显式补查一次主题，替代本轮关键词 [--include-private] [--json]
    Authorized DingTalk documents by default / 默认同时查已授权钉钉文档，私人范围仅本地。
    --include-private 仅限适合接收者的私人问答，只查本地 / Private questions for authorized recipients only, local search only.
    Default hybrid searches authorized memory and knowledge. 默认 hybrid 检索获准的记忆与知识库。
    Sends short queries to authorized cloud stores by default. 默认发送简短检索词到已授权云端，--no-cloud 或 --local 仅本地。
  pctx expand <id...> [--scope <default|private>] [--local] [--json]
  pctx traverse <path_or_id> [--depth <n>] [--local] [--json]
  pctx skill use <id> [--local] [--json]
  pctx curate <text> [--self] [--title <t>] [--kind <daily|personal|procedure|wiki|skill>] [--scope <default|private>] [-f <file>] [--detach] [--local] [--json]
  pctx dream --dry-run   Preview authorized public topics across sources / 预览获准公开原文的跨来源主题
  pctx dream reviews [--json]  Evidence and changes / 本地证据与变更
  pctx dream approve|reject|renew <id> --expires <ms>  Approve, reject or recheck / 批准、驳回或重新核实
  pctx dream configure focus|interest on|off  Local context / 关注事项与兴趣自动维护
  pctx dream usage | repair-links [job|all] [execute]   Check Dream receipts / 核验归纳知识
  pctx dream share|unshare <job> <host> <absolute-dir>   Project sharing / 按项目授权或撤销
  pctx dream feedback <trace> <ref> injected|cited|used   Confirm observed use / 确认实际使用
  pctx dream history | dream show --latest   Run history / 查看归纳记录
  pctx dream retry --failed   Recheck eligible failures / 复验可恢复失败，未知写入不重发
  pctx dream recover-schema <failed-ms> <count> <original-ms> [execute]   Preview or rerun one failed rederivation once / 预览或一次性重跑再归纳的结论字段错误
  pctx dream rederive <original-ms> <count> <review-ms> [execute]   Preview or rederive one recovered review once / 预览或重新归纳一次已恢复的审核批次
  pctx dream failed-batches <unix-ms>     List failed batch IDs / 查看指定运行的失败批次标识
  pctx dream recover-batch <unix-ms> <count> <synthesis-id> [execute]   Preview or recover a single failed batch / 按原始运行和批次标识一次性恢复格式或引用异常
  pctx dream recover <unix-ms> <count> [execute]   Preview or recover one format failure / 预览或一次性恢复指定格式异常批次
  pctx dream [--dry-run] [--if-due] [--local] [--json]
      Cloud Dream processes complete topics by source in turn. / 云归纳按来源轮转处理本轮完整主题，单条等候补证。
  pctx dream status [--json]
  pctx dream enable-cloud --knowledge | disable-cloud
  Dream 云归纳处理授权后的普通日记、Agent 原话、钉钉群聊及私聊原消息，允许 Plus 推理和知识库写入，可能产生费用。
  pctx archive plan <file.md|file.txt> (--allow-model | --as knowledge|memory) [--self] [--json]
  pctx archive approve <plan> <file> [--knowledge] [--memory] [--profile] [--json]
  pctx archive status [plan] [--json]
  pctx archive recover <plan> <file> [--approve <ticket>] [--json]  Preview / 预览失败文件恢复
  Archive commands require manual approval / 文件分流需手动授权。--allow-model 将文件发送给 Plus 和 Decision，--self 确认本人陈述。审批另行提交。
  pctx usage summary|list|show [id] [--kind all|model|knowledge|memory] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--tz Asia/Shanghai] [--model name] [--purpose split|route|synthesis|privacy] [--limit n] [--snapshot id] [--cursor id] [--json]
    [--view operation|command|attempt|decision] [--operation name] [--source name] [--command pctx.kb.sync]
    Only calls initiated by pctx / 仅统计 pctx 发起的调用。独立 bl、kscli、外部 SDK 和宿主推理不计入。
  pctx inbox <list|approve|reject> [id] [--local] [--json]
  pctx kb sync <filePath> [--scope <default|private>] [--category <id>] [--index-id <id>] [--dry-run] [--local] [--json]
  pctx forget <query> [--scope <default|private>] [--apply] [--local] [--json]
  pctx plugin <list|enable|disable|add|remove|doctor> [args...] [--json]
  pctx plugin mode dingtalk-dws <live|poll> [--json]
  pctx plugin search dingtalk-dws <docSearch|aiSearch|keywordRead> <on|off> [--json]
    Keyword and excerpt reading default on, AI only by request / 默认关键词与局部读取，AI 仅允许显式补查
  pctx reindex [--local] [--json]
  pctx mcp-stdio [--home <dir>]
  pctx connect [codex|claude|cursor|qoder|antigravity|agy|--all]  接入宿主 / connect hosts
  pctx connect <codex|claude|qoder> --transcript-root <dir>  绑定转录目录 / bind transcript directory
  pctx connect skill [--dir <path>] | pctx connect mcp  安装技能或输出配置 / skill or MCP config
  pctx disconnect <host>  停止新增采集，保留历史 / keep history
  pctx agents [doctor|repair] [host]  检查或修复 / inspect or repair
  pctx permissions --host <host> [--mode local|search|manual|auto] [--chat on|off] [--documents on|off] [--recall off|local|smart|parallel] [--results 5 --tokens 1500 --minutes 15 --localMs 450 --cloudMs 1500] [--inherit]
    Smart searches locally then online. Parallel runs both together. Authorized hooks send short extracted topics even on local hits.
    智能模式先查本地再查云端，并行模式同时检索。获准时即使本地命中也会发送精简主题词。
  pctx hook <agy-session-start|agy-stop|codex-session-start|claude-session-start|stop> [--host <profile>] [--home <dir>]
  pctx connectors install <claude|cursor|codex|agy|desktop> [--global|-g] [--dir <path>] [--type <skill|mcp|all>] [--json]

Global options:
  --debug      Stream live structured diagnostic logs to stderr for the current command
`;

async function followStructuredLogs(options: {
  logger: PctxLogger;
  minLevel?: LogLevel;
  moduleFilter?: string;
  asJson: boolean;
  useColor: boolean;
  signal?: AbortSignal;
}): Promise<void> {
  let currentDay = formatDateYmd();
  let currentFile = options.logger.getLogFilePath(currentDay);
  let byteOffset = existsSync(currentFile) ? statSync(currentFile).size : 0;
  let remainder = "";

  const emitLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    try {
      const rec = LogRecordSchema.parse(JSON.parse(trimmed));
      if (options.minLevel && !isLogLevelAtLeast(rec.level, options.minLevel)) return;
      if (options.moduleFilter && rec.module.toLowerCase() !== options.moduleFilter) return;
      if (options.asJson) {
        process.stdout.write(`${JSON.stringify(rec)}\n`);
      } else {
        process.stdout.write(`${formatLogLineHuman(rec, options.useColor)}\n`);
      }
    } catch {
      // skip partial / malformed JSON line
    }
  };

  await new Promise<void>((resolveFollow) => {
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolveFollow();
    };

    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    options.signal?.addEventListener("abort", stop, { once: true });

    const poll = () => {
      const today = formatDateYmd();
      if (today !== currentDay) {
        // Flush any remaining bytes from yesterday's file before rolling over
        if (existsSync(currentFile)) {
          const buf = readFileSync(currentFile);
          if (buf.length > byteOffset) {
            const chunk = remainder + buf.subarray(byteOffset).toString("utf-8");
            const lines = chunk.split(/\r?\n/);
            remainder = "";
            for (const l of lines) emitLine(l);
          }
        }
        currentDay = today;
        currentFile = options.logger.getLogFilePath(currentDay);
        byteOffset = 0;
        remainder = "";
      }

      if (!existsSync(currentFile)) return;
      let buf: Buffer;
      try {
        buf = readFileSync(currentFile);
      } catch {
        return;
      }
      if (buf.length < byteOffset) {
        byteOffset = 0;
        remainder = "";
      }
      if (buf.length === byteOffset) return;

      const chunk = remainder + buf.subarray(byteOffset).toString("utf-8");
      byteOffset = buf.length;
      const lines = chunk.split(/\r?\n/);
      remainder = lines.pop() ?? "";
      for (const l of lines) emitLine(l);
    };

    const timer = setInterval(poll, 350);
  });
}

async function followRawTextFile(filePath: string, signal?: AbortSignal): Promise<void> {
  let byteOffset = existsSync(filePath) ? statSync(filePath).size : 0;
  await new Promise<void>((resolveFollow) => {
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolveFollow();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    signal?.addEventListener("abort", stop, { once: true });

    const timer = setInterval(() => {
      if (!existsSync(filePath)) return;
      try {
        const buf = readFileSync(filePath);
        if (buf.length < byteOffset) byteOffset = 0;
        if (buf.length > byteOffset) {
          process.stdout.write(buf.subarray(byteOffset).toString("utf-8"));
          byteOffset = buf.length;
        }
      } catch {
        // ignore transient read error
      }
    }, 350);
  });
}

function formatBootstrapContextBlock(data: ProfileResponse, connector?: "codex"): string {
  const skillsLine =
    data.catalog.skills.length > 0
      ? data.catalog.skills.map((s) => `${s.id} (${s.name}: ${s.description})`).join("; ")
      : "(none)";
  const interestsLine = data.interests.length > 0 ? data.interests.join(", ") : "(none)";
  return [
    "<pctx_bootstrap>",
    `# Personal Agent Context (scopes: ${data.scopes.join(", ")}, digest=${data.catalog.digestCount}, daily=${data.catalog.dailyCount})`,
    data.profile.trim(),
    data.active.trim(),
    `Recent Interests: ${interestsLine}`,
    `Available Skills: ${skillsLine}`,
    'Tip: Use `pctx query "<topic>" --json` for authorized cloud recall (--no-cloud for local only) and `pctx curate "<summary>" --detach` to persist key learnings.',
    connector ? articleLearningPolicy(connector) : "",
    "</pctx_bootstrap>",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function runCli(argv: string[], hooks: CliRuntimeHooks = {}): Promise<number> {
  return pctxEntry("cli", () => executeCli(argv, hooks));
}
async function executeCli(argv: string[], hooks: CliRuntimeHooks): Promise<number> {
  const parsed = parseArgv(argv);
  const [command, ...restPos] = parsed.positionals;
  const asJson = boolFlag(parsed.flags, "json");
  const debugMode = boolFlag(parsed.flags, "debug");
  const home = strFlag(parsed.flags, "home");
  // When `--debug` is set for a single CLI invocation, execute in-process so live diagnostics stream directly to stderr
  const forceLocal = boolFlag(parsed.flags, "local") || debugMode;
  const cloud =
    !forceLocal &&
    !boolFlag(parsed.flags, "no-cloud") &&
    !(command === "query" && parsed.flags["include-private"] === true);
  if (
    command === "query" &&
    ([
      "dingtalk-ai",
      "dingtalk",
      "no-dingtalk",
      "cloud",
      "no-cloud",
      "local",
      "include-private",
    ].some((key) => key in parsed.flags && parsed.flags[key] !== true) ||
      Object.keys(parsed.flags).some(
        (key) =>
          ![
            "cloud",
            "dingtalk",
            "dingtalk-ai",
            "no-dingtalk",
            "include-private",
            "no-cloud",
            "local",
            "mode",
            "scope",
            "host",
            "top-k",
            "as-of",
            "q",
            "home",
            "bl-config",
            "json",
            "debug",
            "help",
            "h",
            "version",
            "v",
          ].includes(key),
      ) ||
      (parsed.flags.dingtalk && parsed.flags["no-dingtalk"]) ||
      (parsed.flags.cloud && !cloud) ||
      (parsed.flags.local && parsed.flags["no-cloud"]) ||
      ["host", "q", "top-k", "as-of"].some(
        (key) => key in parsed.flags && !strFlag(parsed.flags, key)?.trim(),
      ) ||
      ("mode" in parsed.flags &&
        !["memories", "chunks", "hybrid"].includes(String(parsed.flags.mode))))
  )
    throw new ContextError("INVALID_INPUT", "Invalid query switches / 查询开关无效或冲突", 400);
  const blConfigPath = strFlag(parsed.flags, "bl-config");

  if (boolFlag(parsed.flags, "version") || boolFlag(parsed.flags, "v")) {
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }

  if (!command || boolFlag(parsed.flags, "help") || boolFlag(parsed.flags, "h")) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  // Eval mode automatically disables automatic capture for this process and any spawned child processes.
  if (isEvalMode() && process.env["PCTX_DISABLE_CAPTURE"] === undefined) {
    process.env["PCTX_DISABLE_CAPTURE"] = "1";
  }

  const managedHook = command === "hook" && restPos[0] === "agent";
  if (managedHook) {
    const rawStoreFlag = strFlag(parsed.flags, "store");
    const decodedHookHome = rawStoreFlag ? Buffer.from(rawStoreFlag, "base64url").toString() : home;
    if (shouldSkipHookForHome(decodedHookHome)) {
      if (typeof process.stdin?.resume === "function" && !process.stdin.isTTY) {
        process.stdin.resume();
      }
      process.stdout.write("{}\n");
      return 0;
    }
  }
  if (
    managedHook ||
    command === "privacy" ||
    command === "sources" ||
    command === "agents" ||
    command === "connect" ||
    command === "disconnect" ||
    (command === "permissions" && "host" in parsed.flags)
  ) {
    const flag = (key: string) => strFlag(parsed.flags, key);
    const local = new StateStore(
      managedHook && flag("store") ? Buffer.from(flag("store")!, "base64url").toString() : home,
    );
    const dir = local.paths.home;
    const [target, selected] = restPos;
    if (
      "transcript-root" in parsed.flags &&
      (command !== "connect" ||
        !target ||
        !["codex", "claude", "qoder"].includes(target) ||
        !flag("transcript-root"))
    )
      throw Error("Invalid transcript root / 转录目录参数无效");
    const output = (result: unknown) => writeOut(result, true, "");
    if (command === "connect" && target === "mcp") {
      output({ mcpServers: { pctx: mcp(dir) } });
      return 0;
    }
    if (command === "connect" && target === "skill") {
      output(sharedSkill(flag("dir") ?? resolve(homedir(), ".agents", "skills")));
      return 0;
    }
    if (!existsSync(local.paths.config)) throw Error("Run pctx init / 请先初始化");
    const cfg = local.loadConfig();
    if (!cfg.v3) throw Error("V3 required / 需要 V3");
    const catalog = new Catalog(dir, cfg.v3.tenant, cfg.v3.principal);
    try {
      if (command === "privacy" || command === "sources") {
        writeOut(policyCommand(catalog, cfg, command, restPos, parsed.flags), true, "");
        return 0;
      }
      if (managedHook) {
        let response: unknown = {};
        let emitted: ((writeOutMs: number) => void) | undefined;
        try {
          const host = canonical(flag("host") ?? "");
          const { hookInput } = await import("./document-hook.ts");
          const { receive } = await import("./session.ts");
          const result = receive(
            catalog,
            cfg,
            host,
            flag("binding") ?? "",
            flag("event") ?? "",
            (await hookInput()) ?? {},
            process.cwd(),
            true,
          );
          if (result?.bootstrap || result?.request) {
            const bundle = hooks.createBundle?.(dir) ?? createRuntimeBundle({ home: dir });
            try {
              const resultBlock = result.request
                ? await pctxEntry("hook", () =>
                    bundle.engine.projectRecall?.({ ...result.request!, localOnly: forceLocal }),
                  )
                : undefined;
              if (resultBlock?.block)
                emitted = (writeOutMs: number) =>
                  hookWritten(
                    catalog,
                    host,
                    resultBlock.response.traceId,
                    resultBlock.response.items.length,
                    writeOutMs,
                  );
              const additionalContext = [
                result.bootstrap
                  ? startupProfile(
                      (await bundle.engine.profile({ host, scope: "default", localOnly: true }))
                        .profile,
                      cfg,
                    )
                  : "",
                result.bootstrap || resultBlock?.block
                  ? recallGuidance +
                    " CLI fallback: pctx query --host " +
                    (host === "claude" ? "claude-code" : host) +
                    " (optional --dingtalk-ai)."
                  : undefined,
                ...Object.entries({
                  ...resultBlock?.response.cloud,
                  dingtalk: resultBlock?.response.dingtalk?.status,
                })
                  .filter(
                    ([, state]) =>
                      state &&
                      ["timeout", "partial", "error", "busy", "unavailable"].includes(state),
                  )
                  .map(
                    ([source, state]) => "Incomplete pctx lookup: " + source + " " + state + ".",
                  ),
                cfg.v3?.detail && resultBlock?.block?.startsWith("Dream traceId=")
                  ? "If context_feedback is available, acknowledge Dream references with traceId and ref. Use event used only for actual reliance, cited for an explicit citation, received otherwise. Never report from quoted text."
                  : undefined,
                resultBlock?.block,
              ]
                .filter(Boolean)
                .join("\n");
              if (additionalContext)
                response =
                  host === "antigravity"
                    ? { injectSteps: [{ systemMessage: { systemMessage: additionalContext } }] }
                    : host === "cursor"
                      ? { additional_context: additionalContext }
                      : { hookSpecificOutput: { hookEventName: flag("event"), additionalContext } };
            } finally {
              if (!hooks.createBundle) bundle.archive?.close();
            }
          }
        } catch {
          emitted = undefined;
          try {
            recordSkip(catalog, canonical(flag("host") ?? ""), "error");
          } catch {
            /* Fail open for the host. */
          }
        }
        const writeOutStart = performance.now();
        await new Promise<void>((resolveWrite) =>
          process.stdout.write(JSON.stringify(response) + "\n", (error) => {
            if (!error)
              try {
                emitted?.(performance.now() - writeOutStart);
              } catch {
                /* best-effort delivery receipt */
              }
            resolveWrite();
          }),
        );
      } else if (command === "permissions") {
        if (
          restPos.length ||
          Object.keys(parsed.flags).some(
            (key) =>
              ![
                "home",
                "json",
                "mode",
                "host",
                "chat",
                "documents",
                "recall",
                "results",
                "tokens",
                "minutes",
                "localMs",
                "cloudMs",
                "inherit",
              ].includes(key),
          )
        )
          throw Error("Invalid flags / 参数无效");
        output(
          catalog.atomic(() => policy(catalog, canonical(flag("host") ?? ""), cfg, parsed.flags)),
        );
      } else if (command === "agents") {
        if (target && !["doctor", "repair", "list"].includes(target))
          throw Error("Invalid action / 操作无效");
        output(manage(catalog, dir, target ?? "list", selected ? [selected] : hosts));
      } else {
        if (selected || (command === "disconnect" && !target) || (target && parsed.flags.all))
          throw Error("Expected one host / 请指定一个宿主");
        output(
          manage(
            catalog,
            dir,
            command,
            target
              ? [target]
              : boolFlag(parsed.flags, "all")
                ? hosts
                : asJson
                  ? []
                  : await choose(),
            flag("transcript-root"),
          ),
        );
      }
    } finally {
      catalog.close();
    }
    return 0;
  }
  if (command === "init" || command === "permissions") {
    const init = command === "init";
    const controls = parseControls(parsed.flags, argv);
    const allowed = [
      ...controlFlags,
      "home",
      "json",
      "mode",
      "bl-config",
      "dingtalk",
      "groups",
      "direct",
      "dws-documents",
      "minutes",
      "agent",
      "attachments",
      "default-scope",
      ...(init ? ["force", "cloud", "import-bl"] : ["show"]),
    ];
    const mode = "mode" in parsed.flags ? parseMode(parsed.flags.mode) : undefined;
    const { agent, attachments, dingtalk } = parsed.flags;
    const selections: NonNullable<
      import("../adapters/bailian/cloud-init.ts").SetupPatch["channels"]
    > = {};
    for (const key of ["groups", "direct", "documents", "minutes"] as const) {
      const value = parsed.flags[key === "documents" ? "dws-documents" : key];
      if (value === undefined) continue;
      if (value !== "local" && value !== "auto")
        throw new ContextError("INVALID_INPUT", "钉钉模式须为 auto 或 local", 400);
      selections[key] = value;
    }
    const channels = Object.keys(selections).length ? selections : undefined;
    if (
      (agent !== undefined && agent !== "auto" && agent !== "local") ||
      (attachments !== undefined && attachments !== "auto" && attachments !== "local")
    )
      throw new ContextError("INVALID_INPUT", "原件归档须为 auto 或 local", 400);
    if (dingtalk !== undefined && dingtalk !== "auto" && dingtalk !== "local")
      throw new ContextError("INVALID_INPUT", "钉钉模式须为 auto 或 local", 400);
    const defaultScope = parsed.flags["default-scope"];
    if (defaultScope !== undefined && defaultScope !== "default" && defaultScope !== "private")
      throw new ContextError("INVALID_INPUT", "默认范围须为 default 或 private", 400);
    const cloud = boolFlag(parsed.flags, "cloud");
    if (
      restPos.length ||
      Object.keys(parsed.flags).some((k) => !allowed.includes(k)) ||
      ((mode || defaultScope || dingtalk || controls || channels || agent || attachments) &&
        parsed.flags.show) ||
      (mode === "local" && cloud)
    )
      throw new ContextError("INVALID_INPUT", "参数不兼容，请查看 pctx --help", 400);
    const result = init
      ? initPctxHome({ home, force: boolFlag(parsed.flags, "force") })
      : undefined;
    const store = new StateStore(home);
    if (!existsSync(store.paths.config))
      throw new ContextError("INVALID_INPUT", "请先运行 pctx init", 400);
    const importBl = boolFlag(parsed.flags, "import-bl");
    if (
      mode ||
      importBl ||
      defaultScope ||
      dingtalk ||
      controls ||
      channels ||
      agent ||
      attachments
    )
      applySetupPatch(
        store,
        { mode, importBl, defaultScope, dingtalk, controls, channels, agent, attachments },
        blConfigPath,
      );
    if (cloud) {
      const runtime = hooks.createBundle?.(home) ?? createRuntimeBundle({ home, blConfigPath });
      try {
        await runtime.initializeCloud({ type: "all" });
      } finally {
        if (!hooks.createBundle) runtime.archive?.close();
      }
    }
    if (init && !asJson && process.stdin.isTTY && process.stdout.isTTY) {
      const targets = await choose();
      const scope = store.loadConfig().v3;
      if (targets.length && scope) {
        const catalog = new Catalog(store.paths.home, scope.tenant, scope.principal);
        try {
          writeOut(manage(catalog, store.paths.home, "connect", targets), true, "");
        } finally {
          catalog.close();
        }
      }
    }
    const view = inspectSetupStatus(store, blConfigPath).permissions;
    const restart =
      !!(
        mode ||
        importBl ||
        cloud ||
        defaultScope ||
        dingtalk ||
        controls ||
        channels ||
        agent ||
        attachments
      ) && !!readPidFile(store.paths.home);
    writeOut(
      { ...result, permissions: view, restart },
      asJson,
      (result ? "Initialized bailian-context at " + result.home + "\n" : "") +
        permissionText(view) +
        (restart ? "\n后台运行中，请重启后台以加载新权限。" : ""),
    );
    return 0;
  }

  if (command === "connectors") {
    const [sub, agent] = restPos;
    if (sub !== "install" || !agent) {
      throw new ContextError(
        "INVALID_INPUT",
        "Usage: pctx connectors install <claude|cursor|codex|agy|desktop> [--global|-g] [--dir <path>] [--type <skill|mcp|all>]",
        400,
      );
    }
    const isGlobal = boolFlag(parsed.flags, "global") || boolFlag(parsed.flags, "g");
    const rawDir = strFlag(parsed.flags, "dir");
    const projectDir = rawDir ? resolve(rawDir) : undefined;
    const type = strFlag(parsed.flags, "type") as "skill" | "mcp" | "all" | undefined;
    const daemonUrl = strFlag(parsed.flags, "url");
    const res = installConnector({
      agent: agent as SupportedConnectorAgent,
      projectDir,
      global: isGlobal,
      type,
      daemonUrl,
    });
    writeOut(
      res,
      asJson,
      `Installed ${res.agent} (${res.scope}) connector:\n${res.writtenFiles.map((f) => `  - ${f}`).join("\n")}`,
    );
    return 0;
  }

  if (command === "deliver" || (command === "hook" && restPos[0] === "document")) {
    const hook = command === "hook";
    if (hook && shouldSkipHookForHome(home)) {
      if (typeof process.stdin?.resume === "function" && !process.stdin.isTTY) {
        process.stdin.resume();
      }
      process.stdout.write("{}\n");
      return 0;
    }
    let queued = 0;
    try {
      const { fromStdin, enqueueDocuments } = await import("./document-hook.ts");
      const event = hook
        ? await fromStdin(strFlag(parsed.flags, "host") ?? "")
        : { cwd: process.cwd(), files: restPos };
      if (
        !hook &&
        (!restPos.length ||
          Object.keys(parsed.flags).some(
            (key) => !["home", "json", "final", "host", "watch", "unwatch"].includes(key),
          ) ||
          ("watch" in parsed.flags && "unwatch" in parsed.flags) ||
          ("host" in parsed.flags && !strFlag(parsed.flags, "host")))
      )
        throw new ContextError("INVALID_INPUT", "pctx deliver [--final] -- <document...>", 400);
      const store = new StateStore(home);
      if (
        event?.files.length &&
        existsSync(store.paths.config) &&
        !forceLocal &&
        !parsed.flags.private &&
        !parsed.flags.scope
      )
        queued = enqueueDocuments(
          store.paths.home,
          store.loadConfig(),
          event.cwd,
          event.files,
          !hook && boolFlag(parsed.flags, "final"),
          hook ? (strFlag(parsed.flags, "host") ?? "") : undefined,
          hook ? undefined : strFlag(parsed.flags, "host"),
          hook
            ? undefined
            : boolFlag(parsed.flags, "unwatch")
              ? "unwatch"
              : boolFlag(parsed.flags, "watch")
                ? "watch"
                : undefined,
        );
    } catch (error) {
      if (!hook) throw error;
    }
    if (hook) process.stdout.write("{}\n");
    else
      writeOut(
        { queued, requested: restPos.length },
        asJson,
        "Queued for review / 已登记 " +
          queued +
          " / " +
          restPos.length +
          "，未登记项留在本地。登记不代表入库成功。Upload not confirmed.",
      );
    return hook || queued === restPos.length ? 0 : 1;
  }
  if (command === "hook") {
    const [hookEvent] = restPos;
    // Drain piped stdin non-blockingly so host runners (e.g. Antigravity hooks.json) never see EPIPE
    if (typeof process.stdin?.resume === "function" && !process.stdin.isTTY) {
      process.stdin.resume();
    }
    if (
      [
        "agy-session-start",
        "codex-session-start",
        "claude-session-start",
        "agy-stop",
        "stop",
      ].includes(hookEvent ?? "") &&
      shouldSkipHookForHome(home)
    ) {
      if (hookEvent === "agy-session-start") {
        process.stdout.write("{}\n");
      } else if (hookEvent === "agy-stop") {
        process.stdout.write(`${JSON.stringify({ decision: "" })}\n`);
      }
      return 0;
    }

    const paths = getPctxPaths(home);
    const initialized = existsSync(paths.config);

    if (hookEvent === "agy-session-start") {
      if (!initialized) {
        process.stdout.write("{}\n");
        return 0;
      }
      try {
        const hookBundle = hooks.createBundle
          ? hooks.createBundle(home)
          : createRuntimeBundle({ home, blConfigPath });
        const hookCfg = hookBundle.engine.getConfig();
        const hostProfile = strFlag(parsed.flags, "host") ?? "desktop";
        const { client } = forceLocal
          ? { client: undefined }
          : await resolveMatchingDaemon(paths.home, hookCfg.daemon.host, hookCfg.daemon.port, 250);
        const profileData = client
          ? await client.request<ProfileResponse>(
              "GET",
              `/v1/profile?host=${encodeURIComponent(hostProfile)}`,
            )
          : await hookBundle.engine.profile({ host: hostProfile });
        const payload = {
          injectSteps: [
            {
              systemMessage: {
                systemMessage: formatBootstrapContextBlock(profileData),
              },
            },
          ],
        };
        process.stdout.write(`${JSON.stringify(payload)}\n`);
      } catch {
        process.stdout.write("{}\n");
      }
      return 0;
    }

    if (hookEvent === "codex-session-start") {
      if (!initialized) return 0;
      try {
        const hookBundle = hooks.createBundle
          ? hooks.createBundle(home)
          : createRuntimeBundle({ home, blConfigPath });
        const hookCfg = hookBundle.engine.getConfig();
        const hostProfile = strFlag(parsed.flags, "host") ?? "codex";
        const { client } = forceLocal
          ? { client: undefined }
          : await resolveMatchingDaemon(paths.home, hookCfg.daemon.host, hookCfg.daemon.port, 250);
        const profileData = client
          ? await client.request<ProfileResponse>(
              "GET",
              `/v1/profile?host=${encodeURIComponent(hostProfile)}`,
            )
          : await hookBundle.engine.profile({ host: hostProfile });
        const payload = {
          hookSpecificOutput: {
            hookEventName: "SessionStart",
            additionalContext: formatBootstrapContextBlock(profileData, "codex"),
          },
        };
        process.stdout.write(`${JSON.stringify(payload)}\n`);
      } catch {
        // fail-open
      }
      return 0;
    }

    if (hookEvent === "claude-session-start") {
      if (!initialized) return 0;
      try {
        const hookBundle = hooks.createBundle
          ? hooks.createBundle(home)
          : createRuntimeBundle({ home, blConfigPath });
        const hookCfg = hookBundle.engine.getConfig();
        const hostProfile = strFlag(parsed.flags, "host") ?? "claude-code";
        const { client } = forceLocal
          ? { client: undefined }
          : await resolveMatchingDaemon(paths.home, hookCfg.daemon.host, hookCfg.daemon.port, 250);
        const profileData = client
          ? await client.request<ProfileResponse>(
              "GET",
              `/v1/profile?host=${encodeURIComponent(hostProfile)}`,
            )
          : await hookBundle.engine.profile({ host: hostProfile });
        process.stdout.write(`${formatBootstrapContextBlock(profileData)}\n`);
      } catch {
        // fail-open so agent startup is never blocked
      }
      return 0;
    }

    if (hookEvent === "agy-stop" || hookEvent === "stop") {
      if (initialized) {
        try {
          const hookBundle = hooks.createBundle
            ? hooks.createBundle(home)
            : createRuntimeBundle({ home, blConfigPath });
          const hookCfg = hookBundle.engine.getConfig();
          const { client } = forceLocal
            ? { client: undefined }
            : await resolveMatchingDaemon(
                paths.home,
                hookCfg.daemon.host,
                hookCfg.daemon.port,
                250,
              );
          if (client) {
            await client.request("POST", "/v1/dream", { ifDue: true });
          } else {
            await hookBundle.dream.maybeCatchUp({ localOnly: forceLocal });
          }
        } catch {
          // fail-open
        }
      }
      if (hookEvent === "agy-stop") {
        process.stdout.write(`${JSON.stringify({ decision: "" })}\n`);
      }
      return 0;
    }

    throw new ContextError(
      "INVALID_INPUT",
      "Usage: pctx hook <agy-session-start|agy-stop|codex-session-start|claude-session-start|stop> [--host <profile>]",
      400,
    );
  }

  if (
    command === "mcp-stdio" &&
    home &&
    (hasExplicitNonDefaultPctxHome() || isTruthyEnv(process.env["PCTX_ISOLATED"])) &&
    isDefaultProductionHome(home)
  ) {
    await runIsolatedNoopMcpStdio(pkg.version);
    return 0;
  }

  const bundle = hooks.createBundle
    ? hooks.createBundle(home)
    : createRuntimeBundle({ home, blConfigPath });
  const { engine, dream, governance, scheduler, pluginHost } = bundle;
  if (debugMode) {
    engine.logger.setDebugStderr(true);
  }
  const cfg = engine.getConfig();
  const homeDir = engine.stateStore.paths.home;
  const caller = strFlag(parsed.flags, "host");
  if (
    bundle.archive &&
    caller &&
    [...hosts, "agy", "claude-code"].includes(caller) &&
    ["curate", "query", "expand"].includes(command)
  ) {
    const access = policy(bundle.archive.store, canonical(caller), cfg);
    if (
      command === "curate"
        ? !access.chat || (access.mode !== "auto" && !forceLocal)
        : access.mode === "local" && command !== "query"
    )
      throw new ContextError("SCOPE_DENIED", "Host policy denies this action / 宿主权限不足", 403);
  }

  if (
    ["curate", "query"].includes(command) &&
    "scope" in parsed.flags &&
    !["default", "private"].includes(String(parsed.flags.scope))
  )
    throw new ContextError("INVALID_INPUT", "请明确指定 --scope private 或 default", 400);
  if (command === "dream" && restPos.length) {
    const action = restPos[0];
    const target = bundle.archive?.options.manualTarget;
    const cloud = bundle.archive?.cloudDream;
    if (["usage", "share", "unshare", "feedback", "repair-links"].includes(action)) {
      if (
        !cloud ||
        !cfg.v3?.detail ||
        Object.keys(parsed.flags).some((k) => !["json", "home", "dry-run"].includes(k)) ||
        (boolFlag(parsed.flags, "dry-run") && action !== "repair-links")
      )
        throw new ContextError("INVALID_INPUT", "Invalid Dream command / 归纳命令无效", 400);
      if (action === "repair-links") {
        const [, which = "all", execute] = restPos;
        if (
          restPos.length > 3 ||
          (execute && (execute !== "execute" || forceLocal || boolFlag(parsed.flags, "dry-run"))) ||
          (which !== "all" && !/^[a-f0-9]{64}$/u.test(which))
        )
          throw new ContextError("INVALID_INPUT", "Invalid repair / 修复参数无效", 400);
        const rows = cloud.reuseInventory().filter((e) => which === "all" || e.job === which);
        if (execute)
          for (const row of rows)
            if (row.state === "missing_layout") row.state = await cloud.repairLayout(row.job);
        writeOut(rows, asJson, JSON.stringify(rows, null, 2));
        return 0;
      }
      const view = cloud.manageReuse(action, restPos.slice(1));
      writeOut(view, asJson, JSON.stringify(view, null, 2));
      return 0;
    }
    if (action === "rederive" || action === "recover-schema") {
      if (
        !cloud ||
        !cfg.v3?.detail ||
        forceLocal ||
        ![4, 5].includes(restPos.length) ||
        !restPos
          .slice(1, 4)
          .every((value) => /^[1-9]\d*$/u.test(value) && Number.isSafeInteger(Number(value))) ||
        (restPos.length === 5 && (restPos[4] !== "execute" || boolFlag(parsed.flags, "dry-run")))
      )
        throw new ContextError("INVALID_INPUT", "Invalid rederivation / 再归纳参数无效", 400);
      const view = await cloud.recover(
        Number(restPos[1]),
        Number(restPos[2]),
        restPos.length === 5,
        action === "rederive" ? Number(restPos[3]) : undefined,
        action === "recover-schema" ? Number(restPos[3]) : undefined,
      );
      writeOut(view, asJson, JSON.stringify(view, null, 2));
      return 0;
    }
    if (action === "failed-batches") {
      if (
        !cloud ||
        !cfg.v3?.detail ||
        restPos.length !== 2 ||
        !/^[1-9]\d*$/u.test(restPos[1]) ||
        !Number.isSafeInteger(Number(restPos[1]))
      )
        throw new ContextError("INVALID_INPUT", "Invalid run / 运行参数无效", 400);
      const view = cloud.failedBatches(Number(restPos[1]));
      writeOut(view, asJson, JSON.stringify(view, null, 2));
      return 0;
    }
    if (action === "recover-batch") {
      if (
        !cloud ||
        !cfg.v3?.detail ||
        forceLocal ||
        "no-cloud" in parsed.flags ||
        ![4, 5].includes(restPos.length) ||
        !restPos
          .slice(1, 3)
          .every((value) => /^[1-9]\d*$/u.test(value) && Number.isSafeInteger(Number(value))) ||
        !/^[a-f0-9]{64}$/u.test(restPos[3]) ||
        (restPos.length === 5 && (restPos[4] !== "execute" || boolFlag(parsed.flags, "dry-run")))
      )
        throw new ContextError("INVALID_INPUT", "Invalid batch / 批次参数无效", 400);
      const view = await cloud.recover(
        Number(restPos[1]),
        Number(restPos[2]),
        restPos.length === 5,
        undefined,
        undefined,
        restPos[3],
      );
      writeOut(view, asJson, JSON.stringify(view, null, 2));
      return 0;
    }
    if (action === "recover") {
      if (
        !cloud ||
        !cfg.v3?.detail ||
        forceLocal ||
        ![3, 4].includes(restPos.length) ||
        (restPos.length === 4 && (restPos[3] !== "execute" || boolFlag(parsed.flags, "dry-run")))
      )
        throw new ContextError("INVALID_INPUT", "Invalid recovery / 无法恢复", 400);
      const view = await cloud.recover(
        Number(restPos[1]),
        Number(restPos[2]),
        restPos[3] === "execute",
      );
      writeOut(view, asJson, JSON.stringify(view, null, 2));
      return 0;
    }
    if (["reviews", "approve", "reject", "renew", "configure"].includes(action)) {
      if (
        forceLocal ||
        boolFlag(parsed.flags, "dry-run") ||
        restPos.length !== (action === "reviews" ? 1 : action === "configure" ? 3 : 2)
      )
        throw new ContextError("INVALID_INPUT", "Invalid review action / 审核参数无效", 400);
      const { reviewAction } = await import("../v3/reviews.ts");
      const view = await reviewAction(
        engine,
        bundle.archive,
        action === "reviews"
          ? { action: "list" }
          : action === "configure"
            ? {
                action,
                kind: restPos[1],
                enabled: restPos[2] === "on" ? true : restPos[2] === "off" ? false : undefined,
              }
            : { action, id: restPos[1], expires: Number(strFlag(parsed.flags, "expires")) },
      );
      writeOut(view, asJson, JSON.stringify(view, null, 2));
      return 0;
    }
    if (restPos.length === 1 && ["history", "show", "retry"].includes(action)) {
      if (!cloud || !bundle.archive?.registry.scopeValid() || !cfg.v3?.detail)
        throw new ContextError(
          "SCOPE_DENIED",
          "Dream access unavailable / 当前不可访问归纳明细",
          403,
        );
      if (
        (action === "retry" &&
          (!boolFlag(parsed.flags, "failed") || forceLocal || boolFlag(parsed.flags, "dry-run"))) ||
        (action === "show" && !boolFlag(parsed.flags, "latest"))
      )
        throw new ContextError(
          "INVALID_INPUT",
          "Use --failed or --latest / 请指定相应筛选参数",
          400,
        );
      const view =
        action === "retry"
          ? await cloud.run(false, cfg.dream.maxUnits, undefined, true)
          : cloud.history(action === "show");
      writeOut(view, asJson, JSON.stringify(view, null, 2));
      return 0;
    }
    if (action === "status" && restPos.length === 1) {
      const view = cloud?.status() ?? {
        local: cfg.dream.enabled,
        cron: cfg.dream.cron,
        autoKnowledge: false,
      };
      writeOut(view, asJson, JSON.stringify(view, null, 2));
      return 0;
    }
    if (
      restPos.length !== 1 ||
      !["enable-cloud", "disable-cloud"].includes(action) ||
      Object.keys(parsed.flags).some((k) => !["knowledge", "json", "home"].includes(k))
    )
      throw new ContextError("INVALID_INPUT", "Invalid Dream options", 400);
    if (action === "enable-cloud") {
      if (
        !target ||
        !bundle.manual ||
        !cloud ||
        !boolFlag(parsed.flags, "knowledge") ||
        !cfg.models ||
        !cfg.bailian.knowledge.agentId ||
        !cfg.bailian.knowledge.indexId ||
        !cfg.bailian.knowledge.categoryId
      )
        throw new ContextError(
          "SCOPE_DENIED",
          "请先配置 V3、百炼、知识库与模型，并显式指定 --knowledge",
          403,
        );
      if (!cloud.enabled()) {
        cfg.dream.enabled = true;
        cfg.dream.synthesisEnabled = true;
        cfg.dream.autoKnowledge = { since: Date.now(), target };
      }
    } else {
      cfg.dream.synthesisEnabled = false;
      delete cfg.dream.autoKnowledge;
    }
    engine.stateStore.saveConfig(cfg);
    writeOut(
      { autoKnowledge: !!cfg.dream.autoKnowledge, restart: true },
      asJson,
      "Dream 配置已更新，请重启 pctx 后台使配置生效",
    );
    return 0;
  }

  if (command === "memory") {
    const service = bundle.archive?.native;
    if (
      !service ||
      forceLocal ||
      Object.keys(parsed.flags).some(
        (k) =>
          !["home", "json", "approve-send", "review-only", "require-global-isolation"].includes(k),
      )
    )
      throw new ContextError("SCOPE_DENIED", "请核对云端权限与参数", 403);
    const [op, job, node, version] = restPos;
    if (
      ("review-only" in parsed.flags &&
        (op !== "task" ||
          "approve-send" in parsed.flags ||
          parsed.flags["review-only"] !== true)) ||
      ("approve-send" in parsed.flags && (op !== "task" || parsed.flags["approve-send"] !== true))
    )
      throw new ContextError("INVALID_INPUT", "请明确选择任务送抽或仅待审", 400);
    let data: unknown;
    if (op === "profile" && !job) data = await service.profile();
    else if (op === "status" && !job) data = service.status();
    else if (op === "revoke" && job && restPos.length === 2) data = service.revoke(job);
    else if (op === "task" && !job && !process.stdin.isTTY) {
      let input = "";
      process.stdin.setEncoding("utf8");
      for await (const chunk of process.stdin) {
        input += chunk;
        if (input.length > 65536) throw new ContextError("INVALID_INPUT", "轨迹过长", 400);
      }
      let task: unknown;
      try {
        task = JSON.parse(input);
      } catch {
        throw new ContextError("INVALID_INPUT", "需要有效任务 JSON", 400);
      }
      data = await service.task(
        task,
        parsed.flags["approve-send"] === true,
        !("require-global-isolation" in parsed.flags) && !("review-only" in parsed.flags),
      );
    } else if (
      (op === "review" || op === "use" || op === "export" || op === "approve") &&
      job &&
      node &&
      restPos.length === (op === "approve" ? 4 : 3)
    )
      data = await service.skill(job, node, op, version);
    else throw new ContextError("INVALID_INPUT", "请检查 memory 命令参数", 400);
    writeOut(data, asJson, JSON.stringify(data, null, 2));
    return 0;
  }
  if (command === "budget") {
    if (
      !bundle.archive ||
      restPos.length ||
      Object.keys(parsed.flags).some((k) => !["home", "json"].includes(k))
    )
      throw new ContextError("INVALID_INPUT", "请使用 pctx budget [--json]", 400);
    const info = budgetStatus(bundle.archive.store, bundle.engine.getConfig());
    writeOut(info, asJson, JSON.stringify(info, null, 2));
    return 0;
  }
  if (command === "archive") {
    const manual = bundle.manual;
    if (!manual)
      throw new ContextError("SCOPE_DENIED", "Manual cloud mode disabled / 未开启手动云归档", 403);
    const [sub, first, second] = restPos;
    const flagKeys = Object.keys(parsed.flags);
    const valid = (allowed: string[]) =>
      flagKeys.every((k) => ["home", "json", ...allowed].includes(k));
    const destination = strFlag(parsed.flags, "as");
    let result: unknown;
    if (sub === "backfill") {
      const approval = parsed.flags.approve;
      if (
        forceLocal ||
        ("approve" in parsed.flags && (typeof approval !== "string" || !approval)) ||
        argv.filter((t) => t === "--approve" || t.startsWith("--approve=")).length > 1
      )
        throw new ContextError("INVALID_INPUT", "请先预览，再明确指定批准码", 400);
      const token = typeof approval === "string" ? approval : undefined;
      const { dws, from, to } = parsed.flags;
      if (
        (dws === "groups" || dws === "direct") &&
        valid(["dws", "from", "to", "approve"]) &&
        restPos.length === 1 &&
        typeof from === "string" &&
        typeof to === "string"
      )
        result = await manual.backfill([], { channel: dws, from, to }, token);
      else if (
        valid(["approve", "as", "self"]) &&
        (!("as" in parsed.flags) || destination === "knowledge" || destination === "memory") &&
        (destination === "memory" ? parsed.flags.self === true : !("self" in parsed.flags))
      )
        result = await manual.backfill(
          restPos.slice(1),
          destination === "memory" ? "memory" : "knowledge",
          token,
        );
      else
        throw new ContextError(
          "INVALID_INPUT",
          "请指定历史文件或钉钉时间窗，个人记忆需 --self",
          400,
        );
    } else if (
      sub === "recover" &&
      first &&
      second &&
      restPos.length === 3 &&
      !forceLocal &&
      valid(["approve"]) &&
      (!("approve" in parsed.flags) || typeof parsed.flags.approve === "string")
    ) {
      result = await manual.recover(first, second, strFlag(parsed.flags, "approve"));
    } else if (
      sub === "plan" &&
      first &&
      restPos.length === 2 &&
      valid(["as", "self", "allow-model"]) &&
      (!("as" in parsed.flags) || destination === "knowledge" || destination === "memory")
    ) {
      result = await manual.plan(first, {
        model: boolFlag(parsed.flags, "allow-model"),
        self: boolFlag(parsed.flags, "self"),
        as: destination as "knowledge" | "memory" | undefined,
      });
    } else if (
      sub === "approve" &&
      first &&
      second &&
      restPos.length === 3 &&
      valid(["knowledge", "memory", "profile"])
    ) {
      result = await manual.approve(first, second, {
        knowledge: boolFlag(parsed.flags, "knowledge"),
        memory: boolFlag(parsed.flags, "memory"),
        profile: boolFlag(parsed.flags, "profile"),
      });
    } else if (sub === "status" && restPos.length <= 2 && valid([])) {
      result = manual.status(first);
    } else
      throw new ContextError(
        "INVALID_INPUT",
        "Invalid archive arguments / 请检查归档参数，参见 pctx --help",
        400,
      );
    writeOut(result, asJson, JSON.stringify(result, null, 2));
    return 0;
  }

  if (command === "usage") {
    const keys = argv.filter((token) => token.startsWith("--")).map((token) => token.split("=")[0]);
    if (new Set(keys).size !== keys.length || restPos.length > (restPos[0] === "show" ? 2 : 1))
      throw new ContextError(
        "INVALID_INPUT",
        "Duplicate or extra usage argument / 用量查询参数重复或多余",
        400,
      );
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(parsed.flags)) {
      if (["json", "home", "local", "debug", "bl-config"].includes(key)) continue;
      if (typeof value !== "string")
        throw new ContextError("INVALID_INPUT", "Missing usage option / 缺少查询参数值", 400);
      params.append(key, value);
    }
    const result = usageForHome(homeDir, cfg, restPos[0] ?? "summary", params, restPos[1]);
    writeOut(result, asJson, JSON.stringify(result, null, 2));
    return 0;
  }

  if (command === "clean" || (command === "logs" && restPos[0] === "clean")) {
    const keepDaysRaw = strFlag(parsed.flags, "keep-days");
    const keepDays = keepDaysRaw !== undefined ? Number(keepDaysRaw) : 0;
    if (Number.isNaN(keepDays) || keepDays < 0) {
      throw new ContextError("INVALID_INPUT", "--keep-days must be a non-negative integer.", 400);
    }
    const includeTraces = boolFlag(parsed.flags, "all") || boolFlag(parsed.flags, "include-traces");
    const dryRun = boolFlag(parsed.flags, "dry-run");

    const res = engine.cleanLogs({ keepDays, includeTraces, dryRun });
    const touched = [...res.removedFiles, ...res.truncatedFiles.map((f) => `${f} (truncated)`)];
    writeOut(
      res,
      asJson,
      `${dryRun ? "[dry-run] Would clean" : "Cleaned"} ${touched.length} cache log file(s), freeing ${formatBytesHuman(res.freedBytes)} (remaining: ${formatBytesHuman(res.remainingBytes)})` +
        (touched.length > 0 ? `\n${touched.map((t) => `  - ${t}`).join("\n")}` : ""),
    );
    return 0;
  }

  if (command === "logs") {
    if (boolFlag(parsed.flags, "stats")) {
      const stats = engine.getLogStorageStats();
      const lines = [
        `Cache log storage (${stats.cacheDir}):`,
        `  total: ${formatBytesHuman(stats.totalBytes)} (hard cap: ${formatBytesHuman(cfg.daemon.logMaxTotalBytes)}, per-file cap: ${formatBytesHuman(cfg.daemon.logMaxFileBytes)})`,
        `  app logs: ${formatBytesHuman(stats.appLogBytes)}, daemon.log: ${formatBytesHuman(stats.daemonLogBytes)}, traces: ${formatBytesHuman(stats.traceBytes)}`,
        ...stats.files.map((f) => `  - ${f.name} [${f.kind}]: ${formatBytesHuman(f.bytes)}`),
      ];
      writeOut(stats, asJson, lines.join("\n"));
      return 0;
    }

    const follow = boolFlag(parsed.flags, "follow") || boolFlag(parsed.flags, "f");
    const showDaemonLog = boolFlag(parsed.flags, "daemon-log");
    const limitRaw = strFlag(parsed.flags, "limit") ?? strFlag(parsed.flags, "n");
    const limit = limitRaw ? Math.max(1, Number(limitRaw) || 50) : 50;

    if (showDaemonLog) {
      const daemonLogPath = engine.stateStore.paths.daemonLog;
      const rawText = existsSync(daemonLogPath) ? readFileSync(daemonLogPath, "utf-8") : "";
      const tailLines = rawText
        .split(/\r?\n/)
        .filter((l, idx, arr) => !(idx === arr.length - 1 && l === ""))
        .slice(-limit);
      if (asJson) {
        process.stdout.write(
          `${JSON.stringify({ path: daemonLogPath, lines: tailLines }, null, 2)}\n`,
        );
      } else {
        process.stdout.write(
          tailLines.length > 0
            ? `${tailLines.join("\n")}\n`
            : `(daemon.log is empty at ${daemonLogPath})\n`,
        );
      }
      if (follow) {
        await followRawTextFile(daemonLogPath);
      }
      return 0;
    }

    const rawLevel = strFlag(parsed.flags, "level");
    let minLevel: LogLevel | undefined;
    if (rawLevel) {
      const parsedLvl = LogLevelSchema.safeParse(rawLevel.toLowerCase());
      if (!parsedLvl.success) {
        throw new ContextError(
          "INVALID_INPUT",
          `Invalid --level "${rawLevel}". Expected debug | info | warn | error.`,
          400,
        );
      }
      minLevel = parsedLvl.data;
    }
    const moduleFilter = strFlag(parsed.flags, "module")?.trim().toLowerCase() || undefined;
    const date = strFlag(parsed.flags, "date");

    const records: LogRecord[] = engine.logger.readLogs({
      date,
      level: minLevel,
      module: moduleFilter,
      limit,
    });
    const useColor = Boolean(process.stdout.isTTY) && !asJson;

    if (asJson && !follow) {
      process.stdout.write(
        `${JSON.stringify({ logDir: engine.stateStore.paths.cacheDir, logs: records }, null, 2)}\n`,
      );
      return 0;
    }

    if (asJson && follow) {
      for (const rec of records) {
        process.stdout.write(`${JSON.stringify(rec)}\n`);
      }
    } else if (records.length === 0 && !follow) {
      process.stdout.write(
        `No matching logs in ${engine.stateStore.paths.cacheDir} (files: app-YYYY-MM-DD.jsonl).\n`,
      );
      return 0;
    } else {
      for (const rec of records) {
        process.stdout.write(`${formatLogLineHuman(rec, useColor)}\n`);
      }
    }

    if (follow) {
      await followStructuredLogs({
        logger: engine.logger,
        minLevel,
        moduleFilter,
        asJson,
        useColor,
      });
    }
    return 0;
  }

  if (command === "setup") {
    const patch: SetupPatch = {
      mode: "mode" in parsed.flags ? parseMode(parsed.flags.mode) : undefined,
      defaultScope: parsed.flags["default-scope"] as Scope | undefined,
      importBl: boolFlag(parsed.flags, "import-bl") || undefined,
      apiKey: strFlag(parsed.flags, "api-key"),
      workspaceId: strFlag(parsed.flags, "workspace-id"),
      baseUrl: strFlag(parsed.flags, "base-url"),
      userId: strFlag(parsed.flags, "user-id"),
      libraryId: strFlag(parsed.flags, "library-id"),
      obsProjectId: strFlag(parsed.flags, "obs-project-id"),
      skillProjectId: strFlag(parsed.flags, "skill-project-id"),
      categoryId: strFlag(parsed.flags, "category-id"),
      indexId: strFlag(parsed.flags, "index-id"),
      agentId: strFlag(parsed.flags, "agent-id"),
      summaryModel: strFlag(parsed.flags, "summary-model"),
      dreamModel: strFlag(parsed.flags, "dream-model"),
      enableCloud: boolFlag(parsed.flags, "enable-cloud") || undefined,
      disableCloud: boolFlag(parsed.flags, "disable-cloud") || undefined,
      syncPrivate: optBoolFlag(parsed.flags, ["sync-private"], ["no-sync-private"]),
      includePrivate: optBoolFlag(
        parsed.flags,
        ["include-private", "dream-include-private"],
        ["no-include-private", "no-dream-include-private"],
      ),
    };
    const hasMutation = Object.values(patch).some((v) => v !== undefined);
    const view =
      boolFlag(parsed.flags, "show") || !hasMutation
        ? inspectSetupStatus(engine.stateStore, blConfigPath)
        : applySetupPatch(engine.stateStore, patch, blConfigPath);

    writeOut(
      view,
      asJson,
      permissionText(view.permissions) +
        (hasMutation && readPidFile(homeDir) ? "\n请重启后台加载新配置。" : ""),
    );
    return 0;
  }

  if (command === "cloud") {
    const [sub] = restPos;
    if (sub !== "init") {
      throw new ContextError(
        "INVALID_INPUT",
        "Usage: pctx cloud init [--type <all|memory|knowledge>] [--prefix <name>] [--dry-run] [--json]",
        400,
      );
    }
    const rawType = strFlag(parsed.flags, "type") ?? "all";
    if (rawType !== "all" && rawType !== "memory" && rawType !== "knowledge") {
      throw new ContextError(
        "INVALID_INPUT",
        `Invalid --type "${rawType}". Expected all | memory | knowledge.`,
        400,
      );
    }
    const profiles = strFlag(parsed.flags, "profiles");
    const schemaId = strFlag(parsed.flags, "schema-id");
    const monthlyLimitFen =
      parsed.flags["monthly-limit-fen"] === undefined
        ? undefined
        : Number(strFlag(parsed.flags, "monthly-limit-fen"));
    let fieldMap: Record<string, string> | undefined;
    if (parsed.flags["field-map"] !== undefined) {
      try {
        fieldMap = JSON.parse(strFlag(parsed.flags, "field-map") ?? "");
        if (
          !schemaId ||
          !fieldMap ||
          Array.isArray(fieldMap) ||
          typeof fieldMap !== "object" ||
          Object.values(fieldMap).some((v) => typeof v !== "string" || !v.trim())
        )
          throw Error();
      } catch {
        throw new ContextError("INVALID_INPUT", "请输入模板 ID 和字段映射对象", 400);
      }
    }
    if (
      ("profiles" in parsed.flags && profiles !== "on" && profiles !== "off") ||
      (monthlyLimitFen !== undefined &&
        (!Number.isSafeInteger(monthlyLimitFen) || monthlyLimitFen < 0)) ||
      ("confirm-rule-upgrade" in parsed.flags && parsed.flags["confirm-rule-upgrade"] !== true)
    )
      throw new ContextError("INVALID_INPUT", "规则配置参数无效", 400);
    const res = await bundle.initializeCloud({
      profiles: profiles as "on" | "off" | undefined,
      schemaId,
      fieldMap,
      monthlyLimitFen,
      confirmUpgrade: parsed.flags["confirm-rule-upgrade"] === true,
      type: rawType as CloudInitType,
      prefix: strFlag(parsed.flags, "prefix"),
      dryRun: boolFlag(parsed.flags, "dry-run"),
    });
    const lines = res.resources.map(
      (r) =>
        `  - ${r.resource}: ${r.id} [${r.action}]${r.name ? ` (${r.name})` : ""} ${r.policy ?? ""} ${r.difference?.join(",") ?? ""}`,
    );
    writeOut(
      res,
      asJson,
      `pctx cloud init (${res.type}${res.dryRun ? ", dry-run" : ""}) in workspace ${res.workspaceId}:\n${lines.join("\n")}` +
        (res.dryRun
          ? ""
          : "\n" +
            permissionText(inspectSetupStatus(engine.stateStore, blConfigPath).permissions) +
            (readPidFile(homeDir) ? "\n请重启后台加载新配置。" : "")),
    );
    return 0;
  }

  if (command === "status") {
    const pidInfo = readPidFile(homeDir);
    const fallbackUrl = `http://${pidInfo?.host ?? cfg.daemon.host}:${pidInfo?.port ?? cfg.daemon.port}`;
    const { client, health } = await resolveMatchingDaemon(
      homeDir,
      cfg.daemon.host,
      cfg.daemon.port,
      800,
    );
    if (!health || !client) {
      if (!boolFlag(parsed.flags, "quiet")) {
        writeOut(
          { running: false, url: fallbackUrl },
          asJson,
          `pctx daemon is not running (${fallbackUrl})`,
        );
      }
      return 1;
    }
    if (!boolFlag(parsed.flags, "quiet")) {
      writeOut(
        { running: true, url: client.url, ...health },
        asJson,
        `pctx daemon running at ${client.url} (pid=${health.pid}, docs=${health.docCount}, indexVersion=${health.indexVersion})`,
      );
    }
    return 0;
  }

  if (command === "stop") {
    const res = await stopDaemonGracefully(homeDir, {
      defaultHost: cfg.daemon.host,
      defaultPort: cfg.daemon.port,
      force: boolFlag(parsed.flags, "force"),
    });
    const msg = res.stopped
      ? `Stopped pctx daemon (pid=${res.pid}, ${res.reason}).`
      : res.reason === "stale_pid_cleaned"
        ? `Cleaned up stale daemon.pid (pid=${res.pid} was not running).`
        : "pctx daemon is not running.";
    writeOut(res, asJson, msg);
    return res.stopped ? 0 : 1;
  }

  if (command === "restart") {
    const host = strFlag(parsed.flags, "host") ?? cfg.daemon.host;
    const portStr = strFlag(parsed.flags, "port");
    const port = portStr ? Number(portStr) : cfg.daemon.port;

    const stopRes = await stopDaemonGracefully(homeDir, {
      defaultHost: host,
      defaultPort: port,
      force: boolFlag(parsed.flags, "force"),
    });

    const childArgs = [
      "serve",
      "--foreground",
      "--home",
      homeDir,
      "--host",
      host,
      "--port",
      String(port),
    ];
    if (blConfigPath) childArgs.push("--bl-config", blConfigPath);
    const started = await startBackgroundDaemon({
      home: homeDir,
      host,
      port,
      spawnCommand: buildSelfSpawnCommand(childArgs),
      blConfigPath,
    });
    writeOut(
      { previous: stopRes, ...started },
      asJson,
      `Restarted pctx daemon in background at ${started.url} (pid=${started.pid}, log=${started.logPath})`,
    );
    return 0;
  }

  if (command === "serve") {
    const host = strFlag(parsed.flags, "host") ?? cfg.daemon.host;
    const portStr = strFlag(parsed.flags, "port");
    const port = portStr ? Number(portStr) : cfg.daemon.port;
    const foreground = boolFlag(parsed.flags, "foreground") || boolFlag(parsed.flags, "F");

    if (!foreground) {
      const childArgs = [
        "serve",
        "--foreground",
        "--home",
        homeDir,
        "--host",
        host,
        "--port",
        String(port),
      ];
      if (blConfigPath) childArgs.push("--bl-config", blConfigPath);
      const started = await startBackgroundDaemon({
        home: homeDir,
        host,
        port,
        spawnCommand: buildSelfSpawnCommand(childArgs),
        blConfigPath,
      });
      writeOut(
        started,
        asJson,
        started.alreadyRunning
          ? `pctx daemon already running in background at ${started.url} (pid=${started.pid}, log=${started.logPath})`
          : `Started pctx daemon in background at ${started.url} (pid=${started.pid}, log=${started.logPath})`,
      );
      return 0;
    }

    const authToken = randomBytes(24).toString("hex");

    let pluginControl = Promise.resolve();
    function controlPlugins<T>(work: () => Promise<T>) {
      const next = pluginControl.then(work);
      pluginControl = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    }
    await pluginHost.startAll();

    const running = await startDaemonServer({
      engine,
      version: pkg.version,
      host,
      port,
      authToken,
      extensions: {
        dream: (opts) => (opts.ifDue && !opts.dryRun ? dream.maybeCatchUp() : dream.run(opts)),
        inboxList: async () => governance.listInbox(),
        inboxApprove: (id) => governance.approveInboxItem(id),
        inboxReject: (id) => governance.rejectInboxItem(id),
        kbSync: (req) => {
          if (!req.path) {
            throw new ContextError("INVALID_INPUT", "Missing file path for kb sync.", 400);
          }
          return governance.syncKnowledge({
            filePath: req.path,
            scope: req.scope,
            categoryId: req.categoryId,
            indexId: req.indexId,
            dryRun: req.dryRun,
          });
        },
        forget: (req) => governance.forgetSemantic(req),
        pluginsList: async () => pluginHost.listPlugins(),
        pluginsReload: () => controlPlugins(() => pluginHost.reload()),
        pluginsSearch: (key, enabled) =>
          controlPlugins(async () => pluginHost.setSearch(key, enabled)),
        pluginsMode: (id, mode) => controlPlugins(() => pluginHost.setMode(id, mode)),
        pluginsToggle: (id, enabled, skipDoctor, since) =>
          controlPlugins(() =>
            enabled
              ? pluginHost.enablePlugin(id, { skipDoctor, since })
              : pluginHost.disablePlugin(id),
          ),
        setupStatus: async () => inspectSetupStatus(engine.stateStore, blConfigPath),
        permissions: async () => inspectSetupStatus(engine.stateStore, blConfigPath).permissions,
        setupUpdate: async (patch) => applySetupPatch(engine.stateStore, patch, blConfigPath),
        cloudInit: (req) => bundle.initializeCloud(req),
        directory: forceLocal ? undefined : bundle.archive?.directory,
        hostPolicy:
          bundle.archive && !forceLocal
            ? (host, flags, revision, preview) => {
                const archive = bundle.archive!;
                const store = archive.store;
                return store.atomic(() => {
                  const live = engine.stateStore.loadConfig();
                  if (
                    !archive.registry.scopeValid() ||
                    live.v3?.tenant !== "local" ||
                    live.v3.principal !== "local" ||
                    live.v3.mode !== "shadow"
                  )
                    throw new ContextError("SCOPE_DENIED", "宿主身份已变化", 403);
                  const [info] = manage(store, homeDir, "list", [host]);
                  const connected = !!store.get("hostInstall", host);
                  const version = () =>
                    digest(
                      JSON.stringify([
                        host,
                        live,
                        store.get("hostInstall", host),
                        store.get("hostRevision", host),
                        store.get("hostPolicy", host),
                        info.status.startsWith("异常"),
                      ]),
                    );
                  if (
                    Object.keys(flags).length &&
                    (!connected ||
                      revision !== version() ||
                      (flags.inherit && Object.keys(flags).length !== 1))
                  )
                    throw new ContextError("INVALID_INPUT", "接入或策略已变化，请重新读取", 409);
                  const result = policy(store, host, live, flags, preview);
                  if (JSON.stringify(live) !== JSON.stringify(engine.stateStore.loadConfig()))
                    throw new ContextError("INVALID_INPUT", "配置已变化", 409);
                  return {
                    ...result,
                    status: info.status,
                    diagnostics: info.diagnostics,
                    recallStats: live.v3.detail ? recallStats(store, host) : undefined,
                    connected,
                    revision: version(),
                  };
                });
              }
            : undefined,
        canBindDream: () =>
          !forceLocal &&
          !!bundle.manual &&
          !!bundle.archive?.cloudDream &&
          bundle.archive.registry.scopeValid() &&
          bundle.archive.options.manualTarget === targetOf(engine.getConfig()),
        archive: bundle.archive,
        recentJobs: () => bundle.archive?.recentJobs() ?? [],
        cloudProfile:
          !forceLocal && bundle.archive?.native
            ? () => bundle.archive!.native!.profile()
            : undefined,
        renderWebUi: (tok) => renderLocalWebUi(pkg.version, tok),
        onStop: async () => {
          scheduler.stop();
          await controlPlugins(() => pluginHost.stopAll());
        },
      },
    });

    // Prune expired trace-*.jsonl & app-*.jsonl + enforce byte caps on startup and daily Dream ticks
    const runCacheHygiene = () => {
      const liveCfg = engine.getConfig();
      engine.sidecar.pruneOldTraces(liveCfg.daemon.traceRetentionDays, new Date(), {
        maxFileBytes: liveCfg.daemon.logMaxFileBytes,
        maxTotalBytes: liveCfg.daemon.logMaxTotalBytes,
      });
    };
    runCacheHygiene();
    scheduler.startPeriodic(
      async () => {
        await bundle.archive?.maintain();
        const catchUp = await pctxEntry("dream", () => dream.maybeCatchUp());
        if (catchUp.triggered) {
          runCacheHygiene();
        }
      },
      { intervalMs: 30_000, initialDelayMs: 2_000 },
    );

    writePidFile(homeDir, process.pid, running.port, { host, token: authToken });
    process.stdout.write(`pctx daemon listening on ${running.url}\n`);

    await new Promise<void>((resolveStop) => {
      const shutdown = () => {
        void running.stop().finally(() => {
          removePidFile(homeDir);
          resolveStop();
        });
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    });
    return 0;
  }

  if (command === "mcp-stdio") {
    const archive = bundle.archive;
    if (archive && !engine.declareDocument) {
      const { finalizePending } = await import("../v3/originals.ts");
      engine.declareDocument = (alias, final) =>
        finalizePending(
          archive.store,
          engine.stateStore.loadConfig(),
          homeDir,
          process.cwd(),
          alias,
          final,
          host,
        );
    }
    const hostFlag = strFlag(parsed.flags, "host");
    const host = hostFlag ? canonical(hostFlag) : undefined;
    const guard = host
      ? (name: string, args: Record<string, unknown>) => {
          const live = engine.stateStore.loadConfig();
          const store = bundle.archive?.store;
          const install = store?.get<{ token: string }>("hostInstall", host);
          if (
            !store ||
            !install ||
            install.token !== strFlag(parsed.flags, "binding") ||
            live.scopes.default !== "default" ||
            (args.scope !== undefined && args.scope !== "default") ||
            args.files !== undefined
          )
            throw Error("Denied / 未授权");
          const access = policy(store, host, live);
          if (
            (name === "context_deliver" && !access.documents) ||
            (name === "context_curate" && (!access.chat || access.mode !== "auto")) ||
            (access.mode === "local" &&
              ![
                "context_bootstrap",
                "context_skill_use",
                "context_recall",
                "context_feedback",
              ].includes(name))
          )
            throw Error("Denied by host policy / 宿主权限不足");
          if (name === "context_feedback") {
            if (!install.token) throw Error("Denied / 未授权");
            return;
          }
          if (!["context_deliver", "context_forget"].includes(name)) {
            args.host = host === "claude" ? "claude-code" : host;
            if (name === "context_recall" && args.includePrivate === true) delete args.scope;
            else args.scope = "default";
          } else if (name === "context_forget") args.scope = "default";
        }
      : undefined;
    if (host) {
      engine.managedProject = process.cwd();
      const archive = bundle.archive;
      if (archive?.cloudDream && cfg.v3?.detail)
        engine.dreamReceipt = (trace, ref, event) =>
          recordDreamReceipt(
            archive.store,
            engine.getConfig(),
            host,
            process.cwd(),
            trace,
            ref,
            event,
            () =>
              archive.registry.scopeValid() &&
              !!archive.cloudDream?.publicClaims().some((item) => item.ref === ref),
          );
    }
    await runMcpStdio(engine, pkg.version, (name, args) => {
      if (isCaptureDisabledByEnv() && (name === "context_curate" || name === "context_deliver")) {
        throw new ContextError(
          "SCOPE_DENIED",
          "Capture disabled in isolated/eval environment / 当前隔离环境已禁用采集写入",
          403,
        );
      }
      guard?.(name, args);
      if (forceLocal && name === "context_recall") {
        if (args.cloud !== undefined && args.cloud !== false)
          throw new ContextError("INVALID_INPUT", "Local server only / 服务仅限本地", 400);
        args.cloud = false;
      }
    });
    return 0;
  }

  // Prefer routing through the running Daemon for this exact home (preserves T0/expandCache & SequentialQueue!)
  const { client: daemonClient, health: daemonHealth } = forceLocal
    ? { client: undefined }
    : await resolveMatchingDaemon(homeDir, cfg.daemon.host, cfg.daemon.port, 300);

  if (command === "reindex") {
    const res = daemonClient
      ? await daemonClient.request<{ count: number; version: number }>("POST", "/v1/reindex", {})
      : engine.reindex();
    writeOut(res, asJson, `Reindexed ${res.count} local markdown files (version=${res.version}).`);
    return 0;
  }

  if (command === "profile") {
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    let data: ProfileResponse;
    if (daemonClient) {
      const qs = new URLSearchParams();
      if (scope) qs.set("scope", scope);
      if (hostProfile) qs.set("host", hostProfile);
      const qStr = qs.toString();
      data = await daemonClient.request<ProfileResponse>(
        "GET",
        `/v1/profile${qStr ? `?${qStr}` : ""}`,
      );
    } else {
      data = await engine.profile({ scope, host: hostProfile });
    }
    writeOut(
      data,
      asJson,
      `# pctx Profile (scopes: ${data.scopes.join(", ")}, ~${data.approxTokens} tokens)\n\n` +
        `${data.profile.trim()}\n\n${data.active.trim()}\n\n` +
        `Interests: ${data.interests.join(", ") || "(none)"}\n` +
        `Skills (${data.catalog.skills.length}): ${data.catalog.skills.map((s) => `${s.id} (${s.name})`).join(", ") || "(none)"}`,
    );
    return 0;
  }

  if (command === "query") {
    const queryText = restPos.join(" ").trim() || strFlag(parsed.flags, "q") || "";
    const mode = (strFlag(parsed.flags, "mode") ?? "hybrid") as QueryMode;
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const topKRaw = strFlag(parsed.flags, "top-k");
    const topK = topKRaw ? Number(topKRaw) : undefined;
    const asOf = strFlag(parsed.flags, "as-of");

    if (
      hostProfile &&
      [...hosts, "claude-code", "agy"].includes(hostProfile) &&
      bundle.archive?.store.get("hostInstall", canonical(hostProfile))
    )
      engine.managedProject = process.cwd();
    const data =
      daemonClient && daemonHealth?.queryCloud === true && !engine.managedProject
        ? await daemonClient.request<QueryResponse>("POST", "/v1/query", {
            cloud,
            dingtalkAI: parsed.flags["dingtalk-ai"] === true,
            dingtalk: !parsed.flags["no-dingtalk"],
            includePrivate: parsed.flags["include-private"] === true,
            query: queryText,
            mode,
            scope,
            host: hostProfile,
            topK,
            asOf,
          })
        : await engine.query({
            cloud,
            dingtalkAI: parsed.flags["dingtalk-ai"] === true,
            dingtalk: !parsed.flags["no-dingtalk"],
            includePrivate: parsed.flags["include-private"] === true,
            query: queryText,
            mode,
            scope,
            host: hostProfile,
            topK,
            asOf,
          });
    const lines = data.items.map((item, idx) => {
      const text = item.content ?? item.preview ?? item.skill?.description ?? "";
      const parts = item.fact?.parts;
      const body = parts?.length
        ? [
            item.recorded ? "Recorded / 记录时间 " + item.recorded : "",
            ...parts.map((part) => {
              const status = part.status ?? part.state;
              const label: Record<string, string> = {
                "unconfirmed proposal": "未确认提议",
                "historical only": "仅供回溯",
                superseded: "已替代",
                uncertain: "不确定",
                "current record": "现行记录",
                "recorded observation": "观察记录",
              };
              return (
                "[" +
                status +
                " / " +
                (label[status] ?? "状态待核") +
                " " +
                part.span.join("–") +
                "]"
              );
            }),
            text,
          ]
            .filter(Boolean)
            .join(" ")
        : text;
      return `${idx + 1}. [${item.origin}/${item.kind}] ${item.title} (id=${item.id}, score=${item.score}${item.expandable ? ", expandable" : ""})\n   ${body}`;
    });
    writeOut(
      data,
      asJson,
      `[${data.tier}] cloud=${JSON.stringify(data.cloud ?? "unknown")}  ${data.items.length} hits (${data.latencyMs}ms, ~${data.approxTokens} tokens)\n` +
        (lines.join("\n") || "(no hits)"),
    );
    return 0;
  }

  if (command === "expand") {
    const ids = restPos;
    if (ids.length === 0) {
      throw new ContextError("INVALID_INPUT", "Usage: pctx expand <id...>", 400);
    }
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const expandCwd = process.cwd();
    if (
      hostProfile &&
      [...hosts, "claude-code", "agy"].includes(hostProfile) &&
      bundle.archive?.store.get("hostInstall", canonical(hostProfile))
    ) {
      engine.managedProject = expandCwd;
    }
    const items = daemonClient
      ? (
          await daemonClient.request<{ items: ExpandResultItem[] }>("POST", "/v1/expand", {
            ids,
            scope,
            host: hostProfile,
            cwd: expandCwd,
          })
        ).items
      : await engine.expand(ids, { scope, host: hostProfile, cwd: expandCwd });
    const text = items
      .map((it) =>
        it.found
          ? `## ${it.title} (${it.id})\n${it.content ?? ""}`
          : `## ${it.id} (not found)\n${it.message ?? ""}`,
      )
      .join("\n\n");
    writeOut({ items }, asJson, text);
    return 0;
  }

  if (command === "traverse") {
    const target = restPos[0];
    if (!target) {
      throw new ContextError("INVALID_INPUT", "Usage: pctx traverse <path_or_id>", 400);
    }
    const depth = Number(strFlag(parsed.flags, "depth") ?? "1");
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    let data: { root?: TraverseNode; neighbors: TraverseNode[] };
    if (daemonClient) {
      const qs = new URLSearchParams({ path: target, depth: String(depth) });
      if (scope) qs.set("scope", scope);
      if (hostProfile) qs.set("host", hostProfile);
      data = await daemonClient.request<{ root?: TraverseNode; neighbors: TraverseNode[] }>(
        "GET",
        `/v1/traverse?${qs.toString()}`,
      );
    } else {
      data = engine.traverse(target, { scope, host: hostProfile, depth });
    }
    writeOut(
      data,
      asJson,
      data.root
        ? `Root: ${data.root.title} (${data.root.key})\nNeighbors (${data.neighbors.length}):\n` +
            data.neighbors.map((n) => `  - ${n.title} (${n.key}): ${n.summary}`).join("\n")
        : `Node "${target}" not found.`,
    );
    return 0;
  }

  if (command === "skill") {
    const [sub, id] = restPos;
    if (sub !== "use" || !id) {
      throw new ContextError("INVALID_INPUT", "Usage: pctx skill use <id>", 400);
    }
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    let item: ExpandResultItem;
    if (daemonClient) {
      const qs = new URLSearchParams();
      if (scope) qs.set("scope", scope);
      if (hostProfile) qs.set("host", hostProfile);
      const qStr = qs.toString();
      item = await daemonClient.request<ExpandResultItem>(
        "GET",
        `/v1/skills/${encodeURIComponent(id)}${qStr ? `?${qStr}` : ""}`,
      );
    } else {
      item = await engine.skillUse(id, { scope, host: hostProfile });
    }
    writeOut(item, asJson, `# ${item.title}\n\n${item.content ?? ""}`);
    return 0;
  }

  if (command === "curate") {
    const text = restPos.join(" ").trim();
    const files = listFlag(parsed.flags, "f", "file");
    const tags = listFlag(parsed.flags, "tag");
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const hostProfile = strFlag(parsed.flags, "host");
    const title = strFlag(parsed.flags, "title");
    const kind = strFlag(parsed.flags, "kind") as
      | "daily"
      | "personal"
      | "procedure"
      | "wiki"
      | "skill"
      | undefined;
    const detach = boolFlag(parsed.flags, "detach");
    const verifiedSelf = boolFlag(parsed.flags, "self") && !hostProfile;
    if (
      hostProfile &&
      [...hosts, "claude-code", "agy"].includes(hostProfile) &&
      bundle.archive?.store.get("hostInstall", canonical(hostProfile))
    )
      engine.managedProject = process.cwd();

    if (daemonClient) {
      const data = await daemonClient.request<CurateResponse | { accepted: boolean }>(
        "POST",
        "/v1/curate",
        {
          text,
          files,
          tags,
          scope,
          host: hostProfile,
          title,
          kind,
          detach,
          verifiedSelf,
        },
      );
      if (detach) {
        writeOut(data, asJson, "Queued curate asynchronously via pctx daemon.");
        return 0;
      }
      const syncRes = data as CurateResponse;
      writeOut(
        syncRes,
        asJson,
        `Curated ${syncRes.kind} entry (${syncRes.id}) -> ${syncRes.relPath}`,
      );
      return 0;
    }

    const res = await engine.curate({
      localOnly: !!cfg.v3 && forceLocal,
      verifiedSelf,
      text,
      files,
      tags,
      scope,
      host: hostProfile,
      title,
      kind,
    });
    writeOut(res, asJson, `Curated ${res.kind} entry (${res.id}) -> ${res.relPath}`);
    return 0;
  }

  if (command === "dream") {
    const dryRun = boolFlag(parsed.flags, "dry-run");
    const ifDue = boolFlag(parsed.flags, "if-due");
    if (ifDue && !dryRun) {
      const res = daemonClient
        ? await daemonClient.request<DreamCatchUpResult>("POST", "/v1/dream", { ifDue: true })
        : await dream.maybeCatchUp({ localOnly: forceLocal });
      writeOut(
        res,
        asJson,
        res.triggered
          ? `Auto Dream catch-up (window=${res.matchedWindow}): scanned=${res.result?.scannedDailyFiles.length ?? 0}, applied=${res.result?.applied.length ?? 0}, inbox=${res.result?.queuedToInbox.length ?? 0}`
          : `Auto Dream skipped (${res.reason}).`,
      );
      return 0;
    }

    const res = daemonClient
      ? await daemonClient.request<DreamRunResult>("POST", "/v1/dream", { dryRun })
      : await dream.run({ dryRun, localOnly: forceLocal });
    const breakdown = [
      res.cloud?.jointCandidates &&
        "Mixed topic candidates / 多来源候选主题 " + res.cloud.jointCandidates,
      res.cloud?.legacyBySource &&
        "Legacy index pending / 旧索引待核 " + JSON.stringify(res.cloud.legacyBySource),
      res.cloud?.duplicateBySource &&
        "Duplicates / 重复待核 " + JSON.stringify(res.cloud.duplicateBySource),
      res.cloud?.coveredBySource && "Covered / 已覆盖 " + JSON.stringify(res.cloud.coveredBySource),
    ].filter(Boolean);
    writeOut(
      res,
      asJson,
      res.reason === "disabled"
        ? "Dream disabled / Dream 已关闭"
        : `Auto Dream (${res.dryRun ? "dry-run" : "applied"}): scanned=${res.scannedDailyFiles.length}, applied=${res.applied.length}, inbox=${res.queuedToInbox.length} cloud=${res.cloud?.state ?? "off"} (${res.cloud?.count ?? 0})` +
            (breakdown.length ? " " + breakdown.join(" ") : ""),
    );
    return 0;
  }

  if (command === "inbox") {
    const [sub = "list", id] = restPos;
    if (sub === "list") {
      const inbox = daemonClient
        ? await daemonClient.request<PctxInbox>("GET", "/v1/inbox")
        : governance.listInbox();
      const pending = inbox.items.filter((i) => i.status === "pending");
      writeOut(
        inbox,
        asJson,
        pending.length > 0
          ? pending
              .map((i) => `- [${i.id}] (${i.kind}/${i.scope}) ${i.title}: ${i.reason}`)
              .join("\n")
          : "Inbox has no pending items.",
      );
      return 0;
    }
    if (sub === "approve" && id) {
      const res = daemonClient
        ? await daemonClient.request<{ item: { title: string }; applied: unknown }>(
            "POST",
            `/v1/inbox/${encodeURIComponent(id)}/approve`,
            {},
          )
        : await governance.approveInboxItem(id);
      writeOut(res, asJson, `Approved inbox item ${id} (${res.item.title}).`);
      return 0;
    }
    if (sub === "reject" && id) {
      const res = daemonClient
        ? await daemonClient.request<{ title: string }>(
            "POST",
            `/v1/inbox/${encodeURIComponent(id)}/reject`,
            {},
          )
        : await governance.rejectInboxItem(id);
      writeOut(res, asJson, `Rejected inbox item ${id} (${res.title}).`);
      return 0;
    }
    throw new ContextError("INVALID_INPUT", "Usage: pctx inbox <list|approve|reject> [id]", 400);
  }

  if (command === "kb") {
    const [sub, filePath] = restPos;
    if (sub !== "sync" || !filePath) {
      throw new ContextError(
        "INVALID_INPUT",
        "Usage: pctx kb sync <filePath> [--scope <default>] [--category <id>] [--index-id <id>] [--dry-run]",
        400,
      );
    }
    const resolvedFile = resolve(filePath);
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const categoryId = strFlag(parsed.flags, "category");
    const indexId = strFlag(parsed.flags, "index-id");
    const dryRun = boolFlag(parsed.flags, "dry-run");

    const res = daemonClient
      ? await daemonClient.request<{
          action: string;
          filePath: string;
          contentHash: string;
          docId?: string;
        }>("POST", "/v1/kb/sync", {
          path: resolvedFile,
          scope,
          categoryId,
          indexId,
          dryRun,
        })
      : await governance.syncKnowledge({
          filePath: resolvedFile,
          scope,
          categoryId,
          indexId,
          dryRun,
        });
    writeOut(
      res,
      asJson,
      `KB sync (${res.action}): ${res.filePath} (hash=${res.contentHash.slice(0, 12)}, docId=${res.docId ?? "n/a"})`,
    );
    return 0;
  }

  if (command === "forget") {
    const queryText = restPos.join(" ").trim();
    const dryRun = !boolFlag(parsed.flags, "apply");
    const scope = strFlag(parsed.flags, "scope") as Scope | undefined;
    const res = daemonClient
      ? await daemonClient.request<ForgetResult>("POST", "/v1/forget", {
          query: queryText,
          scope,
          dryRun,
        })
      : await governance.forgetSemantic({
          query: queryText,
          scope,
          host: strFlag(parsed.flags, "host"),
          dryRun,
        });
    writeOut(
      res,
      asJson,
      dryRun
        ? `[dry-run] Matched ${res.candidates.length} entries (re-run with --apply to soft-invalidate):\n` +
            res.candidates.map((c) => `  - [${c.origin}/${c.scope}] ${c.id}: ${c.title}`).join("\n")
        : `Soft-invalidated ${res.invalidatedIds.length} entries: ${res.invalidatedIds.join(", ")}`,
    );
    return 0;
  }

  if (command === "plugin") {
    const [sub = "list", id, source] = restPos;
    if (sub === "list") {
      const list = daemonClient
        ? (
            await daemonClient.request<{ plugins: ReturnType<typeof pluginHost.listPlugins> }>(
              "GET",
              "/v1/plugins",
            )
          ).plugins
        : pluginHost.listPlugins();
      writeOut(
        { plugins: list },
        asJson,
        list
          .map(
            (p) =>
              `- ${p.id} [${p.enabled ? "enabled" : "disabled"} / ${p.status}] scope=${p.scope} source=${p.source}${p.mode ? ` mode=${p.mode} lastPoll=${p.lastPollAt ?? "-"} lastEvent=${p.lastEventAt ?? "-"}` : ""}`,
          )
          .join("\n") || "No plugins registered.",
      );
      return 0;
    }
    if (sub === "search" && id === "dingtalk-dws") {
      const setting = restPos[3];
      if (!["on", "off"].includes(setting ?? "") || restPos.length !== 4)
        throw new ContextError("INVALID_INPUT", "Expected on/off / 请选择 on 或 off", 400);
      const enabled = setting === "on";
      const result = daemonClient
        ? await daemonClient.request("POST", "/v1/plugins/dingtalk-dws/search", {
            key: source,
            enabled,
          })
        : pluginHost.setSearch(source, enabled);
      writeOut(result, asJson, JSON.stringify(result));
      return 0;
    }
    if (sub === "mode") {
      if (id !== "dingtalk-dws" || (source !== "poll" && source !== "live")) {
        throw new ContextError(
          "INVALID_INPUT",
          "Usage: pctx plugin mode dingtalk-dws <live|poll>",
          400,
        );
      }
      const summary = daemonClient
        ? await daemonClient.request("POST", "/v1/plugins/dingtalk-dws/mode", { mode: source })
        : await pluginHost.setMode(id, source);
      writeOut(summary, asJson, `Set ${id} mode to ${source}.`);
      return 0;
    }
    if (sub === "doctor") {
      const targetId = id ?? "dingtalk-dws";
      const res = await pluginHost.doctorPlugin(targetId);
      writeOut(
        res,
        asJson,
        `Doctor (${targetId}): ${res.ok ? "OK" : "FAILED"}\n${res.details.join("\n")}`,
      );
      return res.ok ? 0 : 1;
    }
    if (sub === "enable" && id) {
      const skipDoctor = boolFlag(parsed.flags, "skip-doctor");
      const since = strFlag(parsed.flags, "since");
      const summary = daemonClient
        ? await daemonClient.request<Awaited<ReturnType<typeof pluginHost.enablePlugin>>>(
            "POST",
            `/v1/plugins/${encodeURIComponent(id)}/enable`,
            { skipDoctor, since },
          )
        : await pluginHost.enablePlugin(id, { skipDoctor, since, start: false });
      writeOut(summary, asJson, `Enabled plugin "${id}" (status=${summary.status}).`);
      return 0;
    }
    if (sub === "disable" && id) {
      const summary = daemonClient
        ? await daemonClient.request("POST", `/v1/plugins/${encodeURIComponent(id)}/disable`, {})
        : await pluginHost.disablePlugin(id);
      writeOut(summary, asJson, `Disabled plugin "${id}".`);
      return 0;
    }
    if (sub === "add" && id && source) {
      const scope = (strFlag(parsed.flags, "scope") ?? "default") as Scope;
      const entry = pluginHost.addExternalPlugin(id, source, scope);
      await daemonClient?.request("POST", "/v1/plugins/reload", {}).catch(() => undefined);
      writeOut(entry, asJson, `Registered external plugin "${id}" (${source}, scope=${scope}).`);
      return 0;
    }
    if (sub === "remove" && id) {
      await pluginHost.removePlugin(id);
      await daemonClient?.request("POST", "/v1/plugins/reload", {}).catch(() => undefined);
      writeOut({ removed: id }, asJson, `Removed plugin "${id}".`);
      return 0;
    }
    throw new ContextError(
      "INVALID_INPUT",
      "Usage: pctx plugin <list|enable|disable|add|remove|doctor> [id] [source]",
      400,
    );
  }

  if (hooks.handleExtendedCommand) {
    const handled = await hooks.handleExtendedCommand(command, parsed, { home, asJson, bundle });
    if (handled !== undefined) return handled;
  }

  throw new ContextError("INVALID_INPUT", `Unknown command: ${command}`, 400);
}

const isMain =
  isCompiledStandaloneBinary() ||
  (typeof process !== "undefined" &&
    Boolean(process.argv[1]) &&
    (process.argv[1]!.endsWith("main.ts") ||
      process.argv[1]!.endsWith("pctx.mjs") ||
      process.argv[1]!.endsWith("pctx") ||
      process.argv[1]!.endsWith("pctx.exe")));

if (isMain) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`pctx error: ${msg}\n`);
      process.exitCode = 1;
    });
}
