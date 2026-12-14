import { describe, expect, test } from "vite-plus/test";
import { runCommandHelp, runCommandE2e, runCommandInProcess } from "./helpers.ts";
import { USAGE_ROUTES } from "./topic-routes.ts";

describe("e2e: usage/billing openapi commands help", () => {
  test("usage trend/dimensions/breakdown --help", async () => {
    for (const path of ["trend", "dimensions", "breakdown"] as const) {
      const { stderr, exitCode } = await runCommandHelp(USAGE_ROUTES, ["usage", path, "--help"]);
      expect(exitCode, stderr).toBe(0);
      expect(stderr).toContain(`bl usage ${path}`);
    }
  });

  test("billing overview/trend/details/breakdown/dimensions --help", async () => {
    for (const path of ["overview", "trend", "details", "breakdown", "dimensions"] as const) {
      const { stderr, exitCode } = await runCommandHelp(USAGE_ROUTES, ["billing", path, "--help"]);
      expect(exitCode, stderr).toBe(0);
      expect(stderr).toContain(`bl billing ${path}`);
    }
  });

  test.each([
    ["usage overview --model qwen-plus --workspace-id ws-a", "GetModelUsageOverview"],
    ["usage models --model-category Text --next-token abc", "ListModelUsageSummary"],
  ])("%s keeps its response shape", async (args, action) => {
    const result = await runCommandE2e(USAGE_ROUTES, [
      ...args.split(" "),
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = JSON.parse(result.stdout);
    expect(data.action).toBe(action);
    if (args.includes("overview")) {
      expect(data.query).toMatchObject({ topNum: 10, zeroFilter: true });
      expect(JSON.stringify(data.query.filter)).toContain("ws-a");
      expect(data.query.maxResults).toBeUndefined();
    } else {
      expect(data.query).toMatchObject({ nextToken: "abc", zeroFilter: false });
      expect(data.query.filter.dimensions).toContainEqual({
        code: "MODEL_CATEGORY",
        values: ["Text"],
        selectType: "IN",
      });
    }
  });
  test.each(["overview", "trend", "details"])(
    "billing %s supports explicit zero-filter",
    async (command) => {
      for (const value of ["true", "false"]) {
        const result = await runCommandE2e(USAGE_ROUTES, [
          "billing",
          command,
          "--zero-filter",
          value,
          "--dry-run",
          "--output",
          "json",
        ]);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout).query.zeroFilter).toBe(value === "true");
      }
    },
  );
  test.each([
    "--model foo",
    "--on",
    "--on --off --all",
    "--off --model foo --all",
    "--on --model ,",
  ])("reject unsafe scope or direction %s", async (args) => {
    const result = await runCommandE2e(USAGE_ROUTES, [
      "benefit",
      "free-tier",
      "free-quota-only",
      ...args.split(" "),
      "--dry-run",
      "--yes",
    ]);
    expect(result.exitCode, result.stderr).not.toBe(0);
    expect(result.stderr).toMatch(/--on|--model/);
  });
  test("explicit disable is dry-runnable", async () => {
    const result = await runCommandE2e(USAGE_ROUTES, [
      "benefit",
      "free-tier",
      "free-quota-only",
      "--model",
      "foo",
      "--off",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("foo");
  });
});

const preview = async (args: string) => {
  const result = await runCommandInProcess(USAGE_ROUTES, [
    ...args.split(" "),
    "--dry-run",
    "--output",
    "json",
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
};
describe("usage and billing request contracts", () => {
  test.each(["usage trend", "billing trend", "billing overview"])(
    "%s groups by API Key ID",
    async (path) => {
      const plan = await preview(path + " --group-by api-key-id --api-key-id key-a");
      expect(plan.query.groupBy).toEqual([{ code: "API_KEY_ID" }]);
      expect(plan.query.filter.dimensions).toContainEqual(
        expect.objectContaining({ code: "API_KEY_ID", values: ["key-a"] }),
      );
    },
  );
  test("requests complete daily series and a comparison period", async () => {
    expect((await preview("usage trend")).query).toMatchObject({
      topNum: 10,
      zeroFilter: false,
      includeHistoryPeriod: true,
    });
  });
  test.each([
    "usage overview",
    "usage models",
    "usage trend",
    "billing overview",
    "billing details",
    "billing trend",
  ])("%s sends the file batch code", async (path) => {
    const plan = await preview(path + " --inference-type batch");
    expect(plan.query.filter.dimensions).toContainEqual({
      code: "INFERENCE_TYPE",
      values: ["batchFile"],
      selectType: "IN",
    });
  });
  test("billing defaults to all inference types unless selected", async () => {
    expect((await preview("billing details")).query.filter).toBeUndefined();
  });
  test("retains filters only for supported billing queries", async () => {
    const detail = await preview("billing details --res-code res");
    const breakdown = await preview(
      "billing breakdown --model m --res-code res --amount-type units",
    );
    for (const plan of [detail, breakdown]) {
      expect(plan.query.filter.dimensions).toContainEqual({
        code: "RES_CODE",
        values: ["res"],
        selectType: "IN",
      });
    }
    expect(breakdown.query.filter.dimensions).toContainEqual({
      code: "AMOUNT_TYPE",
      values: ["units"],
      selectType: "IN",
    });
    expect((await preview("billing dimensions --dimension amount-type")).query.dimensionCode).toBe(
      "AMOUNT_TYPE",
    );
  });
  test("breakdown filters only the corresponding sections", async () => {
    const plan = await preview(
      "usage breakdown --model qwen-plus --group-by api-key-id --context-length short --quantity-unit page",
    );
    expect(plan.requests).toHaveLength(6);
    for (const { section, query } of plan.requests) {
      expect(query.zeroFilter).toBe(!section.endsWith(".trend"));
      expect(JSON.stringify(query.filter).includes("CONTEXT_LENGTH")).toBe(
        section.startsWith("model-usage."),
      );
      expect(JSON.stringify(query.filter).includes("QUANTITY_UNIT")).toBe(
        section.startsWith("tool-usage."),
      );
      if (["model-usage.trend", "tool-usage.trend"].includes(section))
        expect(query.groupBy).toEqual([{ code: "API_KEY_ID" }]);
    }
  });
  test("dimension filters exclude themselves", async () => {
    const usage = await preview("usage dimensions --dimension model --model qwen-plus");
    expect(usage.query.dimensionCode).toBe("MODEL_NAME");
    expect(JSON.stringify(usage.query.filter ?? {})).not.toContain("MODEL_NAME");
    const billing = await preview(
      "billing dimensions --dimension base-model --base-model qwen-plus",
    );
    expect(billing.query.dimensionCode).toBe("BASE_MODEL");
    expect(JSON.stringify(billing.query.filter ?? {})).not.toContain("BASE_MODEL");
  });
  test("billing breakdown keeps model name separate from base model", async () => {
    const plan = await preview("billing breakdown --model qwen-plus-2025 --base-model qwen-plus");
    expect(plan.query.dimension).toEqual({ code: "MODEL_NAME", value: "qwen-plus-2025" });
    expect(plan.query.filter.dimensions).toContainEqual(
      expect.objectContaining({ code: "BASE_MODEL", values: ["qwen-plus"] }),
    );
  });
  test("billing defaults, period and pagination", async () => {
    const overview = await preview("billing overview --bill-month 2026-10");
    expect(overview.query).toMatchObject({ billMonth: "2026-10", zeroFilter: false });
    expect(overview.query.timePeriod).toBeUndefined();
    expect((await preview("billing trend --no-history")).query).toMatchObject({
      zeroFilter: true,
      includeHistoryPeriod: false,
    });
    expect((await preview("billing details --max-results 5 --next-token n")).query).toMatchObject({
      zeroFilter: false,
      maxResults: 5,
      nextToken: "n",
    });
  });
  test.each([
    "usage overview --details",
    "usage overview --max-results 10",
    "usage overview --model-category Text",
    "billing overview --model-category Text",
    "billing details --model-category Text",
    "billing breakdown --model m --model-category Text",
    "billing dimensions --dimension base-model --model-category Text",
    "billing trend --model-category Text",
    "billing overview --amount-type input",
    "billing details --amount-type input",
    "billing dimensions --dimension base-model --amount-type input",
    "billing trend --amount-type input",
    "billing overview --res-code test",
    "billing trend --res-code test",
    "billing dimensions --dimension base-model --res-code test",
    ...[
      "model-category",
      "res-code",
      "amount-type",
      "line-item-category",
      "line-item-type",
      "subscription-type",
    ].flatMap((group) =>
      ["overview", "trend"].map((path) => "billing " + path + " --group-by " + group),
    ),
    "usage models --type Text",
    "usage models --max-results 0",
    "usage trend --group-by api-key",
    "usage breakdown --model m --section summary --quantity-unit page",
    "usage detail --model m",
    "billing overview --model m",
    "billing trend --top-num 11",
    "billing details --max-results 21",
    "billing dimensions --dimension model",
    "benefit free-tier --expiring 0",
  ])("rejects %s", async (args) => {
    const result = await runCommandInProcess(USAGE_ROUTES, [...args.split(" "), "--dry-run"]);
    expect(result.exitCode, result.stderr).not.toBe(0);
  });
});
