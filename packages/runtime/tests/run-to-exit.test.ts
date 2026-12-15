import { Agent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  NODE_DISPATCHER_CLOSE_TIMEOUT_MS,
  NODE_EXIT_FORCE_MS,
  needsWindowsLibuvExitGrace,
  runToExit,
} from "../src/create-cli.ts";

const originalNodeVersion = process.versions.node;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  process.exitCode = undefined;
  delete (process.versions as { bun?: string }).bun;
  Object.defineProperty(process.versions, "node", {
    value: originalNodeVersion,
    configurable: true,
    enumerable: true,
  });
  // runToExit closes the global dispatcher; restore a fresh agent for later tests.
  setGlobalDispatcher(new Agent());
});

test("needsWindowsLibuvExitGrace covers affected Windows Node ranges only", () => {
  expect(needsWindowsLibuvExitGrace("darwin", "24.10.0")).toBe(false);
  expect(needsWindowsLibuvExitGrace("linux", "24.10.0")).toBe(false);
  expect(needsWindowsLibuvExitGrace("win32", "22.13.2")).toBe(false);
  expect(needsWindowsLibuvExitGrace("win32", "23.6.0")).toBe(true);
  expect(needsWindowsLibuvExitGrace("win32", "24.19.0")).toBe(true);
  expect(needsWindowsLibuvExitGrace("win32", "24.20.0")).toBe(false);
  expect(needsWindowsLibuvExitGrace("win32", "25.0.0")).toBe(true);
  expect(needsWindowsLibuvExitGrace("win32", "26.6.0")).toBe(true);
  expect(needsWindowsLibuvExitGrace("win32", "26.7.0")).toBe(false);
  expect(needsWindowsLibuvExitGrace("win32", "27.0.0")).toBe(false);
});

test("runToExit exits with code 0 after run resolves", async () => {
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  const run = vi.fn(async () => undefined);
  await runToExit({ run });
  expect(run).toHaveBeenCalledOnce();
  expect(exit).toHaveBeenCalledWith(0);
});

test("runToExit keeps an exit code set during run", async () => {
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  await runToExit({
    async run() {
      process.exitCode = 3;
    },
  });
  expect(exit).toHaveBeenCalledWith(3);
});

test("runToExit does not exit while run is still pending", async () => {
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = runToExit({
    async run() {
      await gate;
    },
  });
  await Promise.resolve();
  expect(exit).not.toHaveBeenCalled();
  release();
  await pending;
  expect(exit).toHaveBeenCalledWith(0);
});

test("runToExit force-exits immediately under Bun", async () => {
  Object.defineProperty(process.versions, "bun", {
    value: "1.0.0",
    configurable: true,
    enumerable: true,
  });
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  await runToExit({ run: vi.fn(async () => undefined) });
  expect(exit).toHaveBeenCalledWith(0);
});

test("runToExit exits immediately when Windows libuv grace is not needed", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  Object.defineProperty(process.versions, "node", {
    value: "24.10.0",
    configurable: true,
    enumerable: true,
  });
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  const close = vi.spyOn(getGlobalDispatcher(), "close");
  await runToExit({ run: vi.fn(async () => undefined) });
  expect(exit).toHaveBeenCalledWith(0);
  expect(close).not.toHaveBeenCalled();
});

test("runToExit exits immediately on fixed Windows Node", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  Object.defineProperty(process.versions, "node", {
    value: "24.20.0",
    configurable: true,
    enumerable: true,
  });
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  const close = vi.spyOn(getGlobalDispatcher(), "close");
  await runToExit({ run: vi.fn(async () => undefined) });
  expect(exit).toHaveBeenCalledWith(0);
  expect(close).not.toHaveBeenCalled();
});

test("runToExit delays exit on affected Windows Node", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  Object.defineProperty(process.versions, "node", {
    value: "24.10.0",
    configurable: true,
    enumerable: true,
  });
  vi.useFakeTimers();
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  const pending = runToExit({ run: vi.fn(async () => undefined) });
  await Promise.resolve();
  expect(exit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(NODE_DISPATCHER_CLOSE_TIMEOUT_MS + NODE_EXIT_FORCE_MS);
  await pending;
  expect(exit).toHaveBeenCalledWith(0);
});

test("runToExit still exits when dispatcher close never settles", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  Object.defineProperty(process.versions, "node", {
    value: "24.10.0",
    configurable: true,
    enumerable: true,
  });
  vi.spyOn(getGlobalDispatcher(), "close").mockImplementation(
    () => new Promise<void>(() => undefined),
  );
  vi.useFakeTimers();
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  const pending = runToExit({ run: vi.fn(async () => undefined) });
  await Promise.resolve();
  expect(exit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(NODE_DISPATCHER_CLOSE_TIMEOUT_MS);
  await Promise.resolve();
  expect(exit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(NODE_EXIT_FORCE_MS);
  await pending;
  expect(exit).toHaveBeenCalledWith(0);
});
