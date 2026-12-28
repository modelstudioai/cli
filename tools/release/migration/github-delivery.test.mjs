import { test, expect } from "vite-plus/test";
import { deliverGithubAssets } from "./github-delivery.mjs";
import { matrixAssetNames } from "../lib/binary-build.mjs";
const plan = { version: "2.3.4" };
const files = [...matrixAssetNames(plan.version), "SHA256SUMS"];
const pause = () => new Promise((resolve) => setTimeout(resolve, 8));
test("limits concurrent transfers to three, validates the selection and awaits every result", async () => {
  let active = 0,
    peak = 0;
  const sent = [];
  const deliver = async (_bundle, _plan, file) => {
    sent.push(file);
    peak = Math.max(peak, ++active);
    await pause();
    active--;
    return "confirmed";
  };
  await deliverGithubAssets(".", plan, "all", "example/cli", () => {}, deliver);
  expect(peak).toBe(3);
  expect(active).toBe(0);
  expect(sent).toEqual(files);
  sent.length = 0;
  await deliverGithubAssets(".", plan, files[2], "example/cli", () => {}, deliver);
  await expect(
    deliverGithubAssets(".", plan, "latest.json", "example/cli", () => {}, deliver),
  ).rejects.toThrow();
  expect(sent).toEqual([files[2]]);
});
test("failure stops dispatch and drains already running uploads before rejecting", async () => {
  const started = [],
    finished = [];
  const deliver = async (_bundle, _plan, file) => {
    started.push(file);
    if (file === files[1]) throw Error("digest mismatch");
    await pause();
    finished.push(file);
  };
  await expect(
    deliverGithubAssets(".", plan, "all", "example/cli", () => {}, deliver),
  ).rejects.toThrow(/digest mismatch/);
  expect(started).toEqual(files.slice(0, 3));
  expect(new Set(finished)).toEqual(new Set([files[0], files[2]]));
});
