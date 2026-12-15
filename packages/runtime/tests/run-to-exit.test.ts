import { Agent, setGlobalDispatcher } from "undici";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { runToExit } from "../src/create-cli.ts";

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  delete (process.versions as { bun?: string }).bun;
  // runToExit closes the global dispatcher; restore a fresh agent for later tests.
  setGlobalDispatcher(new Agent());
});

test("runToExit on Node force-exits after the bounded delay", async () => {
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  const run = vi.fn(async () => undefined);
  await runToExit({ run });
  expect(run).toHaveBeenCalledOnce();
  expect(exit).toHaveBeenCalledWith(0);
  expect(process.exitCode).toBe(0);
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
  expect(process.exitCode).toBe(3);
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
