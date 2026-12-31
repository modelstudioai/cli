import { lstatSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  BailianError,
  ExitCode,
  resolveOutputDir,
  type CommandOutput,
  type FlagsDef,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import {
  PublishFileError,
  preflightPublishDest,
  preflightPublishDirectory,
  registerInterruptHandler,
  runConcurrent,
} from "bailian-cli-runtime";
import {
  createDestinationLedger,
  rememberLedgerDirectory,
  rememberLedgerFile,
  type DestinationLedger,
} from "./destination-ledger.ts";

export {
  createDestinationLedger,
  ledgerDestIdentity,
  type DestinationLedger,
} from "./destination-ledger.ts";
import {
  artifactErrorFromUnknown,
  defaultRecovery,
  deliverySummaryError,
  saveArtifacts,
  type ArtifactLimiter,
  type ArtifactRecord,
  type ArtifactRecovery,
  type ArtifactSpec,
  type ArtifactStage,
  type SaveArtifactsResult,
} from "./save-artifacts.ts";
import { isTerminalTaskFailure } from "./dashscope-task.ts";

export type Localize = (text: LocalizedText) => string;

/** `--force`: replace an existing explicit destination. */
export const FORCE_FLAG = {
  force: {
    type: "switch",
    description: {
      "en-US": "Replace an existing output file (default: refuse to overwrite)",
      "zh-CN": "覆盖已存在的输出文件（默认拒绝覆盖）",
    },
  },
} satisfies FlagsDef;

/** `--out-dir`: directory for auto-named artifacts. */
export const OUT_DIR_FLAG = {
  outDir: {
    type: "string",
    valueHint: "<dir>",
    description: {
      "en-US": "Save auto-named outputs to this directory (mutually exclusive with --out)",
      "zh-CN": "将自动命名的产物保存到该目录（与 --out 互斥）",
    },
  },
} satisfies FlagsDef;

/** `--no-download`: wait and return remote URLs without writing files. */
export const NO_DOWNLOAD_FLAG = {
  noDownload: {
    type: "switch",
    description: {
      "en-US": "Wait for completion and return remote URLs without saving files",
      "zh-CN": "等待完成并返回远端 URL，不保存文件",
    },
  },
} satisfies FlagsDef;

export interface DeliveryFlagInput {
  out?: string;
  outDir?: string;
  /** Legacy alias of `out` (video generate). */
  download?: string;
  async?: boolean;
  force?: boolean;
  noDownload?: boolean;
  /** Number of artifacts known before the request (e.g. --concurrent). */
  knownItemCount?: number;
}

/** Cross-flag delivery rules (F1 / F2b / F2c). Returns a usage message or undefined. */
export function validateDeliveryFlags(input: DeliveryFlagInput): LocalizedText | undefined {
  if (input.out && input.download && input.out !== input.download) {
    return {
      "en-US": "--out and --download name different paths; pass only one.",
      "zh-CN": "--out 与 --download 指定了不同路径，请只保留一个。",
    };
  }
  const explicitOut = resolveExplicitFilePath(input);
  if (explicitOut && input.outDir) {
    return {
      "en-US": "--out and --out-dir are mutually exclusive.",
      "zh-CN": "--out 与 --out-dir 不能同时使用。",
    };
  }
  if (input.async && (explicitOut || input.outDir)) {
    return {
      "en-US":
        "--async returns task IDs without saving; it cannot be combined with --out/--out-dir.",
      "zh-CN": "--async 只返回任务 ID 不保存产物，不能与 --out/--out-dir 同时使用。",
    };
  }
  if ((input.knownItemCount ?? 1) > 1 && explicitOut) {
    return {
      "en-US": "--out saves a single file; use --out-dir when producing multiple outputs.",
      "zh-CN": "--out 只能保存单个文件；生成多个产物时请使用 --out-dir。",
    };
  }
  if (input.noDownload) {
    if (input.async) {
      return {
        "en-US": "--no-download cannot be combined with --async.",
        "zh-CN": "--no-download 不能与 --async 同时使用。",
      };
    }
    if (explicitOut || input.outDir) {
      return {
        "en-US": "--no-download returns URLs and cannot be combined with --out/--out-dir.",
        "zh-CN": "--no-download 只返回 URL，不能与 --out/--out-dir 同时使用。",
      };
    }
    if (input.force) {
      return {
        "en-US": "--no-download does not write files, so --force is not applicable.",
        "zh-CN": "--no-download 不写文件，不能与 --force 同时使用。",
      };
    }
  }
  return undefined;
}

/** Throw USAGE when delivery flags conflict (for direct run paths that bypass validate). */
export function assertDeliveryFlags(input: DeliveryFlagInput, localize: Localize): void {
  const message = validateDeliveryFlags(input);
  if (message) throw new BailianError(localize(message), ExitCode.USAGE);
}

/** Explicit single-file destination: `--out`, else its `--download` alias. */
export function resolveExplicitFilePath(flags: {
  out?: string;
  download?: string;
}): string | undefined {
  return flags.out || flags.download || undefined;
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

const SAFE_ARTIFACT_NAME_MAX = 180;

function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/** Clip a string to maxBytes without splitting a UTF-8 code point. */
export function clipUtf8Bytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  let bytes = 0;
  let endIndex = 0;
  while (endIndex < value.length) {
    const codePoint = value.codePointAt(endIndex)!;
    const width = codePoint > 0xffff ? 2 : 1;
    const size = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes + size > maxBytes) break;
    bytes += size;
    endIndex += width;
  }
  return value.slice(0, endIndex);
}

/** Truncate a file name to maxBytes while keeping a real extension when possible. */
function clipArtifactFileName(name: string, maxBytes: number): string {
  if (utf8ByteLength(name) <= maxBytes) return name;
  const extension = extname(name);
  const extensionBytes = utf8ByteLength(extension);
  if (!extension || extension === "." || extensionBytes >= maxBytes) {
    return clipUtf8Bytes(name, maxBytes);
  }
  const stemBudget = maxBytes - extensionBytes;
  const stem = name.slice(0, name.length - extension.length);
  const clippedStem = clipUtf8Bytes(stem, stemBudget) || "artifact";
  return `${clipUtf8Bytes(clippedStem, stemBudget)}${extension}`;
}

/**
 * Flatten server/user-supplied names so auto paths cannot escape the output directory
 * via `/`, `\\`, `..`, or NUL (e.g. task_id=`../escaped.mp4`).
 * Dangerous names become `artifact` plus the original extension when present.
 */
export function safeArtifactFileName(name: string, fallback = "artifact"): string {
  // Normalize Windows separators before basename so `..\x` cannot escape on POSIX hosts.
  const normalized = name.split("\\").join("/");
  const base = basename(normalized).split("\u0000").join("");
  const extension = extname(base);
  const dangerous =
    !base ||
    base === "." ||
    base === ".." ||
    base.includes("..") ||
    base.includes("/") ||
    base.includes("\\");
  const keptExtension = extension && extension !== "." ? extension : "";
  const raw = dangerous ? `${fallback}${keptExtension}` : base;
  return clipArtifactFileName(raw || fallback, SAFE_ARTIFACT_NAME_MAX);
}

/** Clip only the prefix so a reserved index / extension suffix stays intact. */
export function safePrefixedArtifactFileName(
  prefix: string,
  suffix: string,
  fallback = "artifact",
): string {
  const normalized = prefix.split("\\").join("/");
  const base = basename(normalized).split("\u0000").join("");
  const dangerous =
    !base ||
    base === "." ||
    base === ".." ||
    base.includes("..") ||
    base.includes("/") ||
    base.includes("\\");
  const safePrefix = dangerous ? fallback : base;
  const suffixBytes = utf8ByteLength(suffix);
  if (suffixBytes >= SAFE_ARTIFACT_NAME_MAX) {
    return clipArtifactFileName(suffix, SAFE_ARTIFACT_NAME_MAX);
  }
  const clippedPrefix = clipUtf8Bytes(safePrefix, SAFE_ARTIFACT_NAME_MAX - suffixBytes) || fallback;
  return `${clippedPrefix}${suffix}`;
}

/**
 * Validate `--out-prefix` as a bare file name fragment (USAGE on separators / `..`).
 * Blank or missing input falls back to `fallback()`.
 */
export function safeOutPrefix(
  prefix: string | undefined,
  options: { fallback: () => string; localize: Localize },
): string {
  const trimmed = prefix?.trim() ?? "";
  if (trimmed.length === 0) return options.fallback();
  const base = basename(trimmed);
  if (base !== trimmed || base.includes("..") || base.includes("/") || base.includes("\\")) {
    throw new BailianError(
      options.localize({
        "en-US": "--out-prefix must be a filename fragment without directory separators.",
        "zh-CN": "--out-prefix 必须是不含目录分隔符的文件名片段。",
      }),
      ExitCode.USAGE,
    );
  }
  return base;
}

function uniquePath(directory: string, name: string, taken: Set<string>): string {
  const safeName = safeArtifactFileName(name);
  const extension = extname(safeName);
  const stem = safeName.slice(0, safeName.length - extension.length) || "artifact";
  let candidate = join(directory, safeName);
  for (let attempt = 1; taken.has(candidate) || pathExists(candidate); attempt += 1) {
    const conflict = `_${attempt}`;
    const budget = SAFE_ARTIFACT_NAME_MAX - utf8ByteLength(conflict) - utf8ByteLength(extension);
    const clippedStem = clipUtf8Bytes(stem, Math.max(1, budget)) || "artifact";
    candidate = join(directory, `${clippedStem}${conflict}${extension}`);
  }
  return candidate;
}

export interface AllocateDestPathsOptions {
  count: number;
  explicitOut?: string;
  outDir?: string;
  settings: Settings;
  /** Sub-directory under the default output directory (ignored with outDir). */
  subDir: string;
  nameForIndex: (index: number) => string;
  /** Paths already reserved in this run; unique auto names skip these. */
  taken?: Set<string>;
}

/** Per-URL publish failures when destination planning throws after remote work finished. */
export function planFailureSpecs(
  rows: Array<{
    index: number;
    url: string;
    format?: string;
    taskId?: string;
    baseUrl?: string;
    config?: string;
    recovery?: ArtifactRecovery;
  }>,
  error: unknown,
): ArtifactSpec[] {
  const planError = artifactErrorFromUnknown(error, ExitCode.GENERAL);
  return rows.map((row) => ({
    index: row.index,
    destPath: "",
    url: row.url,
    ...(row.format ? { format: row.format } : {}),
    ...(row.taskId ? { task_id: row.taskId } : {}),
    ...(row.baseUrl ? { base_url: row.baseUrl } : {}),
    ...(row.config ? { config: row.config } : {}),
    priorFailure: {
      stage: "publish",
      error: planError,
      recovery:
        row.recovery ??
        defaultRecovery({
          url: row.url,
          task_id: row.taskId,
        }),
    },
  }));
}

/** Destination per artifact: explicit path for a single item, else unique auto names (F5). */
export function allocateDestPaths(options: AllocateDestPathsOptions): string[] {
  if (options.count <= 0) return [];
  if (options.explicitOut) {
    if (options.count !== 1) {
      throw new BailianError(
        "An explicit output path accepts exactly one artifact. / 显式输出路径只能对应一个产物。",
        ExitCode.USAGE,
      );
    }
    return [options.explicitOut];
  }
  const directory = resolveOutputDir(
    options.settings,
    options.outDir ? { flagDir: options.outDir } : { subDir: options.subDir },
  );
  const taken = options.taken ?? new Set<string>();
  return Array.from({ length: options.count }, (_entry, index) => {
    const path = uniquePath(directory, options.nameForIndex(index), taken);
    taken.add(path);
    return path;
  });
}

/** Request-time destination checks (F3a). Throws USAGE before any generation starts. */
export function preflightDestPaths(
  paths: readonly string[],
  options: { force?: boolean; localize: Localize; ledger?: DestinationLedger },
): DestinationLedger {
  const ledger = options.ledger ?? createDestinationLedger();
  if (new Set(paths).size !== paths.length) {
    throw new BailianError(
      options.localize({
        "en-US": "Output paths in this batch must be unique.",
        "zh-CN": "同一批输出路径必须互不相同。",
      }),
      ExitCode.USAGE,
    );
  }
  for (const path of paths) {
    try {
      const identity = preflightPublishDest(path, { clobber: options.force === true });
      rememberLedgerFile(ledger, path, identity);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const hint =
        error instanceof PublishFileError && error.hint
          ? error.hint
          : options.localize({
              "en-US": "Choose another path, or pass --force to replace an existing file.",
              "zh-CN": "请换一个路径，或加 --force 覆盖已存在的文件。",
            });
      throw new BailianError(message, ExitCode.USAGE, hint, { cause: error });
    }
  }
  return ledger;
}

/**
 * Request-time check that auto-named outputs can be written under out-dir / default
 * modality directory (F3a). Does not create a real artifact.
 */
export function preflightDeliveryDirectory(
  settings: Settings,
  options: { outDir?: string; subDir: string; localize: Localize; ledger?: DestinationLedger },
): DestinationLedger {
  const ledger = options.ledger ?? createDestinationLedger();
  const directory = resolveOutputDir(
    settings,
    options.outDir ? { flagDir: options.outDir } : { subDir: options.subDir },
  );
  try {
    rememberLedgerDirectory(ledger, directory, preflightPublishDirectory(directory));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const hint =
      error instanceof PublishFileError && error.hint
        ? error.hint
        : options.localize({
            "en-US": "Choose another path, or pass --force to replace an existing file.",
            "zh-CN": "请换一个路径，或加 --force 覆盖已存在的文件。",
          });
    throw new BailianError(message, ExitCode.USAGE, hint, { cause: error });
  }
  return ledger;
}

/**
 * When Ctrl-C wins after a timeout abort, rewrite only timeout / abort rows to
 * interrupted (O6 / W10). Keep real failures (AUTH / QUOTA / publish / server).
 */
export function remapInterruptedArtifacts(artifacts: ArtifactRecord[]): ArtifactRecord[] {
  return artifacts.map((item) => {
    if (!shouldRemapAsInterrupted(item)) return item;
    return {
      ...item,
      status: "interrupted" as const,
      stage: item.stage ?? "download",
      error: {
        message: "Delivery interrupted. / 交付已中断。",
        code: ExitCode.INTERRUPTED,
        ...(item.error?.request_id ? { request_id: item.error.request_id } : {}),
        ...(item.error?.api_code ? { api_code: item.error.api_code } : {}),
      },
      recovery: item.recovery,
    };
  });
}

function shouldRemapAsInterrupted(item: ArtifactRecord): boolean {
  if (item.status === "saved") return false;
  if (item.status === "interrupted") return true;
  if (item.status !== "failed") return false;
  const code = item.error?.code;
  return code === ExitCode.TIMEOUT || code === ExitCode.INTERRUPTED;
}

export interface DeliveryBudget {
  /** Aborts at the run deadline (TIMEOUT) or on the first Ctrl-C (INTERRUPTED). */
  signal: AbortSignal;
  /** Seconds left in the run budget (never negative). */
  remainingSec: () => number;
  abortWithTimeout: () => void;
  /** True once a Ctrl-C was accepted; exit 130 takes priority. */
  readonly interrupted: boolean;
  interruptError: () => BailianError;
  /** Clear the deadline timer and the interrupt handler. */
  release: () => void;
}

/** Run-level total budget (W6a) with managed Ctrl-C handling (W10 / W10b). */
export function withDeliveryBudget(options: {
  timeoutSec: number;
  localize: Localize;
  /** Replaces the default task_id-based timeout hint (for flows without task IDs). */
  timeoutHint?: LocalizedText;
}): DeliveryBudget {
  const controller = new AbortController();
  const deadline = Date.now() + options.timeoutSec * 1000;
  let interrupted = false;

  const timeoutError = () =>
    new BailianError(
      options.localize({
        "en-US": `Delivery timed out after ${options.timeoutSec}s.`,
        "zh-CN": `交付在 ${options.timeoutSec} 秒后超时。`,
      }),
      ExitCode.TIMEOUT,
      options.localize(
        options.timeoutHint ?? {
          "en-US":
            "Increase --timeout. Remote tasks may still finish and be billed; fetch them later by task_id.",
          "zh-CN": "请加大 --timeout。远端任务可能仍会完成并计费，可稍后凭 task_id 获取。",
        },
      ),
    );
  const interruptError = () =>
    new BailianError(
      options.localize({
        "en-US": "Interrupted. Remote tasks were not cancelled.",
        "zh-CN": "已中断，远端任务未取消。",
      }),
      ExitCode.INTERRUPTED,
    );

  const timer = setTimeout(() => controller.abort(timeoutError()), options.timeoutSec * 1000);
  const releaseInterrupt = registerInterruptHandler(
    () => {
      interrupted = true;
      controller.abort(interruptError());
    },
    { exitOnRepeat: true },
  );

  return {
    signal: controller.signal,
    remainingSec: () => Math.max(0, (deadline - Date.now()) / 1000),
    abortWithTimeout: () => controller.abort(timeoutError()),
    get interrupted() {
      return interrupted;
    },
    interruptError,
    release: () => {
      clearTimeout(timer);
      releaseInterrupt();
    },
  };
}

function isInterruptReason(reason: unknown): boolean {
  return reason instanceof BailianError && reason.exitCode === ExitCode.INTERRUPTED;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function describeError(error: unknown): ReturnType<typeof artifactErrorFromUnknown> {
  return artifactErrorFromUnknown(error, ExitCode.GENERAL);
}

/** Map a generate/poll failure to a pre-save artifact outcome. */
export function priorOutcomeFromError(
  error: unknown,
  stage: ArtifactStage,
  signal?: AbortSignal,
): Pick<ArtifactSpec, "priorFailure" | "priorInterrupted" | "interruptedStage"> {
  const reason = signal?.aborted ? signal.reason : undefined;
  // Only cancel-caused errors become interrupted; a prior AUTH/QUOTA failure stays itself.
  if (
    isInterruptReason(error) ||
    (isInterruptReason(reason) && (error === reason || isAbortError(error)))
  ) {
    return { priorInterrupted: true, interruptedStage: stage };
  }
  const source = reason !== undefined && (error === reason || isAbortError(error)) ? reason : error;
  return {
    priorFailure: {
      stage,
      error: describeError(source),
      ...(isTerminalTaskFailure(source) ? { recovery: { kind: "none" as const } } : {}),
    },
  };
}

/** F1b: an explicit single-file path received more than one artifact; publish nothing. */
export function multipleArtifactsForSingleOut(
  count: number,
  localize: Localize,
): Pick<ArtifactSpec, "priorFailure"> {
  return {
    priorFailure: {
      stage: "publish",
      error: {
        message: localize({
          "en-US": `--out names a single file but ${count} outputs were returned; nothing was saved.`,
          "zh-CN": `--out 只能保存单个文件，但返回了 ${count} 个产物；未保存任何文件。`,
        }),
        code: ExitCode.GENERAL,
      },
    },
  };
}

export type Settled<Value> = { ok: true; value: Value } | { ok: false; error: unknown };

/** Run `count` submissions concurrently and keep each outcome instead of failing fast. */
export async function submitSettled<Value>(
  count: number,
  output: Pick<CommandOutput, "info">,
  submit: (index: number) => Promise<Value>,
  label: "requests" | "tasks" = "requests",
): Promise<Settled<Value>[]> {
  return runConcurrent(
    count,
    output,
    async (index): Promise<Settled<Value>> => {
      try {
        return { ok: true, value: await submit(index) };
      } catch (error) {
        return { ok: false, error };
      }
    },
    label,
  );
}

/**
 * Start every submit immediately and chain poll/save per item without waiting
 * for sibling submissions. Callers still apply O3a after `submissions` settle.
 */
export function startPipelinedSubmits<Value, Outcome>(
  count: number,
  output: Pick<CommandOutput, "info">,
  submit: (index: number) => Promise<Value>,
  continueAfter: (value: Value, index: number) => Promise<Outcome>,
  failed: (error: unknown, index: number) => Outcome,
  label: "requests" | "tasks" = "requests",
): { submissions: Promise<Settled<Value>[]>; outcomes: Promise<Outcome>[] } {
  if (count > 1) {
    output.info({
      "en-US": `[Concurrent: ${count} ${label}]`,
      "zh-CN": `[并发：${count} ${label === "tasks" ? "个任务" : "个请求"}]`,
    });
  }
  const submissions: Promise<Settled<Value>>[] = [];
  const outcomes: Promise<Outcome>[] = [];
  const total = Math.max(1, count);
  for (let index = 0; index < total; index += 1) {
    let submitted: Promise<Value>;
    try {
      submitted = Promise.resolve(submit(index));
    } catch (error) {
      submitted = Promise.reject(error);
    }
    const settled = submitted.then(
      (value): Settled<Value> => ({ ok: true, value }),
      (error: unknown): Settled<Value> => ({ ok: false, error }),
    );
    submissions.push(settled);
    outcomes.push(
      settled.then(async (entry) => {
        if (!entry.ok) return failed(entry.error, index);
        try {
          return await continueAfter(entry.value, index);
        } catch (error) {
          return failed(error, index);
        }
      }),
    );
  }
  return { submissions: Promise.all(submissions), outcomes };
}

/**
 * O3a: nothing was created, so rethrow the first original error without a report.
 * When every submit failed and Ctrl-C already won, prefer exit 130 (W10).
 */
export function throwIfNoneSubmitted<Value>(
  settled: readonly Settled<Value>[],
  budget?: Pick<DeliveryBudget, "interrupted" | "interruptError">,
): void {
  if (settled.some((entry) => entry.ok)) return;
  if (budget?.interrupted) throw budget.interruptError();
  const first = settled[0];
  if (first && !first.ok) throw first.error;
}

const SUBMIT_EXIT_PRIORITY: ExitCode[] = [
  ExitCode.INTERRUPTED,
  ExitCode.USAGE,
  ExitCode.AUTH,
  ExitCode.QUOTA,
  ExitCode.TIMEOUT,
  ExitCode.NETWORK,
  ExitCode.GENERAL,
];

function submitFailureExitCode(error: unknown): ExitCode {
  if (error instanceof BailianError) return error.exitCode;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return ExitCode.TIMEOUT;
  }
  return ExitCode.GENERAL;
}

function submitFailureRank(error: unknown): number {
  const rank = SUBMIT_EXIT_PRIORITY.indexOf(submitFailureExitCode(error));
  return rank < 0 ? SUBMIT_EXIT_PRIORITY.length : rank;
}

/** After a partial --async report, throw the highest-priority remaining submit failure. */
export function throwPartialSubmitFailure<Value>(settled: readonly Settled<Value>[]): void {
  const failures = settled.filter(
    (entry): entry is Extract<Settled<Value>, { ok: false }> => !entry.ok,
  );
  if (failures.length === 0) return;
  let chosen = failures[0]!;
  for (const failure of failures.slice(1)) {
    if (submitFailureRank(failure.error) < submitFailureRank(chosen.error)) {
      chosen = failure;
    }
  }
  throw chosen.error;
}

/** Prefer Ctrl-C (130) over a settled peer failure after a partial report (W10). */
export function throwIfInterrupted(
  budget: Pick<DeliveryBudget, "interrupted" | "interruptError">,
): void {
  if (budget.interrupted) throw budget.interruptError();
}

export interface UrlArtifactInput {
  index: number;
  destPath: string;
  url: string;
  force?: boolean;
  format?: string;
  taskId?: string;
  baseUrl?: string;
  config?: string;
  recovery?: ArtifactRecovery;
}

/** ArtifactSpec for a remote URL saved to destPath. */
export function urlArtifactSpec(input: UrlArtifactInput): ArtifactSpec {
  if (!isPresentArtifactUrl(input.url)) {
    return {
      index: input.index,
      destPath: "",
      ...(input.format ? { format: input.format } : {}),
      ...(input.taskId ? { task_id: input.taskId } : {}),
      ...(input.baseUrl ? { base_url: input.baseUrl } : {}),
      ...(input.config ? { config: input.config } : {}),
      priorFailure: {
        stage: "poll",
        error: {
          message: "Artifact URL is missing. / 产物 URL 缺失。",
          code: ExitCode.GENERAL,
        },
        recovery: { kind: "none" },
      },
    };
  }
  return {
    index: input.index,
    destPath: input.destPath,
    clobber: input.force === true,
    source: { kind: "url", url: input.url.trim() },
    ...(input.format ? { format: input.format } : {}),
    ...(input.taskId ? { task_id: input.taskId } : {}),
    ...(input.baseUrl ? { base_url: input.baseUrl } : {}),
    ...(input.config ? { config: input.config } : {}),
    ...(input.recovery ? { recovery: input.recovery } : {}),
  };
}

export interface DeliverOptions {
  items: ArtifactSpec[];
  ledger?: DestinationLedger;
  output: Pick<CommandOutput, "result">;
  quiet: boolean;
  budget: DeliveryBudget;
  concurrency?: number;
  limiter?: ArtifactLimiter;
  /** Legacy result fields, emitted only when every artifact was saved (O4). */
  legacy?: (artifacts: ArtifactRecord[]) => Record<string, unknown>;
}

/** Emit artifacts[] (+ legacy fields) and throw the O2 summary. Used after save or pipelined saves. */
export function reportDeliveryResult(options: {
  artifacts: ArtifactRecord[];
  output: Pick<CommandOutput, "result">;
  budget: DeliveryBudget;
  legacy?: (artifacts: ArtifactRecord[]) => Record<string, unknown>;
}): SaveArtifactsResult {
  const artifacts = options.budget.interrupted
    ? remapInterruptedArtifacts(options.artifacts)
    : options.artifacts;
  const result: SaveArtifactsResult = {
    artifacts,
    hasFailure: artifacts.some((item) => item.status === "failed"),
    hasInterrupted: artifacts.some((item) => item.status === "interrupted"),
  };
  const allSaved = !result.hasFailure && !result.hasInterrupted;
  const legacyFields = allSaved && options.legacy ? options.legacy(result.artifacts) : {};
  options.output.result({ ...legacyFields, artifacts: result.artifacts });
  const summary = options.budget.interrupted
    ? options.budget.interruptError()
    : deliverySummaryError(result);
  if (summary) throw summary;
  return result;
}

export interface UrlOnlyItem {
  index: number;
  url?: string;
  format?: string;
  task_id?: string;
  base_url?: string;
  config?: string;
  recovery?: ArtifactRecovery;
  priorFailure?: ArtifactSpec["priorFailure"];
  priorInterrupted?: boolean;
  /** Stage reported for priorInterrupted items. Default "download". */
  interruptedStage?: ArtifactStage;
}

/** True when a remote artifact URL is a non-empty string. */
export function isPresentArtifactUrl(url: unknown): url is string {
  return typeof url === "string" && url.trim().length > 0;
}

/** Report remote URLs without writing files (`--no-download`). */
export function reportUrlOnlyResult(options: {
  items: UrlOnlyItem[];
  output: Pick<CommandOutput, "result">;
  budget: DeliveryBudget;
  legacy?: (artifacts: ArtifactRecord[]) => Record<string, unknown>;
}): SaveArtifactsResult {
  const artifacts: ArtifactRecord[] = options.items.map((item) => {
    if (!item.priorFailure && !item.priorInterrupted && !isPresentArtifactUrl(item.url)) {
      return {
        index: item.index,
        status: "failed",
        stage: "poll",
        error: {
          message: "Artifact URL is missing. / 产物 URL 缺失。",
          code: ExitCode.GENERAL,
        },
        ...(item.format ? { format: item.format } : {}),
        ...(item.task_id ? { task_id: item.task_id } : {}),
        ...(item.base_url ? { base_url: item.base_url } : {}),
        ...(item.config ? { config: item.config } : {}),
        recovery: { kind: "none" },
      };
    }
    if (item.priorFailure) {
      return {
        index: item.index,
        status: "failed",
        stage: item.priorFailure.stage,
        error: item.priorFailure.error,
        ...(item.url ? { url: item.url } : {}),
        ...(item.format ? { format: item.format } : {}),
        ...(item.task_id ? { task_id: item.task_id } : {}),
        ...(item.base_url ? { base_url: item.base_url } : {}),
        ...(item.config ? { config: item.config } : {}),
        recovery: item.priorFailure.recovery ?? defaultRecovery(item),
      };
    }
    if (item.priorInterrupted) {
      return {
        index: item.index,
        status: "interrupted",
        stage: item.interruptedStage ?? "download",
        error: {
          message: "Delivery interrupted. / 交付已中断。",
          code: ExitCode.INTERRUPTED,
        },
        ...(item.url ? { url: item.url } : {}),
        ...(item.format ? { format: item.format } : {}),
        ...(item.task_id ? { task_id: item.task_id } : {}),
        ...(item.base_url ? { base_url: item.base_url } : {}),
        ...(item.config ? { config: item.config } : {}),
        recovery: item.recovery ?? defaultRecovery(item),
      };
    }
    return {
      index: item.index,
      status: "saved",
      ...(item.url ? { url: item.url } : {}),
      ...(item.format ? { format: item.format } : {}),
      ...(item.task_id ? { task_id: item.task_id } : {}),
      ...(item.base_url ? { base_url: item.base_url } : {}),
      ...(item.config ? { config: item.config } : {}),
      recovery: defaultRecovery(item),
    };
  });
  return reportDeliveryResult({
    artifacts,
    output: options.output,
    budget: options.budget,
    legacy: options.legacy,
  });
}

/** Save artifacts, emit one result with legacy fields + artifacts[], then throw the summary (O1/O2). */
export async function deliverArtifacts(options: DeliverOptions): Promise<SaveArtifactsResult> {
  const saved = await saveArtifacts({
    items: options.items,
    ledger: options.ledger,
    quiet: options.quiet,
    signal: options.budget.signal,
    concurrency: options.concurrency,
    limiter: options.limiter,
  });
  return reportDeliveryResult({
    artifacts: saved.artifacts,
    output: options.output,
    budget: options.budget,
    legacy: options.legacy,
  });
}
