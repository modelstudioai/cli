import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "path";
import {
  isDashScopeE2EReady,
  parseStdoutJson,
  runCommandHelp,
  runCommandE2e,
  runCommandInProcess,
  e2eFixturesDir,
} from "./helpers.ts";
import { FINETUNE_ROUTES } from "./topic-routes.ts";

let schemaServer: Server;
let schemaOrigin = "";
/** Query of the most recent schema request, for protocol assertions. */
let lastSchemaQuery: URLSearchParams | null = null;
let lastSchemaWorkspace: string | undefined;

/** Vision-only dynamic-option base mirroring qwen3.6-plus-base-2026-04-02. */
const DYNAMIC_OPTION_MODEL = "qwen3.6-plus-base-2026-04-02";
const INTEGER_BATCH_MODEL = "integer-batch-model";

function parameterSchema(
  inputModel: string,
  hyperParametersRaw: string | null,
): Array<Record<string, unknown>> {
  if (inputModel === INTEGER_BATCH_MODEL) {
    return [
      {
        name: "batch_size",
        type: "intInputNumber",
        data_range: ["8", "64"],
        step: 8,
        editable: true,
        defaultValue: "16",
      },
      { name: "n_epochs", type: "number", editable: true, defaultValue: "3" },
      {
        name: "max_length",
        type: "intInputNumber",
        editable: true,
        defaultValue: "4096",
      },
    ];
  }
  if (inputModel === "recommend-only-model") {
    return [
      { name: "batch_size", type: "number", editable: true, recommend_value: "16" },
      { name: "n_epochs", type: "number", editable: true, recommend_value: "4" },
      {
        name: "max_length",
        type: "intInputNumber",
        editable: true,
        recommend_value: "4096",
      },
    ];
  }
  if (inputModel === DYNAMIC_OPTION_MODEL) {
    // Mirror the platform: dynamic-option models return an empty schema unless
    // hyper_parameters carries a legal option context (modality fixed vision).
    let options: Record<string, unknown> = {};
    try {
      options = hyperParametersRaw ? JSON.parse(hyperParametersRaw) : {};
    } catch {
      options = {};
    }
    if (options.modality !== "vision") return [];
    return [
      {
        name: "batch_size",
        type: "number",
        data_range: ["8", "8192"],
        step: 8,
        editable: true,
        defaultValue: "8",
      },
      { name: "n_epochs", type: "number", data_range: ["1", "200"], step: 1, editable: true },
      { name: "learning_rate", type: "input", editable: true },
      { name: "modality", type: "select", support_values: ["vision"], editable: true },
      {
        name: "reasoning_mode",
        type: "select",
        support_values: ["instruct", "thinking"],
        editable: true,
      },
    ];
  }
  if (inputModel.startsWith("decision-model")) {
    // Decision preview model: only the three documented knobs; batch_size
    // defaults to 1 within [1, 1024], n_epochs to 2 within [1, 200].
    return [
      {
        name: "batch_size",
        type: "number",
        data_range: ["1", "1024"],
        step: 1,
        editable: true,
        defaultValue: "1",
      },
      {
        name: "n_epochs",
        type: "number",
        data_range: ["1", "200"],
        step: 1,
        editable: true,
        defaultValue: "2",
      },
      { name: "learning_rate", type: "input", editable: true },
    ];
  }
  const videoModel = inputModel.startsWith("wan");
  return [
    {
      name: "batch_size",
      type: "number",
      data_range: videoModel ? ["1", "8192"] : ["8", "8192"],
      step: videoModel ? 1 : 8,
      editable: true,
      defaultValue: videoModel ? "1" : "8",
    },
    {
      name: "n_epochs",
      type: "number",
      data_range: ["1", "200"],
      step: 1,
      editable: true,
      defaultValue: "3",
    },
    { name: "learning_rate", type: "input", editable: true },
    {
      name: "max_length",
      type: "intInputNumber",
      data_range: ["500", "65536"],
      editable: true,
      defaultValue: "32768",
    },
    {
      name: "eval_steps",
      type: "intInputNumber",
      data_range: ["1", "2147483647"],
      editable: true,
    },
    {
      name: "lora_alpha",
      type: "select",
      support_values: ["16", "32", "64", "128"],
      editable: true,
    },
    {
      name: "lora_dropout",
      type: "floatInputNumber",
      data_range: ["0", "0.2"],
      left_range: "exclude",
      right_range: "exclude",
      editable: true,
    },
    {
      name: "lora_rank",
      type: "select",
      support_values: ["8", "16", "32", "64"],
      editable: true,
    },
    {
      name: "lr_scheduler_type",
      type: "select",
      support_values: ["linear", "cosine"],
      editable: true,
    },
    {
      name: "save_strategy",
      type: "select",
      support_values: ["steps", "epoch"],
      editable: true,
    },
    {
      name: "save_total_limit",
      type: "number",
      data_range: ["1", "10"],
      step: 1,
      editable: true,
    },
    {
      name: "save_steps",
      type: "intInputNumber",
      data_range: ["1", "2147483647"],
      editable: true,
    },
    {
      name: "split",
      type: "floatInputNumber",
      data_range: ["0", "1"],
      left_range: "exclude",
      right_range: "exclude",
      editable: true,
    },
    {
      name: "max_split_val_dataset_sample",
      type: "intInputNumber",
      data_range: ["1", "2147483647"],
      editable: true,
    },
    // Mixed-training parameters (data_augmentation / augmentation_types /
    // augmentation_ratio) are deliberately absent, as on the real service.
  ];
}

beforeAll(async () => {
  schemaServer = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    response.setHeader("content-type", "application/json");
    if (url.pathname === "/api/v1/fine-tunes") {
      lastSchemaWorkspace = request.headers["x-dashscope-workspace"] as string | undefined;
      response.end(JSON.stringify({ output: { jobs: [], total: 0 } }));
      return;
    }
    if (url.pathname !== "/api/v1/fine-tunes/fine-tunes-params") {
      response.statusCode = 404;
      response.end('{"message":"unexpected path"}');
      return;
    }
    lastSchemaQuery = url.searchParams;
    lastSchemaWorkspace = request.headers["x-dashscope-workspace"] as string | undefined;
    response.end(
      JSON.stringify({
        output: {
          hyper_params: parameterSchema(
            url.searchParams.get("input_model") ?? "",
            url.searchParams.get("hyper_parameters"),
          ),
        },
      }),
    );
  });
  await new Promise<void>((resolve, reject) => {
    schemaServer.once("error", reject);
    schemaServer.listen(0, "127.0.0.1", resolve);
  });
  const address = schemaServer.address();
  if (!address || typeof address === "string") throw new Error("Expected a local TCP server.");
  schemaOrigin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  schemaServer.closeAllConnections();
  await new Promise<void>((resolve) => schemaServer.close(() => resolve()));
});

function runSchemaCommand(args: string[], consoleWorkspace = "") {
  return runCommandInProcess(FINETUNE_ROUTES, args, {
    DASHSCOPE_API_KEY: "offline-test-only",
    DASHSCOPE_BASE_URL: schemaOrigin,
    BAILIAN_WORKSPACE_ID: consoleWorkspace,
    NODE_OPTIONS: "",
    HTTP_PROXY: "",
    HTTPS_PROXY: "",
    ALL_PROXY: "",
    NO_PROXY: "",
    http_proxy: "",
    https_proxy: "",
    all_proxy: "",
    no_proxy: "",
    NODE_USE_ENV_PROXY: "",
  });
}

/**
 * Fine-tune E2E.
 *
 * The suite exercises command discovery, help text, and the `--dry-run`
 * structured-output path. Fine-tune create previews query a local model-specific
 * parameter schema but never upload data or submit a job.
 */

describe("e2e: finetune (schema-gated)", () => {
  test.each([undefined, "ws-resource"])(
    "list only sends an explicitly selected resource workspace (%s)",
    async (workspace) => {
      lastSchemaWorkspace = "no-request";
      const result = await runSchemaCommand(
        [
          "finetune",
          "list",
          "--output",
          "json",
          ...(workspace ? ["--workspace-id", workspace] : []),
        ],
        "ws-console",
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(lastSchemaWorkspace).toBe(workspace);
    },
  );

  test("finetune 列出子命令", async () => {
    const { stderr, exitCode } = await runCommandHelp(FINETUNE_ROUTES, ["finetune", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(
      /create|list|get|cancel|delete|logs|checkpoints|export|watch|capability/,
    );
  });

  test("finetune create --help 正常退出并展示必填项", async () => {
    const { stderr, exitCode } = await runCommandHelp(FINETUNE_ROUTES, [
      "finetune",
      "text",
      "create",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--base-model|--datasets/i);
  });

  test("finetune create --dry-run 用参数配置默认值补齐必填超参", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      "qwen3-8b",
      "--datasets",
      "file-aaa,file-bbb",
      "--validations",
      "file-ccc",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action: string;
      body: {
        model: string;
        training_file_ids: string[];
        validation_file_ids: string[];
        training_type: string;
        hyper_parameters: Record<string, unknown>;
      };
      parameter_sources: Record<string, string>;
    }>(stdout);
    expect(data.action).toBe("finetune.create");
    expect(data.body.model).toBe("qwen3-8b");
    expect(data.body.training_file_ids).toEqual(["file-aaa", "file-bbb"]);
    expect(data.body.validation_file_ids).toEqual(["file-ccc"]);
    expect(data.body.training_type).toBe("efficient_sft");
    // The create API rejects a job without n_epochs / batch_size / max_length,
    // so omitted ones are sent with the schema's defaults.
    expect(data.body.hyper_parameters).toEqual({
      n_epochs: 3,
      batch_size: 8,
      max_length: 32768,
    });
    expect(data.parameter_sources).toEqual({
      n_epochs: "schema_default",
      batch_size: "schema_default",
      max_length: "schema_default",
    });
  });

  test("finetune create dry-run 将推荐值明确标为 schema_recommend", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      "recommend-only-model",
      "--datasets",
      "file-aaa",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      body: { hyper_parameters: Record<string, unknown> };
      parameter_sources: Record<string, string>;
    }>(stdout);
    expect(data.body.hyper_parameters).toEqual({
      n_epochs: 4,
      batch_size: 16,
      max_length: 4096,
    });
    expect(data.parameter_sources).toEqual({
      n_epochs: "schema_recommend",
      batch_size: "schema_recommend",
      max_length: "schema_recommend",
    });
  });

  test("finetune create 对整数批大小 Schema 拒绝非 2 的幂", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      INTEGER_BATCH_MODEL,
      "--datasets",
      "file-aaa",
      "--batch-size",
      "24",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/power of two|2 的幂/);
  });

  test.each(["ws-legacy", "  "])(
    "text create ignores the deprecated workspace %j without sending a workspace header",
    async (workspace) => {
      const previous = lastSchemaQuery;
      const { exitCode, stderr } = await runSchemaCommand([
        "finetune",
        "text",
        "create",
        "--base-model",
        INTEGER_BATCH_MODEL,
        "--datasets",
        "file-aaa",
        "--workspace-id",
        workspace,
        "--dry-run",
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      expect(lastSchemaQuery).not.toBe(previous);
      expect(lastSchemaWorkspace).toBeUndefined();
      expect(stderr).toContain("FINETUNE_WORKSPACE_ID_DEPRECATED");
    },
  );

  test("text create help explains the replacement for --workspace-id", async () => {
    const { stderr, exitCode } = await runSchemaCommand(["finetune", "text", "create", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--workspace-id.{0,50}(deprecated|废弃)/i);
    expect(stderr).toContain("--base-url");
  });

  test("finetune create 接受整数批大小 Schema 中的 2 的幂", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      INTEGER_BATCH_MODEL,
      "--datasets",
      "file-aaa",
      "--batch-size",
      "32",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      body: { hyper_parameters: { batch_size: 32 } },
      parameter_sources: { batch_size: "user" },
    });
  });

  test("finetune price --help 展示与创建对齐的估价超参", async () => {
    const { stderr, exitCode } = await runCommandHelp(FINETUNE_ROUTES, [
      "finetune",
      "price",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--n-epochs/);
    expect(stderr).toMatch(/--batch-size/);
    expect(stderr).toMatch(/--max-length/);
    expect(stderr).toMatch(/--max-pixels/);
    expect(stderr).toMatch(/--mixed-strategy/);
    expect(stderr).toMatch(/--mtu-spec-code/);
  });

  test("finetune price --dry-run 预览完整估价超参", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "price",
      "--base-model",
      "qwen3-8b",
      "--datasets",
      "file-aaa",
      "--n-epochs",
      "2",
      "--batch-size",
      "32",
      "--max-length",
      "4096",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "finetune.price",
      billing_mode: "token",
      trainingType: "sft",
      hyperParams: { nEpochs: 2, batchSize: 32, maxLength: 4096 },
    });
  });

  test("finetune price --dry-run 预览训练单元（MTU）询价参数", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "price",
      "--base-model",
      "qwen3-14b",
      "--mtu-spec-code",
      "MTU1",
      "--unit-count",
      "2",
      "--duration-hours",
      "24",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toMatchObject({
      action: "finetune.price",
      billing_mode: "mtu_postpaid",
      spec_code: "MTU1",
      unit_count: 2,
      duration_hours: 24,
    });
  });

  test("finetune create --dry-run 转发训练类型与超参", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      "qwen3-8b",
      "--datasets",
      "file-aaa",
      "--training-type",
      "sft-lora",
      "--n-epochs",
      "5",
      "--batch-size",
      "32",
      "--learning-rate",
      "1.6e-5",
      "--max-length",
      "4096",
      "--model-name",
      "my-qwen-sft",
      "--suffix",
      "v1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action: string;
      body: {
        training_type: string;
        model_name: string;
        finetuned_output_suffix: string;
        hyper_parameters: {
          n_epochs: number;
          batch_size: number;
          learning_rate: string;
          max_length: number;
        };
      };
    }>(stdout);
    expect(data.body.training_type).toBe("efficient_sft");
    expect(data.body.model_name).toBe("my-qwen-sft");
    expect(data.body.finetuned_output_suffix).toBe("v1");
    expect(data.body.hyper_parameters).toEqual({
      n_epochs: 5,
      batch_size: 32,
      learning_rate: "1.6e-5",
      max_length: 4096,
    });
  });

  test.each([
    ["sft", "sft"],
    ["sft-lora", "efficient_sft"],
    ["dpo", "dpo_full"],
    ["dpo-lora", "dpo_lora"],
    ["cpt", "cpt"],
  ])(
    "finetune create --training-type %s 经 profile 映射为 server 类型 %s",
    async (cliType, serverType) => {
      const { stdout, stderr, exitCode } = await runSchemaCommand([
        "finetune",
        "text",
        "create",
        "--base-model",
        "qwen3-8b",
        "--datasets",
        "file-aaa",
        "--training-type",
        cliType,
        "--dry-run",
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{ action: string; body: { training_type: string } }>(stdout);
      expect(data.action).toBe("finetune.create");
      expect(data.body.training_type).toBe(serverType);
    },
  );

  test("finetune create --training-type 拒绝不支持的训练类型值", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      "qwen3-8b",
      "--datasets",
      "file-aaa",
      "--training-type",
      "cpt-lora",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stdout + stderr).not.toBe(0);
  });

  test("finetune text create --help 展示训练选项与混合训练 flag", async () => {
    const { stderr, exitCode } = await runCommandHelp(FINETUNE_ROUTES, [
      "finetune",
      "text",
      "create",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--modality/);
    expect(stderr).toMatch(/--reasoning-mode/);
    expect(stderr).toMatch(/--data-augmentation/);
    expect(stderr).toMatch(/--augmentation-types/);
    expect(stderr).toMatch(/--augmentation-ratio/);
    expect(stderr).toMatch(/--oss-region/);
    expect(stderr).toMatch(/oss:\/\//);
  });

  test("finetune create --dry-run 动态选项模型透传 modality/reasoning_mode 并作为 schema 查询上下文", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      DYNAMIC_OPTION_MODEL,
      "--datasets",
      "file-aaa",
      "--training-type",
      "cpt",
      "--modality",
      "vision",
      "--reasoning-mode",
      "instruct",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      body: {
        training_type: string;
        hyper_parameters: { modality: string; reasoning_mode: string };
      };
    }>(stdout);
    expect(data.body.training_type).toBe("cpt");
    expect(data.body.hyper_parameters.modality).toBe("vision");
    expect(data.body.hyper_parameters.reasoning_mode).toBe("instruct");
    // The schema query must carry the same options as hyper_parameters JSON.
    expect(lastSchemaQuery).not.toBeNull();
    expect(lastSchemaQuery?.get("training_type")).toBe("cpt");
    expect(lastSchemaQuery?.get("hyper_parameters")).toBe(
      JSON.stringify({ modality: "vision", reasoning_mode: "instruct" }),
    );
  });

  test("finetune create 只补参数配置里有默认值的必填超参", async () => {
    // This schema gives batch_size a default, lists n_epochs without one and has
    // no max_length: only batch_size is filled, nothing is invented.
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      DYNAMIC_OPTION_MODEL,
      "--datasets",
      "file-aaa",
      "--training-type",
      "cpt",
      "--modality",
      "vision",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ body: { hyper_parameters: Record<string, unknown> } }>(stdout);
    expect(data.body.hyper_parameters).toEqual({ batch_size: 8, modality: "vision" });
  });

  test("finetune create 动态选项模型缺 modality 时空 schema 闸门给出训练选项提示", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      DYNAMIC_OPTION_MODEL,
      "--datasets",
      "file-aaa",
      "--training-type",
      "cpt",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/--modality/);
    expect(stderr).toMatch(/dynamic train options|动态训练选项/i);
  });

  test("finetune create 动态选项模型拒绝 schema 外的 modality 值", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      DYNAMIC_OPTION_MODEL,
      "--datasets",
      "file-aaa",
      "--training-type",
      "cpt",
      "--modality",
      "text",
      "--dry-run",
      "--output",
      "json",
    ]);
    // Empty schema (illegal context) hits the gate before override validation.
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/--modality/);
  });

  test("finetune create 无动态选项模型拒绝 --modality（schema unsupported）", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      "qwen3-8b",
      "--datasets",
      "file-aaa",
      "--modality",
      "vision",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/modality/);
    expect(stderr).toMatch(/not supported|不支持/i);
  });

  test("finetune create --modality 拒绝枚举外的值 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      "qwen3-8b",
      "--datasets",
      "file-aaa",
      "--modality",
      "audio",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--modality/);
  });

  test("finetune create --dry-run 把本地路径标记为 pending 且不上传数据", async () => {
    const localPath = join(e2eFixturesDir, ".dataset-valid.jsonl");
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      "qwen3-8b",
      "--datasets",
      `${localPath},file-bbb`,
      "--validations",
      localPath,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action: string;
      body: { training_file_ids: string[]; validation_file_ids: string[] };
      pending_uploads: { field: string; path: string }[];
    }>(stdout);
    expect(data.action).toBe("finetune.create");
    // Local path preserved verbatim in the body (no upload in dry-run).
    expect(data.body.training_file_ids[0]).toBe(localPath);
    expect(data.body.training_file_ids[1]).toBe("file-bbb");
    expect(data.body.validation_file_ids).toEqual([localPath]);
    // Two pending uploads: training (1 local) + validation (1 local).
    expect(data.pending_uploads).toHaveLength(2);
    expect(data.pending_uploads.map((p) => p.field).sort()).toEqual(["datasets", "validations"]);
  });

  test("finetune create --datasets 为空时拒绝", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      "qwen3-8b",
      "--datasets",
      " , ",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stdout + stderr).not.toBe(0);
  });

  test("finetune create 样本数 <= 有效 batch_size 时提交前失败且不上传", async () => {
    const localPath = join(e2eFixturesDir, ".dataset-valid.jsonl");
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      "qwen3-8b",
      "--datasets",
      localPath,
      "--batch-size",
      "32",
      "--output",
      "json",
    ]);
    expect(exitCode, stdout + stderr).not.toBe(0);
    const combined = `${stdout}\n${stderr}`;
    expect(combined).toMatch(/not greater than batch_size/i);
    expect(combined).not.toMatch(/Uploaded .* → file-/);
  });

  test("finetune create 按权威配置拒绝过小 batch_size 且不上传", async () => {
    const localPath = join(e2eFixturesDir, ".dataset-valid.jsonl");
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      "qwen3-8b",
      "--datasets",
      localPath,
      "--batch-size",
      "1",
      "--output",
      "json",
    ]);
    expect(exitCode, stdout + stderr).not.toBe(0);
    const combined = `${stdout}\n${stderr}`;
    expect(combined).toMatch(/batch_size/i);
    expect(combined).not.toMatch(/Uploaded .* → file-/);
  });

  test.each([
    ["list", ["--status", "RUNNING"]],
    ["get", ["--job-id", "ft-xxx"]],
    ["checkpoints", ["--job-id", "ft-xxx"]],
    ["logs", ["--job-id", "ft-xxx", "--page-size", "50"]],
    ["export", ["--job-id", "ft-xxx", "--checkpoint", "ckpt-3", "--model-name", "m"]],
    ["cancel", ["--job-id", "ft-xxx"]],
    ["delete", ["--job-id", "ft-xxx"]],
    ["watch", ["--job-id", "ft-xxx"]],
    ["capability", ["--base-model", "qwen3-8b"]],
    ["params", ["--base-model", "qwen3-8b"]],
    ["metrics", ["--job-id", "ft-xxx"]],
  ])("finetune %s --dry-run 发出结构化动作", async (sub, extra) => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      sub,
      ...extra,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ action: string }>(stdout);
    expect(data.action).toBe(`finetune.${sub}`);
  });

  test("finetune delete --help 展示 --yes", async () => {
    const { stderr, exitCode } = await runSchemaCommand(["finetune", "delete", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--yes/i);
  });

  test("finetune params --dry-run 映射训练类型并合并 modality/reasoning-mode", async () => {
    // sft-lora → efficient_sft at the interface boundary; --modality and
    // --reasoning-mode merge into one hyper_parameters JSON query string.
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "params",
      "--base-model",
      "qwen3-8b",
      "--modality",
      "text",
      "--reasoning-mode",
      "thinking",
      "--param-type",
      "hyper",
      "--mtu-spec-code",
      "MTU2",
      "--workspace-id",
      "ws-123",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action: string;
      base_model: string;
      training_type: string;
      param_type: string;
      mtu_spec_code: string;
      hyper_parameters: string;
      workspace_id: string;
    }>(stdout);
    expect(data.action).toBe("finetune.params");
    expect(data.base_model).toBe("qwen3-8b");
    expect(data.training_type).toBe("efficient_sft");
    expect(data.param_type).toBe("hyper");
    expect(data.mtu_spec_code).toBe("MTU2");
    expect(data.hyper_parameters).toBe('{"modality":"text","reasoning_mode":"thinking"}');
    expect(data.workspace_id).toBe("ws-123");
  });

  test("finetune params --dry-run 显式训练类型按映射表转换", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "params",
      "--base-model",
      "qwen3-8b",
      "--training-type",
      "dpo",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ training_type: string }>(stdout);
    expect(data.training_type).toBe("dpo_full");
  });

  test("finetune params 非法训练类型退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "params",
      "--base-model",
      "qwen3-8b",
      "--training-type",
      "nope",
      "--dry-run",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--training-type|nope/);
  });

  test("finetune params 非法 modality 枚举值退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "params",
      "--base-model",
      "qwen3-8b",
      "--modality",
      "audio",
      "--dry-run",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--modality|modality|audio/i);
  });

  test("finetune params 缺少 --base-model 时退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand(["finetune", "params", "--quiet"]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--base-model|Missing required argument/i);
  });

  test("finetune train-options --help 展示必填项与 console 凭证域 flag", async () => {
    const { stderr, exitCode } = await runSchemaCommand(["finetune", "train-options", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--base-model/);
    expect(stderr).toMatch(/--console-region/);
  });

  test("finetune train-options --dry-run 离线预览接口与映射后的训练类型", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "train-options",
      "--base-model",
      DYNAMIC_OPTION_MODEL,
      "--training-type",
      "sft-lora",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action: string;
      api: string;
      input: { models: string[]; trainingType: string };
    }>(stdout);
    expect(data.action).toBe("finetune.train-options");
    expect(data.api).toContain("model-train-options");
    expect(data.input.models).toEqual([DYNAMIC_OPTION_MODEL]);
    expect(data.input.trainingType).toBe("efficient_sft");
  });

  test("finetune train-options 不传 --training-type 时默认 sft", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "train-options",
      "--base-model",
      DYNAMIC_OPTION_MODEL,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ input: { trainingType: string } }>(stdout);
    expect(data.input.trainingType).toBe("sft");
  });

  test("finetune train-options 非法训练类型退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "train-options",
      "--base-model",
      "qwen3-8b",
      "--training-type",
      "nope",
      "--dry-run",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--training-type|nope/);
  });

  test("finetune train-options 缺少 --base-model 时退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand(["finetune", "train-options", "--quiet"]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--base-model|Missing required argument/i);
  });

  test("finetune preset-datasets --help 展示必填项与可选 flag", async () => {
    const { stderr, exitCode } = await runSchemaCommand(["finetune", "preset-datasets", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--base-model/);
    expect(stderr).toMatch(/--model-version/);
    expect(stderr).toMatch(/--console-region/);
  });

  test("finetune preset-datasets --dry-run 离线预览 query，未传的可选项不出现", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "preset-datasets",
      "--base-model",
      "qwen3-8b",
      "--dry-run",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toEqual({
      action: "finetune.preset-datasets",
      base_model: "qwen3-8b",
      training_type: "efficient_sft",
    });
  });

  test("finetune preset-datasets --dry-run 带上显式训练类型与可选项", async () => {
    // --modality / --reasoning-mode merge into one hyper_parameters JSON query
    // string; the training type stays the server value of the CLI mapping.
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "preset-datasets",
      "--base-model",
      DYNAMIC_OPTION_MODEL,
      "--training-type",
      "sft",
      "--model-version",
      "v1",
      "--modality",
      "vision",
      "--reasoning-mode",
      "instruct",
      "--workspace-id",
      "ws-123",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson(stdout)).toEqual({
      action: "finetune.preset-datasets",
      base_model: DYNAMIC_OPTION_MODEL,
      training_type: "sft",
      version: "v1",
      hyper_parameters: '{"modality":"vision","reasoning_mode":"instruct"}',
      workspace_id: "ws-123",
    });
  });

  test("finetune preset-datasets 非法训练类型退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "preset-datasets",
      "--base-model",
      "qwen3-8b",
      "--training-type",
      "nope",
      "--dry-run",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--training-type|nope/);
  });

  test("finetune preset-datasets 缺少 --base-model 时退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand(["finetune", "preset-datasets", "--quiet"]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--base-model|Missing required argument/i);
  });

  test("finetune metrics --dry-run 默认 page_no=1 且显式 page_size=100", async () => {
    // The OpenAPI default is 1000 per page; the CLI keeps the legacy 100-page
    // shape by sending page_size explicitly unless the user overrides it.
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "metrics",
      "--job-id",
      "ft-xxx",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action: string;
      job_id: string;
      page_no: number;
      page_size: number;
    }>(stdout);
    expect(data.action).toBe("finetune.metrics");
    expect(data.job_id).toBe("ft-xxx");
    expect(data.page_no).toBe(1);
    expect(data.page_size).toBe(100);
  });

  test("finetune metrics --dry-run 转发 page/page-size/workspace 覆盖值", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "metrics",
      "--job-id",
      "ft-xxx",
      "--page",
      "3",
      "--page-size",
      "50",
      "--workspace-id",
      "ws-123",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      page_no: number;
      page_size: number;
      workspace_id?: string;
    }>(stdout);
    expect(data.page_no).toBe(3);
    expect(data.page_size).toBe(50);
    expect(data.workspace_id).toBe("ws-123");
  });

  test("finetune metrics 缺少 --job-id 时退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand(["finetune", "metrics", "--quiet"]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--job-id|Missing required argument/i);
  });

  test("finetune create --dry-run 解析多 datasets 中的空白", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "text",
      "create",
      "--base-model",
      "qwen3-8b",
      "--datasets",
      " file-a , ,file-b ",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      body: { training_file_ids: string[] };
    }>(stdout);
    expect(data.body.training_file_ids).toEqual(["file-a", "file-b"]);
  });

  test("finetune audio create --dry-run 用 sft-lora 默认 + audio 超参", async () => {
    // Audio has no --training-type flag; the command fixes modality=audio and
    // defaults to sft-lora (efficient_sft) with the fixed CosyVoice hyper-params.
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "audio",
      "create",
      "--base-model",
      "cosyvoice-v3-flash",
      "--datasets",
      "file-audio",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action: string;
      body: { training_type: string; hyper_parameters: Record<string, unknown> };
    }>(stdout);
    expect(data.action).toBe("finetune.create");
    expect(data.body.training_type).toBe("efficient_sft");
    // Audio TTS defaults are fixed (not the text n_epochs/batch_size surface).
    expect(data.body.hyper_parameters.lm_max_epoch).toBeDefined();
  });

  test("finetune audio create --help 不暴露文本超参 flag", async () => {
    // Audio models don't consume --training-type / --n-epochs / --batch-size /
    // --learning-rate / --max-length, so those flags are not offered.
    const { stderr, exitCode } = await runCommandHelp(FINETUNE_ROUTES, [
      "finetune",
      "audio",
      "create",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--base-model|--datasets/i);
    expect(stderr).not.toMatch(/--training-type|--n-epochs|--batch-size|--max-length/);
  });

  test("finetune audio create --dry-run qwen-audio-tts-flash 走 sft 全参 + lm_epoch 默认 + estimate", async () => {
    // Invite-only model: no schema query happens (fine-tunes-params is skipped),
    // so this preview works without the schema server ever being contacted.
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "audio",
      "create",
      "--base-model",
      "qwen-audio-3.0-tts-flash",
      "--datasets",
      "file-tts",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action: string;
      body: {
        training_type: string;
        training_file_ids?: string[];
        hyper_parameters: Record<string, unknown>;
      };
      estimate?: Record<string, unknown>;
    }>(stdout);
    expect(data.action).toBe("finetune.create");
    // Full-parameter sft; fm_epoch is fixed at 50 and never sent. The single
    // knob lm_epoch is only sent when explicit (the server defaults to 5).
    expect(data.body.training_type).toBe("sft");
    expect(data.body.hyper_parameters).toEqual({});
    expect(data.body.hyper_parameters).not.toHaveProperty("fm_epoch");
    // file-id inputs cannot be duration-estimated locally; formula only.
    expect(data.estimate?.lm_epoch).toBe(5);
    expect(String(data.estimate?.formula)).toContain("audio_seconds");
    expect(data.estimate?.estimate_note).toBeDefined();
    expect(data.body.training_file_ids).toEqual(["file-tts"]);
  });

  test("finetune audio create --dry-run qwen-audio-tts-flash 透传 --lm-epoch 并标记 user 来源", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "audio",
      "create",
      "--base-model",
      "qwen-audio-3.0-tts-flash",
      "--datasets",
      "file-tts",
      "--lm-epoch",
      "10",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      body: { hyper_parameters: Record<string, unknown> };
      parameter_sources: Record<string, string>;
      estimate?: Record<string, unknown>;
    }>(stdout);
    expect(data.body.hyper_parameters.lm_epoch).toBe(10);
    expect(data.parameter_sources.lm_epoch).toBe("user");
    expect(data.estimate?.lm_epoch).toBe(10);
  });

  test("finetune audio create --dry-run qwen-audio-tts-flash 用本地 ZIP 估算时长与费用", async () => {
    const localZip = join(e2eFixturesDir, "tts-train.zip");
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "audio",
      "create",
      "--base-model",
      "qwen-audio-3.0-tts-flash",
      "--datasets",
      localZip,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      estimate?: {
        audio_seconds?: number;
        wav_count?: number;
        parsed_wav_count?: number;
        estimated_tokens?: number;
        estimated_cost_yuan?: number;
      };
      pending_uploads?: Array<{ field: string; path: string }>;
    }>(stdout);
    // The fixture declares two 900 s clips; tokens = (5 + 50) × 25 × 1800.
    expect(data.estimate?.audio_seconds).toBe(1800);
    expect(data.estimate?.wav_count).toBe(2);
    expect(data.estimate?.parsed_wav_count).toBe(2);
    expect(data.estimate?.estimated_tokens).toBe(2_475_000);
    expect(data.estimate?.estimated_cost_yuan).toBe(247.5);
    expect(data.pending_uploads).toEqual([{ field: "datasets", path: localZip }]);
  });

  test.each([
    ["--lm-epoch below the documented range", ["--lm-epoch", "3"], /--lm-epoch/],
    ["--lm-epoch above the documented range", ["--lm-epoch", "16"], /--lm-epoch/],
    [
      "--oss-region outside the documented mount region",
      ["--oss-region", "cn-beijing"],
      /--oss-region/,
    ],
    ["--validations pointing at a file-id (OSS only)", ["--validations", "file-eval"], /oss:\/\//],
  ])(
    "finetune audio create qwen-audio-tts-flash 用法错误: %s",
    async (_label: string, extraArgs: string[], pattern: RegExp) => {
      const { stderr, exitCode } = await runSchemaCommand([
        "finetune",
        "audio",
        "create",
        "--base-model",
        "qwen-audio-3.0-tts-flash",
        "--datasets",
        "file-tts",
        ...extraArgs,
        "--quiet",
      ]);
      expect(exitCode).toBe(2);
      expect(stderr).toMatch(pattern);
    },
  );

  test("finetune audio create CosyVoice 模型拒绝 --lm-epoch（无超参面）", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "audio",
      "create",
      "--base-model",
      "cosyvoice-v3-flash",
      "--datasets",
      "file-audio",
      "--lm-epoch",
      "5",
      "--quiet",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--lm-epoch/);
  });

  test("finetune audio create --dry-run qwen-audio-tts-flash oss:// 训练集走 training_datasets 且评测集走 evaluation_datasets", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "audio",
      "create",
      "--base-model",
      "qwen-audio-3.0-tts-flash",
      "--datasets",
      "oss://tts-bucket/user_data/data.jsonl",
      "--validations",
      "oss://tts-bucket/eval/eval.jsonl",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const body = parseStdoutJson<{
      body: {
        training_datasets?: Array<{
          data_source_type: string;
          mount_storage?: { region: string; bucket: string; file_path: string };
        }>;
        evaluation_datasets?: Array<{
          data_source_type: string;
          mount_storage?: { region: string; bucket: string; file_path: string };
        }>;
        training_file_ids?: string[];
        hyper_parameters: Record<string, unknown>;
      };
    }>(stdout).body;
    // The qwen-tts family locks the mount region to cn-wulanchabu.
    expect(body.training_datasets).toEqual([
      {
        data_source_type: "oss_mount",
        mount_storage: {
          region: "cn-wulanchabu",
          bucket: "tts-bucket",
          file_path: "user_data/data.jsonl",
        },
      },
    ]);
    expect(body.evaluation_datasets).toEqual([
      {
        data_source_type: "oss_mount",
        mount_storage: {
          region: "cn-wulanchabu",
          bucket: "tts-bucket",
          file_path: "eval/eval.jsonl",
        },
      },
    ]);
    expect(body).not.toHaveProperty("validation_datasets");
    expect(body).not.toHaveProperty("training_file_ids");
    expect(body.hyper_parameters).toEqual({});
  });

  test("finetune image create --dry-run 用 sft-lora 默认", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "image",
      "create",
      "--base-model",
      "wan2.7-image-pro",
      "--datasets",
      "file-image",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ action: string; body: { training_type: string } }>(stdout);
    expect(data.action).toBe("finetune.create");
    expect(data.body.training_type).toBe("efficient_sft");
  });

  test("finetune video create --help 暴露视频超参且不含文本超参", async () => {
    // Video exposes --n-epochs / --batch-size / --learning-rate; the text-only
    // --training-type / --max-length surface is not offered.
    const { stderr, exitCode } = await runCommandHelp(FINETUNE_ROUTES, [
      "finetune",
      "video",
      "create",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--base-model/);
    expect(stderr).toMatch(/--n-epochs/);
    expect(stderr).toMatch(/--batch-size/);
    expect(stderr).toMatch(/--learning-rate/);
    expect(stderr).not.toMatch(/--training-type|--max-length/);
  });

  test("finetune video create --datasets 缺失时退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "video",
      "create",
      "--base-model",
      "wan2.7-i2v",
      "--quiet",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--datasets|Missing required/i);
  });

  test.each([
    // Model-family-specific defaults resolved by the sft-lora video profile.
    ["wan2.7-i2v", 1, 102400],
    ["wan2.5-i2v-preview", 4, 36864],
    ["wan2.2-kf2v-flash", 4, 262144],
  ])(
    "finetune video create --dry-run %s 解析 batch_size=%i / max_pixels=%i",
    async (baseModel, batchSize, maxPixels) => {
      const { stdout, stderr, exitCode } = await runSchemaCommand([
        "finetune",
        "video",
        "create",
        "--base-model",
        baseModel,
        "--datasets",
        "file-video",
        "--dry-run",
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{
        action: string;
        body: {
          model: string;
          training_type: string;
          hyper_parameters: Record<string, unknown>;
        };
      }>(stdout);
      expect(data.action).toBe("finetune.create");
      expect(data.body.model).toBe(baseModel);
      expect(data.body.training_type).toBe("efficient_sft");
      expect(data.body.hyper_parameters.batch_size).toBe(batchSize);
      expect(data.body.hyper_parameters.max_pixels).toBe(maxPixels);
      expect(data.body.hyper_parameters.learning_rate).toBe("2e-5");
      expect(data.body.hyper_parameters.lora_rank).toBe(32);
    },
  );

  test("finetune video create --dry-run 转发超参覆盖且不做 clamp", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "video",
      "create",
      "--base-model",
      "wan2.7-i2v",
      "--datasets",
      "file-video",
      "--n-epochs",
      "100",
      "--batch-size",
      "2",
      "--learning-rate",
      "1e-5",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      body: { hyper_parameters: Record<string, unknown> };
    }>(stdout);
    // Video overrides are forwarded verbatim (no [8, 1024] text clamp).
    expect(data.body.hyper_parameters.n_epochs).toBe(100);
    expect(data.body.hyper_parameters.batch_size).toBe(2);
    expect(data.body.hyper_parameters.learning_rate).toBe("1e-5");
  });
});

describe("e2e: finetune decision create (offline)", () => {
  const decisionModel = "decision-model-preview-2026-09-24";
  let fixtureDir = "";
  let train3 = "";
  let train10 = "";
  let val10 = "";
  let val10Drift = "";
  let badLabel = "";
  let fakeZip = "";

  function decisionRecord(overrides?: { instructions?: string; label?: string }): string {
    return JSON.stringify({
      state: "Customer complains the invoice title is wrong.",
      questions: {
        team: {
          type: "choice",
          instructions: overrides?.instructions ?? "Which team should handle this?",
          criteria: { billing: "Payment and billing issues", technical: "Product fault issues" },
          label: overrides?.label ?? "billing",
        },
      },
    });
  }

  function decisionLines(count: number, overrides?: { instructions?: string }): string[] {
    return Array.from({ length: count }, () => decisionRecord(overrides));
  }

  beforeAll(() => {
    fixtureDir = mkdtempSync(join(tmpdir(), "bl-finetune-decision-e2e-"));
    train3 = join(fixtureDir, "train-3.jsonl");
    train10 = join(fixtureDir, "train-10.jsonl");
    val10 = join(fixtureDir, "val-10.jsonl");
    val10Drift = join(fixtureDir, "val-10-drift.jsonl");
    badLabel = join(fixtureDir, "bad-label.jsonl");
    fakeZip = join(fixtureDir, "data.zip");
    writeFileSync(train3, decisionLines(3).join("\n"));
    writeFileSync(train10, decisionLines(10).join("\n"));
    writeFileSync(val10, decisionLines(10).join("\n"));
    writeFileSync(
      val10Drift,
      decisionLines(10, { instructions: "A different wording?" }).join("\n"),
    );
    writeFileSync(badLabel, decisionRecord({ label: "sales" }));
    writeFileSync(fakeZip, "not-a-real-zip");
  });

  afterAll(() => rmSync(fixtureDir, { recursive: true, force: true }));

  test("decision create --help 展示三个超参且不暴露文本专属 flag", async () => {
    const { stderr, exitCode } = await runCommandHelp(FINETUNE_ROUTES, [
      "finetune",
      "decision",
      "create",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--base-model/);
    expect(stderr).toMatch(/--datasets/);
    expect(stderr).toMatch(/--n-epochs/);
    expect(stderr).toMatch(/--batch-size/);
    expect(stderr).toMatch(/--learning-rate/);
    expect(stderr).not.toMatch(/--training-type|--max-length|--lora-rank|--split/);
  });

  test("decision create 缺少 --datasets 时退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--quiet",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--datasets|Missing required/i);
  });

  test("decision create 缺少 --base-model 时退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--datasets",
      "file-aaa",
      "--quiet",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--base-model|Missing required/i);
  });

  test("decision create --suffix 超过 8 字符时退出为用法错误 (2)", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      "file-aaa",
      "--suffix",
      "waytoolong",
      "--dry-run",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/suffix/i);
  });

  test("decision create --dry-run 构造 efficient_sft 默认请求体", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      "file-aaa,file-bbb",
      "--validations",
      "file-ccc",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action: string;
      body: {
        model: string;
        training_file_ids: string[];
        validation_file_ids: string[];
        training_type: string;
        hyper_parameters: Record<string, unknown>;
      };
    }>(stdout);
    expect(data.action).toBe("finetune.create");
    expect(data.body.model).toBe(decisionModel);
    expect(data.body.training_file_ids).toEqual(["file-aaa", "file-bbb"]);
    expect(data.body.validation_file_ids).toEqual(["file-ccc"]);
    expect(data.body.training_type).toBe("efficient_sft");
    // The API requires hyper_parameters in the body; omitted knobs are sent
    // with the documented defaults.
    expect(data.body.hyper_parameters).toEqual({
      n_epochs: 2,
      batch_size: 1,
      learning_rate: "2e-5",
    });
  });

  test("decision create --dry-run 仅透传三个超参与命名 flag", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      "file-aaa",
      "--n-epochs",
      "3",
      "--batch-size",
      "4",
      "--learning-rate",
      "2e-5",
      "--job-name",
      "decision-job",
      "--model-name",
      "decision-model",
      "--suffix",
      "mytune",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      body: {
        job_name: string;
        model_name: string;
        finetuned_output_suffix: string;
        hyper_parameters: Record<string, unknown>;
      };
    }>(stdout);
    expect(data.body.job_name).toBe("decision-job");
    expect(data.body.model_name).toBe("decision-model");
    expect(data.body.finetuned_output_suffix).toBe("mytune");
    expect(data.body.hyper_parameters).toEqual({
      n_epochs: 3,
      batch_size: 4,
      learning_rate: "2e-5",
    });
  });

  test("decision create --dry-run 本地路径标记 pending 且不校验不上传", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      train3,
      "--validations",
      val10,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      body: { training_file_ids: string[]; validation_file_ids: string[] };
      pending_uploads: { field: string; path: string }[];
    }>(stdout);
    expect(data.body.training_file_ids).toEqual([train3]);
    expect(data.body.validation_file_ids).toEqual([val10]);
    expect(data.pending_uploads.map((pending) => pending.field).sort()).toEqual([
      "datasets",
      "validations",
    ]);
  });

  test.each([
    ["--batch-size", "2000"],
    ["--n-epochs", "0"],
  ])("decision create 按平台参数 schema 拒绝非法 %s=%s", async (flagName, invalidValue) => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      "file-aaa",
      flagName,
      invalidValue,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/batch_size|n_epochs/);
  });

  test("decision create 本地数据校验失败时不上传", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      badLabel,
      "--output",
      "json",
    ]);
    expect(exitCode, stdout + stderr).not.toBe(0);
    const combined = `${stdout}\n${stderr}`;
    expect(combined).toMatch(/DECISION_INVALID_CHOICE_LABEL/);
    expect(combined).not.toMatch(/Uploaded .* → file-/);
  });

  test("decision create 拒绝非 .jsonl 数据文件", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      fakeZip,
      "--output",
      "json",
    ]);
    expect(exitCode, stdout + stderr).not.toBe(0);
    expect(`${stdout}\n${stderr}`).toMatch(/DECISION_UNSUPPORTED_FORMAT/);
  });

  test("decision create 仅训练集时样本数 < batch_size×10 提交前失败", async () => {
    // Default batch_size=1 → training-only minimum is 10; 3 records fail.
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      train3,
      "--output",
      "json",
    ]);
    expect(exitCode, stdout + stderr).not.toBe(0);
    const combined = `${stdout}\n${stderr}`;
    expect(combined).toMatch(/requires at least 10/);
    expect(combined).toMatch(/INSUFFICIENT_DECISION_SAMPLES|样本数检查未通过/);
    expect(combined).not.toMatch(/Uploaded .* → file-/);
  });

  test("decision create 显式 --batch-size 放大训练集门槛", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      train3,
      "--batch-size",
      "4",
      "--output",
      "json",
    ]);
    expect(exitCode, stdout + stderr).not.toBe(0);
    expect(`${stdout}\n${stderr}`).toMatch(/requires at least 40/);
  });

  test("decision create 有验证集时训练集门槛降为 batch_size 且验证集同检", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      train3,
      "--validations",
      val10,
      "--batch-size",
      "4",
      "--output",
      "json",
    ]);
    expect(exitCode, stdout + stderr).not.toBe(0);
    const combined = `${stdout}\n${stderr}`;
    expect(combined).toMatch(/training dataset has 3 sample\(s\), requires at least 4/);
    expect(combined).not.toMatch(/validation dataset has/);
    expect(combined).not.toMatch(/Uploaded .* → file-/);
  });

  test("decision create 样本数达标时通过 gate（后续上传命中 mock 404）", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      train10,
      "--output",
      "json",
    ]);
    // The gate passes at the ≥10 boundary; the upload then hits the loopback
    // 404 (no real network), proving the failure is no longer the sample gate.
    expect(exitCode, stdout + stderr).not.toBe(0);
    const combined = `${stdout}\n${stderr}`;
    expect(combined).not.toMatch(/sample-count check failed|样本数检查未通过/);
    expect(combined).toMatch(/unexpected path/);
  });

  test("decision create 训练/验证问题定义漂移发出 warning 后继续", async () => {
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      train10,
      "--validations",
      val10Drift,
      "--output",
      "json",
    ]);
    // Warning only (not blocking): the flow proceeds to the upload, which
    // fails on the loopback 404.
    expect(exitCode, stdout + stderr).not.toBe(0);
    expect(stderr).toMatch(/DECISION_QUESTION_DEFINITION_MISMATCH/);
    expect(stderr).toMatch(/team/);
    expect(stderr).toMatch(/unexpected path/);
  });

  test("decision create 训练/验证定义一致时不发漂移 warning", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "decision",
      "create",
      "--base-model",
      decisionModel,
      "--datasets",
      train10,
      "--validations",
      val10,
      "--output",
      "json",
    ]);
    expect(exitCode).not.toBe(0);
    expect(stderr).not.toMatch(/DECISION_QUESTION_DEFINITION_MISMATCH/);
    expect(stderr).toMatch(/unexpected path/);
  });
});

describe("e2e: finetune high-risk confirmation", () => {
  test("finetune delete --help 展示 runtime 注入的 --yes", async () => {
    const { stderr, exitCode } = await runSchemaCommand(["finetune", "delete", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--yes/i);
  });

  test("finetune delete 无 --yes 返回确认请求 (7)", async () => {
    const { stderr, exitCode } = await runSchemaCommand([
      "finetune",
      "delete",
      "--job-id",
      "ft-xxx",
      "--api-key",
      "e2e-dummy-key",
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(7);
    expect(JSON.parse(stderr)).toMatchObject({
      error: { code: 7, type: "requires_confirmation" },
    });
  });
});

describe.skipIf(!isDashScopeE2EReady())("e2e: finetune (DashScope)", () => {
  /**
   * 不同开发者的 key 状态不一：可能鉴权失败、可能账号下没有任何微调记录、
   * 也可能受区域/权限限制。因此本用例不假设"有数据"或"调用成功"：
   *   - 成功（exit 0）：响应必须可解析；jobs 可能为空数组或不存在。
   *   - 失败（非零退出）：只要 CLI 把服务端/鉴权错误优雅上抛（stderr 有内容、
   *     而非进程崩溃），即视为通过。
   */
  test("finetune list --output json 优雅返回（空账号或鉴权失败均通过）", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(FINETUNE_ROUTES, [
      "finetune",
      "list",
      "--page-size",
      "5",
      "--output",
      "json",
    ]);
    if (exitCode === 0) {
      const data = parseStdoutJson<{ data?: { jobs?: unknown[] } }>(stdout);
      expect(data).toBeTruthy();
      if (data.data?.jobs) {
        expect(Array.isArray(data.data.jobs)).toBe(true);
      }
    } else {
      expect(stderr.length).toBeGreaterThan(0);
    }
  }, 60_000);
});

describe("finetune complete recipe (offline)", () => {
  const recipeArgs = [
    "finetune",
    "text",
    "create",
    "--base-model",
    "qwen3-4b-instruct-2507",
    "--datasets",
    "file-jev",
    "--job-name",
    "jev-train",
    "--model-name",
    "jev-model",
    "--priority",
    "L0",
    "--n-epochs",
    "1",
    "--batch-size",
    "8",
    "--learning-rate",
    "5e-5",
    "--max-length",
    "32768",
    "--eval-steps",
    "50",
    "--lora-alpha",
    "16",
    "--lora-dropout",
    "0.1",
    "--lora-rank",
    "8",
    "--lr-scheduler-type",
    "linear",
    "--save-strategy",
    "epoch",
    "--save-total-limit",
    "3",
    "--split",
    "0.9",
    "--max-split-val-dataset-sample",
    "1000",
    "--data-augmentation",
    "false",
    "--dry-run",
    "--output",
    "json",
  ];
  test("preserves names, priority and every explicit hyperparameter", async () => {
    const result = await runSchemaCommand(recipeArgs);
    expect(result.exitCode, result.stderr).toBe(0);
    const response = parseStdoutJson<{ body: Record<string, unknown> }>(result.stdout);
    expect(response.body).toMatchObject({
      job_name: "jev-train",
      model_name: "jev-model",
      priority: "L0",
    });
    expect(response.body.hyper_parameters).toEqual({
      n_epochs: 1,
      batch_size: 8,
      learning_rate: "5e-5",
      max_length: 32768,
      eval_steps: 50,
      lora_alpha: 16,
      lora_dropout: 0.1,
      lora_rank: 8,
      lr_scheduler_type: "linear",
      save_strategy: "epoch",
      save_total_limit: 3,
      split: 0.9,
      max_split_val_dataset_sample: 1000,
      data_augmentation: false,
    });
  });
  test.each([
    ["--lora-rank", "0"],
    ["--lora-dropout", "1"],
    ["--split", "1"],
    ["--priority", "L9"],
  ])("rejects invalid %s before submission", async (flagName, invalidValue) => {
    const invalidArgs = [...recipeArgs];
    invalidArgs[invalidArgs.indexOf(flagName) + 1] = invalidValue;
    const result = await runSchemaCommand(invalidArgs);
    expect(result.exitCode).toBe(2);
  });
});

describe("finetune text create mixed training (offline)", () => {
  const baseArgs = [
    "finetune",
    "text",
    "create",
    "--base-model",
    "qwen3-8b",
    "--datasets",
    "file-aaa",
    "--dry-run",
    "--output",
    "json",
  ];

  async function previewHyperParameters(extra: string[]): Promise<Record<string, unknown>> {
    const { stdout, stderr, exitCode } = await runSchemaCommand([...baseArgs, ...extra]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ body: { hyper_parameters: Record<string, unknown> } }>(stdout);
    return data.body.hyper_parameters;
  }

  test("--augmentation-types 按小写下发并自动开启 data_augmentation", async () => {
    // preset-datasets returns `mix_V2`; the create API documents lowercase codes.
    expect(
      await previewHyperParameters([
        "--augmentation-types",
        "mix_V2",
        "--augmentation-ratio",
        "0.5",
      ]),
    ).toMatchObject({
      data_augmentation: true,
      augmentation_types: "mix_v2",
      augmentation_ratio: "0.5",
    });
  });

  test("多个数据集与倍率按位置对应并去掉空白", async () => {
    expect(
      await previewHyperParameters([
        "--augmentation-types",
        " mix_V2 , vl_mix ",
        "--augmentation-ratio",
        "0.5, 1.25",
      ]),
    ).toMatchObject({
      data_augmentation: true,
      augmentation_types: "mix_v2,vl_mix",
      augmentation_ratio: "0.5,1.25",
    });
  });

  test("--data-augmentation 不在参数配置里也原样下发", async () => {
    // The real schema has no data_augmentation entry; the flag must not be
    // rejected by the schema check.
    expect(await previewHyperParameters(["--data-augmentation", "true"])).toMatchObject({
      data_augmentation: true,
    });
  });

  test("未传混合训练 flag 时请求体不带相关字段", async () => {
    const hyperParameters = await previewHyperParameters([]);
    expect(
      Object.keys(hyperParameters).some((parameterName) => /augmentation/.test(parameterName)),
    ).toBe(false);
  });

  test.each([
    ["only --augmentation-types", ["--augmentation-types", "mix_V2"], /--augmentation-ratio/],
    ["only --augmentation-ratio", ["--augmentation-ratio", "0.5"], /--augmentation-types/],
    [
      "conflict with --data-augmentation false",
      [
        "--augmentation-types",
        "mix_V2",
        "--augmentation-ratio",
        "0.5",
        "--data-augmentation",
        "false",
      ],
      /--data-augmentation false/,
    ],
    [
      "empty item",
      ["--augmentation-types", "mix_V2,,vl_mix", "--augmentation-ratio", "0.5,1"],
      /empty items|空项/,
    ],
    [
      "ratio count mismatch",
      ["--augmentation-types", "mix_V2,vl_mix", "--augmentation-ratio", "0.5"],
      /one ratio per|逐项对应/,
    ],
    [
      "ratio above 2",
      ["--augmentation-types", "mix_V2", "--augmentation-ratio", "2.5"],
      /within \[0, 2\]|0\.0~2\.0/,
    ],
    [
      "non-numeric ratio",
      ["--augmentation-types", "mix_V2", "--augmentation-ratio", "abc"],
      /within \[0, 2\]|0\.0~2\.0/,
    ],
  ])("rejects %s as a usage error before any request", async (_case, extra, pattern) => {
    const queryBefore = lastSchemaQuery;
    const { stdout, stderr, exitCode } = await runSchemaCommand([...baseArgs, ...extra]);
    expect(exitCode, stdout + stderr).toBe(2);
    expect(stderr).toMatch(pattern);
    expect(lastSchemaQuery).toBe(queryBefore);
  });
});

describe("finetune text create OSS mount (offline)", () => {
  const commandArgs = ["finetune", "text", "create", "--base-model", "qwen3-8b"];
  const previewArgs = (datasets: string): string[] => [
    ...commandArgs,
    "--datasets",
    datasets,
    "--dry-run",
    "--output",
    "json",
  ];

  interface DatasetEntry {
    data_source_type: string;
    file_id?: string;
    mount_storage?: { region: string; bucket: string; file_path: string };
  }

  interface PreviewBody {
    training_file_ids?: string[];
    validation_file_ids?: string[];
    training_datasets?: DatasetEntry[];
    validation_datasets?: DatasetEntry[];
  }

  interface Preview {
    body: PreviewBody;
    pending: Array<{ field: string; path: string }>;
  }

  async function preview(args: string[]): Promise<Preview> {
    const { stdout, stderr, exitCode } = await runSchemaCommand(args);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      body: PreviewBody;
      pending_uploads?: Array<{ field: string; path: string }>;
    }>(stdout);
    return { body: data.body, pending: data.pending_uploads ?? [] };
  }

  test("oss:// entry is sent as a mount in the default region, replacing the flat file-id field", async () => {
    const { body } = await preview(previewArgs("oss://my-bucket/datasets/train/data.jsonl"));
    expect(body.training_datasets).toEqual([
      {
        data_source_type: "oss_mount",
        mount_storage: {
          region: "cn-beijing",
          bucket: "my-bucket",
          file_path: "datasets/train/data.jsonl",
        },
      },
    ]);
    expect(body).not.toHaveProperty("training_file_ids");
  });

  test("--oss-region applies to every mount of both fields", async () => {
    const { body } = await preview([
      ...commandArgs,
      "--datasets",
      "oss://train-bucket/train/data.jsonl,oss://other-bucket/more/data.jsonl",
      "--validations",
      "oss://eval-bucket/eval/data.jsonl",
      "--oss-region",
      "ap-southeast-1",
      "--dry-run",
      "--output",
      "json",
    ]);
    const regions = [...(body.training_datasets ?? []), ...(body.validation_datasets ?? [])].map(
      (entry) => entry.mount_storage?.region,
    );
    expect(regions).toEqual(["ap-southeast-1", "ap-southeast-1", "ap-southeast-1"]);
  });

  test("--oss-region is sent as given: the service judges whether it can mount", async () => {
    const { body } = await preview([
      ...previewArgs("oss://my-bucket/data.jsonl"),
      "--oss-region",
      "cn-hangzhou",
    ]);
    expect(body.training_datasets?.[0]?.mount_storage?.region).toBe("cn-hangzhou");
  });

  test("file-ids and local paths share the dataset entries with a mount, both in training and validation", async () => {
    const localPath = join(e2eFixturesDir, ".dataset-valid.jsonl");
    const { body, pending } = await preview([
      ...commandArgs,
      "--datasets",
      `file-aaa,${localPath},oss://my-bucket/train/data.jsonl`,
      "--validations",
      "file-ccc",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(body.training_datasets).toEqual([
      { data_source_type: "file_id", file_id: "file-aaa" },
      { data_source_type: "file_id", file_id: localPath },
      {
        data_source_type: "oss_mount",
        mount_storage: {
          region: "cn-beijing",
          bucket: "my-bucket",
          file_path: "train/data.jsonl",
        },
      },
    ]);
    expect(body.validation_datasets).toEqual([
      { data_source_type: "file_id", file_id: "file-ccc" },
    ]);
    expect(pending).toEqual([{ field: "datasets", path: localPath }]);
    expect(body).not.toHaveProperty("training_file_ids");
    expect(body).not.toHaveProperty("validation_file_ids");
  });

  test("an OSS mount on the validation set alone also moves the training set to dataset entries", async () => {
    const { body } = await preview([
      ...previewArgs("file-aaa"),
      "--validations",
      "oss://my-bucket/eval/data.jsonl",
    ]);
    expect(body.training_datasets).toEqual([{ data_source_type: "file_id", file_id: "file-aaa" }]);
    expect(body.validation_datasets?.[0]?.mount_storage).toEqual({
      region: "cn-beijing",
      bucket: "my-bucket",
      file_path: "eval/data.jsonl",
    });
    expect(body).not.toHaveProperty("training_file_ids");
  });

  test("without an OSS mount the request keeps the flat file-id form", async () => {
    const { body } = await preview(previewArgs("file-aaa"));
    expect(body.training_file_ids).toEqual(["file-aaa"]);
    expect(body).not.toHaveProperty("training_datasets");
    expect(body).not.toHaveProperty("validation_datasets");
  });

  test.each([
    [
      "no object key",
      ["--datasets", "oss://my-bucket"],
      /--datasets entry .*oss:\/\/my-bucket.* is missing the object key/,
    ],
    [
      "no bucket",
      ["--datasets", "oss:///data.jsonl"],
      /--datasets entry .*oss:\/\/\/data.jsonl.* is missing the bucket/,
    ],
    ["a zip on the training set", ["--datasets", "oss://my-bucket/train.zip"], /zip file/],
    [
      "a zip on the validation set",
      ["--datasets", "file-aaa", "--validations", "oss://my-bucket/eval.zip"],
      /--validations entry .*eval\.zip.* points at a zip file/,
    ],
  ])("rejects %s as a usage error before any request", async (_case, extra, pattern) => {
    const queryBefore = lastSchemaQuery;
    const { stdout, stderr, exitCode } = await runSchemaCommand([
      ...commandArgs,
      ...extra,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stdout + stderr).toBe(2);
    expect(stderr).toMatch(pattern);
    expect(lastSchemaQuery).toBe(queryBefore);
  });

  test.each([
    ["audio", ["finetune", "audio", "create", "--base-model", "cosyvoice-v3-flash"]],
    [
      "decision",
      ["finetune", "decision", "create", "--base-model", "decision-model-preview-2026-09-24"],
    ],
  ])(
    "rejects an oss:// entry on %s create: that request cannot carry a mount",
    async (_modality, command) => {
      const queryBefore = lastSchemaQuery;
      const { stdout, stderr, exitCode } = await runSchemaCommand([
        ...command,
        "--datasets",
        "oss://my-bucket/train/data.jsonl",
        "--dry-run",
        "--output",
        "json",
      ]);
      expect(exitCode, stdout + stderr).toBe(2);
      expect(stderr).toMatch(/only supported by finetune text create/);
      expect(lastSchemaQuery).toBe(queryBefore);
    },
  );
});
