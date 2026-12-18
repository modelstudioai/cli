import { BailianError, ExitCode, httpTransport } from "bailian-cli-core";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants as fsConstants,
  createWriteStream,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
} from "fs";
import { basename, dirname, isAbsolute, join, parse } from "path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createProgressBar } from "../output/progress.ts";

export type PublishSource =
  | { kind: "url"; url: string }
  | { kind: "bytes"; data: Uint8Array }
  | { kind: "stream"; stream: Readable };

export type PublishFailureStage = "download" | "publish";

export interface PublishFileOptions {
  destPath: string;
  source: PublishSource;
  /** When false, refuse to replace an existing path (atomic link). Default false. */
  clobber?: boolean;
  quiet?: boolean;
  signal?: AbortSignal;
  /**
   * For URL sources: require HTTP 200 (not partial) and matching Content-Length when present.
   * Default true.
   */
  requireComplete?: boolean;
}

/** Local publish/download failure with a delivery stage for artifact reports. */
export class PublishFileError extends BailianError {
  readonly stage: PublishFailureStage;

  constructor(
    message: string,
    exitCode: ExitCode,
    stage: PublishFailureStage,
    hint?: string,
    options?: { cause?: unknown },
  ) {
    super(
      message,
      exitCode,
      hint,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "PublishFileError";
    this.stage = stage;
  }
}

interface ResolvedPublishTarget {
  path: string;
  parentReal: string;
  mode?: number;
  existed: boolean;
}

function endsWithPathSeparator(destPath: string): boolean {
  if (destPath.endsWith("/")) return true;
  return process.platform === "win32" && destPath.endsWith("\\");
}

/** Absolute form without path.join collapsing missing/../ segments. */
function lexicalAbsolute(destPath: string): string {
  if (isAbsolute(destPath)) return destPath;
  const cwd = process.cwd();
  if (process.platform === "win32") {
    const needsSep = !cwd.endsWith("\\") && !cwd.endsWith("/");
    return needsSep ? `${cwd}\\${destPath}` : `${cwd}${destPath}`;
  }
  return `${cwd}/${destPath}`;
}

function walkParts(absolutePath: string): { cursor: string; parts: string[] } {
  if (process.platform === "win32") {
    const parsed = parse(absolutePath);
    const root = parsed.root;
    const rest = absolutePath.slice(root.length);
    return {
      cursor: root,
      parts: rest.split(/[/\\]/).filter((part) => part.length > 0),
    };
  }
  return {
    cursor: "/",
    parts: absolutePath
      .replace(/^\//, "")
      .split("/")
      .filter((part) => part.length > 0),
  };
}

/**
 * Resolve cursor to a real directory before applying `..`.
 * Directory symlinks are followed (OS semantics, e.g. /tmp → /private/tmp on macOS).
 * Missing paths, dangling links, and non-directories are rejected.
 */
function directoryForTraversal(cursor: string, destPath: string): string {
  let linkEntry;
  try {
    linkEntry = lstatSync(cursor);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new PublishFileError(
        `Download destination path escapes through a missing directory / 目标路径穿越了不存在的目录: ${destPath}`,
        ExitCode.USAGE,
        "publish",
      );
    }
    throw error;
  }
  if (linkEntry.isSymbolicLink()) {
    let realPath;
    try {
      realPath = realpathSync.native(cursor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new PublishFileError(
          `Download destination path escapes through a dangling symbolic link / 目标路径穿越了失效的符号链接: ${destPath}`,
          ExitCode.USAGE,
          "publish",
        );
      }
      throw error;
    }
    if (!statSync(realPath).isDirectory()) {
      throw new PublishFileError(
        `Download destination path escapes through a non-directory / 目标路径穿越了非目录节点: ${destPath}`,
        ExitCode.USAGE,
        "publish",
      );
    }
    return realPath;
  }
  if (!linkEntry.isDirectory()) {
    throw new PublishFileError(
      `Download destination path escapes through a non-directory / 目标路径穿越了非目录节点: ${destPath}`,
      ExitCode.USAGE,
      "publish",
    );
  }
  return cursor;
}

/**
 * Walk dest segments so `missing/../` and `file/../` cannot escape.
 * Directory symlink + `..` follows realpath (allows `/tmp/a/../b`).
 * Returns the walked absolute path (not a purely lexical resolve) so publish lands on the OS target.
 */
function assertSafeDestPath(destPath: string): string {
  if (endsWithPathSeparator(destPath)) {
    throw new PublishFileError(
      `Download destination must not end with a path separator / 目标路径不能以路径分隔符结尾: ${destPath}`,
      ExitCode.USAGE,
      "publish",
    );
  }

  let { cursor, parts } = walkParts(lexicalAbsolute(destPath));
  for (const part of parts) {
    if (part === ".") continue;
    if (part === "..") {
      cursor = dirname(directoryForTraversal(cursor, destPath));
      continue;
    }
    cursor = join(cursor, part);
  }

  return cursor;
}

function resolvePublishTarget(destPath: string): ResolvedPublishTarget {
  const safePath = assertSafeDestPath(destPath);
  let entry;
  try {
    entry = lstatSync(safePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      const parentPath = dirname(safePath);
      let parentReal = parentPath;
      try {
        parentReal = realpathSync.native(parentPath);
      } catch {
        // Parent may not exist yet; caller creates it before refresh/reverify.
      }
      return {
        // Pin the final name under the real parent so publish does not retarget via a parent symlink.
        path: join(parentReal, basename(safePath)),
        parentReal,
        existed: false,
      };
    }
    throw error;
  }

  // Keep the link itself intact. A dangling link must fail instead of guessing a target.
  const targetPath = realpathSync.native(safePath);
  const stats = entry.isSymbolicLink() ? statSync(targetPath) : entry;
  if (!stats.isFile()) {
    throw new PublishFileError(
      `Download destination must be a regular file / 目标路径必须是普通文件: ${targetPath}`,
      ExitCode.USAGE,
      "publish",
    );
  }
  return {
    path: targetPath,
    parentReal: realpathSync.native(dirname(targetPath)),
    mode: stats.mode & 0o777,
    existed: true,
  };
}

function alreadyExistsError(path: string, exitCode: ExitCode): PublishFileError {
  return new PublishFileError(
    `Download destination already exists (pass --force to replace) / 目标文件已存在（加 --force 可覆盖）: ${path}`,
    exitCode,
    "publish",
  );
}

/** Nearest existing ancestor directory of path, or undefined when none is reachable. */
function nearestExistingAncestor(path: string): string | undefined {
  let cursor = path;
  for (;;) {
    try {
      statSync(cursor);
      return cursor;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const parent = dirname(cursor);
    if (parent === cursor) return undefined;
    cursor = parent;
  }
}

function isWritableDirectory(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false;
    accessSync(path, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Request-time destination check (no writes): path safety, regular-file target,
 * existing file without clobber, and a writable nearest existing parent. Throws USAGE.
 */
export function preflightPublishDest(destPath: string, options: { clobber?: boolean } = {}): void {
  let target: ResolvedPublishTarget;
  try {
    target = resolvePublishTarget(destPath);
  } catch (error) {
    if (error instanceof PublishFileError) throw error;
    throw new PublishFileError(
      error instanceof Error ? error.message : String(error),
      ExitCode.USAGE,
      "publish",
      undefined,
      { cause: error },
    );
  }
  if (target.existed && options.clobber !== true) {
    throw alreadyExistsError(target.path, ExitCode.USAGE);
  }
  const ancestor = nearestExistingAncestor(dirname(target.path));
  if (!ancestor || !isWritableDirectory(ancestor)) {
    throw new PublishFileError(
      `Download destination directory is not writable / 目标目录不可写: ${dirname(target.path)}`,
      ExitCode.USAGE,
      "publish",
    );
  }
}

/**
 * Re-check destPath still names the same publish identity. Never retarget to a new path.
 */
function reverifyPublishTarget(
  original: ResolvedPublishTarget,
  destPath: string,
  clobber: boolean,
): ResolvedPublishTarget {
  const current = resolvePublishTarget(destPath);
  if (current.parentReal !== original.parentReal || current.path !== original.path) {
    throw new PublishFileError(
      `Download destination changed during transfer / 传输期间目标路径发生变化: ${destPath}`,
      ExitCode.GENERAL,
      "publish",
    );
  }
  if (!clobber && current.existed) {
    // Publish-time race: delivery item failure (exit 1), not pre-check USAGE(2).
    throw alreadyExistsError(current.path, ExitCode.GENERAL);
  }
  return {
    path: original.path,
    parentReal: original.parentReal,
    mode: current.mode ?? original.mode,
    existed: current.existed,
  };
}

/** Hard-link unsupported — fail closed (F4); do not rename-fallback. */
const LINK_UNSUPPORTED_CODES = new Set(["EXDEV", "ENOTSUP", "EOPNOTSUPP", "EPERM"]);

/** Local disk errno codes — not network transport failures. */
const LOCAL_FS_ERRNOS = new Set([
  "EACCES",
  "EPERM",
  "ENOSPC",
  "EROFS",
  "EDQUOT",
  "EFBIG",
  "EIO",
  "EISDIR",
  "ENOENT",
  "EEXIST",
  "EMFILE",
  "ENFILE",
  "EINVAL",
]);

const NETWORK_ERRNOS = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "EPROTO",
  "ENETDOWN",
  "EHOSTDOWN",
]);

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function isFetchFailed(error: unknown): boolean {
  return error instanceof TypeError && error.message === "fetch failed";
}

function isLocalFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" && LOCAL_FS_ERRNOS.has(code);
}

function isNetworkCode(code: string): boolean {
  return NETWORK_ERRNOS.has(code) || code.startsWith("UND_ERR_");
}

function networkErrno(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current != null; depth += 1) {
    const code = (current as NodeJS.ErrnoException).code;
    if (typeof code === "string" && isNetworkCode(code)) return code;
    current = current instanceof Error ? current.cause : undefined;
  }
  return undefined;
}

function isNetworkError(error: unknown): boolean {
  if (isFetchFailed(error)) return true;
  if (networkErrno(error) !== undefined) return true;
  // Body stream often surfaces as TypeError("terminated") with a network cause.
  return error instanceof TypeError && error.message === "terminated" && error.cause != null;
}

function networkErrorMessage(error: unknown): string {
  const errno = networkErrno(error);
  const base = error instanceof Error ? error.message : String(error);
  if (errno && !base.includes(errno)) {
    return `${base} (${errno})`;
  }
  return base;
}

function wrapAsNetworkDownload(error: unknown): never {
  throw new PublishFileError(networkErrorMessage(error), ExitCode.NETWORK, "download", undefined, {
    cause: error,
  });
}

function wrapAsTimeoutDownload(error: unknown): never {
  const message =
    error instanceof Error && error.message ? error.message : "Download timed out. / 下载超时。";
  throw new PublishFileError(message, ExitCode.TIMEOUT, "download", undefined, { cause: error });
}

/**
 * Shared URL/SSE transport classification for publish download stage.
 * Maps fetch/body disconnects to NETWORK, timeouts to TIMEOUT; lets AbortError bubble.
 */
export function throwAsPublishDownloadError(error: unknown): never {
  if (error instanceof PublishFileError) throw error;
  if (error instanceof BailianError) {
    throw new PublishFileError(error.message, error.exitCode, "download", error.hint, {
      cause: error,
    });
  }
  if (isTimeoutError(error)) wrapAsTimeoutDownload(error);
  // Let AbortError bubble so callers can classify interrupt via signal.reason.
  if (isAbortError(error)) throw error;
  if (isNetworkError(error)) wrapAsNetworkDownload(error);
  throw new PublishFileError(
    error instanceof Error ? error.message : String(error),
    ExitCode.GENERAL,
    "download",
    undefined,
    { cause: error },
  );
}

function wrapPipelineError(error: unknown, sourceKind: PublishSource["kind"]): never {
  if (error instanceof PublishFileError) throw error;
  // Disk write failures during transfer are publish-stage, even for URL sources.
  if (isLocalFsError(error)) {
    throw new PublishFileError(
      error instanceof Error ? error.message : String(error),
      ExitCode.GENERAL,
      "publish",
      undefined,
      { cause: error },
    );
  }
  if (sourceKind !== "url") throw error;
  throwAsPublishDownloadError(error);
}

function publishTempToDest(tempPath: string, targetPath: string, clobber: boolean): void {
  if (clobber) {
    renameSync(tempPath, targetPath);
    return;
  }
  try {
    linkSync(tempPath, targetPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      throw alreadyExistsError(targetPath, ExitCode.GENERAL);
    }
    if (code !== undefined && LINK_UNSUPPORTED_CODES.has(code)) {
      throw new PublishFileError(
        `Atomic no-clobber publish requires hard links on this filesystem / 当前文件系统不支持硬链接，无法原子防覆盖发布 (${code})`,
        ExitCode.GENERAL,
        "publish",
        "Pass --force to overwrite with rename, or choose a destination on a filesystem that supports hard links. / 请加 --force 以覆盖写入，或换到支持硬链接的文件系统。",
        { cause: error },
      );
    }
    throw error;
  }
  try {
    unlinkSync(tempPath);
  } catch {
    // Best-effort cleanup of the linked temporary file.
  }
}

async function readUrlStream(
  url: string,
  opts: { signal?: AbortSignal; requireComplete: boolean },
): Promise<{
  stream: ReadableStream<Uint8Array>;
  /** Content-Length for progress UI (independent of requireComplete). */
  progressLength: number | undefined;
  /** Length to enforce when requireComplete is on. */
  expectedLength: number | undefined;
}> {
  let response: Response;
  try {
    response = opts.signal
      ? await httpTransport.fetch(url, { signal: opts.signal })
      : await httpTransport.fetch(url);
  } catch (error) {
    throwAsPublishDownloadError(error);
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new PublishFileError(
      `Download failed: HTTP ${response.status}`,
      ExitCode.GENERAL,
      "download",
    );
  }
  if (opts.requireComplete && (response.status !== 200 || response.headers.has("content-range"))) {
    await response.body?.cancel().catch(() => {});
    throw new PublishFileError(
      "Incomplete download / 下载的文件不完整",
      ExitCode.GENERAL,
      "download",
    );
  }
  const body = response.body;
  if (!body) {
    throw new PublishFileError("No response body / 响应无正文", ExitCode.GENERAL, "download");
  }

  const hasLength =
    response.headers.has("content-length") && !response.headers.has("content-encoding");
  const contentLength = hasLength ? Number(response.headers.get("content-length") || 0) : undefined;
  const progressLength =
    contentLength !== undefined && contentLength > 0 ? contentLength : undefined;
  const expectedLength = opts.requireComplete ? progressLength : undefined;

  return { stream: body, progressLength, expectedLength };
}

/**
 * Atomically publish bytes to destPath via a temp file in the resolved parent directory.
 */
export async function publishFile(
  options: PublishFileOptions,
): Promise<{ size: number; path: string }> {
  const clobber = options.clobber === true;
  const requireComplete = options.requireComplete !== false;
  options.signal?.throwIfAborted();

  let target = resolvePublishTarget(options.destPath);
  if (!clobber && target.existed) {
    // Publish-time conflict (incl. race after preflight) is delivery failure exit 1, not USAGE(2).
    throw alreadyExistsError(target.path, ExitCode.GENERAL);
  }

  mkdirSync(dirname(target.path), { recursive: true });
  // Canonicalize under the real parent so link/rename never follows a retargetable parent symlink.
  const parentReal = realpathSync.native(dirname(target.path));
  target = {
    ...target,
    parentReal,
    path: join(parentReal, basename(target.path)),
  };

  const tempPath = join(target.parentReal, `.download-${randomUUID()}.part`);
  // openSync applies umask to 0o666; existing files keep their resolved mode.
  const createMode = target.mode ?? 0o666;
  const descriptor = openSync(tempPath, "wx", createMode);
  // createWriteStream takes ownership of the fd once constructed; until then we must close it.
  let fdHandedOff = false;
  let received = 0;
  let progressLength: number | undefined;
  let expectedLength: number | undefined;

  try {
    let byteSource: AsyncIterable<Uint8Array>;

    if (options.source.kind === "url") {
      const opened = await readUrlStream(options.source.url, {
        signal: options.signal,
        requireComplete,
      });
      progressLength = opened.progressLength;
      expectedLength = opened.expectedLength;
      byteSource = (async function* () {
        const reader = opened.stream.getReader();
        const cancel = () => {
          void reader.cancel(options.signal?.reason).catch(() => {});
        };
        options.signal?.addEventListener("abort", cancel, { once: true });
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) return;
            yield value;
          }
        } finally {
          options.signal?.removeEventListener("abort", cancel);
          reader.releaseLock();
        }
      })();
    } else if (options.source.kind === "bytes") {
      const data = options.source.data;
      expectedLength = requireComplete ? data.byteLength : undefined;
      byteSource = (async function* () {
        yield data;
      })();
    } else {
      byteSource = options.source.stream;
    }

    // Progress bar is for remote URL transfers only — bytes/stream are local writes.
    const progress =
      options.source.kind === "url" &&
      progressLength !== undefined &&
      progressLength > 0 &&
      !options.quiet
        ? createProgressBar(progressLength, "Downloading")
        : null;

    const output = createWriteStream(tempPath, { fd: descriptor });
    fdHandedOff = true;

    try {
      await pipeline(
        async function* ({ signal }: { signal?: AbortSignal } = {}) {
          for await (const chunk of byteSource) {
            signal?.throwIfAborted();
            received += chunk.byteLength;
            progress?.update(received);
            yield chunk;
          }
        },
        output,
        { signal: options.signal },
      );
    } catch (error) {
      wrapPipelineError(error, options.source.kind);
    } finally {
      progress?.finish();
    }

    if (expectedLength !== undefined && received !== expectedLength) {
      throw new PublishFileError(
        "Incomplete download / 下载的文件不完整",
        ExitCode.GENERAL,
        "download",
      );
    }
    if (target.mode !== undefined) chmodSync(tempPath, target.mode);

    options.signal?.throwIfAborted();
    target = reverifyPublishTarget(target, options.destPath, clobber);

    publishTempToDest(tempPath, target.path, clobber);
  } catch (error) {
    if (!fdHandedOff) {
      try {
        closeSync(descriptor);
      } catch {
        // Best-effort close before unlinking the temp file.
      }
    }
    try {
      unlinkSync(tempPath);
    } catch {
      // Best-effort cleanup of the temporary file.
    }
    throw error;
  }

  return { size: received, path: target.path };
}

/**
 * Download a URL to destPath. Legacy callers keep overwrite semantics (clobber defaults true).
 * New delivery paths should call publishFile({ clobber: false }) instead.
 */
export async function downloadFile(
  url: string,
  destPath: string,
  opts?: {
    quiet?: boolean;
    signal?: AbortSignal;
    requireComplete?: boolean;
    /** Default true for backward compatibility with existing callers. */
    clobber?: boolean;
  },
): Promise<{ size: number }> {
  const published = await publishFile({
    destPath,
    source: { kind: "url", url },
    clobber: opts?.clobber !== false,
    quiet: opts?.quiet,
    signal: opts?.signal,
    // Preserve legacy default: only enforce completeness when the caller asks.
    requireComplete: opts?.requireComplete === true,
  });
  return { size: published.size };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
