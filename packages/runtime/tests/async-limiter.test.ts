import { expect, test } from "vite-plus/test";
import { createAsyncLimiter } from "../src/utils/concurrent.ts";

test("createAsyncLimiter grants queued work in FIFO order", async () => {
  const limit = createAsyncLimiter(1);
  const order: string[] = [];
  let releaseFirst: () => void = () => {};
  const first = limit(
    () =>
      new Promise<void>((resolve) => {
        releaseFirst = resolve;
        order.push("first");
      }),
  );
  const second = limit(async () => {
    order.push("second");
  });
  const third = limit(async () => {
    order.push("third");
  });
  await Promise.resolve();
  expect(order).toEqual(["first"]);
  releaseFirst();
  await Promise.all([first, second, third]);
  expect(order).toEqual(["first", "second", "third"]);
});

test("createAsyncLimiter rejects queued work when its signal aborts", async () => {
  const limit = createAsyncLimiter(1);
  let releaseFirst: () => void = () => {};
  const first = limit(
    () =>
      new Promise<void>((resolve) => {
        releaseFirst = resolve;
      }),
  );
  const controller = new AbortController();
  const queued = limit(async () => "queued", controller.signal);
  const reason = new Error("stopped");
  controller.abort(reason);
  await expect(queued).rejects.toBe(reason);
  releaseFirst();
  await first;
  await expect(limit(async () => "next")).resolves.toBe("next");
});
