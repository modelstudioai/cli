import { Agent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "undici";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { runToExit } from "../src/create-cli.ts";
import {
  NODE_DISPATCHER_CLOSE_TIMEOUT_MS,
  NODE_EXIT_FORCE_MS,
  needsWindowsLibuvExitGrace,
} from "../src/force-exit.ts";

const originalNodeVersion = process.versions.node;
let originalDispatcher: Dispatcher;
let testDispatcher: Agent;

beforeEach(() => {
  originalDispatcher = getGlobalDispatcher();
  testDispatcher = new Agent();
  setGlobalDispatcher(testDispatcher);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  process.exitCode = undefined;
  delete (process.versions as { bun?: string }).bun;
  Object.defineProperty(process.versions, "node", {
    value: originalNodeVersion,
    configurable: true,
    enumerable: true,
  });
  setGlobalDispatcher(originalDispatcher);
  try {
    await testDispatcher.close();
  } catch {
    // Close may already have run or been mocked during the test.
  }
});

function mockAffectedWindowsNode(): void {
  vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  Object.defineProperty(process.versions, "node", {
    value: "24.10.0",
    configurable: true,
    enumerable: true,
  });
}

/** Drain microtasks without advancing fake timers (avoid vi.waitFor). */
async function flushMicrotasks(turns = 20): Promise<void> {
  for (let index = 0; index < turns; index++) {
    await Promise.resolve();
  }
}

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
  // Even on an affected Windows Node version, Bun must skip close + grace.
  mockAffectedWindowsNode();
  Object.defineProperty(process.versions, "bun", {
    value: "1.0.0",
    configurable: true,
    enumerable: true,
  });
  vi.useFakeTimers();
  const close = vi.spyOn(getGlobalDispatcher(), "close");
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  const pending = runToExit({ run: vi.fn(async () => undefined) });
  await flushMicrotasks();
  expect(close).not.toHaveBeenCalled();
  expect(exit).toHaveBeenCalledWith(0);
  await pending;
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

test("runToExit closes the dispatcher then waits the full force-exit grace", async () => {
  mockAffectedWindowsNode();
  vi.useFakeTimers();
  let resolveClose!: () => void;
  const closeGate = new Promise<void>((resolve) => {
    resolveClose = resolve;
  });
  const close = vi.spyOn(getGlobalDispatcher(), "close").mockImplementation(() => closeGate);
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);

  const pending = runToExit({ run: vi.fn(async () => undefined) });
  await flushMicrotasks();
  expect(close).toHaveBeenCalledOnce();
  expect(exit).not.toHaveBeenCalled();

  // Burn almost the close timeout before close settles so grace cannot have
  // started at close() call time.
  await vi.advanceTimersByTimeAsync(NODE_DISPATCHER_CLOSE_TIMEOUT_MS - 1);
  expect(exit).not.toHaveBeenCalled();

  resolveClose();
  await flushMicrotasks();
  expect(exit).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(NODE_EXIT_FORCE_MS - 1);
  expect(exit).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(exit).toHaveBeenCalledWith(0);
});

test("runToExit still exits when dispatcher close rejects", async () => {
  mockAffectedWindowsNode();
  vi.useFakeTimers();
  const close = vi
    .spyOn(getGlobalDispatcher(), "close")
    .mockImplementation(() => Promise.reject(new Error("close failed")));
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);

  const pending = runToExit({ run: vi.fn(async () => undefined) });
  await flushMicrotasks();
  expect(close).toHaveBeenCalledOnce();
  expect(exit).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(NODE_EXIT_FORCE_MS - 1);
  expect(exit).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(exit).toHaveBeenCalledWith(0);
});

test("runToExit still exits when dispatcher close never settles", async () => {
  mockAffectedWindowsNode();
  const close = vi
    .spyOn(getGlobalDispatcher(), "close")
    .mockImplementation(() => new Promise<void>(() => undefined));
  vi.useFakeTimers();
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);

  const pending = runToExit({ run: vi.fn(async () => undefined) });
  await flushMicrotasks();
  expect(close).toHaveBeenCalledOnce();
  expect(exit).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(NODE_DISPATCHER_CLOSE_TIMEOUT_MS);
  await flushMicrotasks();
  expect(exit).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(NODE_EXIT_FORCE_MS);
  await pending;
  expect(exit).toHaveBeenCalledWith(0);
});
