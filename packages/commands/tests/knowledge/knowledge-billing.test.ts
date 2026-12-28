import { createOutputReporter } from "bailian-cli-runtime";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { BailianError, ExitCode, type LocalizedText } from "bailian-cli-core";
import create from "../../src/commands/knowledge/kb-create.ts";
import deleteIndex from "../../src/commands/knowledge/kb-delete.ts";
import { reportCreatedKnowledgeBase } from "../../src/commands/knowledge/billing.ts";

afterEach(() => vi.restoreAllMocks());

function fixture(
  options: {
    dryRun?: boolean;
    wait?: boolean;
    quiet?: boolean;
    locale?: "en-US" | "zh-CN";
    format?: "text" | "json";
  } = {},
) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  const requestJson = vi
    .fn()
    .mockResolvedValue({ data: { pipelineId: "idx-billed", ingestionId: "job-import" } });
  const settings = {
    dryRun: options.dryRun ?? false,
    quiet: options.quiet ?? false,
    output: options.format ?? "json",
    timeout: 10,
    verbose: false,
  };
  const context = {
    flags: {
      name: "fixture",
      description: "fixture",
      docId: ["file-sample"],
      workspaceId: "ws-test",
      wait: options.wait,
    },
    settings,
    output: createOutputReporter({ settings }).output,
    localize: (text: LocalizedText) =>
      typeof text === "string" ? text : text[options.locale ?? "en-US"],
    client: {
      baseUrl: "https://ws-test.cn-beijing.maas.aliyuncs.com",
      modelWorkspaceId: "ws-test",
      modelConfigName: "default",
      requestJson,
    },
  } as unknown as Parameters<typeof create.run>[0];
  return { context, requestJson, stdout, stderr };
}

test("direct creation exposes billing in help without requiring confirmation", () => {
  expect(create.risk).toBeUndefined();
  expect(create.notes).toContainEqual(
    expect.objectContaining({
      "en-US": expect.stringContaining("720"),
      "zh-CN": expect.stringContaining("30"),
    }),
  );
});

test.each(["en-US", "zh-CN"] as const)(
  "dry-run contains billing policy and unknown allowance in %s without network",
  async (locale) => {
    const { context, requestJson, stdout } = fixture({ dryRun: true, locale });
    await create.run(context);
    expect(requestJson).not.toHaveBeenCalled();
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      notices: [
        {
          code: "KNOWLEDGE_BILLING",
          remainingAllowance: "unknown",
          url: expect.stringContaining("billing-for-knowledge-base"),
          message: expect.stringContaining("720"),
        },
      ],
    });
  },
);

test("success preserves server response and adds billing resources without polluting JSON", async () => {
  const { context, stdout, stderr } = fixture();
  await create.run(context);
  expect(JSON.parse(stdout.join(""))).toMatchObject({
    data: { pipelineId: "idx-billed" },
    resources: [{ indexId: "idx-billed", created: true }],
    notices: [{ code: "KNOWLEDGE_BILLING" }],
  });
  expect(stderr.join("")).toContain("KNOWLEDGE_BILLING");
});

test("a proxy without a workspace ID preserves the creation notice and the exact cleanup endpoint", async () => {
  const { context, stdout, stderr } = fixture();
  context.flags.workspaceId = undefined;
  const baseUrl = "https://proxy.example.test";
  Object.assign(context.client, { baseUrl, modelWorkspaceId: undefined });
  context.identity = { binName: "bl", version: "test", npmPackage: "test", clientName: "test" };
  context.commandPath = () => ["knowledge", "delete"];
  await create.run(context);
  const [resource] = JSON.parse(stdout.join("")).resources;
  expect(resource).not.toHaveProperty("workspaceId");
  expect(resource.cleanup.command.args).toEqual([
    "--index-id",
    "idx-billed",
    "--config",
    "default",
    "--base-url",
    baseUrl,
  ]);
  expect(stderr.join("")).toContain("KNOWLEDGE_BILLING");
});

test("failed wait retains created resource diagnostics even in quiet mode and preserves server error", async () => {
  const { context, requestJson, stderr } = fixture({ wait: true, quiet: true });
  const original = new BailianError("HTTP 400: original service error", ExitCode.GENERAL);
  requestJson
    .mockResolvedValueOnce({ data: { pipelineId: "idx-billed", ingestionId: "job-import" } })
    .mockRejectedValueOnce(original);
  await expect(create.run(context)).rejects.toBe(original);
  expect(stderr.join("")).toContain("idx-billed");
  expect(stderr.join("")).toContain("KNOWLEDGE_RESOURCE_CREATED");
  expect(stderr.join("")).toContain("delete-knowledge-base");
});

test.each([
  { binName: "bl", path: ["knowledge", "delete"], commandInvocation: undefined },
  { binName: "kscli", path: ["kb", "delete"], commandInvocation: undefined },
  {
    binName: "bl",
    path: ["knowledge", "delete"],
    commandInvocation: { bin: "aliyun", path: ["bl"] },
  },
])(
  "direct create reports the actual $binName cleanup command before a failed wait",
  async ({ binName, path, commandInvocation }) => {
    const { context, requestJson, stderr } = fixture({ wait: true, quiet: true });
    context.identity = {
      binName,
      commandInvocation,
      version: "test",
      npmPackage: "test",
      clientName: "test",
    };
    context.commandPath = (command) => (command === deleteIndex ? path : undefined);
    const original = new BailianError("original polling failure", ExitCode.GENERAL);
    requestJson
      .mockResolvedValueOnce({ data: { pipelineId: "idx-billed", ingestionId: "job-import" } })
      .mockRejectedValueOnce(original);
    await expect(create.run(context)).rejects.toBe(original);
    const record = stderr
      .join("")
      .trim()
      .split(/\n+/)
      .map((line) => JSON.parse(line))
      .find((value) => value.warning?.code === "KNOWLEDGE_RESOURCE_CREATED");
    expect(record.warning.details.resource.cleanup.command).toEqual({
      bin: commandInvocation?.bin ?? binName,
      path: [...(commandInvocation?.path ?? []), ...path],
      args: [
        "--index-id",
        "idx-billed",
        "--config",
        "default",
        "--base-url",
        "https://ws-test.cn-beijing.maas.aliyuncs.com",
      ],
    });
    expect(JSON.stringify(record.warning.details.resource.cleanup.command)).not.toContain("--yes");
  },
);

test("human cleanup instructions quote IDs safely and do not guess a missing route", () => {
  const { context, stderr } = fixture({ format: "text" });
  context.identity = {
    binName: "custom-cli",
    version: "test",
    npmPackage: "test",
    clientName: "test",
  };
  context.commandPath = () => ["kb", "delete"];
  const resource = reportCreatedKnowledgeBase(context, "idx'quoted");
  expect(resource.cleanup.command?.args).toEqual([
    "--index-id",
    "idx'quoted",
    "--config",
    "default",
    "--base-url",
    "https://ws-test.cn-beijing.maas.aliyuncs.com",
  ]);
  expect(stderr.join("")).toContain(
    "custom-cli kb delete --index-id 'idx'\\''quoted' --config default --base-url https://ws-test.cn-beijing.maas.aliyuncs.com",
  );
  context.commandPath = () => undefined;
  expect(reportCreatedKnowledgeBase(context, "idx").cleanup.command).toBeUndefined();
});

test("host cleanup text and structured command use the same executable invocation", () => {
  const { context, stderr } = fixture({ format: "text" });
  context.identity = {
    binName: "bl",
    commandInvocation: { bin: "aliyun", path: ["bl"] },
    version: "test",
    npmPackage: "test",
    clientName: "test",
  };
  context.commandPath = () => ["knowledge", "delete"];
  const resource = reportCreatedKnowledgeBase(context, "idx'quoted");
  expect(resource.cleanup.command).toEqual({
    bin: "aliyun",
    path: ["bl", "knowledge", "delete"],
    args: [
      "--index-id",
      "idx'quoted",
      "--config",
      "default",
      "--base-url",
      "https://ws-test.cn-beijing.maas.aliyuncs.com",
    ],
  });
  expect(resource.cleanup.requiresConfirmation).toBe(true);
  expect(stderr.join("")).toContain(
    "aliyun bl knowledge delete --index-id 'idx'\\''quoted' --config default --base-url https://ws-test.cn-beijing.maas.aliyuncs.com",
  );
});
