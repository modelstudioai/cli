import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  CONSOLE_DATASET_BY_ID_API,
  CONSOLE_DATASET_CREATE_API,
  CONSOLE_DATASET_OSS_POLICY_API,
  CONSOLE_DATASET_RELEASE_API,
  httpTransport,
} from "bailian-cli-core";
import { buildIsolatedCliEnv } from "e2e/isolation";
import {
  isConsoleE2EReady,
  parseStdoutJson,
  runCommandE2e,
  runCommandHelp,
  runCommandInProcess,
  runConsoleCommandE2e,
} from "./helpers.ts";
import { DATASET_EVAL_ROUTES, EVAL_ROUTES, type E2eRouteExports } from "./topic-routes.ts";
import {
  BENCHMARK_LIST_API,
  DEPLOYED_MODELS_API,
  FOUNDATION_MODELS_API,
  GRADER_API,
  OSS_POLICY_API,
  PREDICT_CONFIG_API,
  RANKING_API,
  TASK_API,
} from "../../src/commands/eval/shared.ts";

// Offline: real Console credentials and paid evaluations are deliberately not used.
const offlineEnvironment: NodeJS.ProcessEnv = {
  DASHSCOPE_API_KEY: undefined,
  DASHSCOPE_ACCESS_TOKEN: undefined,
  DASHSCOPE_BASE_URL: undefined,
  BAILIAN_ACCESS_KEY_ID: undefined,
  BAILIAN_ACCESS_KEY_SECRET: undefined,
  BAILIAN_SECURITY_TOKEN: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
  ALIBABA_CLOUD_SECURITY_TOKEN: undefined,
  BAILIAN_WORKSPACE_ID: undefined,
  DASHSCOPE_OUTPUT: undefined,
  DASHSCOPE_VERBOSE: "0",
  DASHSCOPE_QUIET: "0",
  HTTP_PROXY: undefined,
  HTTPS_PROXY: undefined,
  ALL_PROXY: undefined,
  NO_PROXY: undefined,
  http_proxy: undefined,
  https_proxy: undefined,
  all_proxy: undefined,
  no_proxy: undefined,
  NODE_USE_ENV_PROXY: "0",
  NODE_OPTIONS: undefined,
  NO_UPDATE_NOTIFIER: "1",
  DO_NOT_TRACK: "1",
  NO_COLOR: "1",
  FORCE_COLOR: undefined,
};

interface GatewayRequest {
  Api: string;
  Data: Record<string, unknown>;
}

type ConsoleResponder = (request: GatewayRequest, index: number) => unknown;

/** Mock the console gateway; record requests and reply with a DataV2 envelope. */
function mockConsoleWith(respond: ConsoleResponder): GatewayRequest[] {
  const requests: GatewayRequest[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (_url, init) => {
    if (typeof init?.body !== "string") throw new Error("Expected a console gateway form body.");
    const body = new URLSearchParams(init.body);
    const request = JSON.parse(body.get("params") ?? "{}") as GatewayRequest;
    requests.push(request);
    return new Response(
      JSON.stringify({
        data: { DataV2: { data: { data: respond(request, requests.length - 1) } } },
      }),
    );
  });
  return requests;
}

/** Mock with one fixed payload per API; unknown APIs fail the test. */
function mockConsole(responses: Record<string, unknown>): GatewayRequest[] {
  return mockConsoleWith((request) => {
    if (!(request.Api in responses)) throw new Error(`Unexpected console API: ${request.Api}`);
    return responses[request.Api];
  });
}

function writeConfig(configDir: string, body: Record<string, unknown>): void {
  writeFileSync(join(configDir, "config.json"), JSON.stringify(body));
}

const CONSOLE_SCOPE_FLAGS = [
  "--console-region",
  "--console-site",
  "--console-switch-agent",
  "--workspace-id",
];

const leaves = [
  {
    path: "eval target list",
    flags: ["--scenario", "--source", "--capability", "--name", "--page"],
  },
  { path: "eval target get", flags: ["--target-id"] },
  { path: "eval benchmark list", flags: ["--scenario", "--category"] },
  { path: "eval benchmark get", flags: ["--benchmark-code", "--scenario", "--category"] },
  {
    path: "eval dimension list",
    flags: ["--name", "--type", "--published", "--page", "--order-by"],
  },
  { path: "eval dimension get", flags: ["--dimension-id", "--version-number"] },
  {
    path: "eval dimension create",
    flags: [
      "--name",
      "--type",
      "--judge-target-id",
      "--prompt",
      "--pass-threshold",
      "--template-code",
    ],
  },
  {
    path: "eval dimension update",
    flags: ["--dimension-id", "--name", "--prompt", "--pass-threshold"],
  },
  { path: "eval dimension copy", flags: ["--dimension-id", "--name"] },
  { path: "eval dimension publish", flags: ["--dimension-id", "--version-description"] },
  { path: "eval dimension delete", flags: ["--dimension-id", "--yes"] },
  {
    path: "eval dimension optimize",
    flags: ["--type", "--prompt", "--interval", "--poll-timeout"],
  },
  {
    path: "eval dimension test",
    flags: ["--dimension-id", "--type", "--config-file", "--samples"],
  },
  { path: "eval dimension template list", flags: ["--type", "--category", "--page"] },
  { path: "eval dimension template get", flags: ["--template-code", "--type"] },
  { path: "eval dimension version list", flags: ["--dimension-id"] },
  { path: "eval dimension version get", flags: ["--dimension-id", "--version-number"] },
  { path: "eval dimension version update", flags: ["--dimension-id", "--version-description"] },
  {
    path: "eval dimension version restore",
    flags: ["--dimension-id", "--version-number", "--yes"],
  },
  { path: "eval task list", flags: ["--type", "--status", "--name", "--page"] },
  { path: "eval task get", flags: ["--task-id", "--follow", "--interval", "--poll-timeout"] },
  {
    path: "eval task create",
    flags: ["--name", "--target-id", "--scenario", "--dataset-id", "--dimension-ids", "--yes"],
  },
  { path: "eval task rename", flags: ["--task-id", "--name"] },
  { path: "eval task abort", flags: ["--task-id", "--yes"] },
  { path: "eval task delete", flags: ["--task-id", "--yes"] },
  { path: "eval task dimension add", flags: ["--task-id", "--dimension-ids"] },
  { path: "eval task dimension remove", flags: ["--task-id", "--dimension-ids", "--yes"] },
  { path: "eval baseline create", flags: ["--name", "--target-id", "--benchmark-codes", "--yes"] },
  { path: "eval report get", flags: ["--task-id"] },
  { path: "eval report compare", flags: ["--task-ids"] },
  {
    path: "eval case list",
    flags: [
      "--task-id",
      "--view",
      "--k",
      "--bucket-config-code",
      "--search-input",
      "--search-output",
    ],
  },
  {
    path: "eval case get",
    flags: ["--case-code", "--task-id", "--eval-target-code", "--eval-data-code"],
  },
  { path: "eval case export", flags: ["--task-id", "--out", "--format", "--view"] },
  { path: "eval case save-dataset", flags: ["--task-id", "--name", "--dataset-type", "--yes"] },
  { path: "eval annotation set", flags: ["--case-code", "--labels"] },
  { path: "eval annotation import", flags: ["--file", "--yes"] },
  { path: "eval bucket apply", flags: ["--task-id", "--config-file", "--view", "--k", "--yes"] },
  { path: "eval bucket clear", flags: ["--bucket-config-code", "--yes"] },
  { path: "eval ranking list", flags: ["--name", "--dimension-ids", "--page"] },
  { path: "eval ranking get", flags: ["--ranking-id", "--filters", "--sort"] },
  { path: "eval ranking create", flags: ["--name", "--dimension-ids", "--task-ids"] },
  { path: "eval ranking delete", flags: ["--ranking-id", "--yes"] },
  { path: "eval ranking task add", flags: ["--ranking-id", "--task-ids"] },
  { path: "eval ranking task remove", flags: ["--ranking-id", "--task-ids", "--yes"] },
];

const HIGH_RISK_PATHS = [
  "eval task create",
  "eval task abort",
  "eval task delete",
  "eval task dimension remove",
  "eval baseline create",
  "eval case save-dataset",
  "eval annotation import",
  "eval bucket apply",
  "eval bucket clear",
  "eval dimension delete",
  "eval dimension version restore",
  "eval ranking delete",
  "eval ranking task remove",
];

// Every command that needs flags rejects the empty invocation before any request.
// (case get validates its view/flag combination in run(); task create spells out its own message.)
const missingRequired = leaves
  .filter(
    (leaf) =>
      ![
        "eval target list",
        "eval benchmark list",
        "eval dimension list",
        "eval dimension template list",
        "eval task list",
        "eval ranking list",
        "eval case get",
        "eval task create",
      ].includes(leaf.path),
  )
  .map((leaf) => leaf.path);

function payloadOf(request: GatewayRequest): Record<string, unknown> {
  const { cornerstoneParam: _cornerstone, ...payload } = request.Data;
  return payload;
}

// ---------------------------------------------------------------------------
// Offline contracts: help, validation, static dry-run (zero requests), risk gate
// ---------------------------------------------------------------------------

describe("e2e: eval offline contracts", () => {
  let isolated: ReturnType<typeof buildIsolatedCliEnv>;
  let scratchDirectory: string;

  beforeEach(() => {
    isolated = buildIsolatedCliEnv({ overrides: offlineEnvironment });
    writeConfig(isolated.env.BAILIAN_CONFIG_DIR!, { language: "en-US", telemetry: false });
    vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("Unexpected Console HTTP"));
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected offline HTTP"));
    scratchDirectory = mkdtempSync(join(tmpdir(), "eval-e2e-"));
  });
  afterEach(() => {
    try {
      expect(httpTransport.fetch).not.toHaveBeenCalled();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      isolated.dispose();
      rmSync(scratchDirectory, { recursive: true, force: true });
    }
  });

  function offline(routes: E2eRouteExports, args: string[]) {
    return runCommandInProcess(routes, args, { ...isolated.env, ...offlineEnvironment });
  }

  function scratch(name: string, content: string): string {
    const filePath = join(scratchDirectory, name);
    writeFileSync(filePath, content);
    return filePath;
  }

  test.each(leaves)("$path help exposes Console scope flags", async (leaf) => {
    const result = await runCommandHelp(EVAL_ROUTES, [...leaf.path.split(" "), "--help"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain(`bl ${leaf.path}`);
    for (const flag of [...leaf.flags, ...CONSOLE_SCOPE_FLAGS]) {
      expect(result.stderr).toContain(flag);
    }
    expect(result.stderr).toContain("Authentication: Console");
  });

  test.each(missingRequired)("$path without required flags exits 2", async (path) => {
    const result = await offline(EVAL_ROUTES, [...path.split(" "), "--output", "json"]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(/Missing required/);
  });

  test.each(HIGH_RISK_PATHS)("$path help declares --yes", async (path) => {
    const result = await runCommandHelp(EVAL_ROUTES, [...path.split(" "), "--help"]);
    expect(result.stderr).toContain("--yes");
    expect(result.stderr).toContain("Risk: high");
  });

  test("read-only eval help does not offer --yes", async () => {
    const result = await runCommandHelp(EVAL_ROUTES, ["eval", "task", "get", "--help"]);
    expect(result.stderr).not.toContain("--yes");
  });

  test("dimension test accepts the ad-hoc source without --dimension-id", async () => {
    const result = await runCommandHelp(EVAL_ROUTES, ["eval", "dimension", "test", "--help"]);
    expect(result.stderr).toMatch(/--dimension-id <id>\s+Trial-run the saved configuration/);
  });

  // Cases marked dryRun are validated inside run(); --dry-run skips the risk gate and the auth stage.
  const validationCases: { name: string; args: string[]; dryRun?: boolean; message: RegExp }[] = [
    {
      name: "task create needs exactly one data source",
      dryRun: true,
      args: [
        "eval",
        "task",
        "create",
        "--name",
        "qa",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--dimension-ids",
        "1",
      ],
      message: /exactly one of --dataset-id or --result-file/,
    },
    {
      name: "task create rejects both data sources",
      args: [
        "eval",
        "task",
        "create",
        "--name",
        "qa",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--dataset-id",
        "d",
        "--result-file",
        "./r.xlsx",
        "--dimension-ids",
        "1",
      ],
      message: /--dataset-id and --result-file are mutually exclusive/,
    },
    {
      name: "task create bounds concurrency",
      dryRun: true,
      args: [
        "eval",
        "task",
        "create",
        "--name",
        "qa",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--dataset-id",
        "d",
        "--dimension-ids",
        "1",
        "--concurrency",
        "21",
      ],
      message: /--concurrency must be an integer between 1 and 20/,
    },
    {
      name: "task create bounds samples per case",
      dryRun: true,
      args: [
        "eval",
        "task",
        "create",
        "--name",
        "qa",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--dataset-id",
        "d",
        "--dimension-ids",
        "1",
        "--samples-per-case",
        "21",
      ],
      message: /--samples-per-case must be an integer between 1 and 20/,
    },
    {
      name: "task create bounds the name",
      dryRun: true,
      args: [
        "eval",
        "task",
        "create",
        "--name",
        "x".repeat(51),
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--dataset-id",
        "d",
        "--dimension-ids",
        "1",
      ],
      message: /--name must be at most 50 characters/,
    },
    {
      name: "task create refuses --result-file outside text-generation",
      dryRun: true,
      args: [
        "eval",
        "task",
        "create",
        "--name",
        "qa",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "vision-understanding",
        "--result-file",
        "./r.xlsx",
        "--dimension-ids",
        "1",
      ],
      message: /--result-file is only available for text-generation/,
    },
    {
      name: "task create rejects non-numeric dimension IDs",
      dryRun: true,
      args: [
        "eval",
        "task",
        "create",
        "--name",
        "qa",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--dataset-id",
        "d",
        "--dimension-ids",
        "a,b",
      ],
      message: /--dimension-ids must be a positive integer ID/,
    },
    {
      name: "task create rejects an empty dimension config",
      dryRun: true,
      args: [
        "eval",
        "task",
        "create",
        "--name",
        "qa",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--dataset-id",
        "d",
        "--dimension-config",
        "[]",
      ],
      message: /--dimension-config must be a non-empty array/,
    },
    {
      name: "task get bounds the interval",
      args: ["eval", "task", "get", "--task-id", "1", "--interval", "0"],
      message: /--interval must be 1–3600 seconds/,
    },
    {
      name: "task get rejects a zero timeout",
      args: ["eval", "task", "get", "--task-id", "1", "--poll-timeout", "0"],
      message: /--poll-timeout must be greater than 0/,
    },
    {
      name: "dimension create requires the judge model",
      dryRun: true,
      args: ["eval", "dimension", "create", "--type", "llm-score", "--name", "d"],
      message: /--judge-target-id is required for LLM dimensions/,
    },
    {
      name: "dimension create pairs min and max score",
      args: [
        "eval",
        "dimension",
        "create",
        "--type",
        "llm-score",
        "--name",
        "d",
        "--judge-target-id",
        "qwen-plus",
        "--prompt",
        "p",
        "--min-score",
        "0",
        "--pass-threshold",
        "5",
      ],
      message: /--min-score and --max-score must be provided together/,
    },
    {
      name: "dimension create requires pass threshold",
      dryRun: true,
      args: [
        "eval",
        "dimension",
        "create",
        "--type",
        "llm-score",
        "--name",
        "d",
        "--judge-target-id",
        "qwen-plus",
        "--prompt",
        "p",
        "--min-score",
        "0",
        "--max-score",
        "10",
      ],
      message: /--pass-threshold is required/,
    },
    {
      name: "dimension test needs exactly one source",
      args: [
        "eval",
        "dimension",
        "test",
        "--dimension-id",
        "1",
        "--type",
        "llm-score",
        "--config-file",
        "{}",
        "--samples",
        "./s.jsonl",
      ],
      message: /Pass either --dimension-id or --type with --config-file/,
    },
    {
      name: "case list pairs bucket flags",
      args: ["eval", "case", "list", "--task-id", "1", "--bucket-config-code", "b"],
      message: /--bucket-config-code and --bucket-codes must be passed together/,
    },
    {
      name: "case list restricts --k to the aggregate view",
      args: ["eval", "case", "list", "--task-id", "1", "--k", "3"],
      message: /--k requires --view aggregate/,
    },
    {
      name: "case list bounds the page",
      args: ["eval", "case", "list", "--task-id", "1", "--page", "0"],
      message: /--page must be a positive integer/,
    },
    {
      name: "case export matches the extension to the format",
      args: [
        "eval",
        "case",
        "export",
        "--task-id",
        "1",
        "--out",
        "./out.xlsx",
        "--format",
        "jsonl",
      ],
      message: /--out extension must match --format/,
    },
    {
      name: "case get sample view needs --case-code",
      args: ["eval", "case", "get"],
      message: /Sample view needs --case-code/,
    },
    {
      name: "case get aggregate view needs its three keys",
      args: ["eval", "case", "get", "--case-code", "c1", "--view", "aggregate"],
      message: /Aggregate view needs --task-id, --eval-target-code and --eval-data-code/,
    },
    {
      name: "bucket apply rejects --k in the sample view",
      args: [
        "eval",
        "bucket",
        "apply",
        "--task-id",
        "1",
        "--config-file",
        '{"buckets":[{"bucketName":"low","conditions":[{"dimensionKey":"d","operator":"FAIL"}]}]}',
        "--k",
        "2",
      ],
      message: /--k requires --view aggregate/,
    },
  ];

  test.each(validationCases)("$name exits 2 before any request", async (scenario) => {
    const result = await offline(EVAL_ROUTES, [
      ...scenario.args,
      ...(scenario.dryRun ? ["--dry-run"] : []),
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(scenario.message);
  });

  test("task create names the flags --config-file may replace", async () => {
    const result = await offline(EVAL_ROUTES, ["eval", "task", "create", "--output", "json"]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /--target-id and --scenario are required unless --config-file/,
    );
  });

  test("target list refuses a page size above the server cap before any request", async () => {
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "target",
      "list",
      "--source",
      "official",
      "--page-size",
      "100",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toBe("--page-size must not exceed 50.");
  });

  test("bucket apply reads the config from a plain file path", async () => {
    const configPath = scratch(
      "buckets.json",
      JSON.stringify({
        buckets: [{ bucketName: "low", conditions: [{ dimensionKey: "d", operator: "FAIL" }] }],
      }),
    );
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "bucket",
      "apply",
      "--task-id",
      "1",
      "--config-file",
      configPath,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      steps: { api: string; data: { reqDTO: { buckets: unknown[] } } }[];
    }>(result.stdout);
    expect(data.steps.map((step) => step.api)).toEqual([
      TASK_API.get,
      TASK_API.applyBucket,
      TASK_API.bucketConfig,
    ]);
    expect(data.steps[1]!.data.reqDTO.buckets).toEqual([
      { bucketName: "low", order: 1, conditions: [{ dimensionKey: "d", operator: "FAIL" }] },
    ]);
  });

  // Static dry-runs: the preview is the plan of the request the runtime would send.
  const staticDryRuns: {
    name: string;
    args: string[];
    expect: (data: Record<string, any>) => void;
  }[] = [
    {
      name: "target list defaults to deployed models",
      args: ["eval", "target", "list"],
      expect: (data) => {
        expect(data.api).toBe(DEPLOYED_MODELS_API);
        expect(data.data.input).toEqual({
          modelType: "TM",
          page: 1,
          itemsPerPage: 100,
          supports: { eval: true },
        });
      },
    },
    {
      name: "target list --source official pages foundation models",
      args: [
        "eval",
        "target",
        "list",
        "--source",
        "official",
        "--scenario",
        "text-generation",
        "--page",
        "2",
        "--name",
        "qwen",
      ],
      expect: (data) => {
        expect(data.api).toBe(FOUNDATION_MODELS_API);
        expect(data.data.input).toMatchObject({
          capabilities: ["TG", "QwQ", "Reasoning"],
          supports: { inference: true, eval: true },
          pageNo: 2,
          name: "qwen",
          group: true,
        });
      },
    },
    {
      name: "target list --capability queries judge models",
      args: ["eval", "target", "list", "--capability", "judge-classify"],
      expect: (data) => {
        expect(data.api).toBe(GRADER_API.listModels);
        expect(data.data.reqDTO).toEqual({ graderType: "label_model" });
      },
    },
    {
      name: "target get",
      args: ["eval", "target", "get", "--target-id", "qwen-plus"],
      expect: (data) => expect(data.data).toEqual({ modelId: "qwen-plus" }),
    },
    {
      name: "benchmark get maps the scenario",
      args: [
        "eval",
        "benchmark",
        "get",
        "--benchmark-code",
        "bm1",
        "--scenario",
        "text-generation",
      ],
      expect: (data) => {
        expect(data.api).toBe(BENCHMARK_LIST_API);
        expect(data.data.reqDTO).toEqual({ evalScenario: "text_generation" });
      },
    },
    {
      name: "dimension list filters published manual versions",
      args: [
        "eval",
        "dimension",
        "list",
        "--published",
        "--type",
        "manual",
        "--page",
        "3",
        "--page-size",
        "5",
      ],
      expect: (data) => {
        expect(data.api).toBe(GRADER_API.paging);
        expect(data.data.dimensionQuery).toMatchObject({
          pageNum: 3,
          pageSize: 5,
          graderTypeList: ["manual"],
          statuses: ["PUBLISHED"],
        });
      },
    },
    {
      name: "dimension list filters groups by type",
      args: [
        "eval",
        "dimension",
        "list",
        "--type",
        "llm-score",
        "--name",
        "x",
        "--order-by",
        "name",
        "--order",
        "desc",
        "--page",
        "2",
      ],
      expect: (data) => {
        expect(data.api).toBe(GRADER_API.listGroups);
        expect(data.data.reqDTO).toEqual({
          pageNum: 2,
          pageSize: 10,
          graderTypes: ["score_model"],
          name: "x",
          orderby: "name",
          order: "desc",
        });
      },
    },
    {
      name: "dimension create builds an LLM score grader",
      args: [
        "eval",
        "dimension",
        "create",
        "--type",
        "llm-score",
        "--name",
        "d1",
        "--judge-target-id",
        "qwen-plus",
        "--prompt",
        "p",
        "--min-score",
        "0",
        "--max-score",
        "10",
        "--pass-threshold",
        "5",
      ],
      expect: (data) => {
        expect(data.api).toBe(GRADER_API.createGroup);
        expect(data.data.reqDTO).toMatchObject({
          name: "d1",
          graderType: "score_model",
          graderConfig: {
            type: "score_model",
            model: "qwen-plus",
            input: [{ role: "user", content: "p" }],
            range: [0, 10],
            pass_threshold: 5,
          },
        });
      },
    },
    {
      name: "dimension create builds a manual grader from samples",
      args: [
        "eval",
        "dimension",
        "create",
        "--type",
        "manual",
        "--name",
        "m",
        "--pass-labels",
        "Pass,Good",
        "--fail-labels",
        "Fail",
      ],
      expect: (data) => {
        expect(data.data.reqDTO.graderConfig).toMatchObject({
          type: "manual",
          passing_labels: ["Pass", "Good"],
          labels: ["Pass", "Good", "Fail"],
        });
      },
    },
    {
      name: "dimension publish plans draft lookup then publish",
      args: ["eval", "dimension", "publish", "--dimension-id", "1"],
      expect: (data) => {
        expect(data.steps.map((step: { api: string }) => step.api)).toEqual([
          GRADER_API.get,
          GRADER_API.listVersions,
          GRADER_API.publish,
        ]);
        expect(data.steps[1].data.reqDTO).toEqual({
          groupCode: "<groupCode>",
          statuses: ["DRAFT"],
          pageNum: 1,
          pageSize: 100,
        });
      },
    },
    {
      name: "dimension delete plans the group delete",
      args: ["eval", "dimension", "delete", "--dimension-id", "1"],
      expect: (data) => {
        expect(data.steps.map((step: { api: string }) => step.api)).toEqual([
          GRADER_API.get,
          GRADER_API.deleteGroup,
        ]);
      },
    },
    {
      name: "dimension optimize plans the async prompt optimization",
      args: [
        "eval",
        "dimension",
        "optimize",
        "--type",
        "llm-score",
        "--prompt",
        "p",
        "--interval",
        "3",
        "--poll-timeout",
        "30",
      ],
      expect: (data) => {
        expect(data.steps[0].data.reqDTO).toEqual({
          graderType: "score_model",
          prompt: "p",
          enableAsync: true,
        });
        expect(data.steps[1].data.reqDTO).toEqual({
          asyncTaskId: "<asyncTaskId of the first response>",
        });
        expect(data.interval).toBe(3);
        expect(data.pollTimeout).toBe(30);
      },
    },
    {
      name: "dimension template get pages the preset templates",
      args: [
        "eval",
        "dimension",
        "template",
        "get",
        "--template-code",
        "t1",
        "--type",
        "llm-classify",
      ],
      expect: (data) => {
        expect(data.api).toBe(GRADER_API.listTemplates);
        expect(data.data.reqDTO).toEqual({
          graderTypes: ["label_model"],
          pageNum: 1,
          pageSize: 100,
        });
      },
    },
    {
      name: "dimension version update",
      args: [
        "eval",
        "dimension",
        "version",
        "update",
        "--dimension-id",
        "1",
        "--version-description",
        "v2",
      ],
      expect: (data) => {
        expect(data.api).toBe(GRADER_API.updateVersion);
        expect(data.data.reqDTO).toEqual({ dimensionId: 1, versionDescription: "v2" });
      },
    },
    {
      name: "task list maps the type and status filters",
      args: [
        "eval",
        "task",
        "list",
        "--type",
        "baseline",
        "--status",
        "FINISH",
        "--name",
        "n",
        "--page",
        "2",
        "--page-size",
        "5",
      ],
      expect: (data) => {
        expect(data.api).toBe(TASK_API.list);
        expect(data.data.reqDTO).toEqual({
          pageNum: 2,
          pageSize: 5,
          taskName: "n",
          statusList: ["FINISH"],
          typeList: ["GRADER_BENCHMARK"],
        });
      },
    },
    {
      name: "task get",
      args: ["eval", "task", "get", "--task-id", "7"],
      expect: (data) => {
        expect(data.api).toBe(TASK_API.get);
        expect(data.data).toEqual({ reqDTO: { id: 7 } });
        expect(data.consoleRegion).toBe("cn-beijing");
        expect(data.consoleSite).toBe("domestic");
      },
    },
    {
      name: "task rename",
      args: ["eval", "task", "rename", "--task-id", "7", "--name", "qa-v2"],
      expect: (data) => {
        expect(data.api).toBe(TASK_API.updateName);
        expect(data.data.reqDTO).toEqual({ id: 7, taskName: "qa-v2" });
      },
    },
    {
      name: "task abort plans status read then abort",
      args: ["eval", "task", "abort", "--task-id", "7"],
      expect: (data) => {
        expect(data.steps.map((step: { api: string }) => step.api)).toEqual([
          TASK_API.get,
          TASK_API.abort,
        ]);
      },
    },
    {
      name: "task delete plans status read then delete",
      args: ["eval", "task", "delete", "--task-id", "7"],
      expect: (data) => {
        expect(data.steps.map((step: { api: string }) => step.api)).toEqual([
          TASK_API.get,
          TASK_API.delete,
        ]);
      },
    },
    {
      name: "task dimension add sends numeric IDs",
      args: ["eval", "task", "dimension", "add", "--task-id", "7", "--dimension-ids", "3,4"],
      expect: (data) => {
        expect(data.api).toBe(TASK_API.addGrader);
        expect(data.data.reqDTO).toEqual({ id: 7, dimensionIds: [3, 4] });
      },
    },
    {
      name: "task dimension remove sends numeric IDs",
      args: ["eval", "task", "dimension", "remove", "--task-id", "7", "--dimension-ids", "3,4"],
      expect: (data) => {
        expect(data.api).toBe(TASK_API.removeGrader);
        expect(data.data.reqDTO).toEqual({ id: 7, dimensionIds: [3, 4] });
      },
    },
    {
      name: "baseline create builds GRADER_BENCHMARK with the catalog preview",
      args: [
        "eval",
        "baseline",
        "create",
        "--name",
        "b",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--benchmark-codes",
        "a,b",
        "--sample-percent",
        "10",
        "--concurrency",
        "4",
      ],
      expect: (data) => {
        expect(data.api).toBe(TASK_API.create);
        expect(data.data.reqDTO).toMatchObject({
          taskName: "b",
          taskType: "GRADER_BENCHMARK",
          source: "EVALUATION",
        });
        expect(data.data.reqDTO.evaluationTaskConfig.benchmarkConfig).toMatchObject({
          evalScenario: "text_generation",
          benchmarks: [
            { code: "a", selectedLevelPaths: [] },
            { code: "b", selectedLevelPaths: [] },
          ],
          samplePercentEnabled: true,
          samplePercent: 10,
          targetConcurrency: 4,
        });
        expect(data.catalog.data.reqDTO).toEqual({ evalScenario: "text_generation" });
      },
    },
    {
      name: "report compare reads every task then its statistics",
      args: ["eval", "report", "compare", "--task-ids", "1,2"],
      expect: (data) => {
        expect(data.steps.map((step: { api: string }) => step.api)).toEqual([
          TASK_API.get,
          TASK_API.statistic,
          TASK_API.get,
          TASK_API.statistic,
        ]);
        expect(data.steps[2].data.reqDTO).toEqual({ id: 2 });
      },
    },
    {
      name: "case list sample view filters by status and input text",
      args: [
        "eval",
        "case",
        "list",
        "--task-id",
        "1",
        "--page",
        "2",
        "--page-size",
        "5",
        "--status",
        "FAILED",
        "--search-input",
        "q",
      ],
      expect: (data) => {
        expect(data.steps[1].api).toBe(TASK_API.report);
        expect(data.steps[1].data.reqDTO).toEqual({
          taskId: 1,
          evalTargetCode: "<evalTargetCode from task detail>",
          pageNum: 2,
          pageSize: 5,
          queryMode: "NORMAL",
          evalDataContent: "q",
          statusList: ["FAILED"],
        });
      },
    },
    {
      name: "case list aggregate view uses pass@k with bucket filters",
      args: [
        "eval",
        "case",
        "list",
        "--task-id",
        "1",
        "--view",
        "aggregate",
        "--k",
        "3",
        "--bucket-config-code",
        "b1",
        "--bucket-codes",
        "a,b",
      ],
      expect: (data) => {
        expect(data.steps[1].api).toBe(TASK_API.aggregateReport);
        expect(data.steps[1].data.reqDTO).toEqual({
          taskId: 1,
          evalTargetCode: "<evalTargetCode from task detail>",
          pageNum: 1,
          aggregateMetricType: "PASS_AT_K",
          metricK: 3,
          queryMode: "BUCKET",
          bucketConfigCode: "b1",
          bucketCodes: ["a", "b"],
        });
      },
    },
    {
      name: "case get sample view reads in real time",
      args: ["eval", "case", "get", "--case-code", "c1"],
      expect: (data) => {
        expect(data.api).toBe(TASK_API.reportItem);
        expect(data.data.reqDTO).toEqual({ code: "c1", realTime: true });
      },
    },
    {
      name: "case get --no-realtime skips the real-time read",
      args: ["eval", "case", "get", "--case-code", "c1", "--no-realtime"],
      expect: (data) => expect(data.data.reqDTO.realTime).toBe(false),
    },
    {
      name: "case get aggregate view",
      args: [
        "eval",
        "case",
        "get",
        "--task-id",
        "1",
        "--case-code",
        "c1",
        "--view",
        "aggregate",
        "--eval-target-code",
        "t",
        "--eval-data-code",
        "d",
      ],
      expect: (data) => {
        expect(data.api).toBe(TASK_API.aggregateReportItem);
        expect(data.data.reqDTO).toEqual({ taskId: 1, evalTargetCode: "t", evalDataCode: "d" });
      },
    },
    {
      name: "case export aggregate JSONL into a bucket",
      args: [
        "eval",
        "case",
        "export",
        "--task-id",
        "1",
        "--view",
        "aggregate",
        "--k",
        "3",
        "--out",
        "./out.jsonl",
        "--format",
        "jsonl",
        "--bucket-config-code",
        "b1",
        "--bucket-codes",
        "a,b",
      ],
      expect: (data) => {
        expect(data.steps[1].api).toBe(TASK_API.download);
        expect(data.steps[1].data.reqDTO).toEqual({
          taskId: 1,
          evalTargetCode: "<evalTargetCode from task detail>",
          viewType: "AGGREGATE",
          exportMode: "BUCKET",
          exportDestination: "LOCAL",
          exportFormat: "JSONL",
          enableAsync: true,
          aggregateMetricType: "PASS_AT_K",
          metricK: 3,
          bucketConfigCode: "b1",
          bucketCodes: ["a", "b"],
        });
        expect(data.out).toBe("./out.jsonl");
      },
    },
    {
      name: "case save-dataset targets the platform dataset library",
      args: [
        "eval",
        "case",
        "save-dataset",
        "--task-id",
        "1",
        "--dataset-type",
        "eval-chatml",
        "--name",
        "ds",
      ],
      expect: (data) => {
        expect(data.steps[1].api).toBe(TASK_API.download);
        expect(data.steps[1].data.reqDTO).toMatchObject({
          taskId: 1,
          viewType: "SAMPLING",
          exportDestination: "PLATFORM_DATASET",
          datasetName: "ds",
          enableAsync: true,
        });
      },
    },
    {
      name: "annotation set maps labels to grader fields",
      args: ["eval", "annotation", "set", "--case-code", "c1", "--labels", '{"k":"Pass"}'],
      expect: (data) => {
        expect(data.api).toBe(TASK_API.submitManualResult);
        expect(data.data.reqDTO).toEqual({
          code: "c1",
          graderFields: [{ key: "k", value: "Pass" }],
        });
      },
    },
    {
      name: "bucket clear",
      args: ["eval", "bucket", "clear", "--bucket-config-code", "bc-1"],
      expect: (data) => {
        expect(data.api).toBe(TASK_API.clearBucket);
        expect(data.data.reqDTO).toEqual({ bucketConfigCode: "bc-1" });
      },
    },
    {
      name: "ranking list",
      args: ["eval", "ranking", "list", "--dimension-ids", "1,2", "--page", "2"],
      expect: (data) => {
        expect(data.api).toBe(RANKING_API.list);
        expect(data.data.reqDTO).toEqual({ pageNum: 2, pageSize: 10, dimensionIds: [1, 2] });
      },
    },
    {
      name: "ranking get passes the filters through",
      args: ["eval", "ranking", "get", "--ranking-id", "5", "--filters", '[{"dimensionKey":"d"}]'],
      expect: (data) => {
        expect(data.api).toBe(RANKING_API.detail);
        expect(data.data.reqDTO).toEqual({ leaderboardId: 5, filters: [{ dimensionKey: "d" }] });
      },
    },
    {
      name: "ranking task add binds numeric task IDs",
      args: ["eval", "ranking", "task", "add", "--ranking-id", "5", "--task-ids", "1,2"],
      expect: (data) => {
        expect(data.api).toBe(RANKING_API.bind);
        expect(data.data.reqDTO).toEqual({ leaderboardId: 5, taskIds: [1, 2] });
      },
    },
    {
      name: "ranking task remove unbinds string task IDs",
      args: ["eval", "ranking", "task", "remove", "--ranking-id", "5", "--task-ids", "1,2"],
      expect: (data) => {
        expect(data.api).toBe(RANKING_API.unbind);
        expect(data.data.reqDTO).toEqual({ leaderboardId: 5, taskIds: ["1", "2"] });
      },
    },
    {
      name: "ranking delete",
      args: ["eval", "ranking", "delete", "--ranking-id", "5"],
      expect: (data) => {
        expect(data.api).toBe(RANKING_API.delete);
        expect(data.data).toEqual({ leaderboardId: 5 });
      },
    },
  ];

  test.each(staticDryRuns)(
    "$name --dry-run previews the request with zero requests",
    async (scenario) => {
      const result = await offline(EVAL_ROUTES, [
        ...scenario.args,
        "--dry-run",
        "--output",
        "json",
      ]);
      expect(result.exitCode, result.stderr).toBe(0);
      scenario.expect(parseStdoutJson<Record<string, any>>(result.stdout));
    },
  );

  test("task create --dry-run previews the online request and the dataset read", async () => {
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "task",
      "create",
      "--name",
      "qa-eval",
      "--target-id",
      "qwen-plus",
      "--scenario",
      "text-generation",
      "--dataset-id",
      "ds-1",
      "--dimension-ids",
      "101,102",
      "--system-prompt",
      "Be brief",
      "--model-params",
      '{"temperature":0.2}',
      "--concurrency",
      "4",
      "--samples-per-case",
      "3",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      api: string;
      data: { reqDTO: Record<string, any> };
      dataset: { api: string; data: unknown };
    }>(result.stdout);
    expect(data.api).toBe(TASK_API.create);
    expect(data.data.reqDTO).toMatchObject({
      taskName: "qa-eval",
      taskType: "GRADER",
      source: "EVALUATION",
      modelConfigList: [
        {
          modelId: "qwen-plus",
          predictConfig: { modelParam: '{"temperature":0.2}', systemMessage: "Be brief" },
        },
      ],
    });
    const { reqDTO } = data.data;
    expect(reqDTO.evaluationTaskConfig).toMatchObject({
      evalResultType: "ONLINE_INFERENCE",
      taskModeConfig: { mode: "ONLINE" },
      taskConcurrency: 4,
    });
    expect(reqDTO.evaluationTaskConfig.graderTaskConfig).toMatchObject({
      evalScenario: "text_generation",
      sampleFormat: "CHATML",
      evalTargetList: [{ targetCode: "target-qwen-plus", type: "model" }],
      dimensionList: [
        { configSource: "DIMENSION", dimensionCode: "101" },
        { configSource: "DIMENSION", dimensionCode: "102" },
      ],
      targetConcurrency: 4,
      evalTaskType: "TG",
      inferenceSampleCount: 3,
    });
    expect(reqDTO.evaluationTaskConfig.graderTaskConfig.evalSetList[0]).toMatchObject({
      source: "bailian_console",
      evalSetCode: "ds-1",
      fileName: "<datasetName>",
    });
    expect(data.dataset).toMatchObject({
      api: CONSOLE_DATASET_BY_ID_API,
      data: { input: { datasetId: "ds-1" } },
    });
  });

  test("task create --dry-run previews the OSS upload for --result-file", async () => {
    const resultFile = scratch("results.xlsx", "offline results");
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "task",
      "create",
      "--name",
      "offline",
      "--target-id",
      "qwen-plus",
      "--scenario",
      "text-generation",
      "--result-file",
      resultFile,
      "--dimension-config",
      '[{"type":"template","templateCode":"tt","templateParams":{"a":1}}]',
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      api: string;
      data: {
        reqDTO: {
          evaluationTaskConfig: {
            taskModeConfig: { mode: string };
            graderTaskConfig: { evalSetList: unknown[]; dimensionList: unknown[] };
          };
        };
      };
      upload: { api: string };
      file: string;
    }>(result.stdout);
    expect(data.api).toBe(TASK_API.create);
    expect(data.upload.api).toBe(OSS_POLICY_API);
    expect(data.file).toBe(resultFile);
    const { reqDTO } = data.data;
    expect(reqDTO.evaluationTaskConfig.taskModeConfig).toEqual({ mode: "OFFLINE" });
    expect(reqDTO.evaluationTaskConfig.graderTaskConfig.evalSetList[0]).toMatchObject({
      source: "user_upload",
      fileName: "results.xlsx",
    });
    expect(reqDTO.evaluationTaskConfig.graderTaskConfig.dimensionList).toEqual([
      { configSource: "TEMPLATE", dimensionCode: "tt", templateParams: { a: 1 } },
    ]);
  });

  test.each([
    {
      name: "a non-spreadsheet extension",
      file: () => scratch("results.jsonl", "{}"),
      message: /--result-file must be an \.xls \/ \.xlsx file; got .*\.jsonl/,
    },
    {
      name: "a missing file",
      file: () => join(scratchDirectory, "missing.xlsx"),
      message: /File not found: .*missing\.xlsx/,
    },
  ])("task create refuses --result-file with $name before any request", async (testCase) => {
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "task",
      "create",
      "--name",
      "offline",
      "--target-id",
      "qwen-plus",
      "--scenario",
      "text-generation",
      "--result-file",
      testCase.file(),
      "--dimension-ids",
      "1",
      "--dry-run",
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(testCase.message);
  });

  test.each([
    {
      name: "a non-array value",
      config: { a: "level/path" },
      message: /must be an array of non-empty strings/,
    },
    {
      name: "a numeric path",
      config: { a: [1] },
      message: /must contain only non-empty strings/,
    },
    {
      name: "a blank path",
      config: { a: ["  "] },
      message: /must contain only non-empty strings/,
    },
    {
      name: "an unselected key",
      config: { other: [] },
      message: /contains codes not selected by --benchmark-codes: other/,
    },
  ])("baseline create rejects benchmark-config with $name before any request", async (testCase) => {
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "baseline",
      "create",
      "--name",
      "b",
      "--target-id",
      "qwen-plus",
      "--scenario",
      "text-generation",
      "--benchmark-codes",
      "a",
      "--benchmark-config",
      JSON.stringify(testCase.config),
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(testCase.message);
    expect(result.stdout).toBe("");
  });

  test("task create --dry-run honours --config-file with flag precedence", async () => {
    const configPath = scratch(
      "task.json",
      JSON.stringify({
        name: "from-config",
        targetId: "qwen-plus",
        scenario: "text-generation",
        datasetId: "ds-1",
        dimensionIds: "101",
        samplesPerCase: 2,
      }),
    );
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "task",
      "create",
      "--name",
      "from-flag",
      "--config-file",
      configPath,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      data: {
        reqDTO: {
          taskName: string;
          evaluationTaskConfig: {
            graderTaskConfig: { inferenceSampleCount: number; dimensionList: unknown[] };
          };
        };
      };
    }>(result.stdout);
    expect(data.data.reqDTO.taskName).toBe("from-flag");
    expect(data.data.reqDTO.evaluationTaskConfig.graderTaskConfig.inferenceSampleCount).toBe(2);
    expect(data.data.reqDTO.evaluationTaskConfig.graderTaskConfig.dimensionList).toEqual([
      { configSource: "DIMENSION", dimensionCode: "101" },
    ]);
  });

  test("task create --dry-run accepts a config file as the only source of the required fields", async () => {
    const configPath = scratch(
      "task.json",
      JSON.stringify({
        name: "from-config",
        targetId: "qwen-plus",
        scenario: "text-generation",
        datasetId: "ds-1",
        dimensionIds: "101",
      }),
    );
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "task",
      "create",
      "--config-file",
      `@${configPath}`,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      data: { reqDTO: { taskName: string; modelConfigList: { modelId: string }[] } };
    }>(result.stdout);
    expect(data.data.reqDTO.taskName).toBe("from-config");
    expect(data.data.reqDTO.modelConfigList[0]!.modelId).toBe("qwen-plus");
  });

  test.each([
    { name: "concurrency above 20", patch: { concurrency: 21 }, flag: "--concurrency" },
    { name: "zero samples per case", patch: { samplesPerCase: 0 }, flag: "--samples-per-case" },
    { name: "a negative ranking ID", patch: { rankingId: -1 }, flag: "--ranking-id" },
    { name: "a zero dimension ID", patch: { dimensionIds: [0] }, flag: "--dimension-ids" },
    { name: "a non-numeric dimension ID", patch: { dimensionIds: ["x"] }, flag: "--dimension-ids" },
  ])("task create rejects config-file with $name before any request", async (testCase) => {
    const configPath = scratch(
      "invalid-task.json",
      JSON.stringify({
        name: "from-config",
        targetId: "qwen-plus",
        scenario: "text-generation",
        datasetId: "ds-1",
        dimensionIds: [1],
        ...testCase.patch,
      }),
    );
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "task",
      "create",
      "--config-file",
      configPath,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toContain(testCase.flag);
    expect(result.stdout).toBe("");
  });

  test("task create uses scenario concurrency defaults and explicit overrides", async () => {
    const scenarios = [
      { scenario: "text-to-image", concurrency: undefined, expected: 3 },
      { scenario: "image-to-video-first-frame", concurrency: undefined, expected: 1 },
      { scenario: "image-to-video-first-frame", concurrency: "5", expected: 5 },
    ];
    for (const testCase of scenarios) {
      const result = await offline(EVAL_ROUTES, [
        "eval",
        "task",
        "create",
        "--name",
        "qa",
        "--target-id",
        "qwen-plus",
        "--scenario",
        testCase.scenario,
        "--dataset-id",
        "ds-1",
        "--dimension-ids",
        "1",
        ...(testCase.concurrency ? ["--concurrency", testCase.concurrency] : []),
        "--dry-run",
        "--output",
        "json",
      ]);
      expect(result.exitCode, result.stderr).toBe(0);
      const data = parseStdoutJson<Record<string, any>>(result.stdout);
      expect(data.data.reqDTO.evaluationTaskConfig.taskConcurrency).toBe(testCase.expected);
      expect(data.data.reqDTO.evaluationTaskConfig.graderTaskConfig.targetConcurrency).toBe(
        testCase.expected,
      );
    }
  });

  test("baseline create --dry-run accepts config-only input and explicit flag overrides", async () => {
    const configPath = scratch(
      "baseline.json",
      JSON.stringify({
        name: "from-config",
        targetId: "config-model",
        scenario: "text-generation",
        benchmarkCodes: "a,b",
        benchmarkConfig: { a: ["level/path"] },
        samplePercent: 10,
        concurrency: 4,
      }),
    );
    const configOnly = await offline(EVAL_ROUTES, [
      "eval",
      "baseline",
      "create",
      "--config-file",
      configPath,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(configOnly.exitCode, configOnly.stderr).toBe(0);
    const configPreview = parseStdoutJson<Record<string, any>>(configOnly.stdout);
    expect(configPreview.data.reqDTO.taskName).toBe("from-config");
    expect(
      configPreview.data.reqDTO.evaluationTaskConfig.benchmarkConfig.evalTargetList[0].config
        .modelConfig.modelId,
    ).toBe("config-model");
    expect(configPreview.data.reqDTO.evaluationTaskConfig.benchmarkConfig).toMatchObject({
      samplePercent: 10,
      targetConcurrency: 4,
    });

    const overridden = await offline(EVAL_ROUTES, [
      "eval",
      "baseline",
      "create",
      "--config-file",
      configPath,
      "--name",
      "from-flag",
      "--target-id",
      "flag-model",
      "--sample-percent",
      "30",
      "--concurrency",
      "6",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(overridden.exitCode, overridden.stderr).toBe(0);
    const overriddenPreview = parseStdoutJson<Record<string, any>>(overridden.stdout);
    expect(overriddenPreview.data.reqDTO.taskName).toBe("from-flag");
    expect(
      overriddenPreview.data.reqDTO.evaluationTaskConfig.benchmarkConfig.evalTargetList[0].config
        .modelConfig.modelId,
    ).toBe("flag-model");
    expect(overriddenPreview.data.reqDTO.evaluationTaskConfig.benchmarkConfig).toMatchObject({
      samplePercent: 30,
      targetConcurrency: 6,
    });
  });

  test("baseline create rejects a damaged config file before any request", async () => {
    const configPath = scratch("broken-baseline.json", "{oops");
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "baseline",
      "create",
      "--config-file",
      configPath,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /--config-file is not valid JSON\/YAML/,
    );
    expect(result.stdout).toBe("");
  });

  test("task create --dry-run --workspace-id previews without resolving the tenant", async () => {
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "task",
      "create",
      "--name",
      "qa",
      "--target-id",
      "qwen-plus",
      "--scenario",
      "text-generation",
      "--dataset-id",
      "ds-1",
      "--dimension-ids",
      "1",
      "--console-region",
      "ap-southeast-1",
      "--console-site",
      "international",
      "--workspace-id",
      "ws-1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      consoleRegion: string;
      consoleSite: string;
      data: { reqDTO: Record<string, unknown> };
    }>(result.stdout);
    expect(data.consoleRegion).toBe("ap-southeast-1");
    expect(data.consoleSite).toBe("international");
    expect(data.data.reqDTO).not.toHaveProperty("WorkspaceId");
  });

  test("dimension get --dry-run carries WorkspaceId on every grader request", async () => {
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "dimension",
      "get",
      "--dimension-id",
      "1",
      "--version-number",
      "2",
      "--workspace-id",
      "ws-1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      steps: { api: string; data: { WorkspaceId?: string; reqDTO?: Record<string, unknown> } }[];
    }>(result.stdout);
    expect(data.steps.map((step) => step.api)).toEqual([GRADER_API.get, GRADER_API.listVersions]);
    expect(data.steps[0]!.data).toEqual({ id: 1, WorkspaceId: "ws-1" });
    expect(data.steps[1]!.data.reqDTO).toEqual({
      groupCode: "<groupCode of the dimension>",
      pageNum: 1,
      pageSize: 100,
    });
    expect(data.steps[1]!.data.WorkspaceId).toBe("ws-1");
  });

  test("dimension create --dry-run carries WorkspaceId like the runtime request", async () => {
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "dimension",
      "create",
      "--type",
      "manual",
      "--name",
      "m",
      "--pass-labels",
      "Pass",
      "--fail-labels",
      "Fail",
      "--workspace-id",
      "ws-1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{ api: string; data: { WorkspaceId: string; reqDTO: unknown } }>(
      result.stdout,
    );
    expect(data.api).toBe(GRADER_API.createGroup);
    expect(data.data.WorkspaceId).toBe("ws-1");
  });

  test("ranking create --dry-run reads every dimension before saving", async () => {
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "ranking",
      "create",
      "--name",
      "r",
      "--dimension-ids",
      "1,2",
      "--task-ids",
      "3",
      "--description",
      "d",
      "--workspace-id",
      "ws-1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{ steps: { api: string; data: Record<string, unknown> }[] }>(
      result.stdout,
    );
    expect(data.steps.map((step) => step.api)).toEqual([
      GRADER_API.get,
      GRADER_API.get,
      RANKING_API.save,
    ]);
    expect(data.steps[1]!.data).toEqual({ id: 2, WorkspaceId: "ws-1" });
    expect(data.steps[2]!.data.reqDTO).toEqual({
      name: "r",
      description: "d",
      dimensionIds: [1, 2],
      dimensionGroupCodes: ["<groupCode of dimension 1>", "<groupCode of dimension 2>"],
      taskIds: [3],
    });
  });

  test("ranking create --dry-run dedupes dimension IDs", async () => {
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "ranking",
      "create",
      "--name",
      "r",
      "--dimension-ids",
      "1,1",
      "--dry-run",
      "--output",
      "json",
    ]);
    const data = parseStdoutJson<{ steps: { data: { reqDTO: { dimensionIds: number[] } } }[] }>(
      result.stdout,
    );
    expect(data.steps.at(-1)!.data.reqDTO.dimensionIds).toEqual([1]);
  });

  test("annotation import --dry-run plans one request per row, sent in order", async () => {
    const labelsPath = scratch(
      "labels.jsonl",
      '{"case_code":"c1","labels":{"k":"Pass"}}\n{"case_code":"c2","labels":{"k":"Fail"}}\n',
    );
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "annotation",
      "import",
      "--file",
      labelsPath,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      steps: { data: { reqDTO: { code: string } } }[];
    }>(result.stdout);
    expect(data.steps.map((step) => step.data.reqDTO.code)).toEqual(["c1", "c2"]);
    expect(data).not.toHaveProperty("concurrency");
  });

  test("annotation import rejects the removed --concurrency flag", async () => {
    const labelsPath = scratch("labels.jsonl", '{"case_code":"c1","labels":{"k":"Pass"}}\n');
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "annotation",
      "import",
      "--file",
      labelsPath,
      "--concurrency",
      "4",
      "--dry-run",
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/Unknown flag .*--concurrency/);
  });

  test("dimension test --dry-run uses the saved config or the ad-hoc one", async () => {
    const samplesPath = scratch("samples.jsonl", '{"question":"hi"}\n');
    const configPath = scratch("grader.yaml", "model: qwen-plus\n");
    const adHoc = await offline(EVAL_ROUTES, [
      "eval",
      "dimension",
      "test",
      "--type",
      "llm-score",
      "--config-file",
      configPath,
      "--samples",
      samplesPath,
      "--interval",
      "1",
      "--poll-timeout",
      "5",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(adHoc.exitCode, adHoc.stderr).toBe(0);
    const adHocData = parseStdoutJson<{
      steps: { api: string; data: { reqDTO: unknown } }[];
      interval: number;
      pollTimeout: number;
    }>(adHoc.stdout);
    expect(adHocData.steps.map((step) => step.api)).toEqual([
      GRADER_API.execute,
      GRADER_API.execute,
    ]);
    expect(adHocData.steps[0]!.data.reqDTO).toEqual({
      graderType: "score_model",
      graderConfig: { model: "qwen-plus" },
      inputs: [{ sampleFormat: "CHATML", question: "hi" }],
      enableAsync: true,
    });
    expect(adHocData.interval).toBe(1);
    expect(adHocData.pollTimeout).toBe(5);

    const saved = await offline(EVAL_ROUTES, [
      "eval",
      "dimension",
      "test",
      "--dimension-id",
      "9",
      "--samples",
      samplesPath,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(saved.exitCode, saved.stderr).toBe(0);
    const savedData = parseStdoutJson<{
      steps: { api: string; data: { reqDTO: Record<string, unknown> } }[];
    }>(saved.stdout);
    expect(savedData.steps.map((step) => step.api)).toEqual([
      GRADER_API.get,
      GRADER_API.execute,
      GRADER_API.execute,
    ]);
    expect(savedData.steps[1]!.data.reqDTO.graderType).toBe("<detail.graderType>");
    expect(savedData.steps[1]!.data.reqDTO.graderConfig).toBe("<detail.graderConfig>");
  });

  test("dimension test rejects both sources before auth", async () => {
    const result = await offline(EVAL_ROUTES, [
      "eval",
      "dimension",
      "test",
      "--dimension-id",
      "1",
      "--type",
      "llm-score",
      "--config-file",
      "{}",
      "--samples",
      "./s.jsonl",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
  });

  test("dataset create --dry-run previews the upload and the create request", async () => {
    const result = await offline(DATASET_EVAL_ROUTES, [
      "dataset",
      "create",
      "--name",
      "qa",
      "--schema",
      "eval-chatml",
      "--file",
      "/tmp/evaluation.jsonl",
      "--publish",
      "--description",
      "d",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      action: string;
      steps: { api: string; data: Record<string, unknown>; upload?: unknown }[];
    }>(result.stdout);
    expect(data.action).toBe("dataset.create");
    expect(data.steps[0]).toMatchObject({
      api: CONSOLE_DATASET_OSS_POLICY_API,
      data: {},
      upload: {
        file: "/tmp/evaluation.jsonl",
        key: "<policy.dir>copus-train-<timestamp>-evaluation.jsonl",
      },
    });
    expect(data.steps[1]).toMatchObject({
      api: CONSOLE_DATASET_CREATE_API,
      data: {
        input: {
          name: "qa",
          description: "d",
          datasetGroupType: 17,
          releaseAfterImport: true,
          dataSourceType: 0,
          importFileList: [{ fileName: "evaluation.jsonl", fileKey: "<fileKey after OSS upload>" }],
          sampleFormat: "chatml",
        },
      },
    });
  });

  test("dataset create --dry-run without --publish keeps the version as a draft", async () => {
    const result = await offline(DATASET_EVAL_ROUTES, [
      "dataset",
      "create",
      "--name",
      "qa",
      "--schema",
      "eval-vision",
      "--file",
      "/tmp/vision.zip",
      "--dry-run",
      "--output",
      "json",
    ]);
    const data = parseStdoutJson<{ steps: { data: { input: Record<string, unknown> } }[] }>(
      result.stdout,
    );
    expect(data.steps[1]!.data.input).toMatchObject({
      datasetGroupType: 18,
      releaseAfterImport: false,
    });
    expect(data.steps[1]!.data.input.sampleFormat).toBeUndefined();
  });

  test("dataset publish --dry-run previews the release call", async () => {
    const result = await offline(DATASET_EVAL_ROUTES, [
      "dataset",
      "publish",
      "--dataset-id",
      "ds-1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{ action: string; api: string; data: unknown }>(result.stdout);
    expect(data).toMatchObject({
      action: "dataset.publish",
      api: CONSOLE_DATASET_RELEASE_API,
      data: { input: { datasetId: "ds-1" } },
    });
  });

  test("dataset validate --schema eval-chatml accepts a reference-answered JSONL offline", async () => {
    const validPath = scratch(
      "ok.jsonl",
      '{"messages":[{"role":"user","content":"q"},{"role":"assistant","content":"a"}]}\n',
    );
    const result = await offline(DATASET_EVAL_ROUTES, [
      "dataset",
      "validate",
      "--file",
      validPath,
      "--schema",
      "eval-chatml",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(
      parseStdoutJson<{ valid: boolean; stats: { totalRecords: number } }>(result.stdout),
    ).toMatchObject({ valid: true, stats: { totalRecords: 1 } });
  });

  test("dataset validate --schema eval-chatml reports a missing messages array", async () => {
    const invalidPath = scratch("no-messages.jsonl", '{"question":"hi"}\n');
    const result = await offline(DATASET_EVAL_ROUTES, [
      "dataset",
      "validate",
      "--file",
      invalidPath,
      "--schema",
      "eval-chatml",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(1);
    const data = parseStdoutJson<{ valid: boolean; errors: { code: string; line: number }[] }>(
      result.stdout,
    );
    expect(data.valid).toBe(false);
    expect(data.errors[0]).toMatchObject({ code: "INVALID_MESSAGES", line: 1 });
    expect(JSON.parse(result.stderr).error.message).toBe("Dataset validation failed: 1 error(s).");
  });

  test("dataset validate --schema eval-chatml refuses a last user turn", async () => {
    const invalidPath = scratch(
      "user-last.jsonl",
      '{"messages":[{"role":"assistant","content":"a"},{"role":"user","content":"q"}]}\n',
    );
    const result = await offline(DATASET_EVAL_ROUTES, [
      "dataset",
      "validate",
      "--file",
      invalidPath,
      "--schema",
      "eval-chatml",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(parseStdoutJson<{ errors: { code: string }[] }>(result.stdout).errors[0]!.code).toBe(
      "LAST_MESSAGE_NOT_ASSISTANT",
    );
  });

  test.each(HIGH_RISK_PATHS)("$path without --yes requires confirmation (exit 7)", async (path) => {
    const argsByPath: Record<string, string[]> = {
      "eval task create": [
        "--name",
        "qa",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--dataset-id",
        "ds-1",
        "--dimension-ids",
        "1",
      ],
      "eval task abort": ["--task-id", "7"],
      "eval task delete": ["--task-id", "7"],
      "eval task dimension remove": ["--task-id", "7", "--dimension-ids", "1"],
      "eval baseline create": [
        "--name",
        "b",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--benchmark-codes",
        "a",
      ],
      "eval case save-dataset": ["--task-id", "7", "--name", "ds"],
      "eval annotation import": [
        "--file",
        scratch("labels.jsonl", '{"case_code":"c1","labels":{"k":"Pass"}}\n'),
      ],
      "eval bucket apply": [
        "--task-id",
        "7",
        "--config-file",
        '{"buckets":[{"bucketName":"low","conditions":[{"dimensionKey":"d","operator":"FAIL"}]}]}',
      ],
      "eval bucket clear": ["--bucket-config-code", "bc-1"],
      "eval dimension delete": ["--dimension-id", "1"],
      "eval dimension version restore": ["--dimension-id", "1", "--version-number", "2"],
      "eval ranking delete": ["--ranking-id", "5"],
      "eval ranking task remove": ["--ranking-id", "5", "--task-ids", "7"],
    };
    const result = await offline(EVAL_ROUTES, [
      ...path.split(" "),
      ...argsByPath[path]!,
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(7);
    const error = JSON.parse(result.stderr).error;
    expect(error.type).toBe("requires_confirmation");
    expect(error.hint).toContain("--yes");
  });

  test.each(HIGH_RISK_PATHS)("$path --dry-run needs no --yes and sends nothing", async (path) => {
    const argsByPath: Record<string, string[]> = {
      "eval task create": [
        "--name",
        "qa",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--dataset-id",
        "ds-1",
        "--dimension-ids",
        "1",
      ],
      "eval task abort": ["--task-id", "7"],
      "eval task delete": ["--task-id", "7"],
      "eval task dimension remove": ["--task-id", "7", "--dimension-ids", "1"],
      "eval baseline create": [
        "--name",
        "b",
        "--target-id",
        "qwen-plus",
        "--scenario",
        "text-generation",
        "--benchmark-codes",
        "a",
      ],
      "eval case save-dataset": ["--task-id", "7", "--name", "ds"],
      "eval annotation import": [
        "--file",
        scratch("dry-labels.jsonl", '{"case_code":"c1","labels":{"k":"Pass"}}\n'),
      ],
      "eval bucket apply": [
        "--task-id",
        "7",
        "--config-file",
        '{"buckets":[{"bucketName":"low","conditions":[{"dimensionKey":"d","operator":"FAIL"}]}]}',
      ],
      "eval bucket clear": ["--bucket-config-code", "bc-1"],
      "eval dimension delete": ["--dimension-id", "1"],
      "eval dimension version restore": ["--dimension-id", "1", "--version-number", "2"],
      "eval ranking delete": ["--ranking-id", "5"],
      "eval ranking task remove": ["--ranking-id", "5", "--task-ids", "7"],
    };
    const result = await offline(EVAL_ROUTES, [
      ...path.split(" "),
      ...argsByPath[path]!,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Mocked console: request payloads, read-then-write planning, polling, unwrapping
// ---------------------------------------------------------------------------

describe("e2e: eval mocked console", () => {
  let isolated: ReturnType<typeof buildIsolatedCliEnv>;
  let scratchDirectory: string;

  beforeEach(() => {
    isolated = buildIsolatedCliEnv({ overrides: offlineEnvironment });
    writeConfig(isolated.env.BAILIAN_CONFIG_DIR!, {
      language: "en-US",
      telemetry: false,
      access_token: "test-console-token",
    });
    scratchDirectory = mkdtempSync(join(tmpdir(), "eval-e2e-mock-"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    isolated.dispose();
    rmSync(scratchDirectory, { recursive: true, force: true });
  });

  function run(args: string[]) {
    return runCommandInProcess(EVAL_ROUTES, args, { ...isolated.env, ...offlineEnvironment });
  }

  function scratch(name: string, content: string): string {
    const filePath = join(scratchDirectory, name);
    writeFileSync(filePath, content);
    return filePath;
  }

  function createTask(targetId: string) {
    return run([
      "eval",
      "task",
      "create",
      "--name",
      "qa",
      "--target-id",
      targetId,
      "--scenario",
      "text-generation",
      "--dataset-id",
      "ds-1",
      "--dimension-ids",
      "1",
      "--yes",
      "--output",
      "json",
    ]);
  }

  const finishedBucketTask = {
    id: 7,
    taskType: "GRADER",
    status: "FINISH",
    evaluationTaskConfig: {
      graderTaskConfig: { evalTargetList: [{ targetCode: "target-m" }] },
    },
  };

  function applyBucket(extraArgs: string[] = []) {
    return run([
      "eval",
      "bucket",
      "apply",
      "--task-id",
      "7",
      "--config-file",
      '{"buckets":[{"bucketName":"low","conditions":[{"dimensionKey":"d","operator":"FAIL"}]}]}',
      "--yes",
      ...extraArgs,
      "--output",
      "json",
    ]);
  }

  // Parsed inside run(): the console credential is needed to get there, yet no request is sent.
  const runtimeValidationCases: {
    name: string;
    routes: E2eRouteExports;
    args: () => string[];
    exitCode: number;
    message: RegExp;
  }[] = [
    {
      name: "annotation set requires an object",
      routes: EVAL_ROUTES,
      args: () => ["eval", "annotation", "set", "--case-code", "c", "--labels", "[1]"],
      exitCode: 2,
      message: /--labels must be a JSON\/YAML object/,
    },
    {
      name: "ranking get requires an array filter",
      routes: EVAL_ROUTES,
      args: () => ["eval", "ranking", "get", "--ranking-id", "1", "--filters", '{"a":1}'],
      exitCode: 2,
      message: /--filters must be a JSON\/YAML array/,
    },
    {
      name: "ranking list rejects non-numeric dimension IDs",
      routes: EVAL_ROUTES,
      args: () => ["eval", "ranking", "list", "--dimension-ids", "x"],
      exitCode: 2,
      message: /--dimension-ids must be a positive integer ID/,
    },
    {
      name: "bucket apply rejects a BETWEEN operator in the sample view",
      routes: EVAL_ROUTES,
      args: () => [
        "eval",
        "bucket",
        "apply",
        "--task-id",
        "1",
        "--config-file",
        scratch(
          "between.json",
          JSON.stringify({
            buckets: [
              {
                bucketName: "low",
                conditions: [{ dimensionKey: "d", operator: "BETWEEN", min: 0, max: 1 }],
              },
            ],
          }),
        ),
        "--yes",
      ],
      exitCode: 2,
      message: /operator must be PASS\|FAIL in the sample view/,
    },
    {
      name: "bucket apply reports a missing config file",
      routes: EVAL_ROUTES,
      args: () => [
        "eval",
        "bucket",
        "apply",
        "--task-id",
        "1",
        "--config-file",
        join(scratchDirectory, "missing.json"),
        "--yes",
      ],
      exitCode: 1,
      message: /Cannot read --config-file: ENOENT/,
    },
    {
      name: "dataset create refuses a file that fails the local validation",
      routes: DATASET_EVAL_ROUTES,
      args: () => [
        "dataset",
        "create",
        "--name",
        "qa",
        "--schema",
        "eval-chatml",
        "--file",
        scratch("bad.jsonl", "not json\n"),
      ],
      exitCode: 1,
      message: /Local validation failed with 1 error\(s\)/,
    },
  ];

  test.each(runtimeValidationCases)("$name stops before any request", async (scenario) => {
    const requests = mockConsole({});
    const result = await runCommandInProcess(
      scenario.routes,
      [...scenario.args(), "--output", "json"],
      { ...isolated.env, ...offlineEnvironment },
    );
    expect(result.exitCode, result.stderr).toBe(scenario.exitCode);
    expect(JSON.parse(result.stderr).error.message).toMatch(scenario.message);
    expect(requests).toHaveLength(0);
  });

  test("task get sends one request and prints the task detail", async () => {
    const requests = mockConsole({ [TASK_API.get]: { id: 7, taskName: "qa", status: "FINISH" } });
    const result = await run(["eval", "task", "get", "--task-id", "7", "--output", "json"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ Api: TASK_API.get, Data: { reqDTO: { id: 7 } } });
    expect(parseStdoutJson(result.stdout)).toEqual({ id: 7, taskName: "qa", status: "FINISH" });
  });

  test("task get --follow polls until a terminal status", async () => {
    const requests = mockConsoleWith((request, index) => {
      expect(request.Api).toBe(TASK_API.get);
      return { id: 7, status: index === 0 ? "RUNNING" : "FINISH" };
    });
    const result = await run([
      "eval",
      "task",
      "get",
      "--task-id",
      "7",
      "--follow",
      "--interval",
      "1",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests).toHaveLength(2);
    expect(parseStdoutJson<{ status: string }>(result.stdout).status).toBe("FINISH");
  }, 10_000);

  test("task get --follow exits 5 when the budget runs out", async () => {
    const requests = mockConsole({ [TASK_API.get]: { id: 7, status: "RUNNING" } });
    const result = await run([
      "eval",
      "task",
      "get",
      "--task-id",
      "7",
      "--follow",
      "--interval",
      "1",
      "--poll-timeout",
      "1",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(5);
    expect(JSON.parse(result.stderr).error.message).toMatch(/did not reach a terminal status/);
    // The first read is not terminal; the budget expires before the first sleep completes.
    expect(requests.length).toBeGreaterThanOrEqual(1);
  }, 10_000);

  test("task get --follow treats MARKING as terminal", async () => {
    mockConsole({ [TASK_API.get]: { id: 7, status: "MARKING" } });
    const result = await run([
      "eval",
      "task",
      "get",
      "--task-id",
      "7",
      "--follow",
      "--interval",
      "1",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson<{ status: string }>(result.stdout).status).toBe("MARKING");
  });

  test("task get surfaces a missing task as exit 1", async () => {
    mockConsole({ [TASK_API.get]: null });
    const result = await run(["eval", "task", "get", "--task-id", "7", "--output", "json"]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stderr).error.message).toMatch(/Task 7 was not found/);
  });

  test("dimension get --version-number returns the requested detail and the selected version", async () => {
    const requests = mockConsole({
      [GRADER_API.get]: { dimensionId: 1, groupCode: "g-1", graderType: "score_model" },
      [GRADER_API.listVersions]: {
        data: [
          { dimensionId: 1, version: 1 },
          { dimensionId: 2, version: 2, graderConfig: { prompt: "v2" } },
        ],
        totalCount: 2,
      },
    });
    const result = await run([
      "eval",
      "dimension",
      "get",
      "--dimension-id",
      "1",
      "--version-number",
      "2",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests.map((request) => request.Api)).toEqual([
      GRADER_API.get,
      GRADER_API.listVersions,
    ]);
    expect(requests[1]!.Data.reqDTO).toEqual({ groupCode: "g-1", pageNum: 1, pageSize: 100 });
    const data = parseStdoutJson<{
      requested: { dimensionId: number };
      version: { dimensionId: number; graderConfig: unknown };
    }>(result.stdout);
    expect(data.requested.dimensionId).toBe(1);
    expect(data.version).toEqual({ dimensionId: 2, version: 2, graderConfig: { prompt: "v2" } });
  });

  test("dimension get --version-number fails when the version does not exist", async () => {
    mockConsole({
      [GRADER_API.get]: { dimensionId: 1, groupCode: "g-1" },
      [GRADER_API.listVersions]: { data: [{ dimensionId: 1, version: 1 }] },
    });
    const result = await run([
      "eval",
      "dimension",
      "get",
      "--dimension-id",
      "1",
      "--version-number",
      "9",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /Version 9 of dimension group g-1 was not found/,
    );
  });

  test("dimension update reads the draft but does not rename when config-file is missing", async () => {
    const requests = mockConsole({
      [GRADER_API.get]: { dimensionId: 9, groupCode: "g-1" },
      [GRADER_API.listVersions]: {
        data: [{ dimensionId: 10, status: "DRAFT", graderConfig: {} }],
      },
    });
    const result = await run([
      "eval",
      "dimension",
      "update",
      "--dimension-id",
      "9",
      "--name",
      "renamed",
      "--config-file",
      join(scratchDirectory, "missing-grader.json"),
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stderr).error.message).toMatch(/Cannot read --config-file: ENOENT/);
    expect(requests.map((request) => request.Api)).toEqual([
      GRADER_API.get,
      GRADER_API.listVersions,
    ]);
    expect(result.stdout).toBe("");
  });

  test("dimension test runs the async grader until Complete", async () => {
    const configPath = scratch(
      "grader.json",
      JSON.stringify({ model: "qwen-plus", prompt: "judge" }),
    );
    const samplesPath = scratch("samples.jsonl", '{"question":"hi"}\n');
    const requests = mockConsoleWith((request, index) => {
      expect(request.Api).toBe(GRADER_API.execute);
      return index === 0
        ? { asyncTaskId: "at-1", asyncTaskStatus: "Running" }
        : {
            asyncTaskId: "at-1",
            asyncTaskStatus: "Complete",
            success: true,
            data: { results: [] },
          };
    });
    const result = await run([
      "eval",
      "dimension",
      "test",
      "--type",
      "llm-score",
      "--config-file",
      configPath,
      "--samples",
      samplesPath,
      "--interval",
      "1",
      "--poll-timeout",
      "10",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests[0]!.Data.reqDTO).toEqual({
      graderType: "score_model",
      graderConfig: { model: "qwen-plus", prompt: "judge" },
      inputs: [{ sampleFormat: "CHATML", question: "hi" }],
      enableAsync: true,
    });
    expect(requests[1]!.Data.reqDTO).toEqual({ asyncTaskId: "at-1" });
    expect(parseStdoutJson<{ asyncTaskStatus: string }>(result.stdout).asyncTaskStatus).toBe(
      "Complete",
    );
  }, 10_000);

  test("dimension test surfaces a failed async task", async () => {
    const samplesPath = scratch("samples.jsonl", '{"question":"hi"}\n');
    const configPath = scratch("grader.json", "{}");
    mockConsoleWith((_request, index) =>
      index === 0
        ? { asyncTaskId: "at-1", asyncTaskStatus: "Running" }
        : {
            asyncTaskId: "at-1",
            asyncTaskStatus: "Complete",
            success: false,
            message: "judge model rejected the input",
          },
    );
    const result = await run([
      "eval",
      "dimension",
      "test",
      "--type",
      "llm-score",
      "--config-file",
      configPath,
      "--samples",
      samplesPath,
      "--interval",
      "1",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /Async task failed: judge model rejected the input/,
    );
  }, 10_000);

  test("dimension get without a usable graderConfig is refused for trial runs", async () => {
    const samplesPath = scratch("samples.jsonl", '{"question":"hi"}\n');
    mockConsole({
      [GRADER_API.get]: { dimensionId: 9, graderType: "rule_script", graderConfig: "broken" },
    });
    const result = await run([
      "eval",
      "dimension",
      "test",
      "--dimension-id",
      "9",
      "--samples",
      samplesPath,
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /Dimension 9 has no usable graderConfig/,
    );
  });

  test("task abort without --yes stops at the confirmation gate", async () => {
    const requests = mockConsole({ [TASK_API.get]: { id: 7, status: "RUNNING" } });
    const result = await run(["eval", "task", "abort", "--task-id", "7", "--output", "json"]);
    expect(result.exitCode, result.stderr).toBe(7);
    expect(JSON.parse(result.stderr).error.type).toBe("requires_confirmation");
    expect(requests).toHaveLength(0);
  });

  test("task abort refuses a WAITING task before sending the abort", async () => {
    const requests = mockConsole({ [TASK_API.get]: { id: 7, status: "WAITING" } });
    const result = await run([
      "eval",
      "task",
      "abort",
      "--task-id",
      "7",
      "--yes",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(/WAITING status cannot be aborted/);
    expect(requests.map((request) => request.Api)).toEqual([TASK_API.get]);
  });

  test("task abort --yes reads the status then aborts a running task", async () => {
    const requests = mockConsole({
      [TASK_API.get]: { id: 7, status: "RUNNING" },
      [TASK_API.abort]: { result: true },
    });
    const result = await run([
      "eval",
      "task",
      "abort",
      "--task-id",
      "7",
      "--yes",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests.map((request) => request.Api)).toEqual([TASK_API.get, TASK_API.abort]);
    expect(payloadOf(requests[1]!)).toEqual({ reqDTO: { id: 7 } });
    expect(parseStdoutJson(result.stdout)).toEqual({ result: true });
  });

  test("task delete --yes refuses a running task", async () => {
    const requests = mockConsole({ [TASK_API.get]: { id: 7, status: "RUNNING" } });
    const result = await run([
      "eval",
      "task",
      "delete",
      "--task-id",
      "7",
      "--yes",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(/current status is RUNNING/);
    expect(requests.map((request) => request.Api)).toEqual([TASK_API.get]);
  });

  test("task delete --yes deletes a finished task", async () => {
    const requests = mockConsole({
      [TASK_API.get]: { id: 7, status: "FINISH" },
      [TASK_API.delete]: { result: true },
    });
    const result = await run([
      "eval",
      "task",
      "delete",
      "--task-id",
      "7",
      "--yes",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests.map((request) => request.Api)).toEqual([TASK_API.get, TASK_API.delete]);
  });

  test("task rename sends the new name", async () => {
    const requests = mockConsole({ [TASK_API.updateName]: { result: true } });
    const result = await run([
      "eval",
      "task",
      "rename",
      "--task-id",
      "7",
      "--name",
      "qa-v2",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.Api).toBe(TASK_API.updateName);
    expect(payloadOf(requests[0]!)).toEqual({ reqDTO: { id: 7, taskName: "qa-v2" } });
  });

  test("case export refuses legacy baseline tasks", async () => {
    const requests = mockConsole({
      [TASK_API.get]: { id: 7, taskType: "BENCHMARK_LEADERBOARD_V2", status: "FINISH" },
    });
    const result = await run([
      "eval",
      "case",
      "export",
      "--task-id",
      "7",
      "--eval-target-code",
      "target-m",
      "--out",
      join(scratchDirectory, "out.xlsx"),
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /Legacy baseline tasks do not support export/,
    );
    expect(requests.map((request) => request.Api)).toEqual([TASK_API.get]);
  });

  test("case export refuses a WAITING task", async () => {
    mockConsole({ [TASK_API.get]: { id: 7, taskType: "GRADER", status: "WAITING" } });
    const result = await run([
      "eval",
      "case",
      "export",
      "--task-id",
      "7",
      "--eval-target-code",
      "target-m",
      "--out",
      join(scratchDirectory, "out.xlsx"),
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(/WAITING/);
  });

  test("case export refuses an XLSX download when --format jsonl was requested", async () => {
    const download = vi.spyOn(globalThis, "fetch");
    let downloadIndex = 0;
    const requests = mockConsoleWith((request) => {
      if (request.Api === TASK_API.get) {
        return { id: 7, taskType: "GRADER_BENCHMARK", status: "FINISH" };
      }
      expect(request.Api).toBe(TASK_API.download);
      downloadIndex += 1;
      return downloadIndex === 1
        ? { asyncTaskId: "at-1", asyncTaskStatus: "Running" }
        : {
            asyncTaskId: "at-1",
            asyncTaskStatus: "Complete",
            downloadUrl: "https://oss.example.test/eval_report_t-7_1.xlsx?sig=1",
          };
    });
    const out = join(scratchDirectory, "out.jsonl");
    const result = await run([
      "eval",
      "case",
      "export",
      "--task-id",
      "7",
      "--eval-target-code",
      "target-m",
      "--out",
      out,
      "--format",
      "jsonl",
      "--interval",
      "1",
      "--poll-timeout",
      "10",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /produced a \.xlsx file .* --format jsonl .* re-run with --format xlsx/,
    );
    expect(requests.some((request) => request.Api === TASK_API.get)).toBe(true);
    expect(download).not.toHaveBeenCalled();
    expect(existsSync(out)).toBe(false);
  });

  test("aggregate views refuse a task sampled once per question before the report request", async () => {
    const singleSample = {
      id: 7,
      taskType: "GRADER",
      status: "FINISH",
      evaluationTaskConfig: {
        graderTaskConfig: { inferenceSampleCount: 1, evalTargetList: [{ targetCode: "target-m" }] },
      },
    };
    const requests = mockConsole({ [TASK_API.get]: singleSample });
    const listed = await run([
      "eval",
      "case",
      "list",
      "--task-id",
      "7",
      "--view",
      "aggregate",
      "--output",
      "json",
    ]);
    expect(listed.exitCode, listed.stderr).toBe(2);
    expect(JSON.parse(listed.stderr).error.message).toMatch(/--samples-per-case greater than 1/);
    const bucket = await run([
      "eval",
      "bucket",
      "apply",
      "--task-id",
      "7",
      "--config-file",
      JSON.stringify({
        buckets: [
          {
            bucketName: "low",
            conditions: [{ dimensionKey: "d", operator: "BETWEEN", min: 0, max: 2 }],
          },
        ],
      }),
      "--view",
      "aggregate",
      "--k",
      "2",
      "--yes",
      "--output",
      "json",
    ]);
    expect(bucket.exitCode, bucket.stderr).toBe(2);
    expect(JSON.parse(bucket.stderr).error.message).toMatch(/--samples-per-case greater than 1/);
    expect(requests.map((request) => request.Api)).toEqual([TASK_API.get, TASK_API.get]);
  });

  test("aggregate views refuse --k above the task's samples per case", async () => {
    mockConsole({
      [TASK_API.get]: {
        id: 7,
        taskType: "GRADER",
        status: "FINISH",
        evaluationTaskConfig: {
          graderTaskConfig: {
            inferenceSampleCount: 2,
            evalTargetList: [{ targetCode: "target-m" }],
          },
        },
      },
    });
    const result = await run([
      "eval",
      "case",
      "list",
      "--task-id",
      "7",
      "--view",
      "aggregate",
      "--k",
      "3",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /--k must not exceed the task's samples per case \(2\)/,
    );
  });

  test("bucket apply rejects an initially EXPIRED config without success output", async () => {
    const requests = mockConsoleWith((request) => {
      if (request.Api === TASK_API.get) return finishedBucketTask;
      if (request.Api === TASK_API.applyBucket) {
        return { bucketConfigCode: "bc-1", status: "EXPIRED", failureMessage: "already expired" };
      }
      throw new Error(`Unexpected console API: ${request.Api}`);
    });
    const result = await applyBucket();
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /Bucket apply expired: already expired/,
    );
    expect(result.stdout).toBe("");
    expect(requests.map((request) => request.Api)).toEqual([TASK_API.get, TASK_API.applyBucket]);
  });

  test("bucket apply rejects EXPIRED after polling without success output", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 1000 });
    try {
      const requests = mockConsoleWith((request) => {
        if (request.Api === TASK_API.get) return finishedBucketTask;
        if (request.Api === TASK_API.applyBucket) {
          return { bucketConfigCode: "bc-1", status: "PENDING" };
        }
        if (request.Api === TASK_API.bucketConfig) {
          return { bucketConfigCode: "bc-1", status: "EXPIRED", failureMessage: "expired later" };
        }
        throw new Error(`Unexpected console API: ${request.Api}`);
      });
      const result = await applyBucket(["--interval", "1"]);
      expect(result.exitCode, result.stderr).toBe(1);
      expect(JSON.parse(result.stderr).error.message).toMatch(
        /Bucket apply expired: expired later/,
      );
      expect(result.stdout).toBe("");
      expect(requests.map((request) => request.Api)).toEqual([
        TASK_API.get,
        TASK_API.applyBucket,
        TASK_API.bucketConfig,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("case export needs the evaluation target code for a task that has none", async () => {
    const requests = mockConsole({
      [TASK_API.get]: { id: 7, taskType: "GRADER", status: "FINISH" },
    });
    const result = await run([
      "eval",
      "case",
      "export",
      "--task-id",
      "7",
      "--out",
      join(scratchDirectory, "out.xlsx"),
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /The task has no evaluation target code/,
    );
    expect(JSON.parse(result.stderr).error.hint).toContain("--eval-target-code");
    expect(requests.map((request) => request.Api)).toEqual([TASK_API.get]);
  });

  test("annotation import reports partial failure with the service error and exits 1", async () => {
    const labelsPath = scratch(
      "labels.jsonl",
      '{"case_code":"c1","labels":{"k":"Pass"}}\n{"case_code":"c2","labels":{"k":"Pass"}}\n{"case_code":"c3","labels":{"k":"Fail"}}\n',
    );
    const requests = mockConsoleWith((request) => {
      expect(request.Api).toBe(TASK_API.submitManualResult);
      const code = (request.Data.reqDTO as { code: string }).code;
      return code === "c2"
        ? { success: false, errorMsg: "original denial", errorCode: "403" }
        : { success: true };
    });
    const result = await run([
      "eval",
      "annotation",
      "import",
      "--file",
      labelsPath,
      "--yes",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(requests.map((request) => (request.Data.reqDTO as { code: string }).code)).toEqual([
      "c1",
      "c2",
      "c3",
    ]);
    const data = parseStdoutJson<{
      total: number;
      succeeded: number;
      failed: number;
      results: { code: string; status: string; error?: string }[];
    }>(result.stdout);
    expect(data).toMatchObject({ total: 3, succeeded: 2, failed: 1 });
    expect(data.results.map((row) => [row.code, row.status])).toEqual([
      ["c1", "succeeded"],
      ["c2", "failed"],
      ["c3", "succeeded"],
    ]);
    expect(data.results[1]!.error).toContain("original denial");
    expect(JSON.parse(result.stderr).error.message).toMatch(/1 of 3 annotations failed/);
  });

  test("annotation import exits 0 when every row succeeds", async () => {
    const labelsPath = scratch("labels.jsonl", '{"case_code":"c1","labels":{"k":"Pass"}}\n');
    mockConsole({ [TASK_API.submitManualResult]: { success: true } });
    const result = await run([
      "eval",
      "annotation",
      "import",
      "--file",
      labelsPath,
      "--yes",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson(result.stdout)).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
  });

  test("annotation import rejects a row without case_code before any request", async () => {
    const labelsPath = scratch("bad.jsonl", '{"labels":{"k":"Pass"}}\n');
    const requests = mockConsole({});
    const result = await run([
      "eval",
      "annotation",
      "import",
      "--file",
      labelsPath,
      "--yes",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /Line 1: case_code must be a non-empty string/,
    );
    expect(requests).toHaveLength(0);
  });

  test("task create --yes resolves the model and dataset then creates a GRADER task", async () => {
    const requests = mockConsole({
      [DEPLOYED_MODELS_API]: { records: [] },
      [FOUNDATION_MODELS_API]: {
        list: [{ items: [{ model: "qwen-plus", name: "Qwen Plus" }] }],
        total: 1,
      },
      [CONSOLE_DATASET_BY_ID_API]: {
        datasetId: "ds-1",
        datasetName: "qa.jsonl",
        bizId: "eval-9",
        count: 3,
        datasetType: 1,
      },
      [TASK_API.create]: { id: 7 },
    });
    const result = await run([
      "eval",
      "task",
      "create",
      "--name",
      "qa-eval",
      "--target-id",
      "qwen-plus",
      "--scenario",
      "text-generation",
      "--dataset-id",
      "ds-1",
      "--dimension-ids",
      "101",
      "--samples-per-case",
      "2",
      "--yes",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests.map((request) => request.Api)).toEqual([
      DEPLOYED_MODELS_API,
      FOUNDATION_MODELS_API,
      CONSOLE_DATASET_BY_ID_API,
      TASK_API.create,
    ]);
    expect(requests[1]!.Data.input).toMatchObject({ pageNo: 1, pageSize: 50, name: "qwen-plus" });
    expect(requests[2]!.Data.input).toEqual({ datasetId: "ds-1" });
    const { reqDTO } = requests[3]!.Data as { reqDTO: Record<string, any> };
    expect(reqDTO).toMatchObject({ taskName: "qa-eval", taskType: "GRADER", source: "EVALUATION" });
    expect(reqDTO.modelConfigList[0]).toMatchObject({
      modelId: "qwen-plus",
      modelName: "Qwen Plus",
      source: "DASH_SCOPE",
    });
    const graderTaskConfig = reqDTO.evaluationTaskConfig.graderTaskConfig;
    expect(graderTaskConfig).toMatchObject({
      evalScenario: "text_generation",
      sampleFormat: "CHATML",
      evalTaskType: "TG",
      inferenceSampleCount: 2,
    });
    expect(graderTaskConfig.evalTargetList[0]).toMatchObject({
      targetCode: "target-qwen-plus",
      type: "model",
    });
    expect(graderTaskConfig.evalSetList[0]).toMatchObject({
      source: "bailian_console",
      evalSetCode: "eval-9",
      fileName: "qa.jsonl",
      count: 3,
    });
    expect(graderTaskConfig.dimensionList).toEqual([
      { configSource: "DIMENSION", dimensionCode: "101" },
    ]);
    expect(parseStdoutJson(result.stdout)).toEqual({ id: 7 });
  });

  test("task create prefers a deployed model over the official catalog", async () => {
    const requests = mockConsole({
      [DEPLOYED_MODELS_API]: {
        records: [
          { modelCode: "m-1", modelName: "my-qwen", supportEval: true },
          { modelCode: "m-2", modelName: "not-evaluable", supportEval: false },
        ],
      },
      [CONSOLE_DATASET_BY_ID_API]: { datasetId: "ds-1", datasetName: "qa.jsonl" },
      [TASK_API.create]: { id: 8 },
    });
    const result = await run([
      "eval",
      "task",
      "create",
      "--name",
      "qa",
      "--target-id",
      "m-1",
      "--scenario",
      "text-generation",
      "--dataset-id",
      "ds-1",
      "--dimension-ids",
      "1",
      "--yes",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests.map((request) => request.Api)).toEqual([
      DEPLOYED_MODELS_API,
      CONSOLE_DATASET_BY_ID_API,
      TASK_API.create,
    ]);
    expect(requests[0]!.Data.input).toMatchObject({
      modelType: "TM",
      itemsPerPage: 100,
      supports: { eval: true },
    });
    const { reqDTO } = requests[2]!.Data as { reqDTO: Record<string, any> };
    expect(reqDTO.modelConfigList[0]).toMatchObject({ modelId: "m-1", modelName: "my-qwen" });
    expect(reqDTO.evaluationTaskConfig.graderTaskConfig.evalSetList[0]).toMatchObject({
      evalSetCode: "ds-1",
      fileName: "qa.jsonl",
    });
  });

  test("task create resolves a deployed target on the second page", async () => {
    const deployedPages: number[] = [];
    const requests = mockConsoleWith((request) => {
      if (request.Api === DEPLOYED_MODELS_API) {
        const page = (request.Data.input as { page: number }).page;
        deployedPages.push(page);
        return page === 1
          ? {
              records: [{ modelCode: "other", modelName: "Other", supportEval: true }],
              hasMore: true,
            }
          : {
              records: [{ modelCode: "m-2", modelName: "Second page", supportEval: true }],
              hasMore: false,
            };
      }
      if (request.Api === CONSOLE_DATASET_BY_ID_API) {
        return { datasetId: "ds-1", datasetName: "qa.jsonl" };
      }
      if (request.Api === TASK_API.create) return { id: 8 };
      throw new Error(`Unexpected console API: ${request.Api}`);
    });
    const result = await createTask("m-2");
    expect(result.exitCode, result.stderr).toBe(0);
    expect(deployedPages).toEqual([1, 2]);
    const createRequest = requests.find((request) => request.Api === TASK_API.create);
    expect(createRequest?.Data.reqDTO).toMatchObject({
      modelConfigList: [{ modelId: "m-2", modelName: "Second page" }],
    });
  });

  test("task create resolves an official target on the second page", async () => {
    const officialPages: number[] = [];
    const requests = mockConsoleWith((request) => {
      if (request.Api === DEPLOYED_MODELS_API) return { records: [] };
      if (request.Api === FOUNDATION_MODELS_API) {
        const pageNo = (request.Data.input as { pageNo: number }).pageNo;
        officialPages.push(pageNo);
        return pageNo === 1
          ? { total: 2, list: [{ items: [{ model: "other", name: "Other" }] }] }
          : { total: 2, list: [{ items: [{ model: "qwen-page-2", name: "Second page" }] }] };
      }
      if (request.Api === CONSOLE_DATASET_BY_ID_API) {
        return { datasetId: "ds-1", datasetName: "qa.jsonl" };
      }
      if (request.Api === TASK_API.create) return { id: 9 };
      throw new Error(`Unexpected console API: ${request.Api}`);
    });
    const result = await createTask("qwen-page-2");
    expect(result.exitCode, result.stderr).toBe(0);
    expect(officialPages).toEqual([1, 2]);
    const createRequest = requests.find((request) => request.Api === TASK_API.create);
    expect(createRequest?.Data.reqDTO).toMatchObject({
      modelConfigList: [{ modelId: "qwen-page-2", modelName: "Second page" }],
    });
  });

  test("task create refuses an ineligible model before creating anything", async () => {
    const requests = mockConsole({
      [DEPLOYED_MODELS_API]: { records: [] },
      [FOUNDATION_MODELS_API]: { list: [] },
    });
    const result = await run([
      "eval",
      "task",
      "create",
      "--name",
      "qa",
      "--target-id",
      "nope",
      "--scenario",
      "text-generation",
      "--dataset-id",
      "ds-1",
      "--dimension-ids",
      "1",
      "--yes",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /Model nope is not eligible for evaluation/,
    );
    expect(requests.map((request) => request.Api)).toEqual([
      DEPLOYED_MODELS_API,
      FOUNDATION_MODELS_API,
    ]);
  });

  test("task create refuses a non-manual dimension in a multimodal scenario", async () => {
    const requests = mockConsole({
      [DEPLOYED_MODELS_API]: { records: [] },
      [FOUNDATION_MODELS_API]: { list: [{ items: [{ model: "qv", name: "QV" }] }] },
      [CONSOLE_DATASET_BY_ID_API]: { datasetId: "ds-1", datasetName: "v.zip" },
      [GRADER_API.get]: { dimensionId: 5, graderType: "score_model", graderConfig: {} },
    });
    const result = await run([
      "eval",
      "task",
      "create",
      "--name",
      "qa",
      "--target-id",
      "qv",
      "--scenario",
      "vision-understanding",
      "--dataset-id",
      "ds-1",
      "--dimension-ids",
      "5",
      "--yes",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /Dimension 5 \(score_model\) is not a manual dimension/,
    );
    expect(requests.map((request) => request.Api)).toEqual([
      DEPLOYED_MODELS_API,
      FOUNDATION_MODELS_API,
      CONSOLE_DATASET_BY_ID_API,
      GRADER_API.get,
    ]);
    expect(payloadOf(requests[3]!)).toEqual({ id: 5 });
  });

  test("service failures are passed through with the envelope code", async () => {
    mockConsole({
      [TASK_API.list]: { success: false, errorMsg: "quota exceeded", errorCode: "1001" },
    });
    const result = await run(["eval", "task", "list", "--output", "json"]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stderr).error.message).toBe("quota exceeded (HTTP 200; code=1001)");
  });

  test("target list --source official flattens the grouped catalog", async () => {
    const requests = mockConsole({
      [FOUNDATION_MODELS_API]: {
        list: [
          { items: [{ model: "qwen-plus", name: "Qwen Plus" }] },
          { items: [{ model: "qwen-max", name: "Qwen Max" }] },
        ],
        total: 2,
      },
    });
    const result = await run([
      "eval",
      "target",
      "list",
      "--source",
      "official",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests.map((request) => request.Api)).toEqual([FOUNDATION_MODELS_API]);
    const data = parseStdoutJson<{ records: { modelId: string; source: string }[]; total: number }>(
      result.stdout,
    );
    expect(data.records.map((record) => [record.modelId, record.source])).toEqual([
      ["qwen-plus", "official"],
      ["qwen-max", "official"],
    ]);
    expect(data.total).toBe(2);
  });

  test("target list merges deployed models with the official catalog", async () => {
    const requests = mockConsole({
      [DEPLOYED_MODELS_API]: {
        records: [{ modelCode: "m-1", modelName: "my-qwen", supportEval: true }],
      },
      [FOUNDATION_MODELS_API]: { list: [{ items: [{ model: "qwen-plus", name: "Qwen Plus" }] }] },
    });
    const result = await run(["eval", "target", "list", "--output", "json"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests.map((request) => request.Api)).toEqual([
      DEPLOYED_MODELS_API,
      FOUNDATION_MODELS_API,
    ]);
    const data = parseStdoutJson<{
      official: { records: unknown[] };
      deployed: { modelId: string; source: string }[];
    }>(result.stdout);
    expect(data.official.records).toHaveLength(1);
    expect(data.deployed).toEqual([
      expect.objectContaining({ modelId: "m-1", source: "deployed" }),
    ]);
  });

  test("target get prints the predict configuration", async () => {
    const requests = mockConsole({ [PREDICT_CONFIG_API]: { temperature: 0.7 } });
    const result = await run([
      "eval",
      "target",
      "get",
      "--target-id",
      "qwen-plus",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests).toHaveLength(1);
    expect(payloadOf(requests[0]!)).toEqual({ modelId: "qwen-plus" });
    expect(parseStdoutJson(result.stdout)).toEqual({ temperature: 0.7 });
  });

  test("ranking create reads each dimension's group code then saves", async () => {
    const responses: Record<string, unknown> = {
      [GRADER_API.get]: { dimensionId: 1, groupCode: "g-1" },
      [RANKING_API.save]: { id: 5 },
    };
    const requests = mockConsoleWith((request) => {
      if (request.Api === GRADER_API.get && (request.Data as { id: number }).id === 2) {
        return { dimensionId: 2, groupCode: "g-2" };
      }
      if (!(request.Api in responses)) throw new Error(`Unexpected console API: ${request.Api}`);
      return responses[request.Api];
    });
    const result = await run([
      "eval",
      "ranking",
      "create",
      "--name",
      "r",
      "--dimension-ids",
      "1,2",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests.map((request) => request.Api)).toEqual([
      GRADER_API.get,
      GRADER_API.get,
      RANKING_API.save,
    ]);
    expect(requests[2]!.Data.reqDTO).toEqual({
      name: "r",
      dimensionIds: [1, 2],
      dimensionGroupCodes: ["g-1", "g-2"],
    });
    expect(parseStdoutJson(result.stdout)).toEqual({ id: 5 });
  });

  test("dataset publish prints the unwrapped payload", async () => {
    const requests = mockConsole({ [CONSOLE_DATASET_RELEASE_API]: { datasetId: "ds-1" } });
    const result = await runCommandInProcess(
      DATASET_EVAL_ROUTES,
      ["dataset", "publish", "--dataset-id", "ds-1", "--output", "json"],
      { ...isolated.env, ...offlineEnvironment },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests[0]).toMatchObject({
      Api: CONSOLE_DATASET_RELEASE_API,
      Data: { input: { datasetId: "ds-1" } },
    });
    expect(parseStdoutJson(result.stdout)).toEqual({ datasetId: "ds-1" });
  });

  test("dataset publish fails on an HTTP 200 business error with the server message", async () => {
    mockConsole({
      [CONSOLE_DATASET_RELEASE_API]: {
        success: false,
        code: "10124455",
        message: "dataset quota exceeded",
      },
    });
    const result = await runCommandInProcess(
      DATASET_EVAL_ROUTES,
      ["dataset", "publish", "--dataset-id", "ds-1", "--output", "json"],
      { ...isolated.env, ...offlineEnvironment },
    );
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stderr).error.message).toMatch(
      /dataset quota exceeded \(HTTP 200; code=10124455/,
    );
  });

  test("dataset create uploads to the policy host and prints the unwrapped payload", async () => {
    const filePath = scratch(
      "create.jsonl",
      '{"messages":[{"role":"user","content":"q"},{"role":"assistant","content":"a"}]}\n',
    );
    const requests = mockConsole({
      [CONSOLE_DATASET_OSS_POLICY_API]: {
        host: "//oss.example.test",
        dir: "copus-train/",
        policy: "p",
        signature: "s",
      },
      [CONSOLE_DATASET_CREATE_API]: { datasetGroupId: "g-1", datasetId: "ds-9" },
    });
    const gateway = vi.mocked(httpTransport.fetch).getMockImplementation()!;
    const ossUrls: string[] = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (url, init) => {
      if (typeof init?.body === "string") return gateway(url, init);
      ossUrls.push(String(url));
      return new Response("", { status: 200 });
    });
    const result = await runCommandInProcess(
      DATASET_EVAL_ROUTES,
      [
        "dataset",
        "create",
        "--name",
        "qa",
        "--schema",
        "eval-chatml",
        "--file",
        filePath,
        "--output",
        "json",
      ],
      { ...isolated.env, ...offlineEnvironment },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(ossUrls).toEqual(["https://oss.example.test"]);
    expect(requests.map((request) => request.Api)).toEqual([
      CONSOLE_DATASET_OSS_POLICY_API,
      CONSOLE_DATASET_CREATE_API,
    ]);
    expect(parseStdoutJson(result.stdout)).toEqual({ datasetGroupId: "g-1", datasetId: "ds-9" });
  });
});

// ---------------------------------------------------------------------------
// Representative subprocess coverage (shell / stdio / exit-code contract)
// ---------------------------------------------------------------------------

describe("e2e: eval subprocess", () => {
  test("task get --dry-run previews via a real subprocess", async () => {
    const result = await runCommandE2e(
      EVAL_ROUTES,
      ["eval", "task", "get", "--task-id", "7", "--dry-run", "--output", "json"],
      { ...offlineEnvironment, BAILIAN_E2E: "0" },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{ api: string; data: unknown }>(result.stdout);
    expect(data.api).toBe(TASK_API.get);
    expect(data.data).toEqual({ reqDTO: { id: 7 } });
  });

  test("task delete confirmation gate via a real subprocess (exit 7)", async () => {
    const result = await runCommandE2e(
      EVAL_ROUTES,
      ["eval", "task", "delete", "--task-id", "7", "--output", "json"],
      { ...offlineEnvironment, BAILIAN_E2E: "0" },
    );
    expect(result.exitCode, result.stderr).toBe(7);
    expect(JSON.parse(result.stderr).error.type).toBe("requires_confirmation");
  });
});

// ---------------------------------------------------------------------------
// Live (Console, opt-in): read-only calls against the real workspace
// ---------------------------------------------------------------------------

describe.skipIf(!isConsoleE2EReady())("e2e: eval live (Console)", () => {
  test("eval target list --source official returns evaluation targets", async () => {
    const result = await runConsoleCommandE2e(EVAL_ROUTES, [
      "eval",
      "target",
      "list",
      "--source",
      "official",
      "--page-size",
      "5",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{ records: unknown[] }>(result.stdout);
    expect(Array.isArray(data.records)).toBe(true);
  }, 60_000);

  test("eval task list returns a structured page", async () => {
    const result = await runConsoleCommandE2e(EVAL_ROUTES, [
      "eval",
      "task",
      "list",
      "--page-size",
      "5",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<Record<string, unknown>>(result.stdout);
    expect(data).toBeDefined();
  }, 60_000);

  test("eval ranking list returns a structured page", async () => {
    const result = await runConsoleCommandE2e(EVAL_ROUTES, [
      "eval",
      "ranking",
      "list",
      "--page-size",
      "5",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson<Record<string, unknown>>(result.stdout)).toBeDefined();
  }, 60_000);
});
