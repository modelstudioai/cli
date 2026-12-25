import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  chmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { getEventListeners } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { BailianError, ExitCode, httpTransport } from "bailian-cli-core";
import {
  deriveDestIdentity,
  downloadFile,
  preflightPublishDest,
  preflightPublishDirectory,
  publishFile,
  PublishFileError,
} from "../src/utils/download.ts";

// Keep NETWORK retry tests fast; abort-during-backoff uses the real sleep.
const sleepMock = vi.hoisted(() => ({
  enabled: true,
  impl: async (_ms?: number, signal?: AbortSignal) => {
    signal?.throwIfAborted();
  },
}));

vi.mock("../src/utils/polling.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/utils/polling.ts")>();
  return {
    ...actual,
    abortableSleep: (ms: number, signal?: AbortSignal) =>
      sleepMock.enabled ? sleepMock.impl(ms, signal) : actual.abortableSleep(ms, signal),
  };
});

// Simulate a failed replacement / write / link without relying on platform-specific locks.
const injection = vi.hoisted(() => ({
  publishErrorCode: undefined as string | undefined,
  writeErrorCode: undefined as string | undefined,
  writeCallbackErrorCode: undefined as string | undefined,
  onWriteError: undefined as (() => void) | undefined,
  linkErrorCode: undefined as string | undefined,
  unlinkErrorCode: undefined as string | undefined,
  fstatErrorCode: undefined as string | undefined,
  fstatFailuresRemaining: undefined as number | undefined,
  tempDirFault: undefined as "file" | "swap-ino" | undefined,
  tempDirLstatCount: 0,
  plantExistingTemp: false,
  openDescriptors: 0,
  tempDescriptors: new Set<number>(),
  descriptorsAtPublish: undefined as number[] | undefined,
}));

vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    renameSync: ((from: string, to: string) => {
      if (String(from).endsWith("payload.part")) {
        injection.descriptorsAtPublish = [...injection.tempDescriptors].filter((descriptor) => {
          try {
            actual.fstatSync(descriptor);
            return true;
          } catch {
            return false;
          }
        });
      }
      if (from.endsWith(".part") && injection.publishErrorCode !== undefined) {
        throw Object.assign(new Error(`injected ${injection.publishErrorCode}`), {
          code: injection.publishErrorCode,
        });
      }
      return actual.renameSync(from, to);
    }) as typeof actual.renameSync,
    linkSync: ((from: string, to: string) => {
      if (String(from).endsWith("payload.part")) {
        injection.descriptorsAtPublish = [...injection.tempDescriptors].filter((descriptor) => {
          try {
            actual.fstatSync(descriptor);
            return true;
          } catch {
            return false;
          }
        });
      }
      if (injection.linkErrorCode !== undefined) {
        throw Object.assign(new Error(`injected link ${injection.linkErrorCode}`), {
          code: injection.linkErrorCode,
        });
      }
      return actual.linkSync(from, to);
    }) as typeof actual.linkSync,
    unlinkSync: ((path: string) => {
      if (injection.unlinkErrorCode !== undefined && String(path).endsWith("payload.part")) {
        throw Object.assign(new Error(`injected unlink ${injection.unlinkErrorCode}`), {
          code: injection.unlinkErrorCode,
        });
      }
      return actual.unlinkSync(path);
    }) as typeof actual.unlinkSync,
    fstatSync: ((descriptor: number, options?: unknown) => {
      if (injection.fstatErrorCode !== undefined) {
        const remaining = injection.fstatFailuresRemaining;
        if (remaining === undefined || remaining > 0) {
          if (remaining !== undefined) injection.fstatFailuresRemaining = remaining - 1;
          throw Object.assign(new Error(`injected fstat ${injection.fstatErrorCode}`), {
            code: injection.fstatErrorCode,
          });
        }
      }
      return actual.fstatSync(descriptor, options as never);
    }) as typeof actual.fstatSync,
    lstatSync: ((path: string, options?: unknown) => {
      const stats = actual.lstatSync(path, options as never);
      if (
        injection.tempDirFault &&
        String(path).includes(".download-") &&
        String(path).endsWith(".d")
      ) {
        injection.tempDirLstatCount += 1;
        if (injection.tempDirFault === "file") {
          return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, {
            isDirectory: () => false,
            isFile: () => true,
            isSymbolicLink: () => false,
          });
        }
        if (injection.tempDirLstatCount > 1) {
          return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, {
            ino: stats.ino + 1,
          });
        }
      }
      return stats;
    }) as typeof actual.lstatSync,
    openSync: ((...args: Parameters<typeof actual.openSync>) => {
      if (
        injection.plantExistingTemp &&
        String(args[0]).endsWith("payload.part") &&
        args[1] === "wx"
      ) {
        actual.writeFileSync(String(args[0]), "foreign-temp");
        injection.plantExistingTemp = false;
      }
      const descriptor = actual.openSync(...args);
      if (String(args[0]).endsWith("payload.part")) {
        injection.openDescriptors += 1;
        injection.tempDescriptors.add(descriptor);
      }
      return descriptor;
    }) as typeof actual.openSync,
    closeSync: ((descriptor: number) => {
      const result = actual.closeSync(descriptor);
      injection.tempDescriptors.delete(descriptor);
      return result;
    }) as typeof actual.closeSync,
    close: ((descriptor: number, callback: (error: NodeJS.ErrnoException | null) => void) => {
      return actual.close(descriptor, (error) => {
        if (!error) injection.tempDescriptors.delete(descriptor);
        callback(error);
      });
    }) as typeof actual.close,
    createWriteStream: ((
      path: string,
      options?: Parameters<typeof actual.createWriteStream>[1],
    ) => {
      const stream = actual.createWriteStream(path, options);
      if (injection.writeErrorCode !== undefined) {
        const code = injection.writeErrorCode;
        queueMicrotask(() => {
          stream.destroy(Object.assign(new Error(`injected write ${code}`), { code }));
        });
      }
      if (injection.writeCallbackErrorCode !== undefined) {
        const code = injection.writeCallbackErrorCode;
        const write = stream._write.bind(stream);
        stream._write = (chunk, encoding, callback) => {
          write(chunk, encoding, (error) => {
            if (error) {
              callback(error);
              return;
            }
            injection.onWriteError?.();
            callback(Object.assign(new Error(`injected write ${code}`), { code }));
          });
        };
      }
      return stream;
    }) as typeof actual.createWriteStream,
  };
});

function serveBody(text: string): void {
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        },
      }),
      { headers: { "content-length": String(text.length) } },
    ),
  );
}

let directory = "";
let destination = "";

beforeEach(() => {
  injection.publishErrorCode = undefined;
  injection.writeErrorCode = undefined;
  injection.writeCallbackErrorCode = undefined;
  injection.onWriteError = undefined;
  injection.linkErrorCode = undefined;
  injection.unlinkErrorCode = undefined;
  injection.fstatErrorCode = undefined;
  injection.fstatFailuresRemaining = undefined;
  injection.tempDirFault = undefined;
  injection.tempDirLstatCount = 0;
  injection.plantExistingTemp = false;
  injection.openDescriptors = 0;
  injection.tempDescriptors = new Set<number>();
  injection.descriptorsAtPublish = undefined;
  sleepMock.enabled = true;
  sleepMock.impl = async (_ms?: number, signal?: AbortSignal) => {
    signal?.throwIfAborted();
  };
  directory = mkdtempSync(join(tmpdir(), "bl-download-publish-"));
  destination = join(directory, "take.wav");
  writeFileSync(destination, "original-audio", { mode: 0o600 });
  chmodSync(destination, 0o600);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

/** Drop descriptors that closed through paths the fs mock cannot observe. */
function remainingOpenTempDescriptors(): number[] {
  for (const descriptor of injection.tempDescriptors) {
    try {
      fstatSync(descriptor);
    } catch {
      injection.tempDescriptors.delete(descriptor);
    }
  }
  return [...injection.tempDescriptors];
}

test.each(["EPERM", "EEXIST", "EXDEV", "EIO"])(
  "replacement failure (%s) leaves the existing file and cleans up the download",
  async (code) => {
    serveBody("new-audio");
    injection.publishErrorCode = code;

    await expect(
      downloadFile("https://example.invalid/file", destination, { quiet: true }),
    ).rejects.toMatchObject({ code });
    expect(readFileSync(destination, "utf-8")).toBe("original-audio");
    expect(statSync(destination).mode & 0o777).toBe(0o600);
    expect(readdirSync(directory)).toEqual(["take.wav"]);
  },
);

test("rejects a broken link without overwriting the file with the same name", async () => {
  const linkPath = join(directory, "alias.wav");
  symlinkSync("missing-dir/../take.wav", linkPath);
  const fetchSpy = vi.spyOn(httpTransport, "fetch").mockResolvedValue(new Response("new-audio"));

  await expect(
    downloadFile("https://example.invalid/file", linkPath, { quiet: true }),
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
  expect(readFileSync(destination, "utf-8")).toBe("original-audio");
  expect(readdirSync(directory).sort()).toEqual(["alias.wav", "take.wav"]);
});

test("symlink destination stays a link and the target receives new bytes", async () => {
  const targetPath = join(directory, "canonical.wav");
  const linkPath = join(directory, "alias.wav");
  writeFileSync(targetPath, "original-audio", { mode: 0o600 });
  chmodSync(targetPath, 0o600);
  symlinkSync(targetPath, linkPath);

  serveBody("new-audio");
  expect(await downloadFile("https://example.invalid/file", linkPath, { quiet: true })).toEqual({
    size: 9,
  });

  expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
  expect(readFileSync(targetPath, "utf-8")).toBe("new-audio");
  expect(readFileSync(linkPath, "utf-8")).toBe("new-audio");
  expect(statSync(targetPath).mode & 0o777).toBe(0o600);
});

test("failed replacement leaves a symlink and its target untouched", async () => {
  const targetPath = join(directory, "canonical.wav");
  const linkPath = join(directory, "alias.wav");
  writeFileSync(targetPath, "original-audio", { mode: 0o600 });
  chmodSync(targetPath, 0o600);
  symlinkSync(targetPath, linkPath);

  serveBody("new-audio");
  injection.publishErrorCode = "EIO";
  await expect(
    downloadFile("https://example.invalid/file", linkPath, { quiet: true }),
  ).rejects.toThrow("injected EIO");

  expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
  expect(readFileSync(targetPath, "utf-8")).toBe("original-audio");
  expect(readFileSync(linkPath, "utf-8")).toBe("original-audio");
  expect(readdirSync(directory).sort()).toEqual(["alias.wav", "canonical.wav", "take.wav"]);
});

test("rejects a chain of dangling symlinks without creating a target", async () => {
  const finalPath = join(directory, "final.wav");
  const midPath = join(directory, "mid.wav");
  const linkPath = join(directory, "out.wav");
  symlinkSync(finalPath, midPath);
  symlinkSync(midPath, linkPath);

  await expect(
    downloadFile("https://example.invalid/file", linkPath, { quiet: true }),
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
  expect(lstatSync(midPath).isSymbolicLink()).toBe(true);
  expect(readdirSync(directory).sort()).toEqual(["mid.wav", "out.wav", "take.wav"]);
});

test("preflight rejects a dangling parent symlink instead of skipping to an ancestor", () => {
  const danglingParent = join(directory, "missing-parent");
  symlinkSync(join(directory, "no-such-dir"), danglingParent);
  expect(() => preflightPublishDest(join(danglingParent, "out.wav"))).toThrow(
    expect.objectContaining({
      exitCode: ExitCode.USAGE,
      message: expect.stringMatching(/dangling symbolic link|失效的符号链接/),
    }),
  );
});

test("creates a new file in an ordinary output directory", async () => {
  const otherDirectory = join(directory, "other");
  const targetPath = join(otherDirectory, "new.wav");

  serveBody("new-audio");
  expect(await downloadFile("https://example.invalid/file", targetPath, { quiet: true })).toEqual({
    size: 9,
  });

  expect(readFileSync(targetPath, "utf-8")).toBe("new-audio");
  expect(readdirSync(otherDirectory)).toEqual(["new.wav"]);
});

test("relative link through a directory symlink does not overwrite a lexical decoy", async () => {
  // portal -> elsewhere/real-home; alias -> portal/../out.wav
  // Lexical join would hit root/out.wav; OS resolution hits elsewhere/out.wav.
  const elsewhere = join(directory, "elsewhere");
  const realHome = join(elsewhere, "real-home");
  mkdirSync(realHome, { recursive: true });
  const trueTarget = join(elsewhere, "out.wav");
  const decoyPath = join(directory, "out.wav");
  writeFileSync(trueTarget, "true-old");
  writeFileSync(decoyPath, "decoy-old");
  symlinkSync(realHome, join(directory, "portal"));
  const linkPath = join(directory, "alias.wav");
  symlinkSync("portal/../out.wav", linkPath);

  serveBody("new-audio");
  expect(await downloadFile("https://example.invalid/file", linkPath, { quiet: true })).toEqual({
    size: 9,
  });

  expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
  expect(readFileSync(trueTarget, "utf-8")).toBe("new-audio");
  expect(readFileSync(decoyPath, "utf-8")).toBe("decoy-old");
});

test("refuses a directory destination without moving it aside", async () => {
  const targetDirectory = join(directory, "target-dir");
  mkdirSync(targetDirectory);
  writeFileSync(join(targetDirectory, "keep.txt"), "keep");

  const fetchSpy = vi.spyOn(httpTransport, "fetch");
  await expect(
    downloadFile("https://example.invalid/file", targetDirectory, { quiet: true }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.USAGE);
    expect((error as BailianError).message).toMatch(/must be a regular file/);
    return true;
  });

  expect(fetchSpy).not.toHaveBeenCalled();
  expect(lstatSync(targetDirectory).isDirectory()).toBe(true);
  expect(readFileSync(join(targetDirectory, "keep.txt"), "utf-8")).toBe("keep");
  expect(readdirSync(directory).some((name) => name.includes(".bak"))).toBe(false);
});

test("refuses a symlink whose final target is a directory", async () => {
  const targetDirectory = join(directory, "target-dir");
  mkdirSync(targetDirectory);
  writeFileSync(join(targetDirectory, "keep.txt"), "keep");
  const linkPath = join(directory, "out.wav");
  symlinkSync(targetDirectory, linkPath);

  const fetchSpy = vi.spyOn(httpTransport, "fetch");
  await expect(
    downloadFile("https://example.invalid/file", linkPath, { quiet: true }),
  ).rejects.toThrow(/must be a regular file/);

  expect(fetchSpy).not.toHaveBeenCalled();
  expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
  expect(lstatSync(targetDirectory).isDirectory()).toBe(true);
  expect(readFileSync(join(targetDirectory, "keep.txt"), "utf-8")).toBe("keep");
  expect(readdirSync(directory).some((name) => name.includes(".bak"))).toBe(false);
});

test("rejects missing-dir/../sibling path traversal before download", async () => {
  // Avoid path.join collapsing "missing-dir/.." before assertSafeDestPath runs.
  const unsafePath = `${directory}/missing-dir/../take.wav`;
  const fetchSpy = vi.spyOn(httpTransport, "fetch");

  await expect(
    downloadFile("https://example.invalid/file", unsafePath, { quiet: true }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.USAGE);
    expect((error as BailianError).message).toMatch(/escapes through a missing directory/);
    return true;
  });

  expect(fetchSpy).not.toHaveBeenCalled();
  expect(readFileSync(destination, "utf-8")).toBe("original-audio");
});

test("publishFile no-clobber refuses an existing destination with GENERAL (publish race)", async () => {
  serveBody("new-audio");
  await expect(
    publishFile({
      destPath: destination,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as BailianError).message).toMatch(/already exists/);
    return true;
  });
  expect(readFileSync(destination, "utf-8")).toBe("original-audio");
});

test("publishFile no-clobber creates a new file", async () => {
  const targetPath = join(directory, "fresh.wav");
  serveBody("new-audio");
  const published = await publishFile({
    destPath: targetPath,
    source: { kind: "url", url: "https://example.invalid/file" },
    clobber: false,
    quiet: true,
  });
  expect(published.size).toBe(9);
  expect(published.path).toBe(realpathSync.native(targetPath));
  expect(readFileSync(targetPath, "utf-8")).toBe("new-audio");
});

test("publishFile refuses to start when the signal is already aborted", async () => {
  const targetPath = join(directory, "aborted.wav");
  const controller = new AbortController();
  controller.abort(new BailianError("Cancelled", ExitCode.INTERRUPTED));

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "bytes", data: Buffer.from("new-audio") },
      clobber: true,
      quiet: true,
      signal: controller.signal,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.INTERRUPTED);
    return true;
  });
  expect(readdirSync(directory).every((name) => !name.endsWith(".part"))).toBe(true);
  expect(readdirSync(directory)).not.toContain("aborted.wav");
});

test("abort racing a premature close keeps the transfer failure", async () => {
  const targetPath = join(directory, "premature-close.bin");
  const controller = new AbortController();
  const streamError = Object.assign(new Error("premature close"), {
    code: "ERR_STREAM_PREMATURE_CLOSE",
  });
  const stream = new Readable({
    read() {
      controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));
      this.destroy(streamError);
    },
  });

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "stream", stream },
      quiet: true,
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ code: "ERR_STREAM_PREMATURE_CLOSE" });
  expect(readdirSync(directory)).not.toContain("premature-close.bin");
});

test("abort racing a write error keeps the publish failure", async () => {
  const targetPath = join(directory, "write-abort.bin");
  const controller = new AbortController();
  injection.writeCallbackErrorCode = "ENOSPC";
  injection.onWriteError = () => {
    controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));
  };

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "bytes", data: Buffer.from("payload") },
      quiet: true,
      signal: controller.signal,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("publish");
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as PublishFileError).message).toMatch(/ENOSPC|injected write/);
    return true;
  });
  expect(readdirSync(directory)).not.toContain("write-abort.bin");
});

test("publishFile bytes source writes without HTTP", async () => {
  const targetPath = join(directory, "bytes.wav");
  const published = await publishFile({
    destPath: targetPath,
    source: { kind: "bytes", data: Buffer.from("payload") },
    clobber: false,
    quiet: true,
  });
  expect(published.size).toBe(7);
  expect(readFileSync(targetPath, "utf-8")).toBe("payload");
});

test("rejects destinations that end with a path separator", async () => {
  const trailing = `${join(directory, "outdir")}/`;
  const fetchSpy = vi.spyOn(httpTransport, "fetch");

  await expect(
    downloadFile("https://example.invalid/file", trailing, { quiet: true }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.USAGE);
    expect((error as PublishFileError).stage).toBe("publish");
    expect((error as PublishFileError).message).toMatch(/path separator/);
    return true;
  });

  expect(fetchSpy).not.toHaveBeenCalled();
  expect(readdirSync(directory)).toEqual(["take.wav"]);
});

test("directory preflight accepts trailing dot segments", () => {
  const nested = join(directory, "dot-dir");
  mkdirSync(nested);
  expect(() => preflightPublishDirectory(".")).not.toThrow();
  expect(() => preflightPublishDirectory("./")).not.toThrow();
  expect(() => preflightPublishDirectory(`${nested}/.`)).not.toThrow();
  expect(() => preflightPublishDirectory(`${nested}/`)).not.toThrow();
});

test("creates repeated missing ancestor segments", async () => {
  const destPath = join(directory, "same", "same", "out.bin");
  const expectedDest = preflightPublishDest(destPath);
  await publishFile({
    destPath,
    expectedDest,
    source: { kind: "bytes", data: Buffer.from("repeat-ok") },
    quiet: true,
  });
  expect(readFileSync(destPath, "utf8")).toBe("repeat-ok");
  const againPath = join(directory, "same", "same", "again.bin");
  await publishFile({
    destPath: againPath,
    expectedDest: deriveDestIdentity(expectedDest.ancestor!, againPath),
    source: { kind: "bytes", data: Buffer.from("repeat-again") },
    quiet: true,
  });
  expect(readFileSync(againPath, "utf8")).toBe("repeat-again");
});

test("creates a dest when only the last repeated ancestor is missing", async () => {
  mkdirSync(join(directory, "keep"));
  const destPath = join(directory, "keep", "keep", "out.bin");
  await publishFile({
    destPath,
    expectedDest: preflightPublishDest(destPath),
    source: { kind: "bytes", data: Buffer.from("last-missing") },
    quiet: true,
  });
  expect(readFileSync(destPath, "utf8")).toBe("last-missing");
});

test("replaced repeated ancestor still reports dest-changed", async () => {
  const destPath = join(directory, "pin", "pin", "out.bin");
  const expectedDest = preflightPublishDest(destPath);
  await publishFile({
    destPath,
    expectedDest,
    source: { kind: "bytes", data: Buffer.from("first") },
    quiet: true,
  });
  const inner = join(directory, "pin", "pin");
  renameSync(inner, `${inner}-old`);
  mkdirSync(inner);
  await expect(
    publishFile({
      destPath,
      expectedDest,
      source: { kind: "bytes", data: Buffer.from("second") },
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).message).toMatch(/changed during transfer/);
    return true;
  });
});

test("rejects destinations that end with a trailing dot segment", async () => {
  const trailingDot = `${destination}/.`;
  await expect(
    publishFile({
      destPath: trailingDot,
      source: { kind: "bytes", data: Buffer.from("overwrite") },
      clobber: true,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.USAGE);
    expect((error as PublishFileError).message).toMatch(/"\." segment/);
    return true;
  });
  expect(readFileSync(destination, "utf-8")).toBe("original-audio");
});

test("keeps backslash as a filename character on POSIX", async () => {
  if (process.platform === "win32") return;

  const targetPath = join(directory, "a\\b.wav");
  serveBody("new-audio");
  const published = await publishFile({
    destPath: targetPath,
    source: { kind: "url", url: "https://example.invalid/file" },
    clobber: false,
    quiet: true,
  });

  expect(published.path).toBe(realpathSync.native(targetPath));
  expect(readFileSync(targetPath, "utf-8")).toBe("new-audio");
  expect(readdirSync(directory).sort()).toEqual(["a\\b.wav", "take.wav"]);
});

test("HTTP download failures are tagged as download stage", async () => {
  const targetPath = join(directory, "http-fail.wav");
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(new Response("unavailable", { status: 503 }));

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
      requireComplete: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("download");
    expect((error as PublishFileError).message).toMatch(/HTTP 503/);
    return true;
  });
  expect(readdirSync(directory)).toEqual(["take.wav"]);
});

test("empty media is refused and does not replace an existing file", async () => {
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.close();
        },
      }),
    ),
  );

  await expect(
    publishFile({
      destPath: destination,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: true,
      quiet: true,
      requireComplete: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("download");
    expect((error as PublishFileError).message).toMatch(/Empty download/);
    return true;
  });
  expect(readFileSync(destination, "utf-8")).toBe("original-audio");
});

test("zero Content-Length is treated as incomplete when the body is nonempty", async () => {
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("hi"));
          controller.close();
        },
      }),
      { headers: { "content-length": "0" } },
    ),
  );

  await expect(
    publishFile({
      destPath: destination,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: true,
      quiet: true,
      requireComplete: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).message).toMatch(/Incomplete download/);
    return true;
  });
  expect(readFileSync(destination, "utf-8")).toBe("original-audio");
});

test("incomplete Content-Length is tagged as download stage", async () => {
  const targetPath = join(directory, "short.wav");
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("hi"));
          controller.close();
        },
      }),
      { headers: { "content-length": "9" } },
    ),
  );

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
      requireComplete: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("download");
    expect((error as PublishFileError).message).toMatch(/Incomplete download/);
    return true;
  });
});

test("disk write failures during URL transfer are tagged as publish stage", async () => {
  const targetPath = join(directory, "disk-full.wav");
  serveBody("new-audio");
  injection.writeErrorCode = "ENOSPC";

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("publish");
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as PublishFileError).message).toMatch(/ENOSPC|injected write/);
    return true;
  });
});

test("a write failure cancels the pending URL body reader", async () => {
  const targetPath = join(directory, "cancel-on-write.wav");
  let cancelled = false;
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("partial"));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { "content-length": "100" } },
    ),
  );
  injection.writeErrorCode = "ENOSPC";

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("publish");
    return true;
  });
  expect(cancelled).toBe(true);
});

test("fetch failed maps to NETWORK; other TypeErrors stay GENERAL", async () => {
  const networkPath = join(directory, "net.wav");
  const networkFetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }),
    }),
  );

  await expect(
    publishFile({
      destPath: networkPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("download");
    expect((error as PublishFileError).exitCode).toBe(ExitCode.NETWORK);
    expect((error as PublishFileError).cause).toBeTruthy();
    return true;
  });
  expect(networkFetch).toHaveBeenCalledTimes(3);

  networkFetch.mockRestore();
  const badUrlPath = join(directory, "bad-url.wav");
  const badFetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new TypeError("Invalid URL"));

  await expect(
    publishFile({
      destPath: badUrlPath,
      source: { kind: "url", url: "not-a-url" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("download");
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as PublishFileError).message).toMatch(/Invalid URL/);
    return true;
  });
  // GENERAL is not retried.
  expect(badFetch).toHaveBeenCalledTimes(1);

  badFetch.mockRestore();
  const certPath = join(directory, "cert.wav");
  const certFetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("unable to verify the first certificate"), {
        code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      }),
    }),
  );
  await expect(
    publishFile({
      destPath: certPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    return true;
  });
  expect(certFetch).toHaveBeenCalledTimes(1);

  certFetch.mockRestore();
  const invalidArgPath = join(directory, "invalid-arg.wav");
  const invalidArgFetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("invalid"), { code: "UND_ERR_INVALID_ARG" }),
    }),
  );
  await expect(
    publishFile({
      destPath: invalidArgPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    return true;
  });
  expect(invalidArgFetch).toHaveBeenCalledTimes(1);

  invalidArgFetch.mockRestore();
  const barePath = join(directory, "bare-fetch.wav");
  const bareFetch = vi
    .spyOn(httpTransport, "fetch")
    .mockRejectedValue(new TypeError("fetch failed"));
  await expect(
    publishFile({
      destPath: barePath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    return true;
  });
  expect(bareFetch).toHaveBeenCalledTimes(1);
});

test("throwAsPublishDownloadError classifies terminated body as NETWORK", async () => {
  const { throwAsPublishDownloadError } = await import("../src/utils/download.ts");
  expect(() =>
    throwAsPublishDownloadError(
      new TypeError("terminated", {
        cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
      }),
    ),
  ).toThrow(
    expect.objectContaining({
      name: "PublishFileError",
      exitCode: ExitCode.NETWORK,
      stage: "download",
    }),
  );
});

test("terminated body with ECONNRESET maps to NETWORK", async () => {
  const targetPath = join(directory, "reset.wav");
  const fetchSpy = vi.spyOn(httpTransport, "fetch").mockRejectedValue(
    new TypeError("terminated", {
      cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
    }),
  );

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("download");
    expect((error as PublishFileError).exitCode).toBe(ExitCode.NETWORK);
    expect((error as PublishFileError).message).toMatch(/ECONNRESET/);
    return true;
  });
  expect(fetchSpy).toHaveBeenCalledTimes(3);
  expect(readdirSync(directory).every((name) => !name.endsWith(".part"))).toBe(true);
});

test("ECONNRESET then success on second attempt publishes the file", async () => {
  const targetPath = join(directory, "retry-ok.wav");
  const payload = "retry-payload";
  const fetchSpy = vi
    .spyOn(httpTransport, "fetch")
    .mockRejectedValueOnce(
      new TypeError("terminated", {
        cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
      }),
    )
    .mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(payload));
            controller.close();
          },
        }),
        { headers: { "content-length": String(payload.length) } },
      ),
    );

  const published = await publishFile({
    destPath: targetPath,
    source: { kind: "url", url: "https://example.invalid/file" },
    clobber: false,
    quiet: true,
  });

  expect(published.size).toBe(payload.length);
  expect(realpathSync.native(published.path)).toBe(realpathSync.native(targetPath));
  expect(readFileSync(targetPath, "utf8")).toBe(payload);
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  expect(readdirSync(directory).every((name) => !name.endsWith(".part"))).toBe(true);
});

test("HTTP non-2xx and USAGE are not retried", async () => {
  const httpPath = join(directory, "http-fail.wav");
  const httpFetch = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValue(new Response("nope", { status: 503 }));

  await expect(
    publishFile({
      destPath: httpPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as PublishFileError).message).toMatch(/HTTP 503/);
    return true;
  });
  expect(httpFetch).toHaveBeenCalledTimes(1);
  httpFetch.mockRestore();

  const usagePath = `${directory}/take.wav/../sibling.bin`;
  const usageFetch = vi.spyOn(httpTransport, "fetch");
  await expect(
    publishFile({
      destPath: usagePath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.USAGE);
    return true;
  });
  expect(usageFetch).not.toHaveBeenCalled();
});

test("abort during NETWORK retry backoff does not continue fetching", async () => {
  sleepMock.enabled = true;
  let backoffStarted = false;
  sleepMock.impl = async (_ms?: number, signal?: AbortSignal) => {
    backoffStarted = true;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 1000);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason ?? new Error("aborted"));
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
  };
  const targetPath = join(directory, "abort-backoff.wav");
  const controller = new AbortController();
  const fetchSpy = vi.spyOn(httpTransport, "fetch").mockRejectedValue(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
    }),
  );

  const pending = publishFile({
    destPath: targetPath,
    source: { kind: "url", url: "https://example.invalid/file" },
    clobber: false,
    quiet: true,
    signal: controller.signal,
  });
  const deadline = Date.now() + 2000;
  while (!backoffStarted && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(backoffStarted).toBe(true);
  controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));

  await expect(pending).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.INTERRUPTED);
    return true;
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

test("rejects .. traversal through a regular file", async () => {
  const unsafePath = `${directory}/take.wav/../sibling.bin`;
  const fetchSpy = vi.spyOn(httpTransport, "fetch");

  await expect(
    downloadFile("https://example.invalid/file", unsafePath, { quiet: true }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.USAGE);
    expect((error as PublishFileError).message).toMatch(/non-directory/);
    return true;
  });

  expect(fetchSpy).not.toHaveBeenCalled();
  expect(readFileSync(destination, "utf-8")).toBe("original-audio");
});

test("force publish refuses a retargeted symlink destination", async () => {
  const firstPath = join(directory, "a.bin");
  const secondPath = join(directory, "b.bin");
  writeFileSync(firstPath, "aaa");
  writeFileSync(secondPath, "bbb");
  const aliasPath = join(directory, "alias.bin");
  symlinkSync(firstPath, aliasPath);

  let retargeted = false;
  const stream = new Readable({
    read() {
      if (!retargeted) {
        retargeted = true;
        unlinkSync(aliasPath);
        symlinkSync(secondPath, aliasPath);
      }
      this.push(Buffer.from("new-payload"));
      this.push(null);
    },
  });

  await expect(
    publishFile({
      destPath: aliasPath,
      source: { kind: "stream", stream },
      clobber: true,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).message).toMatch(/changed during transfer/);
    return true;
  });

  expect(readFileSync(firstPath, "utf-8")).toBe("aaa");
  expect(readFileSync(secondPath, "utf-8")).toBe("bbb");
});

test("publish with expected identity reports dest-changed when the path becomes a directory", async () => {
  const destPath = join(directory, "became-dir.bin");
  writeFileSync(destPath, "original-dest");
  const expectedDest = preflightPublishDest(destPath, { clobber: true });

  unlinkSync(destPath);
  mkdirSync(destPath);
  writeFileSync(join(destPath, "keep.txt"), "keep");

  await expect(
    publishFile({
      destPath,
      expectedDest,
      source: { kind: "bytes", data: Buffer.from("new-payload") },
      clobber: true,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as PublishFileError).message).toMatch(/changed during transfer/);
    return true;
  });

  expect(lstatSync(destPath).isDirectory()).toBe(true);
  expect(readFileSync(join(destPath, "keep.txt"), "utf-8")).toBe("keep");
});

test("force publish refuses a same-path regular file replaced after preflight", async () => {
  const destPath = join(directory, "forced-replace.bin");
  writeFileSync(destPath, "original-dest");
  const expectedDest = preflightPublishDest(destPath, { clobber: true });

  unlinkSync(destPath);
  writeFileSync(destPath, "replaced-dest");

  await expect(
    publishFile({
      destPath,
      expectedDest,
      source: { kind: "bytes", data: Buffer.from("new-payload") },
      clobber: true,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).message).toMatch(/changed during transfer/);
    return true;
  });

  expect(readFileSync(destPath, "utf-8")).toBe("replaced-dest");
});

test("force publish refuses a replaced file when the inode identity is reused", async () => {
  const destPath = join(directory, "forced-inode-reuse.bin");
  writeFileSync(destPath, "original-dest");
  const expectedDest = preflightPublishDest(destPath, { clobber: true });

  unlinkSync(destPath);
  writeFileSync(destPath, "replaced-dest");
  const replacementStats = lstatSync(destPath);

  await expect(
    publishFile({
      destPath,
      expectedDest: {
        ...expectedDest,
        dev: replacementStats.dev,
        ino: replacementStats.ino,
        mtimeMs: replacementStats.mtimeMs - 1000,
        ctimeMs: replacementStats.ctimeMs - 1000,
      },
      source: { kind: "bytes", data: Buffer.from("new-payload") },
      clobber: true,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).message).toMatch(/changed during transfer/);
    return true;
  });

  expect(readFileSync(destPath, "utf-8")).toBe("replaced-dest");
});

test("force publish refuses a destination created after preflight found it missing", async () => {
  const destPath = join(directory, "forced-created.bin");
  const expectedDest = preflightPublishDest(destPath, { clobber: true });
  writeFileSync(destPath, "appeared-later");

  await expect(
    publishFile({
      destPath,
      expectedDest,
      source: { kind: "bytes", data: Buffer.from("new-payload") },
      clobber: true,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).message).toMatch(/changed during transfer/);
    return true;
  });

  expect(readFileSync(destPath, "utf-8")).toBe("appeared-later");
});

test("no-clobber publish reports a destination created after preflight as already existing", async () => {
  const destPath = join(directory, "no-clobber-preflight-race.bin");
  const expectedDest = preflightPublishDest(destPath, { clobber: false });
  writeFileSync(destPath, "appeared-later");

  await expect(
    publishFile({
      destPath,
      expectedDest,
      source: { kind: "bytes", data: Buffer.from("new-payload") },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as PublishFileError).message).toMatch(/already exists/);
    return true;
  });

  expect(readFileSync(destPath, "utf-8")).toBe("appeared-later");
});

test("no-clobber publish reports a destination created during transfer as already existing", async () => {
  const destPath = join(directory, "no-clobber-created.bin");
  const expectedDest = preflightPublishDest(destPath, { clobber: false });

  let created = false;
  const stream = new Readable({
    read() {
      if (!created) {
        created = true;
        writeFileSync(destPath, "appeared-later");
      }
      this.push(Buffer.from("new-payload"));
      this.push(null);
    },
  });

  await expect(
    publishFile({
      destPath,
      expectedDest,
      source: { kind: "stream", stream },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as PublishFileError).message).toMatch(/already exists/);
    return true;
  });

  expect(readFileSync(destPath, "utf-8")).toBe("appeared-later");
});

test("force publish refuses a destination swapped to a symlink after preflight", async () => {
  const destPath = join(directory, "forced.bin");
  const victimPath = join(directory, "victim.bin");
  writeFileSync(destPath, "original-dest");
  writeFileSync(victimPath, "victim-bytes");
  const expectedDest = preflightPublishDest(destPath, { clobber: true });

  unlinkSync(destPath);
  symlinkSync(victimPath, destPath);

  await expect(
    publishFile({
      destPath,
      expectedDest,
      source: { kind: "bytes", data: Buffer.from("new-payload") },
      clobber: true,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).message).toMatch(/changed during transfer/);
    return true;
  });

  expect(readFileSync(victimPath, "utf-8")).toBe("victim-bytes");
  expect(lstatSync(destPath).isSymbolicLink()).toBe(true);
});

test("publish keeps temporary files inside a private directory and cleans it up", async () => {
  const targetPath = join(directory, "private-temp.wav");
  const published = await publishFile({
    destPath: targetPath,
    source: { kind: "bytes", data: Buffer.from("payload") },
    clobber: false,
    quiet: true,
  });
  expect(published.size).toBe(7);
  expect(readFileSync(targetPath, "utf-8")).toBe("payload");
  expect(readdirSync(directory).some((name) => name.startsWith(".download-"))).toBe(false);
});

test("unsupported hard links fail closed without rename fallback", async () => {
  const targetPath = join(directory, "fresh.wav");
  injection.linkErrorCode = "ENOTSUP";

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "bytes", data: Buffer.from("payload") },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("publish");
    expect((error as PublishFileError).message).toMatch(/hard links/i);
    expect((error as PublishFileError).hint).toMatch(/hard links|硬链接/);
    expect((error as PublishFileError).hint).not.toMatch(/--force/);
    return true;
  });

  expect(readdirSync(directory)).toEqual(["take.wav"]);
});

test("follows directory symlink when resolving .. (e.g. /tmp/a/../b)", async () => {
  const elsewhere = join(directory, "elsewhere");
  const realHome = join(elsewhere, "real-home");
  mkdirSync(realHome, { recursive: true });
  symlinkSync(realHome, join(directory, "portal"));
  const destPath = `${directory}/portal/../out.bin`;
  const trueTarget = join(elsewhere, "out.bin");
  const decoyPath = join(directory, "out.bin");
  writeFileSync(decoyPath, "decoy-old");

  serveBody("new-audio");
  const published = await publishFile({
    destPath,
    source: { kind: "url", url: "https://example.invalid/file" },
    clobber: true,
    quiet: true,
  });

  expect(published.path).toBe(realpathSync.native(trueTarget));
  expect(readFileSync(trueTarget, "utf-8")).toBe("new-audio");
  expect(readFileSync(decoyPath, "utf-8")).toBe("decoy-old");
});

test("parent symlink retarget during publish fails closed without writing the decoy", async () => {
  const realDir = join(directory, "real-dir");
  const decoyDir = join(directory, "decoy-dir");
  mkdirSync(realDir);
  mkdirSync(decoyDir);
  const linkDir = join(directory, "out-link");
  symlinkSync(realDir, linkDir);
  const destPath = join(linkDir, "file.bin");

  let retargeted = false;
  const stream = new Readable({
    read() {
      if (!retargeted) {
        retargeted = true;
        unlinkSync(linkDir);
        symlinkSync(decoyDir, linkDir);
      }
      this.push(Buffer.from("payload"));
      this.push(null);
    },
  });

  await expect(
    publishFile({
      destPath,
      source: { kind: "stream", stream },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).message).toMatch(/changed during transfer/);
    return true;
  });

  expect(readdirSync(realDir)).toEqual([]);
  expect(readdirSync(decoyDir)).toEqual([]);
});

test("closes temp fd when URL open fails before write", async () => {
  const targetPath = join(directory, "leak.wav");
  vi.spyOn(httpTransport, "fetch").mockRejectedValue(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }),
    }),
  );

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.NETWORK);
    return true;
  });

  expect(readdirSync(directory).every((name) => !name.endsWith(".part"))).toBe(true);
});

test("UND_ERR_ socket codes map to NETWORK", async () => {
  const targetPath = join(directory, "undici.wav");
  const fetchSpy = vi.spyOn(httpTransport, "fetch").mockRejectedValue(
    new TypeError("terminated", {
      cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
    }),
  );

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.NETWORK);
    expect((error as PublishFileError).message).toMatch(/UND_ERR_SOCKET/);
    return true;
  });
  expect(fetchSpy).toHaveBeenCalledTimes(3);
});

test("undici content-length mismatch stays GENERAL and is not retried", async () => {
  const targetPath = join(directory, "undici-length.wav");
  const fetchSpy = vi.spyOn(httpTransport, "fetch").mockRejectedValue(
    new TypeError("terminated", {
      cause: Object.assign(new Error("Response content length mismatch"), {
        code: "UND_ERR_RES_CONTENT_LENGTH_MISMATCH",
      }),
    }),
  );

  await expect(
    publishFile({
      destPath: targetPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    return true;
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

function hangingResponse(firstChunk: string, onCancel?: () => Promise<void>): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(firstChunk));
      },
      cancel() {
        return onCancel ? onCancel() : undefined;
      },
    }),
  );
}

async function withTimeout<Value>(pending: Promise<Value>, ms: number): Promise<Value> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("publish did not settle")), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

test("preflight identities are independent for the same destination", async () => {
  const destPath = join(directory, "shared-pin.bin");
  const first = preflightPublishDest(destPath, { clobber: true });
  writeFileSync(destPath, "someone-else");
  const second = preflightPublishDest(destPath, { clobber: true });
  expect(first.existed).toBe(false);
  expect(second.existed).toBe(true);

  await expect(
    publishFile({
      destPath,
      expectedDest: first,
      source: { kind: "bytes", data: Buffer.from("first-caller") },
      clobber: true,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect((error as PublishFileError).message).toMatch(/changed during transfer/);
    expect((error as PublishFileError).message).not.toMatch(/--force/);
    return true;
  });
  expect(readFileSync(destPath, "utf-8")).toBe("someone-else");
});

test("force publish refuses a replaced ancestor when the parent did not exist", async () => {
  const realA = join(directory, "ancestor-a");
  const realB = join(directory, "ancestor-b");
  mkdirSync(realA);
  mkdirSync(realB);
  const link = join(directory, "ancestor-link");
  symlinkSync(realA, link);
  const destPath = join(link, "missing", "out.bin");
  const expectedDest = preflightPublishDest(destPath, { clobber: false });
  unlinkSync(link);
  symlinkSync(realB, link);

  await expect(
    publishFile({
      destPath,
      expectedDest,
      source: { kind: "bytes", data: Buffer.from("payload") },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect((error as PublishFileError).message).toMatch(/changed during transfer/);
    return true;
  });
  expect(readdirSync(realB)).toEqual([]);
});

test("network retry refuses an ancestor replaced during backoff", async () => {
  const realA = join(directory, "retry-a");
  const realB = join(directory, "retry-b");
  mkdirSync(realA);
  mkdirSync(realB);
  const link = join(directory, "retry-link");
  symlinkSync(realA, link);
  const destPath = join(link, "missing", "out.bin");
  const expectedDest = preflightPublishDest(destPath, { clobber: false });
  vi.spyOn(httpTransport, "fetch").mockRejectedValue(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
    }),
  );
  sleepMock.impl = async () => {
    unlinkSync(link);
    symlinkSync(realB, link);
  };

  await expect(
    publishFile({
      destPath,
      expectedDest,
      source: { kind: "url", url: "https://example.invalid/file" },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect((error as PublishFileError).message).toMatch(/changed during transfer/);
    return true;
  });
  expect(readdirSync(realB)).toEqual([]);
});

test("legacy downloadFile still replaces a destination created during transfer", async () => {
  const destPath = join(directory, "legacy-late.bin");
  vi.spyOn(httpTransport, "fetch").mockImplementation(async () => {
    writeFileSync(destPath, "appeared-later");
    return new Response("legacy-bytes");
  });
  await downloadFile("https://example.invalid/file", destPath, { quiet: true });
  expect(readFileSync(destPath, "utf-8")).toBe("legacy-bytes");
});

test("cleanup does not delete a same-named file after the temp directory is replaced", async () => {
  const parent = join(directory, "temp-parent");
  const victim = join(directory, "temp-victim");
  mkdirSync(parent);
  mkdirSync(victim);
  writeFileSync(join(victim, "payload.part"), "victim-data");
  const destPath = join(parent, "out.bin");
  const stream = new Readable({
    read() {
      const tempDir = readdirSync(parent).find((name) => name.startsWith(".download-"));
      if (tempDir) {
        renameSync(join(parent, tempDir), join(parent, "moved-temp"));
        symlinkSync(victim, join(parent, tempDir));
      }
      this.push(Buffer.from("abc"));
      this.destroy(new Error("stop"));
    },
  });
  await expect(
    publishFile({
      destPath,
      source: { kind: "stream", stream },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toThrow();
  expect(readFileSync(join(victim, "payload.part"), "utf-8")).toBe("victim-data");
});

test("cleanup failure after a successful publish still reports saved", async () => {
  const destPath = join(directory, "cleanup-ok.bin");
  injection.unlinkErrorCode = "EACCES";
  const published = await publishFile({
    destPath,
    source: { kind: "bytes", data: Buffer.from("payload") },
    clobber: false,
    quiet: true,
  });
  expect(published.size).toBe(7);
  expect(readFileSync(destPath, "utf-8")).toBe("payload");
});

test("cleanup failure keeps the original publish error", async () => {
  const destPath = join(directory, "cleanup-fail.bin");
  injection.linkErrorCode = "EIO";
  injection.unlinkErrorCode = "EACCES";
  await expect(
    publishFile({
      destPath,
      source: { kind: "bytes", data: Buffer.from("payload") },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect((error as PublishFileError).message).toMatch(/injected link EIO/);
    return true;
  });
});

test("write failure settles while the response body and cancel stay pending", async () => {
  const destPath = join(directory, "hang-write.bin");
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    hangingResponse("payload", () => new Promise(() => {})),
  );
  injection.writeCallbackErrorCode = "ENOSPC";
  await expect(
    withTimeout(
      publishFile({
        destPath,
        source: { kind: "url", url: "https://example.invalid/file" },
        clobber: false,
        quiet: true,
      }),
      2000,
    ),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("publish");
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as PublishFileError).message).toMatch(/ENOSPC|injected write/);
    return true;
  });
  expect(readdirSync(directory).some((name) => name.startsWith(".download-"))).toBe(false);
});

test("force publish replaces a write-only destination and keeps its mode", async () => {
  const destPath = join(directory, "write-only.bin");
  writeFileSync(destPath, "old");
  chmodSync(destPath, 0o200);
  try {
    await publishFile({
      destPath,
      source: { kind: "bytes", data: Buffer.from("new") },
      clobber: true,
      quiet: true,
    });
    expect(statSync(destPath).mode & 0o777).toBe(0o200);
  } finally {
    chmodSync(destPath, 0o600);
  }
});

test.each([
  { mode: 0o444, label: "0444" },
  { mode: 0o400, label: "0400" },
])("force publish replaces a read-only destination and keeps mode $label", async ({ mode }) => {
  const destPath = join(directory, `read-only-${mode.toString(8)}.bin`);
  writeFileSync(destPath, "old");
  chmodSync(destPath, mode);
  try {
    await publishFile({
      destPath,
      source: { kind: "bytes", data: Buffer.from("new") },
      clobber: true,
      quiet: true,
    });
    expect(readFileSync(destPath, "utf-8")).toBe("new");
    expect(statSync(destPath).mode & 0o777).toBe(mode);
    expect(readdirSync(directory).some((name) => name.startsWith(".download-"))).toBe(false);
  } finally {
    chmodSync(destPath, 0o600);
  }
});

test.each([false, true])(
  "publish closes temp descriptors before link or rename (clobber=%s)",
  async (clobber) => {
    const destPath = clobber ? destination : join(directory, "closed-before-publish.bin");
    await publishFile({
      destPath,
      source: { kind: "bytes", data: Buffer.from("payload") },
      clobber,
      quiet: true,
    });
    expect(injection.openDescriptors).toBe(2);
    expect(injection.descriptorsAtPublish).toEqual([]);
  },
);

test("repeated publish failures do not leak file descriptors", async () => {
  const destPath = join(directory, "fd-leak.bin");
  writeFileSync(destPath, "old");
  chmodSync(destPath, 0o600);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    injection.publishErrorCode = "EIO";
    await expect(
      publishFile({
        destPath,
        source: { kind: "bytes", data: Buffer.from("new") },
        clobber: true,
        quiet: true,
      }),
    ).rejects.toThrow();
    const stillOpen = [...injection.tempDescriptors].filter((descriptor) => {
      try {
        fstatSync(descriptor);
        return true;
      } catch {
        return false;
      }
    });
    expect(stillOpen).toEqual([]);
  }
  injection.publishErrorCode = undefined;
});

test("wx open failure does not adopt or delete a pre-existing payload.part", async () => {
  const destPath = join(directory, "wx-preexist.bin");
  injection.plantExistingTemp = true;
  await expect(
    publishFile({
      destPath,
      source: { kind: "bytes", data: Buffer.from("new") },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    return true;
  });
  const leftover = readdirSync(directory).filter((name) => name.startsWith(".download-"));
  expect(leftover).toHaveLength(1);
  expect(readFileSync(join(directory, leftover[0]!, "payload.part"), "utf-8")).toBe("foreign-temp");
  expect(readdirSync(directory).includes("wx-preexist.bin")).toBe(false);
});

test("HTTP failure settles while body cancel stays pending", async () => {
  const destPath = join(directory, "http-cancel.bin");
  let cancelled = false;
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("nope"));
        },
        cancel() {
          cancelled = true;
          return new Promise(() => {});
        },
      }),
      { status: 503 },
    ),
  );
  await expect(
    withTimeout(
      publishFile({
        destPath,
        source: { kind: "url", url: "https://example.invalid/file" },
        clobber: false,
        quiet: true,
      }),
      2000,
    ),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("download");
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as PublishFileError).message).toMatch(/HTTP 503/);
    return true;
  });
  expect(cancelled).toBe(true);
  expect(readdirSync(directory).some((name) => name.startsWith(".download-"))).toBe(false);
});

test("incomplete response settles while body cancel stays pending", async () => {
  const destPath = join(directory, "incomplete-cancel.bin");
  let cancelled = false;
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("partial"));
        },
        cancel() {
          cancelled = true;
          return new Promise(() => {});
        },
      }),
      { status: 206, headers: { "content-range": "bytes 0-6/20" } },
    ),
  );
  await expect(
    withTimeout(
      publishFile({
        destPath,
        source: { kind: "url", url: "https://example.invalid/file" },
        clobber: false,
        quiet: true,
      }),
      2000,
    ),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("download");
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as PublishFileError).message).toMatch(/Incomplete download|下载的文件不完整/);
    return true;
  });
  expect(cancelled).toBe(true);
  expect(readdirSync(directory).some((name) => name.startsWith(".download-"))).toBe(false);
});

test("publish closes the temp descriptor when reading its status fails", async () => {
  const destPath = join(directory, "fstat-fail.bin");
  injection.fstatErrorCode = "EIO";
  await expect(
    publishFile({
      destPath,
      source: { kind: "bytes", data: Buffer.from("new") },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    return true;
  });
  injection.fstatErrorCode = undefined;
  expect(injection.openDescriptors).toBeGreaterThan(0);
  expect(injection.tempDescriptors.size).toBe(0);
  expect(readdirSync(directory)).toContain("take.wav");
  expect(readdirSync(directory)).not.toContain("fstat-fail.bin");
  const leftover = readdirSync(directory).filter((name) => name.startsWith(".download-"));
  expect(leftover.length).toBeGreaterThan(0);
});

test("a single fstat failure is retried and the temp file is cleaned up", async () => {
  const destPath = join(directory, "fstat-retry.bin");
  injection.fstatErrorCode = "EIO";
  injection.fstatFailuresRemaining = 1;
  await publishFile({
    destPath,
    source: { kind: "bytes", data: Buffer.from("retried") },
    clobber: false,
    quiet: true,
  });
  expect(readFileSync(destPath, "utf8")).toBe("retried");
  expect(remainingOpenTempDescriptors()).toEqual([]);
  expect(injection.tempDescriptors.size).toBe(0);
  expect(readdirSync(directory).some((name) => name.startsWith(".download-"))).toBe(false);
});

test("a non-directory temp path is rejected before the payload is opened", async () => {
  const destPath = join(directory, "temp-dir-file.bin");
  injection.tempDirFault = "file";
  await expect(
    publishFile({
      destPath,
      source: { kind: "bytes", data: Buffer.from("new") },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).message).toMatch(
      /temporary directory changed|临时目录发生变化/,
    );
    return true;
  });
  expect(injection.openDescriptors).toBe(0);
  expect(readdirSync(directory)).not.toContain("temp-dir-file.bin");
});

test("a swapped temp directory identity is rejected before the payload is opened", async () => {
  const destPath = join(directory, "temp-dir-swap.bin");
  injection.tempDirFault = "swap-ino";
  await expect(
    publishFile({
      destPath,
      source: { kind: "bytes", data: Buffer.from("new") },
      clobber: false,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).message).toMatch(
      /temporary directory changed|临时目录发生变化/,
    );
    return true;
  });
  expect(injection.openDescriptors).toBe(0);
  expect(readdirSync(directory)).not.toContain("temp-dir-swap.bin");
});

test("publishFile releases abort listeners after bytes, open failure, retry, and write failure", async () => {
  const controller = new AbortController();
  const baseline = getEventListeners(controller.signal, "abort").length;

  await publishFile({
    destPath: join(directory, "listener-bytes.bin"),
    source: { kind: "bytes", data: Buffer.from("payload") },
    quiet: true,
    signal: controller.signal,
  });
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(baseline);

  const openFailSpy = vi.spyOn(httpTransport, "fetch").mockRejectedValue(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("offline"), { code: "ECONNREFUSED" }),
    }),
  );
  await expect(
    publishFile({
      destPath: join(directory, "listener-open-fail.bin"),
      source: { kind: "url", url: "https://example.invalid/file" },
      quiet: true,
      signal: controller.signal,
    }),
  ).rejects.toBeInstanceOf(PublishFileError);
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(baseline);
  openFailSpy.mockRestore();

  const fetchSpy = vi.spyOn(httpTransport, "fetch");
  fetchSpy
    .mockRejectedValueOnce(
      new TypeError("fetch failed", {
        cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
      }),
    )
    .mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(streamController) {
            streamController.enqueue(new TextEncoder().encode("retry-ok"));
            streamController.close();
          },
        }),
        { headers: { "content-length": "8" } },
      ),
    );
  await publishFile({
    destPath: join(directory, "listener-retry.bin"),
    source: { kind: "url", url: "https://example.invalid/file" },
    quiet: true,
    signal: controller.signal,
  });
  expect(readFileSync(join(directory, "listener-retry.bin"), "utf8")).toBe("retry-ok");
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(baseline);

  injection.writeCallbackErrorCode = "ENOSPC";
  await expect(
    publishFile({
      destPath: join(directory, "listener-write-fail.bin"),
      source: { kind: "bytes", data: Buffer.from("payload") },
      quiet: true,
      signal: controller.signal,
    }),
  ).rejects.toBeInstanceOf(PublishFileError);
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(baseline);
});

test("mid-body network errors retry and keep the second response", async () => {
  let calls = 0;
  const fetchSpy = vi.spyOn(httpTransport, "fetch").mockImplementation(async () => {
    calls += 1;
    if (calls === 1) {
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("partial"));
            controller.error(Object.assign(new Error("body reset"), { code: "ECONNRESET" }));
          },
        }),
        { headers: { "content-length": "7" } },
      );
    }
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("retry-ok"));
          controller.close();
        },
      }),
      { headers: { "content-length": "8" } },
    );
  });
  const destPath = join(directory, "mid-body-retry.bin");
  await publishFile({
    destPath,
    source: { kind: "url", url: "https://example.invalid/file" },
    quiet: true,
  });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  expect(readFileSync(destPath, "utf8")).toBe("retry-ok");
});

test("mid-body AbortError stays a download timeout", async () => {
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("partial"));
          controller.error(
            Object.assign(new Error("The operation was aborted."), { name: "AbortError" }),
          );
        },
      }),
      { headers: { "content-length": "7" } },
    ),
  );
  await expect(
    publishFile({
      destPath: join(directory, "mid-body-abort.bin"),
      source: { kind: "url", url: "https://example.invalid/file" },
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe("AbortError");
    expect(error).not.toBeInstanceOf(PublishFileError);
    return true;
  });
});

test("read ETIMEDOUT retries while write ETIMEDOUT stays a publish failure", async () => {
  const readPath = join(directory, "read-timeout.bin");
  const fetchSpy = vi
    .spyOn(httpTransport, "fetch")
    .mockRejectedValue(Object.assign(new Error("read timed out"), { code: "ETIMEDOUT" }));
  await expect(
    publishFile({
      destPath: readPath,
      source: { kind: "url", url: "https://example.invalid/file" },
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("download");
    expect((error as PublishFileError).exitCode).toBe(ExitCode.NETWORK);
    return true;
  });
  expect(fetchSpy.mock.calls.length).toBeGreaterThan(1);

  fetchSpy.mockRestore();
  serveBody("payload");
  const writePath = join(directory, "write-timeout.bin");
  injection.writeCallbackErrorCode = "ETIMEDOUT";
  const writeFetch = vi.spyOn(httpTransport, "fetch");
  await expect(
    publishFile({
      destPath: writePath,
      source: { kind: "url", url: "https://example.invalid/file" },
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).stage).toBe("publish");
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    expect((error as PublishFileError).message).toMatch(/ETIMEDOUT|injected write/);
    return true;
  });
  expect(writeFetch).toHaveBeenCalledTimes(1);
  expect(readdirSync(directory)).not.toContain("write-timeout.bin");
});

test("raw filesystem failures during publish carry the general exit code", async () => {
  const blocker = join(directory, "blocked-parent");
  writeFileSync(blocker, "file");
  await expect(
    publishFile({
      destPath: join(blocker, "out.bin"),
      source: { kind: "bytes", data: Buffer.from("new") },
      clobber: true,
      quiet: true,
    }),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(PublishFileError);
    expect((error as PublishFileError).exitCode).toBe(ExitCode.GENERAL);
    return true;
  });
});
