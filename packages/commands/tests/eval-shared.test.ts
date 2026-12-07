import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { BailianError, ExitCode, httpTransport, type Client } from "bailian-cli-core";
import {
  EVAL_SCENARIOS,
  asyncPayloadOf,
  evalTargetCodeOf,
  objectOf,
  parseCommaNumberIds,
  parseConfigRecord,
  readJsonlRecords,
  recordsOf,
  requireNotLegacyBaseline,
  requireNotTerminalForAbort,
  requireTerminalStatus,
  scenarioOf,
  validateConcurrency,
  validateNameFlag,
  validatePollFlags,
  waitForAsyncTask,
} from "../src/commands/eval/shared.ts";
import { waitForDownload } from "../src/commands/eval/report-shared.ts";
import {
  buildBaselineTaskRequest,
  buildBenchmarks,
  buildCustomTaskRequest,
  buildDimensionList,
  buildPredictConfig,
  flattenOfficialTargets,
  officialTargetsRequest,
  resolveSampleFormat,
} from "../src/commands/eval/task-shared.ts";
import { buildBuckets } from "../src/commands/eval/bucket-apply.ts";
import { buildCreateDatasetRequest } from "../src/commands/dataset/create.ts";
import { createSettledDetector } from "../src/commands/dataset/version.ts";
import { limitFileName, uploadToOss } from "../src/shared/oss-upload.ts";
import { pollUntil, withInterrupt } from "../src/shared/poll.ts";

const { openAsBlobCalls } = vi.hoisted(() => ({ openAsBlobCalls: [] as string[] }));
vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return {
    ...actual,
    openAsBlob: async (path: Parameters<typeof actual.openAsBlob>[0]) => {
      openAsBlobCalls.push(String(path));
      return actual.openAsBlob(path);
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function exitCodeOf(run: () => unknown): ExitCode {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BailianError);
    return (error as BailianError).exitCode;
  }
  throw new Error("expected a BailianError");
}

const target = { modelId: "qwen-plus", name: "Qwen Plus", source: "official", raw: {} } as const;
const dataset = { evalSetCode: "set-1", fileName: "set.jsonl", count: 12, datasetType: 17 };

describe("eval shared flag parsing", () => {
  test("numeric ID lists are trimmed, deduped and reject non-numeric entries", () => {
    expect(parseCommaNumberIds(" 3, 4 ,3,", "--dimension-ids")).toEqual([3, 4]);
    expect(exitCodeOf(() => parseCommaNumberIds("3,x", "--dimension-ids"))).toBe(ExitCode.USAGE);
    expect(exitCodeOf(() => parseCommaNumberIds(" ", "--dimension-ids"))).toBe(ExitCode.USAGE);
  });

  test("config values accept objects and reject scalars/arrays with USAGE", () => {
    expect(parseConfigRecord('{"a":1}', "--config-file")).toEqual({ a: 1 });
    expect(parseConfigRecord("b: 2", "--config-file")).toEqual({ b: 2 });
    expect(exitCodeOf(() => parseConfigRecord("[1]", "--config-file"))).toBe(ExitCode.USAGE);
    expect(exitCodeOf(() => parseConfigRecord("{oops", "--config-file"))).toBe(ExitCode.USAGE);
  });

  test("cross-flag validators report the offending flag", () => {
    expect(validateConcurrency({ concurrency: 21 })).toMatchObject({
      "en-US": expect.stringContaining("--concurrency"),
    });
    expect(validateConcurrency({ concurrency: 20 })).toBeUndefined();
    expect(validatePollFlags({ interval: 0 })).toMatchObject({
      "en-US": expect.stringContaining("--interval"),
    });
    expect(validatePollFlags({ pollTimeout: 0 })).toMatchObject({
      "en-US": expect.stringContaining("--poll-timeout"),
    });
    expect(validatePollFlags({ interval: 1, pollTimeout: 0.5 })).toBeUndefined();
    expect(validateNameFlag({ name: "   " })).toMatchObject({
      "en-US": expect.stringContaining("--name"),
    });
    expect(validateNameFlag({ name: "x".repeat(51) })).toMatchObject({
      "en-US": expect.stringContaining("50"),
    });
    expect(scenarioOf("text-generation")).toBe(EVAL_SCENARIOS["text-generation"]);
    expect(exitCodeOf(() => scenarioOf("nope"))).toBe(ExitCode.USAGE);
  });

  test("JSONL reader skips blank lines and reports the offending line", () => {
    const directory = mkdtempSync(join(tmpdir(), "eval-jsonl-"));
    try {
      writeFileSync(join(directory, "ok.jsonl"), '{"a":1}\n\n{"b":2}\n');
      expect(readJsonlRecords(join(directory, "ok.jsonl"))).toEqual([{ a: 1 }, { b: 2 }]);
      const broken = join(directory, "broken.jsonl");
      writeFileSync(broken, '{"a":1}\nnot json\n');
      expect(exitCodeOf(() => readJsonlRecords(broken))).toBe(ExitCode.USAGE);
      expect(() => readJsonlRecords(broken)).toThrow(/broken\.jsonl:2/);
      writeFileSync(broken, "[1]\n");
      expect(() => readJsonlRecords(broken)).toThrow(/:1: each line must be a JSON object/);
      expect(exitCodeOf(() => readJsonlRecords(join(directory, "missing.jsonl")))).toBe(
        ExitCode.GENERAL,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("eval shared payload normalizers", () => {
  test("recordsOf/objectOf normalize bare, data and result wrappers", () => {
    expect(recordsOf([{ a: 1 }, null, "x"])).toEqual([{ a: 1 }]);
    expect(recordsOf({ data: [{ b: 2 }] })).toEqual([{ b: 2 }]);
    expect(recordsOf({ result: [] })).toEqual([]);
    expect(recordsOf(undefined)).toEqual([]);
    expect(objectOf({ data: { id: 7 } })).toEqual({ id: 7 });
    expect(objectOf({ data: { id: 7 }, extra: true })).toEqual({ data: { id: 7 }, extra: true });
    expect(objectOf(null)).toEqual({});
  });

  test("asyncPayloadOf finds the async task body and surfaces protocol failures", () => {
    const body = { asyncTaskId: "t-1", asyncTaskStatus: "Running", success: true };
    expect(asyncPayloadOf({ data: { DataV2: { data: { data: body } } } })).toEqual(body);
    expect(asyncPayloadOf(body)).toEqual(body);
    const failure = {
      success: false,
      errorCode: "Denied",
      errorMsg: "original denial",
      data: null,
    };
    expect(() => asyncPayloadOf({ data: { DataV2: { data: { data: failure } } } })).toThrow(
      "original denial",
    );
  });

  test("task guards: legacy baseline, terminal delete, abortable status", () => {
    expect(() => evalTargetCodeOf({})).toThrow(BailianError);
    expect(
      evalTargetCodeOf({
        evaluationTaskConfig: {
          graderTaskConfig: { evalTargetList: [{ targetCode: "target-q" }] },
        },
      }),
    ).toBe("target-q");
    expect(() =>
      requireNotLegacyBaseline({ taskType: "BENCHMARK_LEADERBOARD_V2" }, "rename"),
    ).toThrow(/Legacy baseline/);
    requireNotLegacyBaseline({ taskType: "GRADER" }, "rename");
    requireTerminalStatus({ status: "FINISH" });
    expect(() => requireTerminalStatus({ status: "RUNNING" })).toThrow(/Only FINISH/);
    requireNotTerminalForAbort({ status: "RUNNING" });
    expect(() => requireNotTerminalForAbort({ status: "WAITING" })).toThrow(/cannot be aborted/);
  });
});

describe("task request builders", () => {
  test("online custom task mirrors the console create payload", () => {
    const request = buildCustomTaskRequest({
      name: "qa",
      description: "desc",
      scenario: "text-generation",
      target,
      concurrency: 4,
      samplesPerCase: 2,
      dataset,
      dimensions: [
        { configSource: "DIMENSION", dimensionCode: "3" },
        { configSource: "TEMPLATE", dimensionCode: "tpl", templateParams: { k: 1 } },
      ],
      predictConfig: buildPredictConfig({ systemPrompt: "sys", modelParams: { temperature: 0.1 } }),
      rankingId: 9,
    });
    const reqDTO = request.reqDTO as Record<string, unknown>;
    expect(reqDTO).toMatchObject({
      taskName: "qa",
      taskType: "GRADER",
      source: "EVALUATION",
      description: "desc",
      bindLeaderboard: true,
      leaderboardList: [{ id: 9 }],
    });
    const config = reqDTO.evaluationTaskConfig as Record<string, unknown>;
    expect(config).toMatchObject({ evalResultType: "ONLINE_INFERENCE" });
    expect(config.taskModeConfig).toEqual({ mode: "ONLINE" });
    const grader = config.graderTaskConfig as Record<string, unknown>;
    expect(grader).toMatchObject({
      evalScenario: "text_generation",
      sampleFormat: "CHATML",
      targetConcurrency: 4,
      inferenceSampleCount: 2,
      evalTaskType: "TG",
    });
    expect(grader.dimensionList).toHaveLength(2);
    const modelConfig = (reqDTO.modelConfigList as unknown[])[0];
    expect(modelConfig).toMatchObject({
      modelId: "qwen-plus",
      modelType: "BM",
      source: "DASH_SCOPE",
      ancestorModelId: "qwen-plus",
      parameters: { temperature: 0.1 },
    });
    expect((modelConfig as Record<string, unknown>).predictConfig).toEqual({
      modelParam: '{"temperature":0.1}',
      systemMessage: "sys",
    });
  });

  test("offline result file switches to system targets and PROMPT_COMPLETION follows type 2", () => {
    const request = buildCustomTaskRequest({
      name: "offline",
      scenario: "text-generation",
      target,
      concurrency: 8,
      samplesPerCase: 1,
      dataset: { ...dataset, datasetType: 2 },
      dimensions: [{ configSource: "DIMENSION", dimensionCode: "1" }],
    });
    const config = (request.reqDTO as Record<string, unknown>).evaluationTaskConfig as Record<
      string,
      unknown
    >;
    const grader = config.graderTaskConfig as Record<string, unknown>;
    expect(grader.sampleFormat).toBe("PROMPT_COMPLETION");
    expect((grader.evalTargetList as unknown[])[0]).toMatchObject({ type: "model" });
    expect(resolveSampleFormat(undefined)).toBe("CHATML");
    const offline = buildCustomTaskRequest({
      name: "offline",
      scenario: "text-generation",
      target,
      concurrency: 8,
      samplesPerCase: 1,
      resultFile: { fileKey: "model_evaluate/1.xlsx", fileName: "1.xlsx" },
      dimensions: [{ configSource: "DIMENSION", dimensionCode: "1" }],
    });
    const offlineConfig = (offline.reqDTO as Record<string, unknown>)
      .evaluationTaskConfig as Record<string, unknown>;
    expect(offlineConfig.taskModeConfig).toEqual({ mode: "OFFLINE" });
    expect(offlineConfig).not.toHaveProperty("evalResultType");
    expect(
      ((offlineConfig.graderTaskConfig as Record<string, unknown>).evalTargetList as unknown[])[0],
    ).toMatchObject({ type: "system" });
  });

  test("dimension config entries, benchmarks and baseline requests", () => {
    expect(
      buildDimensionList([
        { id: 3 },
        { type: "template", templateCode: "t", templateParams: { a: 1 } },
      ]),
    ).toEqual([
      { configSource: "DIMENSION", dimensionCode: "3" },
      { configSource: "TEMPLATE", dimensionCode: "t", templateParams: { a: 1 } },
    ]);
    expect(exitCodeOf(() => buildDimensionList([]))).toBe(ExitCode.USAGE);
    expect(exitCodeOf(() => buildDimensionList([{ id: 0 }]))).toBe(ExitCode.USAGE);
    expect(exitCodeOf(() => buildDimensionList([{ type: "template" }]))).toBe(ExitCode.USAGE);
    expect(exitCodeOf(() => buildDimensionList([{ type: "other" }]))).toBe(ExitCode.USAGE);
    expect(buildBenchmarks(["b1", "b2"], { b2: ["lvl/a"] })).toEqual([
      { code: "b1", selectedLevelPaths: [] },
      { code: "b2", selectedLevelPaths: ["lvl/a"] },
    ]);
    expect(exitCodeOf(() => buildBenchmarks(["b1"], { b1: ["lvl/a", 3] }))).toBe(ExitCode.USAGE);
    expect(exitCodeOf(() => buildBenchmarks(["b1"], { b1: "lvl/a" }))).toBe(ExitCode.USAGE);
    expect(exitCodeOf(() => buildBenchmarks(["b1"], { b1: [" "] }))).toBe(ExitCode.USAGE);
    const baseline = buildBaselineTaskRequest({
      name: "base",
      scenario: "vision-understanding",
      target: { ...target, source: "deployed" },
      benchmarks: [{ code: "b1", selectedLevelPaths: [] }],
      samplePercent: 30,
      concurrency: 8,
    }) as { reqDTO: Record<string, unknown> };
    expect(baseline.reqDTO).toMatchObject({ taskType: "GRADER_BENCHMARK", source: "EVALUATION" });
    const benchmarkConfig = (baseline.reqDTO.evaluationTaskConfig as Record<string, unknown>)
      .benchmarkConfig as Record<string, unknown>;
    expect(benchmarkConfig).toMatchObject({
      evalScenario: "visual_understanding",
      samplePercent: 30,
      samplePercentEnabled: true,
    });
    expect(
      ((benchmarkConfig.evalTargetList as unknown[])[0] as Record<string, unknown>).config,
    ).toMatchObject({
      modelConfig: { modelId: "qwen-plus", modelCategory: "DEPLOYED" },
    });
  });

  test("target listing requests and flattening keep only model rows", () => {
    expect(
      officialTargetsRequest({ page: 2, pageSize: 50, name: "qwen", capabilities: ["TG"] }),
    ).toEqual({
      input: {
        capabilities: ["TG"],
        supports: { inference: true, eval: true },
        pageNo: 2,
        pageSize: 50,
        queryApplyStatus: true,
        queryPermissions: true,
        queryActivationStatus: true,
        group: true,
        name: "qwen",
      },
    });
    expect(officialTargetsRequest({ page: 1, pageSize: 10 }).input).not.toHaveProperty(
      "capabilities",
    );
    const flattened = flattenOfficialTargets({
      pageNo: 1,
      total: 2,
      list: [{ items: [{ model: "a", name: "A", capabilities: ["TG", 1] }, { name: "no model" }] }],
    });
    expect(flattened.records.map((entry) => entry.modelId)).toEqual(["a"]);
    expect(flattened.records[0]).toMatchObject({
      name: "A",
      source: "official",
      capabilities: ["TG"],
    });
    expect(flattenOfficialTargets({}).records).toEqual([]);
  });
});

describe("bucket config", () => {
  const sample = {
    buckets: [
      { bucketName: "bad", conditions: [{ dimensionKey: "acc", operator: "FAIL" }] },
      { bucketName: "good", conditions: [{ dimensionKey: "acc", operator: "PASS" }] },
    ],
  };
  test("order follows array position and sample view accepts PASS/FAIL only", () => {
    expect(buildBuckets(sample, false)).toEqual([
      { bucketName: "bad", order: 1, conditions: [{ dimensionKey: "acc", operator: "FAIL" }] },
      { bucketName: "good", order: 2, conditions: [{ dimensionKey: "acc", operator: "PASS" }] },
    ]);
    expect(exitCodeOf(() => buildBuckets(sample, true))).toBe(ExitCode.USAGE);
  });
  test("aggregate view requires BETWEEN with numeric bounds", () => {
    const aggregate = {
      buckets: [
        {
          bucketName: "mid",
          conditions: [{ dimensionKey: "score", operator: "BETWEEN", min: 1, max: 2 }],
        },
      ],
    };
    expect(buildBuckets(aggregate, true)[0]?.conditions[0]).toEqual({
      dimensionKey: "score",
      operator: "BETWEEN",
      min: 1,
      max: 2,
    });
    expect(exitCodeOf(() => buildBuckets({ buckets: [] }, false))).toBe(ExitCode.USAGE);
    expect(
      exitCodeOf(() => buildBuckets({ buckets: [{ bucketName: "", conditions: [] }] }, false)),
    ).toBe(ExitCode.USAGE);
    expect(
      exitCodeOf(() =>
        buildBuckets(
          {
            buckets: [
              {
                bucketName: "x",
                conditions: [{ dimensionKey: "score", operator: "BETWEEN", min: 1 }],
              },
            ],
          },
          true,
        ),
      ),
    ).toBe(ExitCode.USAGE);
  });
});

describe("dataset create request", () => {
  test("chatml adds sampleFormat; publish drives releaseAfterImport", () => {
    const base = {
      name: "set",
      schema: "eval-chatml" as const,
      fileName: "set.jsonl",
      fileKey: "k",
    };
    expect(buildCreateDatasetRequest({ ...base, publish: true })).toEqual({
      input: {
        name: "set",
        datasetGroupType: 17,
        releaseAfterImport: true,
        dataSourceType: 0,
        importFileList: [{ fileName: "set.jsonl", fileKey: "k" }],
        sampleFormat: "chatml",
      },
    });
    const vision = buildCreateDatasetRequest({
      ...base,
      schema: "eval-vision",
      publish: false,
      description: " d ",
    });
    expect(vision.input.releaseAfterImport).toBe(false);
    expect(vision.input).not.toHaveProperty("sampleFormat");
    expect(vision.input.datasetGroupType).toBe(18);
  });
});

describe("OSS upload", () => {
  function sampleFile(): string {
    const directory = mkdtempSync(join(tmpdir(), "eval-oss-"));
    const filePath = join(directory, "sample.jsonl");
    writeFileSync(filePath, '{"messages":[]}\n');
    return filePath;
  }

  test("limitFileName mirrors the console sanitizer", () => {
    expect(limitFileName("a/b/评测 set (1).jsonl")).toBe("a/b/评测set1.jsonl");
    expect(limitFileName(`${"x".repeat(70)}.jsonl`)).toHaveLength(60 + 6);
    expect(limitFileName("noext")).toBe("noext");
  });

  test("uploadToOss posts the policy fields and file to the policy host", async () => {
    const filePath = sampleFile();
    const consoleCall = vi.fn<Client["console"]>().mockResolvedValue({
      data: {
        DataV2: {
          data: {
            data: {
              host: "https://oss.example.test",
              dir: "copus-train/",
              accessid: "ak",
              policy: "policy==",
              signature: "sig",
              stsSecurityToken: "token",
            },
          },
        },
      },
    });
    const client: Pick<Client, "console"> = {
      console: async <T>(api: string, data: Record<string, unknown>) =>
        (await consoleCall(api, data)) as T,
    };
    const fetch = vi
      .spyOn(httpTransport, "fetch")
      .mockResolvedValue(new Response("", { status: 200 }));
    openAsBlobCalls.length = 0;
    const result = await uploadToOss(
      client,
      "zeldaEasy.bmp.ossRpcService.getOssPostPolicy",
      {},
      filePath,
      "copus-train-",
    );
    expect(consoleCall).toHaveBeenCalledWith("zeldaEasy.bmp.ossRpcService.getOssPostPolicy", {});
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://oss.example.test");
    const form = init?.body as FormData;
    expect(form.get("OSSAccessKeyId")).toBe("ak");
    expect(form.get("x-oss-security-token")).toBe("token");
    expect(form.get("policy")).toBe("policy==");
    expect(form.get("Signature")).toBe("sig");
    expect(form.get("key")).toBe(result.fileKey);
    expect(result.fileKey).toMatch(/^copus-train\/copus-train-\d+-sample\.jsonl$/);
    expect(result.url).toBe(`https://oss.example.test/${result.fileKey}`);
    expect(openAsBlobCalls).toEqual([filePath]);
    const uploadedFile = form.get("file") as File;
    expect(uploadedFile.name).toBe("sample.jsonl");
    await expect(uploadedFile.text()).resolves.toBe('{"messages":[]}\n');
    await expect(
      uploadToOss(client, "zeldaEasy.bmp.ossRpcService.getOssPostPolicy", {}, filePath, ""),
    ).resolves.toMatchObject({
      fileKey: expect.stringMatching(/^copus-train\/\d+-sample\.jsonl$/),
    });
  });

  test("protocol-relative policy hosts are upgraded to https", async () => {
    const filePath = sampleFile();
    const client: Pick<Client, "console"> = {
      console: vi.fn().mockResolvedValue({
        data: {
          DataV2: {
            data: {
              data: { host: "//bucket.oss-cn-beijing.example.test", policy: "p", signature: "s" },
            },
          },
        },
      }),
    };
    const fetch = vi
      .spyOn(httpTransport, "fetch")
      .mockResolvedValue(new Response("", { status: 200 }));
    const result = await uploadToOss(client, "policy", {}, filePath, "p/");
    expect(fetch.mock.calls[0]![0]).toBe("https://bucket.oss-cn-beijing.example.test");
    expect(result.url).toBe(`https://bucket.oss-cn-beijing.example.test/${result.fileKey}`);
  });

  test("OSS failures keep the HTTP status and body", async () => {
    const filePath = sampleFile();
    const client: Pick<Client, "console"> = {
      console: vi.fn().mockResolvedValue({
        data: {
          DataV2: {
            data: { data: { host: "https://oss.example.test", policy: "p", signature: "s" } },
          },
        },
      }),
    };
    vi.spyOn(httpTransport, "fetch").mockResolvedValue(
      new Response("denied by policy", { status: 403 }),
    );
    await expect(uploadToOss(client, "policy", {}, filePath, "p/")).rejects.toThrow(
      /HTTP 403.*denied by policy/,
    );
    const incomplete: Pick<Client, "console"> = {
      console: vi.fn().mockResolvedValue({ data: { DataV2: { data: { data: { host: "h" } } } } }),
    };
    await expect(uploadToOss(incomplete, "policy", {}, "x", "p/")).rejects.toThrow(
      /OSS post policy is incomplete/,
    );
  });
});

describe("pollUntil", () => {
  test("an already terminal initial value skips the first query", async () => {
    const query = vi.fn();
    const result = await pollUntil(query, () => true, {
      intervalSeconds: 1,
      pollTimeoutSeconds: 10,
      timeoutMessage: "timeout",
      initial: "done",
    });
    expect(result).toBe("done");
    expect(query).not.toHaveBeenCalled();
  });

  test("waits the interval between queries and stops at the terminal value", async () => {
    vi.useFakeTimers();
    const values = ["running", "running", "done"];
    const query = vi.fn(async () => values.shift());
    const pending = pollUntil(query, (value) => value === "done", {
      intervalSeconds: 2,
      pollTimeoutSeconds: 30,
      timeoutMessage: "timeout",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(query).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(query).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(query).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    await expect(pending).resolves.toBe("done");
    expect(query).toHaveBeenCalledTimes(3);
  });

  test("expiry aborts with TIMEOUT (exit 5) and the given message", async () => {
    vi.useFakeTimers();
    const query = vi.fn(async (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      return "running";
    });
    const pending = pollUntil(
      () => query(),
      () => false,
      {
        intervalSeconds: 5,
        pollTimeoutSeconds: 10,
        timeoutMessage: "budget exhausted",
      },
    );
    pending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).rejects.toMatchObject({
      exitCode: ExitCode.TIMEOUT,
      message: "budget exhausted",
    });
  });

  test("an in-flight query cannot outlive the total budget", async () => {
    vi.useFakeTimers();
    const query = vi.fn(() => new Promise<string>(() => undefined));
    const pending = pollUntil(query, () => false, {
      intervalSeconds: 1,
      pollTimeoutSeconds: 0.01,
      timeoutMessage: "budget exhausted",
    });
    pending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    await expect(pending).rejects.toMatchObject({
      exitCode: ExitCode.TIMEOUT,
      message: "budget exhausted",
    });
    expect(query).toHaveBeenCalledTimes(1);
  });

  test("a terminal query result arriving after expiry still times out", async () => {
    vi.useFakeTimers();
    const query = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          setTimeout(() => resolve("done"), 20);
        }),
    );
    const pending = pollUntil(query, (value) => value === "done", {
      intervalSeconds: 1,
      pollTimeoutSeconds: 0.01,
      timeoutMessage: "budget exhausted",
    });
    pending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(20);
    await expect(pending).rejects.toMatchObject({
      exitCode: ExitCode.TIMEOUT,
      message: "budget exhausted",
    });
  });

  test("a parent abort interrupts an in-flight query", async () => {
    vi.useFakeTimers();
    const parent = new AbortController();
    const pending = pollUntil(
      () => new Promise<string>(() => undefined),
      () => false,
      {
        intervalSeconds: 1,
        pollTimeoutSeconds: 60,
        timeoutMessage: "timeout",
        signal: parent.signal,
      },
    );
    parent.abort(new Error("stop now"));
    await expect(pending).rejects.toThrow("stop now");
  });

  test("a parent abort propagates the parent's reason", async () => {
    vi.useFakeTimers();
    const parent = new AbortController();
    const pending = pollUntil(
      async () => "running",
      () => false,
      {
        intervalSeconds: 1,
        pollTimeoutSeconds: 60,
        timeoutMessage: "timeout",
        signal: parent.signal,
      },
    );
    parent.abort(new Error("stop now"));
    await expect(pending).rejects.toThrow("stop now");
  });

  test("withInterrupt resolves undefined on SIGINT and rethrows other failures", async () => {
    const interrupted = withInterrupt(
      (signal) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    process.emit("SIGINT");
    await expect(interrupted).resolves.toBeUndefined();
    await expect(
      withInterrupt(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });
});

describe("eval async task failures", () => {
  test("waitForAsyncTask immediately surfaces Failed with errorMsg and does not poll again", async () => {
    const consoleCall = vi.fn();
    const client: Pick<Client, "console"> = {
      console: async <T>(api: string, data: Record<string, unknown>) =>
        (await consoleCall(api, data)) as T,
    };
    const pending = waitForAsyncTask(
      client,
      undefined,
      "asyncApi",
      {
        asyncTaskId: "async-1",
        asyncTaskStatus: "Failed",
        success: false,
        errorMsg: "server denied",
      },
      { intervalSeconds: 1, pollTimeoutSeconds: 1, timeoutMessage: "timeout" },
    );
    await expect(pending).rejects.toBeInstanceOf(BailianError);
    await expect(pending).rejects.toMatchObject({
      exitCode: ExitCode.GENERAL,
      message: expect.stringContaining("server denied"),
    });
    expect(consoleCall).not.toHaveBeenCalled();
  });

  test("waitForDownload surfaces Complete with success false and the service message", async () => {
    const consoleCall = vi.fn();
    const client: Pick<Client, "console"> = {
      console: async <T>(api: string, data: Record<string, unknown>) =>
        (await consoleCall(api, data)) as T,
    };
    const pending = waitForDownload(
      client,
      {
        asyncTaskId: "download-1",
        asyncTaskStatus: "Complete",
        success: false,
        message: "export rejected",
      },
      { taskId: 1, evalTargetCode: "target-1" },
      { intervalSeconds: 1, pollTimeoutSeconds: 1 },
    );
    await expect(pending).rejects.toBeInstanceOf(BailianError);
    await expect(pending).rejects.toMatchObject({
      exitCode: ExitCode.GENERAL,
      message: expect.stringContaining("export rejected"),
    });
    expect(consoleCall).not.toHaveBeenCalled();
  });

  test("waitForDownload surfaces Failed with errorMsg", async () => {
    const consoleCall = vi.fn();
    const client: Pick<Client, "console"> = {
      console: async <T>(api: string, data: Record<string, unknown>) =>
        (await consoleCall(api, data)) as T,
    };
    const pending = waitForDownload(
      client,
      {
        asyncTaskId: "download-2",
        asyncTaskStatus: "Failed",
        success: false,
        errorMsg: "export failed upstream",
      },
      { taskId: 1, evalTargetCode: "target-1" },
      { intervalSeconds: 1, pollTimeoutSeconds: 1 },
    );
    await expect(pending).rejects.toBeInstanceOf(BailianError);
    await expect(pending).rejects.toMatchObject({
      exitCode: ExitCode.GENERAL,
      message: expect.stringContaining("export failed upstream"),
    });
    expect(consoleCall).not.toHaveBeenCalled();
  });
});

describe("dataset version settled detector", () => {
  test("terminal import + terminal release settles on the first observation", () => {
    const settled = createSettledDetector();
    expect(settled({ datasetTaskDTO: { taskStatus: 20 }, releaseStatus: 2 })).toBe(true);
    expect(settled({ datasetTaskDTO: { taskStatus: 10 }, releaseStatus: 3 })).toBe(true);
  });
  test("a draft settles only after two consecutive observations following a finished import", () => {
    const settled = createSettledDetector();
    const draft = { datasetTaskDTO: { taskStatus: 20 }, releaseStatus: 0 };
    expect(settled(draft)).toBe(false);
    expect(settled({ datasetTaskDTO: { taskStatus: 3 }, releaseStatus: 0 })).toBe(false);
    expect(settled(draft)).toBe(false);
    expect(settled(draft)).toBe(true);
    expect(settled(null)).toBe(false);
    expect(settled({ datasetTaskDTO: { taskStatus: 23 }, releaseStatus: 0 })).toBe(false);
  });
});
