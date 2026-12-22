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
    ["usage models --model-category Text --page 3 --page-size 50", "ListModelUsageSummary"],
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
      expect(data.query).toMatchObject({ maxResults: 50, zeroFilter: false });
      expect(data.pagination).toMatchObject({ page: 3, pageSize: 50 });
      expect(data.query).not.toHaveProperty("nextToken");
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
      if (section.endsWith(".trend")) expect(query.groupBy).toEqual([{ code: "API_KEY_ID" }]);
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
  test.each([
    ["usage overview", "--workspace-id", ""],
    ["usage models", "--days", ""],
    ["usage overview", "--start", ""],
    ["billing trend", "--end", ""],
    ["billing overview", "--bill-month", " "],
    ["billing breakdown --model foo", "--currency", ""],
    ["billing details", "--page-size", ""],
    ["usage models", "--model", " , "],
    ["usage trend", "--api-key-id", " "],
    ["usage dimensions --dimension model", "--workspace-id", ","],
    ["usage breakdown --model foo", "--workspace-id", "   "],
    ["billing overview --bill-month 2026-10", "--workspace-id", ""],
    ["billing dimensions --dimension base-model", "--api-key-id", " "],
    ["billing trend", "--base-model", ",,"],
    ["billing details", "--workspace-id", " "],
    ["billing breakdown --model foo", "--res-code", ", "],
  ])("%s rejects an empty %s before resolving credentials", async (path, flag, value) => {
    const result = await runCommandInProcess(USAGE_ROUTES, [
      ...path.split(" "),
      flag,
      value,
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stderr).toContain(flag);
    expect(result.stdout).toBe("");
  });
  test.each(["usage", "billing"])(
    "%s breakdown never suggests omitting its required model",
    async (group) => {
      const result = await runCommandInProcess(USAGE_ROUTES, [
        group,
        "breakdown",
        "--model",
        "",
        "--output",
        "json",
      ]);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain("--model");
      expect(result.stderr).not.toMatch(/omit|省略/i);
    },
  );
  test("omitting the workspace retains visible scope and valid lists stay filtered", async () => {
    expect((await preview("usage overview")).query.filter.dimensions).toEqual([
      { code: "INFERENCE_TYPE", values: ["online"], selectType: "IN" },
    ]);
    const bill = await preview("billing details --workspace-id first,second,first");
    expect(bill.query.filter.dimensions).toContainEqual({
      code: "WORKSPACE_ID",
      values: ["first", "second"],
      selectType: "IN",
    });
  });
  test.each(["minute", "hour", "day", "month"])(
    "usage trend preserves workspace grouping by %s",
    async (granularity) => {
      const plan = await preview("usage trend --group-by workspace --granularity " + granularity);
      expect(plan.query.groupBy).toEqual([{ code: "WORKSPACE_ID" }]);
      expect(plan.query.granularity).toBe(granularity.toUpperCase());
    },
  );
  test.each([
    ["--base-model", "base"],
    ["--charge-type", "postpaid"],
    ["--fee-type", "billing"],
    ["--article-code", "article"],
  ])("only billing breakdown excludes %s", async (flag, value) => {
    const path = ["billing", "breakdown"];
    const help = await runCommandHelp(USAGE_ROUTES, [...path, "--help"]);
    expect(help.stderr).not.toContain(flag);
    const rejected = await runCommandInProcess(USAGE_ROUTES, [
      ...path,
      "--model",
      "foo",
      flag,
      value,
      "--dry-run",
    ]);
    expect(rejected.exitCode, rejected.stderr).toBe(2);
    expect(rejected.stderr).toContain(flag);
    const accepted = await preview("billing details " + flag + " " + value);
    expect(accepted.query.filter.dimensions).toContainEqual(
      expect.objectContaining({ values: [value] }),
    );
  });
  test("billing breakdown retains supported filters and targets the concrete model", async () => {
    const plan = await preview(
      "billing breakdown --model qwen-plus-2025 --maas-type inference --workspace-id ws-a",
    );
    expect(plan.query.dimension).toEqual({ code: "MODEL_NAME", value: "qwen-plus-2025" });
    expect(JSON.stringify(plan.query.filter)).not.toContain("MODEL_NAME");
    expect(plan.query.filter.dimensions).toContainEqual(
      expect.objectContaining({ code: "MAAS_TYPE", values: ["inference"] }),
    );
  });
  test.each([
    ["model-usage", "call-count", "call-count"],
    ["model-usage", "tool-call-count", "tool-usage"],
    ["tool-usage", "token", "model-usage"],
    ["tool-usage", "image-count", "model-usage"],
    ["call-count", "pdf-page-count", "tool-usage"],
  ])(
    "rejects %s with metric %s and suggests the right section",
    async (section, metric, expectedSection) => {
      const result = await runCommandInProcess(USAGE_ROUTES, [
        "usage",
        "breakdown",
        "--model",
        "foo",
        "--section",
        section,
        "--metric",
        metric,
        "--dry-run",
        "--output",
        "json",
      ]);
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stderr).toContain("--section " + expectedSection);
      expect(result.stdout).toBe("");
    },
  );
  test.each([
    ["image-count", "IMAGE_COUNT", "TOOL_CALL_COUNT"],
    ["token", "TOKEN", "TOOL_CALL_COUNT"],
    ["pdf-page-count", "TOKEN", "PDF_PAGE_COUNT"],
    ["call-count", "TOKEN", "TOOL_CALL_COUNT"],
  ])("all sections route %s only to the matching trend", async (metric, model, tool) => {
    const plan = await preview("usage breakdown --model foo --metric " + metric);
    const trends = plan.requests.filter((row: { section: string }) =>
      row.section.endsWith(".trend"),
    );
    expect(trends.map((row: { query: { metricCode: string } }) => row.query.metricCode)).toEqual([
      model,
      tool,
      "MODEL_USAGE_CALL_COUNT",
    ]);
    expect(JSON.stringify(trends[2].query.filter)).not.toContain("USAGE_CATEGORY");
  });
  test("offline preview distinguishes a fallback from an explicit metric", async () => {
    const command = "usage breakdown --model foo --section model-usage";
    const automatic = await preview(command);
    expect(automatic.requests[1].metricResolution).toEqual({
      source: "model-usage.overview",
      fallback: "TOKEN",
    });
    const explicit = await preview(command + " --metric token");
    expect(explicit.requests[1].metricResolution).toBeUndefined();
  });
  test("call-count alone uses workspace grouping while still filtering by model", async () => {
    const plan = await preview(
      "usage breakdown --model foo --section call-count --group-by workspace",
    );
    const query = plan.requests[0].query;
    expect(query.groupBy).toEqual([{ code: "WORKSPACE_ID" }]);
    expect(query.filter.dimensions).toContainEqual(
      expect.objectContaining({ code: "MODEL_NAME", values: ["foo"] }),
    );
  });
  test("explicit matching call-count uses the unfiltered count series", async () => {
    const plan = await preview(
      "usage breakdown --model foo --section call-count --metric call-count",
    );
    expect(plan.requests).toHaveLength(1);
    expect(plan.requests[0].query.metricCode).toBe("MODEL_USAGE_CALL_COUNT");
    expect(plan.requests[0].query.groupBy).toEqual([{ code: "AMOUNT_TYPE" }]);
    expect(JSON.stringify(plan.requests[0].query.filter)).not.toContain("USAGE_CATEGORY");
  });
  test("benefit filters appear only on quota queries and preview the selected types", async () => {
    const previewData = await preview(
      "benefit free-tier --quota-status all --model-type text,Audio,text --free-quota-only off",
    );
    expect(previewData.data.queryFreeTierQuotaRequest.modelTypes).toEqual(["Text", "Audio"]);
    expect(previewData.filters).toMatchObject({ quotaStatus: "all", freeQuotaOnly: "off" });
    const current = await runCommandHelp(USAGE_ROUTES, ["benefit", "free-tier", "--help"]);
    const legacy = await runCommandHelp(USAGE_ROUTES, ["usage", "free", "--help"]);
    for (const flag of ["--quota-status", "--model-type", "--free-quota-only"]) {
      expect(current.stderr).toContain(flag);
      expect(legacy.stderr).not.toContain(flag);
    }
  });
  test.each([
    "--model-type bogus",
    "--model-type text,,audio",
    "--quota-status unknown",
    "--free-quota-only yes",
  ])("rejects invalid quota filters %s", async (args) => {
    const result = await runCommandInProcess(USAGE_ROUTES, [
      "benefit",
      "free-tier",
      ...args.split(" "),
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stdout).toBe("");
  });
  test.each(["usage models", "billing details", "benefit free-tier"])(
    "%s exposes page numbers and hides cursor flags",
    async (command) => {
      const help = await runCommandHelp(USAGE_ROUTES, [...command.split(" "), "--help"]);
      expect(help.stderr).toContain("--page ");
      expect(help.stderr).toContain("--page-size");
      expect(help.stderr).not.toMatch(/--next-token|--max-results/);
      const first = await preview(command);
      expect(first.pagination).toMatchObject({ page: 1, pageSize: 20 });
      const second = await preview(command + " --page 2 --page-size 4");
      expect(second.pagination).toMatchObject({ page: 2, pageSize: 4 });
      for (const args of [
        "--page 0",
        "--page 2.5",
        "--page 9007199254740992",
        "--page-size 0",
        "--page-size 1.5",
        "--page",
        "--page-size",
        "--max-results 5",
        "--next-token old",
      ]) {
        const invalid = await runCommandInProcess(USAGE_ROUTES, [
          ...command.split(" "),
          ...args.split(" "),
          "--dry-run",
          "--output",
          "json",
        ]);
        expect(invalid.exitCode, args).toBe(2);
        expect(invalid.stdout).toBe("");
      }
    },
  );
  test("billing defaults, period and pagination", async () => {
    const overview = await preview("billing overview --bill-month 2026-10");
    expect(overview.query).toMatchObject({ billMonth: "2026-10", zeroFilter: false });
    expect(overview.query.timePeriod).toBeUndefined();
    expect((await preview("billing trend --no-history")).query).toMatchObject({
      zeroFilter: true,
      includeHistoryPeriod: false,
    });
    const page = await preview("billing details --page-size 5 --page 4");
    expect(page.query).toMatchObject({ zeroFilter: false, maxResults: 5 });
    expect(page.query).not.toHaveProperty("nextToken");
    expect(page.pagination).toMatchObject({ page: 4, pageSize: 5 });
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
    "usage models --page-size 51",
    "usage free --page 1",
    "benefit free-tier --page 1 --all",
    "benefit free-tier --page-size 20 --all",
    "benefit free-tier free-quota-only --all --on --page 2",
    "usage trend --group-by api-key",
    "usage breakdown --model m --section summary --quantity-unit page",
    "usage detail --model m",
    "billing overview --model m",
    "billing trend --top-num 11",
    "billing details --page-size 21",
    "billing dimensions --dimension model",
    "benefit free-tier --expiring 0",
  ])("rejects %s", async (args) => {
    const result = await runCommandInProcess(USAGE_ROUTES, [...args.split(" "), "--dry-run"]);
    expect(result.exitCode, result.stderr).not.toBe(0);
  });
});

describe("billing and quota scopes", () => {
  test.each(["inference", "model_units", "capacity_reserved", "training"])(
    "billing details accepts %s and uses the selected model dimension",
    async (category) => {
      const exact = category === "model_units" || category === "inference";
      const plan = await preview(
        "billing details --maas-type " +
          category +
          (exact ? " --model a,b,a" : " --base-model a,b"),
      );
      expect(plan.query.filter.dimensions).toEqual(
        expect.arrayContaining([
          { code: "MAAS_TYPE", values: [category], selectType: "IN" },
          { code: exact ? "MODEL_NAME" : "BASE_MODEL", values: ["a", "b"], selectType: "IN" },
        ]),
      );
      const candidates = await preview(
        "billing dimensions --dimension " +
          (exact ? "model-name" : "base-model") +
          " --maas-type " +
          category,
      );
      expect(candidates.query.filter.dimensions).toContainEqual({
        code: "MAAS_TYPE",
        values: [category],
        selectType: "IN",
      });
    },
  );
  test.each(["benefit free-tier", "benefit free-tier free-quota-only"])(
    "%s is account scoped even when the profile has a workspace",
    async (path) => {
      const write = path.endsWith("free-quota-only");
      const help = await runCommandHelp(USAGE_ROUTES, [...path.split(" "), "--help"]);
      expect(help.stderr).not.toContain("--workspace-id");
      const result = await runCommandInProcess(USAGE_ROUTES, [
        ...path.split(" "),
        ...(write ? ["--off", "--all", "--yes"] : []),
        "--workspace-id",
        "ws-other",
        "--dry-run",
        "--output",
        "json",
      ]);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain("--workspace-id");
      expect(result.stdout).toBe("");
    },
  );
  test("batch trend preview distinguishes a metric selection from an explicit override", async () => {
    const plan = await preview("usage trend --inference-type batch");
    expect(plan.query.metricCode).toBeUndefined();
    expect(plan.metricResolution).toMatchObject({
      source: "GetModelUsageOverview",
      whenEmpty: "skip",
    });
    const fixed = await preview("usage trend --inference-type batch --metric image-count");
    expect(fixed.query.metricCode).toBe("IMAGE_COUNT");
    expect(fixed.metricResolution).toBeUndefined();
  });
});

test("account-scoped introspection excludes the workspace across both commands", async () => {
  const result = await runCommandInProcess(USAGE_ROUTES, ["benefit", "free-tier", "--introspect"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const schema = JSON.parse(result.stdout);
  expect(schema.credentialFlags.console).not.toHaveProperty("--workspace-id");
  expect(schema.commands.map((entry: { consoleScope: string }) => entry.consoleScope)).toEqual([
    "account",
    "account",
  ]);
});
test("quota preview exposes category requests and local date and sort filters", async () => {
  const plan = await preview(
    "benefit free-tier --model-type text,audio --sort expires --expiring 3",
  );
  expect(
    plan.requests.map(
      (request: { queryFreeTierQuotaRequest: { modelType: string } }) =>
        request.queryFreeTierQuotaRequest.modelType,
    ),
  ).toEqual(["Text", "Audio"]);
  expect(plan.filters).toMatchObject({ sort: "expires", expiring: 3 });
});
