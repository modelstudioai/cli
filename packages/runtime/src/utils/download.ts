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

/** Nearest existing ancestor directory captured with a destination. */
export interface PublishAncestorIdentity {
  /** Lexical path of the ancestor at capture time. */
  lexical: string;
  /** Real path of the ancestor at capture time. */
  real: string;
  dev: number;
  ino: number;
  /** Directory segments below the ancestor that did not exist at capture time. */
  missing: string[];
  /** Identities of directories created for this destination after preflight, indexed by depth. */
  created?: Array<{ segment: string; dev: number; ino: number }>;
}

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
  /** Nearest existing ancestor of the destination parent. */
  ancestor?: PublishAncestorIdentity;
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
    options?: { cause?: unknown; api?: BailianError["api"]; rawResponse?: string },
  ) {
    super(message, exitCode, hint, {
      ...(options?.cause !== undefined ? { cause: options.cause } : {}),
      ...(options?.api ? { api: options.api } : {}),
      ...(options?.rawResponse !== undefined ? { rawResponse: options.rawResponse } : {}),
    });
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
  ancestor?: PublishAncestorIdentity;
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
    ...(target.ancestor ? { ancestor: target.ancestor } : {}),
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

function isErrno(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === code;
}

/** Capture the nearest existing ancestor of parentPath and the missing segments below it. */
function captureAncestor(parentPath: string, destPath: string): PublishAncestorIdentity {
  const missing: string[] = [];
  let cursor = parentPath;
  for (;;) {
    let entry: Stats | undefined;
    try {
      entry = lstatSync(cursor);
    } catch (error) {
      if (!isErrno(error, "ENOENT")) throw error;
    }
    if (entry) {
      let real: string;
      try {
        real = realpathSync.native(cursor);
      } catch (error) {
        if (entry.isSymbolicLink() && isErrno(error, "ENOENT")) {
          throw new PublishFileError(
            `Download destination parent is a dangling symbolic link / 目标父路径是失效的符号链接: ${cursor}`,
            ExitCode.USAGE,
            "publish",
            undefined,
            { cause: error },
          );
        }
        throw error;
      }
      const stats = statSync(real);
      if (!stats.isDirectory()) {
        throw new PublishFileError(
          `Download destination parent is not a directory / 目标父路径不是目录: ${cursor}`,
          ExitCode.USAGE,
          "publish",
        );
      }
      return { lexical: cursor, real, dev: stats.dev, ino: stats.ino, missing };
    }
    const parent = dirname(cursor);
    if (parent === cursor) {
      throw new PublishFileError(
        `Download destination directory is not reachable / 目标目录不可达: ${destPath}`,
        ExitCode.USAGE,
        "publish",
      );
    }
    missing.unshift(basename(cursor));
    cursor = parent;
  }
}

/** Fail when the recorded ancestor no longer names the same directory. */
function assertAncestorIdentity(ancestor: PublishAncestorIdentity, destPath: string): void {
  let real: string;
  let stats: Stats;
  try {
    real = realpathSync.native(ancestor.lexical);
    stats = statSync(real);
  } catch (error) {
    throw new PublishFileError(
      `Download destination changed during transfer / 传输期间目标路径发生变化: ${destPath}`,
      ExitCode.GENERAL,
      "publish",
      undefined,
      { cause: error },
    );
  }
  if (
    !stats.isDirectory() ||
    real !== ancestor.real ||
    stats.dev !== ancestor.dev ||
    stats.ino !== ancestor.ino
  ) {
    throwDestChanged(destPath);
  }
  let cursor = ancestor.real;
  for (let depth = 0; depth < ancestor.missing.length; depth += 1) {
    const segment = ancestor.missing[depth]!;
    const next = join(cursor, segment);
    let entry: Stats;
    try {
      entry = lstatSync(next);
    } catch (error) {
      if (isErrno(error, "ENOENT")) return;
      throw error;
    }
    if (entry.isSymbolicLink() || !entry.isDirectory()) throwDestChanged(destPath);
    const pinned = ancestor.created?.[depth];
    if (
      pinned &&
      (pinned.segment !== segment || entry.dev !== pinned.dev || entry.ino !== pinned.ino)
    ) {
      throwDestChanged(destPath);
    }
    cursor = next;
  }
}

/** Create missing ancestor segments one by one without following new symlinks. */
function materializeAncestor(ancestor: PublishAncestorIdentity, destPath: string): string {
  assertAncestorIdentity(ancestor, destPath);
  let cursor = ancestor.real;
  const previous = ancestor.created ?? [];
  const created: Array<{ segment: string; dev: number; ino: number }> = [];
  for (let depth = 0; depth < ancestor.missing.length; depth += 1) {
    const segment = ancestor.missing[depth]!;
    const next = join(cursor, segment);
    try {
      mkdirSync(next);
    } catch (error) {
      if (!isErrno(error, "EEXIST")) wrapMainFsError(error);
    }
    const entry = lstatSync(next);
    if (entry.isSymbolicLink() || !entry.isDirectory()) throwDestChanged(destPath);
    const pinned = previous[depth];
    if (
      pinned &&
      (pinned.segment !== segment || entry.dev !== pinned.dev || entry.ino !== pinned.ino)
    ) {
      throwDestChanged(destPath);
    }
    created.push(pinned ?? { segment, dev: entry.dev, ino: entry.ino });
    cursor = next;
  }
  // Keep deeper ledger pins when a later dest only materializes a prefix of the chain.
  const merged = previous.slice();
  for (let depth = 0; depth < created.length; depth += 1) {
    merged[depth] = created[depth]!;
  }
  ancestor.created = merged;
  assertAncestorIdentity(ancestor, destPath);
  return cursor;
}

/**
 * Destination identity for a new file under a previously captured directory ancestor.
 * The ancestor identity is reused as recorded; the current directory is not trusted again.
 */
export function deriveDestIdentity(
  ancestor: PublishAncestorIdentity,
  destPath: string,
): PublishDestIdentity {
  assertAncestorIdentity(ancestor, destPath);
  const safePath = assertSafeDestPath(destPath);
  const parent = dirname(safePath);
  const relative = relativeSegments(ancestor.lexical, parent);
  if (!relative) throwDestChanged(destPath);
  const derived: PublishAncestorIdentity = {
    lexical: ancestor.lexical,
    real: ancestor.real,
    dev: ancestor.dev,
    ino: ancestor.ino,
    missing: relative,
  };
  // Keep created-directory pins on the ledger ancestor so later files reuse them.
  Object.defineProperty(derived, "created", {
    configurable: true,
    enumerable: true,
    get: () => ancestor.created,
    set: (created: PublishAncestorIdentity["created"]) => {
      ancestor.created = created;
    },
  });
  const parentReal = join(derived.real, ...derived.missing);
  return {
    path: join(parentReal, basename(safePath)),
    parentReal,
    existed: false,
    ancestor: derived,
  };
}

function relativeSegments(ancestorLexical: string, parent: string): string[] | undefined {
  const ancestorParts = walkParts(ancestorLexical);
  const parentParts = walkParts(parent);
  if (ancestorParts.cursor !== parentParts.cursor) return undefined;
  if (parentParts.parts.length < ancestorParts.parts.length) return undefined;
  for (let index = 0; index < ancestorParts.parts.length; index += 1) {
    if (parentParts.parts[index] !== ancestorParts.parts[index]) return undefined;
  }
  return parentParts.parts.slice(ancestorParts.parts.length);
}

function resolvePublishTarget(destPath: string): ResolvedPublishTarget {
  const safePath = assertSafeDestPath(destPath);
  let entry;
  try {
    entry = lstatSync(safePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      const parentPath = dirname(safePath);
      const ancestor = captureAncestor(parentPath, destPath);
      const parentReal = join(ancestor.real, ...ancestor.missing);
      return {
        // Pin the final name under the real parent so publish does not retarget via a parent symlink.
        path: join(parentReal, basename(safePath)),
        parentReal,
        existed: false,
        ancestor,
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
  const parentReal = realpathSync.native(dirname(targetPath));
  return {
    path: targetPath,
    parentReal,
    ancestor: captureAncestor(dirname(targetPath), destPath),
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
  return toDestIdentity(target);
}

/** Capture the nearest existing ancestor of an output directory without writing. */
export function preflightPublishDirectory(directory: string): PublishAncestorIdentity {
  try {
    const ancestor = captureAncestor(assertSafeDirectoryPath(directory), directory);
    if (!isWritableDirectory(ancestor.lexical)) {
      throw new PublishFileError(
        `Download destination directory is not writable / 目标目录不可写: ${directory}`,
        ExitCode.USAGE,
        "publish",
      );
    }
    return ancestor;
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
}

function assertSafeDirectoryPath(directory: string): string {
  let trimmed = directory;
  while (trimmed.length > 1 && endsWithPathSeparator(trimmed)) {
    const withoutSep = trimmed.slice(0, -1);
    if (withoutSep.length === 0 || /^[A-Za-z]:$/.test(withoutSep)) break;
    trimmed = withoutSep;
  }
  const absolute = lexicalAbsolute(trimmed);
  let { cursor, parts } = walkParts(absolute);
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part === ".") {
      continue;
    }
    if (part === "..") {
      cursor = dirname(directoryForTraversal(cursor, directory));
      continue;
    }
    cursor = join(cursor, part);
  }
  return cursor;
}

/**
 * Re-check destPath still names the same publish identity. Never retarget to a new path.
 */
function reverifyPublishTarget(
  original: ResolvedPublishTarget,
  destPath: string,
  clobber: boolean,
  enforceFileIdentity: boolean,
): ResolvedPublishTarget {
  let current: ResolvedPublishTarget;
  try {
    current = resolvePublishTarget(destPath);
  } catch (error) {
    if (error instanceof PublishFileError && error.exitCode === ExitCode.USAGE) {
      throwDestChanged(destPath);
    }
    throw error;
  }
  if (!clobber && current.existed) {
    // Publish-time race: delivery item failure (exit 1), not pre-check USAGE(2).
    throw alreadyExistsError(current.path, ExitCode.GENERAL);
  }
  if (enforceFileIdentity) {
    if (destIdentityChanged(current, original)) throwDestChanged(destPath);
  } else if (current.parentReal !== original.parentReal || current.path !== original.path) {
    throwDestChanged(destPath);
  }
  return {
    path: original.path,
    parentReal: original.parentReal,
    mode: current.mode ?? original.mode,
    existed: current.existed,
    ancestor: original.ancestor,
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

function wrapPipelineError(
  error: unknown,
  sourceKind: PublishSource["kind"],
  writeFailed: boolean,
): never {
  if (error instanceof PublishFileError) throw error;
  // Disk write failures during transfer are publish-stage, even for URL sources.
  if (writeFailed || isLocalFsError(error)) {
    const wrapped = new PublishFileError(
      error instanceof Error ? error.message : String(error),
      ExitCode.GENERAL,
      "publish",
      undefined,
      { cause: error },
    );
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (typeof code === "string") Object.assign(wrapped, { code });
    throw wrapped;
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

function chmodTempFile(descriptor: number, created: Stats, mode: number, tempPath: string): void {
  const opened = fstatSync(descriptor);
  if (opened.ino !== created.ino || opened.dev !== created.dev) {
    throw new PublishFileError(
      `Download temporary file changed during transfer / 传输期间临时文件发生变化: ${tempPath}`,
      ExitCode.GENERAL,
      "publish",
    );
  }
  fchmodSync(descriptor, mode);
}

interface TempArtifacts {
  tempPath: string;
  tempDir: string;
  dirStat?: Stats;
  fileStat?: Stats;
}

function sameInode(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

/** Record a newly created temp directory only when the path is a real directory. */
function captureTempDirectory(tempDir: string): Stats {
  const entry = lstatSync(tempDir);
  if (entry.isSymbolicLink() || !entry.isDirectory()) {
    throw new PublishFileError(
      `Download temporary directory changed during transfer / 传输期间临时目录发生变化: ${tempDir}`,
      ExitCode.GENERAL,
      "publish",
    );
  }
  return entry;
}

function assertTempDirectoryIdentity(temp: TempArtifacts): void {
  if (!temp.dirStat) return;
  const current = captureTempDirectory(temp.tempDir);
  if (!sameInode(current, temp.dirStat)) {
    throw new PublishFileError(
      `Download temporary directory changed during transfer / 传输期间临时目录发生变化: ${temp.tempDir}`,
      ExitCode.GENERAL,
      "publish",
    );
  }
}

function readDescriptorStat(descriptor: number): Stats {
  try {
    return fstatSync(descriptor);
  } catch (firstError) {
    try {
      return fstatSync(descriptor);
    } catch {
      throw firstError;
    }
  }
}

/** Remove only the temporary directory and file created for this transfer. */
function cleanupTempArtifacts(temp: TempArtifacts): void {
  if (!temp.dirStat) return;
  let currentDir: Stats;
  try {
    currentDir = lstatSync(temp.tempDir);
  } catch {
    return;
  }
  if (
    currentDir.isSymbolicLink() ||
    !currentDir.isDirectory() ||
    !sameInode(currentDir, temp.dirStat)
  ) {
    return;
  }
  if (temp.fileStat) {
    try {
      const currentFile = lstatSync(temp.tempPath);
      if (
        currentFile.isFile() &&
        !currentFile.isSymbolicLink() &&
        sameInode(currentFile, temp.fileStat)
      ) {
        unlinkSync(temp.tempPath);
      }
    } catch {
      // Best-effort cleanup of the temporary file.
    }
  }
  try {
    const latestDir = lstatSync(temp.tempDir);
    if (
      !latestDir.isSymbolicLink() &&
      latestDir.isDirectory() &&
      sameInode(latestDir, temp.dirStat)
    ) {
      rmdirSync(temp.tempDir);
    }
  } catch {
    // Best-effort cleanup of the private temporary directory.
  }
}

/** Wrap raw local filesystem failures from create, write, chmod, link, and rename. */
function wrapMainFsError(error: unknown): never {
  if (error instanceof BailianError) throw error;
  if (isAbortLikeError(error)) throw error;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (typeof code !== "string" || isNetworkCode(code)) throw error;
  const wrapped = new PublishFileError(
    error instanceof Error ? error.message : String(error),
    ExitCode.GENERAL,
    "publish",
    undefined,
    { cause: error },
  );
  Object.assign(wrapped, { code });
  throw wrapped;
}

function publishTempToDest(
  temp: TempArtifacts,
  targetPath: string,
  allowRename: boolean,
  reportChanged: boolean,
): void {
  const tempPath = temp.tempPath;
  if (allowRename) {
    try {
      renameSync(tempPath, targetPath);
    } catch (error) {
      wrapMainFsError(error);
    }
    return;
  }
  try {
    linkSync(tempPath, targetPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      if (reportChanged) throwDestChanged(targetPath);
      throw alreadyExistsError(targetPath, ExitCode.GENERAL);
    }
    if (code !== undefined && LINK_UNSUPPORTED_CODES.has(code)) {
      throw new PublishFileError(
        `Atomic no-clobber publish requires hard links on this filesystem / 当前文件系统不支持硬链接，无法原子防覆盖发布 (${code})`,
        ExitCode.GENERAL,
        "publish",
        "Choose a destination on a filesystem that supports hard links. / 请换到支持硬链接的文件系统。",
        { cause: error },
      );
    }
    wrapMainFsError(error);
  }
  cleanupTempFile(temp);
}

function cleanupTempFile(temp: TempArtifacts): void {
  if (!temp.dirStat || !temp.fileStat) return;
  try {
    const currentDir = lstatSync(temp.tempDir);
    if (
      currentDir.isSymbolicLink() ||
      !currentDir.isDirectory() ||
      !sameInode(currentDir, temp.dirStat)
    ) {
      return;
    }
    const currentFile = lstatSync(temp.tempPath);
    if (
      currentFile.isFile() &&
      !currentFile.isSymbolicLink() &&
      sameInode(currentFile, temp.fileStat)
    ) {
      unlinkSync(temp.tempPath);
    }
  } catch {
    // Best-effort cleanup of the temporary file.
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
    void response.body?.cancel().catch(() => {});
    throw new PublishFileError(
      `Download failed: HTTP ${response.status}`,
      ExitCode.GENERAL,
      "download",
    );
  }
  if (opts.requireComplete && (response.status !== 200 || response.headers.has("content-range"))) {
    void response.body?.cancel().catch(() => {});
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

interface ResolvedByteSource {
  byteSource: AsyncIterable<Uint8Array>;
  expectedLength: number | undefined;
  progressLength: number | undefined;
  showProgress: boolean;
  /** Stop the source without waiting for cancellation to settle. */
  cancel: (reason?: unknown) => void;
  /** Drop the outer abort listener when the source is never consumed. */
  release: () => void;
}

function abortReason(signal: AbortSignal): unknown {
  return (
    signal.reason ?? Object.assign(new Error("The operation was aborted."), { name: "AbortError" })
  );
}

/** Settle with the signal reason when the pending operation does not finish. */
function raceWithSignal<Value>(pending: Promise<Value>, signal: AbortSignal): Promise<Value> {
  pending.catch(() => {});
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<Value>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function resolveByteSource(
  source: PublishSource,
  opts: { signal?: AbortSignal; requireComplete: boolean; quiet?: boolean },
): Promise<ResolvedByteSource> {
  const stop = new AbortController();
  const onOuterAbort = () => stop.abort(opts.signal?.reason);
  let listenerAttached = false;
  const release = () => {
    if (!listenerAttached) return;
    listenerAttached = false;
    opts.signal?.removeEventListener("abort", onOuterAbort);
  };
  const attachOuterAbort = () => {
    if (opts.signal?.aborted) onOuterAbort();
    else if (opts.signal) {
      opts.signal.addEventListener("abort", onOuterAbort, { once: true });
      listenerAttached = true;
    }
  };

  if (source.kind === "bytes") {
    const data = source.data;
    return {
      byteSource: (async function* () {
        yield data;
      })(),
      expectedLength: opts.requireComplete ? data.byteLength : undefined,
      progressLength: undefined,
      showProgress: false,
      cancel: (reason?: unknown) => {
        if (!stop.signal.aborted) stop.abort(reason);
      },
      release,
    };
  }

  attachOuterAbort();

  if (source.kind === "url") {
    let opened: Awaited<ReturnType<typeof readUrlStream>>;
    try {
      opened = await readUrlStream(source.url, {
        signal: opts.signal,
        requireComplete: opts.requireComplete,
      });
    } catch (error) {
      release();
      throw error;
    }
    const reader = opened.stream.getReader();
    let cancelStarted = false;
    const cancel = (reason?: unknown) => {
      if (!stop.signal.aborted) stop.abort(reason);
      if (cancelStarted) return;
      cancelStarted = true;
      void reader.cancel(reason).catch(() => {});
    };
    stop.signal.addEventListener("abort", () => cancel(stop.signal.reason), { once: true });
    const byteSource = (async function* () {
      try {
        for (;;) {
          const { done, value } = await raceWithSignal(reader.read(), stop.signal);
          if (done) return;
          yield value;
        }
      } finally {
        release();
        cancel(stop.signal.reason);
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
      cancel,
      release,
    };
  }
  const stream = source.stream;
  let streamFailure: unknown;
  const cancel = (reason?: unknown) => {
    if (!stop.signal.aborted) stop.abort(reason);
    queueMicrotask(() => {
      try {
        if (stream.errored && streamFailure === undefined && !isAbortLikeError(stream.errored)) {
          streamFailure = stream.errored;
        }
        if (!stream.destroyed) stream.destroy();
      } catch {
        // Destroy failures must not replace the original transfer error.
      }
    });
  };
  stop.signal.addEventListener("abort", () => cancel(stop.signal.reason), { once: true });
  stream.on("error", (error: unknown) => {
    if (streamFailure === undefined && error != null && !isAbortLikeError(error)) {
      streamFailure = error;
    }
  });
  const byteSource = (async function* () {
    const iterator = stream[Symbol.asyncIterator]();
    try {
      for (;;) {
        let next: IteratorResult<unknown>;
        try {
          next = await raceWithSignal(Promise.resolve(iterator.next()), stop.signal);
        } catch (error) {
          await Promise.resolve();
          if (stream.errored && streamFailure === undefined && !isAbortLikeError(stream.errored)) {
            streamFailure = stream.errored;
          }
          if (streamFailure !== undefined) throw streamFailure;
          throw error;
        }
        if (next.done) {
          if (streamFailure !== undefined) throw streamFailure;
          return;
        }
        yield next.value as Uint8Array;
      }
    } finally {
      release();
      cancel(stop.signal.reason);
    }
  })();
  return {
    byteSource,
    expectedLength: undefined,
    progressLength: undefined,
    showProgress: false,
    cancel,
    release,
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
  const allowRename = clobber && (!options.expectedDest || options.expectedDest.existed);
  const reportChanged =
    clobber && options.expectedDest !== undefined && !options.expectedDest.existed;
  const requireComplete = options.requireComplete !== false;
  if (target.ancestor) assertAncestorIdentity(target.ancestor, options.destPath);
  // Keep the temp file in a 0700 directory so a shared parent cannot swap it by path.
  const temp: TempArtifacts = {
    tempDir: join(target.parentReal, `.download-${randomUUID()}.d`),
    tempPath: "",
  };
  temp.tempPath = join(temp.tempDir, "payload.part");
  const tempPath = temp.tempPath;
  try {
    mkdirSync(temp.tempDir, { mode: 0o700 });
    temp.dirStat = captureTempDirectory(temp.tempDir);
  } catch (error) {
    cleanupTempArtifacts(temp);
    wrapMainFsError(error);
  }
  // Keep the temp file writable during transfer; restore the destination mode before publish.
  const createMode = (target.mode ?? 0o666) | 0o200;
  let descriptor: number;
  let createdStat: Stats;
  let descriptorOpen = false;
  const closeDescriptor = () => {
    if (!descriptorOpen) return;
    descriptorOpen = false;
    try {
      closeSync(descriptor);
    } catch {
      // Best-effort close of the temporary file descriptor.
    }
  };
  let ownedDescriptor: number | undefined;
  const closeOwnedDescriptor = () => {
    if (ownedDescriptor === undefined) return;
    const opened = ownedDescriptor;
    ownedDescriptor = undefined;
    try {
      closeSync(opened);
    } catch {
      // Best-effort close of the owned temporary file descriptor.
    }
  };
  try {
    assertTempDirectoryIdentity(temp);
    descriptor = openSync(tempPath, "wx", createMode);
    descriptorOpen = true;
    createdStat = readDescriptorStat(descriptor);
    temp.fileStat = createdStat;
    const noFollow = "O_NOFOLLOW" in fsConstants ? fsConstants.O_NOFOLLOW : 0;
    ownedDescriptor = openSync(tempPath, fsConstants.O_WRONLY | noFollow);
    const opened = readDescriptorStat(ownedDescriptor);
    if (!sameInode(opened, createdStat)) {
      throw new PublishFileError(
        `Download temporary file changed during transfer / 传输期间临时文件发生变化: ${tempPath}`,
        ExitCode.GENERAL,
        "publish",
      );
    }
  } catch (error) {
    // Identity comes only from a successful descriptor fstat. Do not adopt the path.
    closeOwnedDescriptor();
    closeDescriptor();
    cleanupTempArtifacts(temp);
    wrapMainFsError(error);
  }
  let received = 0;
  let publishTarget = target;
  let cancelSource: ((reason?: unknown) => void) | undefined;
  let releaseSource: (() => void) | undefined;
  let stopOutput: (() => Promise<void>) | undefined;

  try {
    const resolved = await resolveByteSource(options.source, {
      signal: options.signal,
      requireComplete,
      quiet: options.quiet,
    });
    cancelSource = resolved.cancel;
    releaseSource = resolved.release;
    const progress =
      resolved.showProgress &&
      resolved.progressLength !== undefined &&
      resolved.progressLength > 0 &&
      !options.quiet
        ? createProgressBar(resolved.progressLength, "Downloading")
        : null;

    const output = createWriteStream(tempPath, { fd: descriptor, autoClose: true });
    descriptorOpen = false;
    stopOutput = async () => {
      if (!output.closed) {
        await new Promise<void>((resolve) => {
          output.once("close", () => resolve());
          output.destroy();
        });
      }
      closeOwnedDescriptor();
    };
    let independentFailure: unknown;
    let writeFailed = false;
    const rememberIndependent = (error: unknown) => {
      if (independentFailure === undefined && error != null && !isAbortLikeError(error)) {
        independentFailure = error;
      }
    };
    const markWriteFailure = (error: unknown) => {
      writeFailed = true;
      rememberIndependent(error);
      resolved.cancel(error);
    };
    // Output errors stop upstream; do not treat a forwarded read error as a write failure.
    const stopUpstream = (error: unknown) => {
      rememberIndependent(error);
      resolved.cancel(error);
    };
    // pipeline can replace a failed write with AbortError; capture the callback error first.
    const write = output._write.bind(output);
    output._write = (chunk, encoding, callback) => {
      write(chunk, encoding, (error) => {
        if (error) markWriteFailure(error);
        callback(error);
      });
    };
    const writev = output._writev?.bind(output);
    if (writev) {
      output._writev = (chunks, callback) => {
        writev(chunks, (error) => {
          if (error) markWriteFailure(error);
          callback(error);
        });
      };
    }
    output.on("error", stopUpstream);

    try {
      await pipeline(
        async function* ({ signal }: { signal?: AbortSignal } = {}) {
          const onPipelineAbort = () => resolved.cancel(signal?.reason);
          signal?.addEventListener("abort", onPipelineAbort, { once: true });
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
          } finally {
            signal?.removeEventListener("abort", onPipelineAbort);
          }
        },
        output,
        { signal: options.signal },
      );
    } catch (error) {
      await stopOutput();
      wrapPipelineError(
        preferIndependentPipelineError(error, independentFailure),
        options.source.kind,
        writeFailed,
      );
    } finally {
      output.off("error", stopUpstream);
      progress?.finish();
    }
    if (!output.closed) {
      await new Promise<void>((resolve) => {
        output.once("close", () => resolve());
        output.destroy();
      });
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
    if (publishTarget.mode !== undefined && ownedDescriptor !== undefined) {
      try {
        chmodTempFile(ownedDescriptor, createdStat, publishTarget.mode, tempPath);
      } catch (error) {
        wrapMainFsError(error);
      }
    }
    closeOwnedDescriptor();

    options.signal?.throwIfAborted();
    if (publishTarget.ancestor) assertAncestorIdentity(publishTarget.ancestor, options.destPath);
    publishTarget = reverifyPublishTarget(
      publishTarget,
      options.destPath,
      clobber,
      options.expectedDest !== undefined,
    );
    assertTempFileIdentity(tempPath, createdStat);
    publishTempToDest(temp, publishTarget.path, allowRename, reportChanged);
    cleanupTempArtifacts(temp);
  } catch (error) {
    cancelSource?.(error);
    releaseSource?.();
    if (stopOutput) await stopOutput();
    closeOwnedDescriptor();
    closeDescriptor();
    cleanupTempArtifacts(temp);
    throw error;
  }
  releaseSource?.();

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

  let target: ResolvedPublishTarget;
  try {
    target = resolvePublishTarget(options.destPath);
  } catch (error) {
    // After preflight, a dest that is no longer a regular file is a race, not USAGE.
    if (
      options.expectedDest &&
      error instanceof PublishFileError &&
      error.exitCode === ExitCode.USAGE
    ) {
      throwDestChanged(options.destPath);
    }
    wrapMainFsError(error);
  }
  const expectedDest = options.expectedDest;
  if (expectedDest) assertDestIdentity(target, expectedDest, options.destPath, clobber);
  if (!clobber && target.existed) {
    // Publish-time conflict (incl. race after preflight) is delivery failure exit 1, not USAGE(2).
    throw alreadyExistsError(target.path, ExitCode.GENERAL);
  }

  const ancestor = expectedDest?.ancestor ?? target.ancestor;
  if (!ancestor) {
    throw new PublishFileError(
      `Download destination directory is not reachable / 目标目录不可达: ${options.destPath}`,
      ExitCode.GENERAL,
      "publish",
    );
  }
  const parentReal = materializeAncestor(ancestor, options.destPath);
  target = {
    ...target,
    ancestor,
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
      assertAncestorIdentity(ancestor, options.destPath);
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
