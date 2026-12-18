import { describe, expect, test } from "vite-plus/test";
import { runCommandHelp, runCommandInProcess } from "./helpers.ts";
import { USAGE_ROUTES } from "./topic-routes.ts";

const invoke = (args: string[]) =>
  runCommandInProcess(USAGE_ROUTES, ["billing", ...args, "--dry-run", "--output", "json"]);
async function plan(...args: string[]) {
  const result = await invoke(args);
  expect(result.exitCode, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

describe("billing export", () => {
  test.each([["export"], ["export get"], ["export list"]])("help for %s", async (name) => {
    const result = await runCommandHelp(USAGE_ROUTES, ["billing", ...name.split(" "), "--help"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain("billing " + name);
  });
  test("exports the same filters and sort as details without page controls", async () => {
    const args = [
      "--start",
      "2026-11-01",
      "--end",
      "2026-11-30",
      "--model",
      "foo,bar",
      "--workspace-id",
      "ws-a",
      "--inference-type",
      "batch",
      "--api-key-id",
      "key-test",
      "--zero-filter",
      "true",
      "--sort",
      "period:asc",
      "--maas-type",
      "inference",
      "--region-id",
      "ap-southeast-1",
    ];
    const details = await plan("details", ...args);
    const result = await plan("export", ...args, "--output-file", "bills.xlsx");
    expect(result.action).toBe("GetBillingTask");
    expect(result.endpoint).toContain("ap-southeast-1.aliyuncs.com/modelstudio/billing/task?");
    const { maxResults, ...expected } = details.query;
    expect(maxResults).toBe(20);
    expect(result.query).toEqual({ ...expected, scene: "billing_detail_export" });
    expect(result.outputFile).toBe("bills.xlsx");
    expect(result.query).not.toHaveProperty("nextToken");
  });
  test("async submit, lookup and list have distinct contracts", async () => {
    const create = await plan("export", "--async");
    expect(create.query.scene).toBe("billing_detail_export");
    expect(create.async).toBe(true);
    const get = await plan("export", "get", "--task-id", "demo-id");
    expect(get.query).toEqual({
      locale: expect.any(String),
      regionId: "cn-beijing",
      taskId: "demo-id",
    });
    const list = await plan("export", "list", "--max-results", "50");
    expect(list.action).toBe("ListBillingTasks");
    expect(list.query).toMatchObject({
      maxResults: 50,
      scenes: ["billing_detail_export"],
      taskTypes: ["EXPORT"],
    });
    expect(list.endpoint).toContain("/modelstudio/billing/tasks?");
  });
  test.each(
    [
      ["--page", "2"],
      ["--page-size", "20"],
      ["--workspace-id", ""],
      ["--model", ","],
      ["--sort", "bad"],
      ["--output-file", " "],
      ["--async", "--output-file", "test.xlsx"],
      ["get"],
      ["get", "--task-id", " "],
      ["get", "--task-id", "demo", "--days", "1"],
      ["list", "--max-results", "51"],
      ["list", "--max-results", "0"],
      ["list", "--max-results", "1.5"],
      ["list", "--page", "1"],
    ].map((args) => ({ args })),
  )("reject invalid options $args", async ({ args }) => {
    const result = await invoke(["export", ...args]);
    expect(result.exitCode, result.stderr).toBe(2);
  });
});
