import { BailianError, ExitCode, httpTransport } from "bailian-cli-core";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  createWriteStream,
  fchmodSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  type Stats,
} from "fs";
import { basename, dirname, isAbsolute, join, parse } from "path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createProgressBar } from "../output/progress.ts";
import { abortableSleep } from "./polling.ts";

/** URL transfer attempts including the first try (NETWORK only). */
const URL_DOWNLOAD_MAX_ATTEMPTS = 3;
/** Backoff before the 2nd and 3rd attempts. */
const URL_DOWNLOAD_RETRY_DELAYS_MS = [250, 500] as const;

export type PublishSource =
  | { kind: "url"; url: string }
  | { kind: "bytes"; data: Uint8Array }
  | { kind: "stream"; stream: Readable };

export type PublishFailureStage = "download" | "publish";

/** Destination identity captured at preflight and rechecked at publish. */
export interface PublishDestIdentity {
  path: string;
  parentReal: string;
  existed: boolean;
  /** Present when the destination existed at capture time. */
  dev?: number;
  ino?: number;
  ctimeMs?: number;
  mtimeMs?: number;
  birthtimeMs?: number;
}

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
  /** Preflight identity; publish refuses to follow a destination swapped since then. */
  expectedDest?: PublishDestIdentity;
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
  dev?: number;
  ino?: number;
  ctimeMs?: number;
  mtimeMs?: number;
  birthtimeMs?: number;
}

/** Last preflight identity per destination path, consumed by the matching publish. */
const pinnedDestinations = new Map<string, PublishDestIdentity>();

function destPinKeys(destPath: string): string[] {
  const keys = new Set<string>([destPath]);
  try {
    keys.add(assertSafeDestPath(destPath));
  } catch {
    // Unsafe paths fail later in resolve; keep the original key only.
  }
  return [...keys];
}

function pinDestIdentity(destPath: string, identity: PublishDestIdentity): void {
  for (const key of destPinKeys(destPath)) pinnedDestinations.set(key, identity);
}

function lookupPinnedDest(destPath: string): PublishDestIdentity | undefined {
  for (const key of destPinKeys(destPath)) {
    const pinned = pinnedDestinations.get(key);
    if (pinned) return pinned;
  }
  return undefined;
}

function clearPinnedDest(destPath: string): void {
  for (const key of destPinKeys(destPath)) pinnedDestinations.delete(key);
}

function toDestIdentity(target: ResolvedPublishTarget): PublishDestIdentity {
  return {
    path: target.path,
    parentReal: target.parentReal,
    existed: target.existed,
    ...(target.existed
      ? {
          dev: target.dev,
          ino: target.ino,
          ctimeMs: target.ctimeMs,
          mtimeMs: target.mtimeMs,
          birthtimeMs: target.birthtimeMs,
        }
      : {}),
  };
}

function destIdentityChanged(
  current: Pick<
    PublishDestIdentity,
    "path" | "parentReal" | "existed" | "dev" | "ino" | "ctimeMs" | "mtimeMs" | "birthtimeMs"
  >,
  expected: Pick<
    PublishDestIdentity,
    "path" | "parentReal" | "existed" | "dev" | "ino" | "ctimeMs" | "mtimeMs" | "birthtimeMs"
  >,
): boolean {
  if (current.parentReal !== expected.parentReal || current.path !== expected.path) return true;
  if (current.existed !== expected.existed) return true;
  return (
    expected.existed &&
    (current.dev !== expected.dev ||
      current.ino !== expected.ino ||
      current.ctimeMs !== expected.ctimeMs ||
      current.mtimeMs !== expected.mtimeMs ||
      current.birthtimeMs !== expected.birthtimeMs)
  );
}

function throwDestChanged(destPath: string): never {
  throw new PublishFileError(
    `Download destination changed during transfer / 传输期间目标路径发生变化: ${destPath}`,
    ExitCode.GENERAL,
    "publish",
  );
}

function assertDestIdentity(
  current: ResolvedPublishTarget,
  expected: PublishDestIdentity,
  destPath: string,
  clobber: boolean,
): void {
  if (!clobber && current.existed) throw alreadyExistsError(current.path, ExitCode.GENERAL);
  if (destIdentityChanged(current, expected)) throwDestChanged(destPath);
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
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part === ".") {
      // A trailing "." names a directory entry; skipping it would retarget a regular file.
      if (index === parts.length - 1) {
        throw new PublishFileError(
          `Download destination must not end with a "." segment / 目标路径不能以 "." 段结尾: ${destPath}`,
          ExitCode.USAGE,
          "publish",
        );
      }
      continue;
    }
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
    dev: stats.dev,
    ino: stats.ino,
    ctimeMs: stats.ctimeMs,
    mtimeMs: stats.mtimeMs,
    birthtimeMs: stats.birthtimeMs,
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
      const entry = lstatSync(cursor);
      if (entry.isSymbolicLink()) {
        try {
          statSync(cursor);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            throw new PublishFileError(
              `Download destination parent is a dangling symbolic link / 目标父路径是失效的符号链接: ${cursor}`,
              ExitCode.USAGE,
              "publish",
            );
          }
          throw error;
        }
      }
      return cursor;
    } catch (error) {
      if (error instanceof PublishFileError) throw error;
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
export function preflightPublishDest(
  destPath: string,
  options: { clobber?: boolean } = {},
): PublishDestIdentity {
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
  const identity = toDestIdentity(target);
  pinDestIdentity(destPath, identity);
  return identity;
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
  if (!clobber && current.existed) {
    // Publish-time race: delivery item failure (exit 1), not pre-check USAGE(2).
    throw alreadyExistsError(current.path, ExitCode.GENERAL);
  }
  if (destIdentityChanged(current, original)) throwDestChanged(destPath);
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

function isLocalFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" && LOCAL_FS_ERRNOS.has(code);
}

/** Transient undici transport codes. Deterministic UND_ERR_* stay GENERAL. */
const UNDICI_NETWORK_CODES = new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
  "UND_ERR_DESTROYED",
]);

function isNetworkCode(code: string): boolean {
  return NETWORK_ERRNOS.has(code) || UNDICI_NETWORK_CODES.has(code);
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
  if (networkErrno(error) !== undefined) return true;
  // Wrappers such as "fetch failed" / "terminated" are NETWORK only when the cause is retryable.
  if (
    error instanceof TypeError &&
    (error.message === "fetch failed" || error.message === "terminated")
  ) {
    return error.cause != null && isNetworkError(error.cause);
  }
  return false;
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

function isAbortLikeError(error: unknown): boolean {
  if (isAbortError(error) || isTimeoutError(error)) return true;
  if (
    error instanceof BailianError &&
    (error.exitCode === ExitCode.INTERRUPTED || error.exitCode === ExitCode.TIMEOUT)
  ) {
    return true;
  }
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ABORT_ERR";
}

/** Prefer an independent transfer failure when abort hides it on Node 22 and Bun. */
function preferIndependentPipelineError(error: unknown, independent: unknown): unknown {
  if (!isAbortLikeError(error)) return error;
  if (independent == null || isAbortLikeError(independent)) return error;
  return independent;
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

/** Confirm the temp path still names the inode created for this transfer. */
function assertTempFileIdentity(tempPath: string, created: Stats): void {
  let current: Stats;
  try {
    current = lstatSync(tempPath);
  } catch (error) {
    throw new PublishFileError(
      `Download temporary file changed during transfer / 传输期间临时文件发生变化: ${tempPath}`,
      ExitCode.GENERAL,
      "publish",
      undefined,
      { cause: error },
    );
  }
  if (
    !current.isFile() ||
    current.isSymbolicLink() ||
    current.ino !== created.ino ||
    current.dev !== created.dev
  ) {
    throw new PublishFileError(
      `Download temporary file changed during transfer / 传输期间临时文件发生变化: ${tempPath}`,
      ExitCode.GENERAL,
      "publish",
    );
  }
}

function chmodTempFile(tempPath: string, created: Stats, mode: number): void {
  const noFollow = "O_NOFOLLOW" in fsConstants ? fsConstants.O_NOFOLLOW : 0;
  const descriptor = openSync(tempPath, fsConstants.O_RDONLY | noFollow);
  try {
    const opened = fstatSync(descriptor);
    if (opened.ino !== created.ino || opened.dev !== created.dev) {
      throw new PublishFileError(
        `Download temporary file changed during transfer / 传输期间临时文件发生变化: ${tempPath}`,
        ExitCode.GENERAL,
        "publish",
      );
    }
    fchmodSync(descriptor, mode);
  } finally {
    closeSync(descriptor);
  }
}

function cleanupTempArtifacts(tempPath: string, tempDir: string): void {
  try {
    unlinkSync(tempPath);
  } catch {
    // Best-effort cleanup of the temporary file.
  }
  try {
    rmdirSync(tempDir);
  } catch {
    // Best-effort cleanup of the private temporary directory.
  }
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
  // Include Content-Length 0 so an empty advertised body is still length-checked.
  const expectedLength =
    opts.requireComplete && contentLength !== undefined ? contentLength : undefined;

  return { stream: body, progressLength, expectedLength };
}

function isRetryableNetworkDownloadError(error: unknown): boolean {
  return error instanceof PublishFileError && error.exitCode === ExitCode.NETWORK;
}

async function resolveByteSource(
  source: PublishSource,
  opts: { signal?: AbortSignal; requireComplete: boolean; quiet?: boolean },
): Promise<{
  byteSource: AsyncIterable<Uint8Array>;
  expectedLength: number | undefined;
  progressLength: number | undefined;
  showProgress: boolean;
}> {
  if (source.kind === "url") {
    const opened = await readUrlStream(source.url, {
      signal: opts.signal,
      requireComplete: opts.requireComplete,
    });
    const byteSource = (async function* () {
      const reader = opened.stream.getReader();
      const cancel = () => {
        void reader.cancel(opts.signal?.reason).catch(() => {});
      };
      opts.signal?.addEventListener("abort", cancel, { once: true });
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          yield value;
        }
      } finally {
        opts.signal?.removeEventListener("abort", cancel);
        // Write failures stop consumption while a body read may still be pending.
        await reader.cancel(opts.signal?.reason).catch(() => {});
        try {
          reader.releaseLock();
        } catch {
          // The pending read may still hold the lock until cancel settles.
        }
      }
    })();
    return {
      byteSource,
      expectedLength: opened.expectedLength,
      progressLength: opened.progressLength,
      showProgress: true,
    };
  }
  if (source.kind === "bytes") {
    const data = source.data;
    return {
      byteSource: (async function* () {
        yield data;
      })(),
      expectedLength: opts.requireComplete ? data.byteLength : undefined,
      progressLength: undefined,
      showProgress: false,
    };
  }
  return {
    byteSource: source.stream,
    expectedLength: undefined,
    progressLength: undefined,
    showProgress: false,
  };
}

/**
 * One transfer+publish attempt into destPath. Cleans `.part` on failure.
 * Callers retry only when this throws NETWORK for URL sources.
 */
async function publishFileOnce(
  options: PublishFileOptions,
  target: ResolvedPublishTarget,
): Promise<{ size: number; path: string }> {
  const clobber = options.clobber === true;
  const requireComplete = options.requireComplete !== false;
  // Keep the temp file in a 0700 directory so a shared parent cannot swap it by path.
  const tempDir = join(target.parentReal, `.download-${randomUUID()}.d`);
  mkdirSync(tempDir, { mode: 0o700 });
  const tempPath = join(tempDir, "payload.part");
  const createMode = target.mode ?? 0o666;
  let descriptor: number;
  let createdStat: Stats;
  try {
    descriptor = openSync(tempPath, "wx", createMode);
    createdStat = fstatSync(descriptor);
  } catch (error) {
    cleanupTempArtifacts(tempPath, tempDir);
    throw error;
  }
  let fdHandedOff = false;
  let received = 0;
  let publishTarget = target;

  try {
    const resolved = await resolveByteSource(options.source, {
      signal: options.signal,
      requireComplete,
      quiet: options.quiet,
    });
    const progress =
      resolved.showProgress &&
      resolved.progressLength !== undefined &&
      resolved.progressLength > 0 &&
      !options.quiet
        ? createProgressBar(resolved.progressLength, "Downloading")
        : null;

    const output = createWriteStream(tempPath, { fd: descriptor });
    fdHandedOff = true;
    let independentFailure: unknown;
    const rememberIndependent = (error: unknown) => {
      if (independentFailure === undefined && error != null && !isAbortLikeError(error)) {
        independentFailure = error;
      }
    };
    // pipeline can replace a failed write with AbortError; capture the callback error first.
    const write = output._write.bind(output);
    output._write = (chunk, encoding, callback) => {
      write(chunk, encoding, (error) => {
        rememberIndependent(error);
        callback(error);
      });
    };
    const writev = output._writev?.bind(output);
    if (writev) {
      output._writev = (chunks, callback) => {
        writev(chunks, (error) => {
          rememberIndependent(error);
          callback(error);
        });
      };
    }
    output.on("error", rememberIndependent);

    try {
      await pipeline(
        async function* ({ signal }: { signal?: AbortSignal } = {}) {
          try {
            for await (const chunk of resolved.byteSource) {
              signal?.throwIfAborted();
              received += chunk.byteLength;
              progress?.update(received);
              yield chunk;
            }
          } catch (error) {
            rememberIndependent(error);
            throw error;
          }
        },
        output,
        { signal: options.signal },
      );
    } catch (error) {
      wrapPipelineError(
        preferIndependentPipelineError(error, independentFailure),
        options.source.kind,
      );
    } finally {
      output.off("error", rememberIndependent);
      progress?.finish();
    }

    if (resolved.expectedLength !== undefined && received !== resolved.expectedLength) {
      throw new PublishFileError(
        "Incomplete download / 下载的文件不完整",
        ExitCode.GENERAL,
        "download",
      );
    }
    if (requireComplete && received === 0) {
      throw new PublishFileError("Empty download / 下载内容为空", ExitCode.GENERAL, "download");
    }
    assertTempFileIdentity(tempPath, createdStat);
    if (publishTarget.mode !== undefined) chmodTempFile(tempPath, createdStat, publishTarget.mode);

    options.signal?.throwIfAborted();
    publishTarget = reverifyPublishTarget(publishTarget, options.destPath, clobber);
    assertTempFileIdentity(tempPath, createdStat);
    publishTempToDest(tempPath, publishTarget.path, clobber);
    cleanupTempArtifacts(tempPath, tempDir);
  } catch (error) {
    if (!fdHandedOff) {
      try {
        closeSync(descriptor);
      } catch {
        // Best-effort close before unlinking the temp file.
      }
    }
    cleanupTempArtifacts(tempPath, tempDir);
    throw error;
  }

  return { size: received, path: publishTarget.path };
}

/**
 * Atomically publish bytes to destPath via a temp file in the resolved parent directory.
 * URL transfers retry NETWORK failures a limited number of times (transport only).
 */
export async function publishFile(
  options: PublishFileOptions,
): Promise<{ size: number; path: string }> {
  const clobber = options.clobber === true;
  options.signal?.throwIfAborted();

  try {
    let target = resolvePublishTarget(options.destPath);
    const expectedDest = options.expectedDest ?? lookupPinnedDest(options.destPath);
    if (expectedDest) assertDestIdentity(target, expectedDest, options.destPath, clobber);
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

    if (options.source.kind !== "url") {
      return await publishFileOnce(options, target);
    }

    let lastError: unknown;
    for (let attempt = 1; attempt <= URL_DOWNLOAD_MAX_ATTEMPTS; attempt += 1) {
      options.signal?.throwIfAborted();
      try {
        return await publishFileOnce(options, target);
      } catch (error) {
        lastError = error;
        if (!isRetryableNetworkDownloadError(error) || attempt >= URL_DOWNLOAD_MAX_ATTEMPTS) {
          throw error;
        }
        const delayMs = URL_DOWNLOAD_RETRY_DELAYS_MS[attempt - 1] ?? 500;
        await abortableSleep(delayMs, options.signal);
      }
    }
    throw lastError;
  } finally {
    clearPinnedDest(options.destPath);
  }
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
