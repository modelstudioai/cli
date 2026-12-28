import { afterEach, expect, test, vi } from "vite-plus/test";
import { mkdtempSync, readFileSync, readdirSync, statSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BailianError,
  ExitCode,
  REGIONS,
  httpTransport,
  type LocalizedText,
  type AnyCommand,
} from "bailian-cli-core";
import { billingExport, billingExportGet, billingExportList } from "bailian-cli-commands";

const paths: string[] = [];
function outputPath() {
  const folder = mkdtempSync(join(tmpdir(), "billing-export-"));
  paths.push(folder);
  return join(folder, "bill.xlsx");
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const path of paths.splice(0)) rmSync(path, { recursive: true, force: true });
});
const task = {
  taskId: "task-123",
  scene: "billing_detail_export",
  taskType: "EXPORT",
  status: "PENDING",
  fileName: "billing.xlsx",
};
const done = {
  ...task,
  status: "SUCCESS",
  rowCount: 7,
  fileSize: 4,
  downloadUrl: "https://example.invalid/bill.xlsx?signature=private-value",
};
function setup(...responses: unknown[]) {
  const result = vi.fn();
  const openApiJson = vi.fn(async (_options: Record<string, unknown>) => ({
    success: true,
    data: responses.shift(),
  }));
  const fetch = vi.spyOn(httpTransport, "fetch").mockResolvedValue(new Response("bill"));
  const run = async (command: AnyCommand, flags: Record<string, unknown>, format = "json") => {
    await command.run({
      settings: { output: format, quiet: true, timeout: 60 },
      client: { baseUrl: REGIONS.cn, resolveOpenApiHost: (host: string) => host, openApiJson },
      localize: (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]),
      flags,
      identity: { binName: "bl" },
      output: { result, info: vi.fn(), warning: vi.fn() },
    } as never);
    return result.mock.calls.at(-1)?.[0];
  };
  return { openApiJson, fetch, run, result };
}

test("async returns the ID and never polls or downloads", async () => {
  const { run, openApiJson, fetch } = setup(task);
  expect(await run(billingExport, { async: true, days: "7" })).toMatchObject({
    taskId: task.taskId,
    status: "PENDING",
  });
  expect(openApiJson).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});
test("polls by ID on the same endpoint and saves the complete file", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const outputFile = outputPath();
  const { run, openApiJson, fetch, result } = setup(task, { ...task, status: "RUNNING" }, done);
  const pending = run(
    billingExport,
    { outputFile, days: "3", model: "demo", regionId: "ap-southeast-1" },
    "text",
  );
  await vi.waitFor(() => expect(openApiJson).toHaveBeenCalledTimes(1));
  await vi.runAllTimersAsync();
  const data = await pending;
  expect(openApiJson).toHaveBeenCalledTimes(3);
  for (const call of openApiJson.mock.calls.slice(1)) {
    expect(call[0]).toMatchObject({
      host: "modelstudio.ap-southeast-1.aliyuncs.com",
      method: "GET",
      action: "GetBillingTask",
    });
    expect(call[0].queryParams).toEqual({
      regionId: "ap-southeast-1",
      taskId: task.taskId,
      locale: "en-US",
    });
  }
  expect(data).toMatchObject({ taskId: task.taskId, status: "SUCCESS", rowCount: 7, outputFile });
  expect(JSON.stringify(result.mock.calls)).not.toContain("private-value");
  expect(result.mock.calls[0][1].text).toContain("task-123");
  expect(readFileSync(outputFile, "utf8")).toBe("bill");
  expect(fetch).toHaveBeenCalledTimes(1);
});
test("get without a file only checks status, list and get do not print signed URLs", async () => {
  for (const item of [done, task]) {
    const { run, fetch, openApiJson, result } = setup(item, { list: [item], totalCount: 1 });
    expect(await run(billingExportGet, { taskId: item.taskId })).toMatchObject({
      status: item.status,
    });
    expect(await run(billingExportList, {}, "text")).toMatchObject({
      items: [{ taskId: item.taskId }],
      totalCount: 1,
    });
    expect(openApiJson.mock.calls[1][0].queryParams).toMatchObject({
      maxResults: 20,
      scenes: '["billing_detail_export"]',
    });
    expect(JSON.stringify(result.mock.calls)).not.toContain("private-value");
    expect(fetch).not.toHaveBeenCalled();
  }
});
test("get with an output path resumes without creating a second task", async () => {
  const outputFile = outputPath();
  const { run, openApiJson } = setup(done);
  expect(await run(billingExportGet, { taskId: task.taskId, outputFile })).toMatchObject({
    outputFile,
  });
  expect(openApiJson.mock.calls[0][0].queryParams).toMatchObject({ taskId: task.taskId });
  expect(openApiJson).toHaveBeenCalledTimes(1);
});
test.each([
  { ...task, taskId: " " },
  { ...task, status: "INVALID" },
  { ...task, taskId: "unrelated" },
  { ...done, downloadUrl: null },
  { ...done, downloadUrl: "file:///secret" },
  null,
])("does not download an invalid task %#", async (response) => {
  const { run, openApiJson, fetch } = setup(response);
  await expect(
    run(billingExportGet, { taskId: task.taskId, outputFile: outputPath() }),
  ).rejects.toMatchObject({ exitCode: ExitCode.GENERAL });
  expect(openApiJson).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});
test("failed export preserves the service message and exits nonzero", async () => {
  const { run, fetch } = setup({ ...task, status: "FAILED", errorMessage: "Original failure" });
  await expect(run(billingExportGet, { taskId: task.taskId })).rejects.toMatchObject({
    message: "Original failure",
    exitCode: ExitCode.GENERAL,
  });
  expect(fetch).not.toHaveBeenCalled();
});
test("list accepts no matches but rejects a malformed response", async () => {
  const { run } = setup({ list: [], totalCount: 0 }, {});
  expect(await run(billingExportList, {})).toMatchObject({ items: [], totalCount: 0 });
  await expect(run(billingExportList, {})).rejects.toMatchObject({ exitCode: ExitCode.GENERAL });
});
test("timeout retains the task id for resuming", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { run, openApiJson } = setup(...Array.from({ length: 500 }, () => task));
  const check = expect(run(billingExport, { outputFile: outputPath() })).rejects.toMatchObject({
    exitCode: ExitCode.TIMEOUT,
    hint: expect.stringContaining(task.taskId),
  });
  await vi.waitFor(() => expect(openApiJson).toHaveBeenCalledTimes(1));
  await vi.runAllTimersAsync();
  await check;
});
test("an existing file blocks submission before creating a task", async () => {
  const outputFile = outputPath();
  writeFileSync(outputFile, "prior");
  const { run, openApiJson } = setup(done);
  await expect(run(billingExport, { outputFile })).rejects.toMatchObject({
    exitCode: ExitCode.USAGE,
  });
  expect(openApiJson).not.toHaveBeenCalled();
  expect(readFileSync(outputFile, "utf8")).toBe("prior");
});
test("incomplete downloads do not leave a partial bill", async () => {
  const { run } = setup({ ...done, fileSize: 99 });
  await expect(
    run(billingExportGet, { taskId: task.taskId, outputFile: outputPath() }),
  ).rejects.toMatchObject({
    exitCode: ExitCode.GENERAL,
    hint: expect.stringContaining(task.taskId),
  });
  expect(readdirSync(paths[0])).toEqual([]);
});

test("a poll error preserves the API error and tells the caller how to resume in the same region", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { run, openApiJson } = setup(task);
  const api = { httpStatus: 503, requestId: "test-request" };
  openApiJson
    .mockResolvedValueOnce({ success: true, data: task })
    .mockRejectedValueOnce(new BailianError("Busy", ExitCode.GENERAL, undefined, { api }));
  const check = expect(run(billingExport, { regionId: "ap-southeast-1" })).rejects.toMatchObject({
    message: "Busy",
    exitCode: ExitCode.GENERAL,
    api,
    hint: expect.stringContaining(
      "billing export get --task-id task-123 --region-id ap-southeast-1",
    ),
  });
  await Promise.all([check, vi.runAllTimersAsync()]);
  expect(openApiJson).toHaveBeenCalledTimes(2);
});
test("default destination is private and ignores a remote filename outside the directory", async () => {
  outputPath();
  const folder = paths[0];
  vi.spyOn(process, "cwd").mockReturnValue(folder);
  const { run } = setup({ ...done, fileName: "../../other.csv" });
  const expected = join(folder, "billing-task-123.csv");
  expect(await run(billingExport, {})).toMatchObject({ outputFile: expected });
  expect(readFileSync(expected, "utf8")).toBe("bill");
  if (process.platform !== "win32") expect(statSync(expected).mode & 0o777).toBe(0o600);
});
test("a file created during download cannot be overwritten", async () => {
  const outputFile = outputPath();
  const { run, fetch } = setup(done);
  fetch.mockImplementationOnce(async () => {
    writeFileSync(outputFile, "prior");
    return new Response("bill");
  });
  await expect(run(billingExport, { outputFile })).rejects.toMatchObject({
    hint: expect.stringContaining(task.taskId),
  });
  expect(readFileSync(outputFile, "utf8")).toBe("prior");
  expect(readdirSync(paths[0])).toEqual(["bill.xlsx"]);
});
test("text submit includes a follow-up command", async () => {
  const { run, result } = setup(task);
  await run(billingExport, { async: true }, "text");
  expect(result.mock.calls[0][1].text).toContain("billing export get --task-id task-123");
});

test.each<ResponseInit>([
  { status: 206, headers: { "Content-Range": "bytes 0-1/4" } },
  { status: 200, headers: { "Content-Range": "bytes 0-1/4" } },
  { status: 200, headers: { "Content-Length": "4" } },
])("a partial response without task fileSize never creates a file %#", async (response) => {
  const { run, fetch } = setup({ ...done, fileSize: undefined });
  const outputFile = outputPath();
  fetch.mockResolvedValueOnce(new Response("bi", response));
  await expect(run(billingExportGet, { taskId: task.taskId, outputFile })).rejects.toMatchObject({
    exitCode: ExitCode.GENERAL,
    hint: expect.stringContaining(task.taskId),
  });
  expect(readdirSync(paths[0])).toEqual([]);
});
test("a slow poll is bounded by the task deadline and cannot start a late download", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { run, openApiJson, fetch } = setup(task);
  openApiJson
    .mockResolvedValueOnce({ success: true, data: task })
    .mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 240000);
      return { success: true, data: done };
    });
  const outputFile = outputPath();
  const check = expect(run(billingExport, { outputFile })).rejects.toMatchObject({
    exitCode: ExitCode.TIMEOUT,
    hint: expect.stringContaining(task.taskId),
  });
  await vi.waitFor(() => expect(openApiJson).toHaveBeenCalledTimes(1));
  await Promise.all([check, vi.runAllTimersAsync()]);
  expect(openApiJson.mock.calls[1][0].signal).toBeInstanceOf(AbortSignal);
  expect(fetch).not.toHaveBeenCalled();
});
test("a task failure cannot echo a signed URL through list or get", async () => {
  const failed = { ...done, status: "FAILED", errorMessage: "Failure: " + done.downloadUrl };
  const { run, result } = setup({ list: [failed] }, failed);
  await run(billingExportList, {});
  expect(JSON.stringify(result.mock.calls)).not.toContain("private-value");
  await expect(run(billingExportGet, { taskId: task.taskId })).rejects.toMatchObject({
    message: "Failure: [REDACTED]",
  });
});
test("a timed out download preserves its error type and resume instructions", async () => {
  const { run, fetch } = setup(done);
  fetch.mockRejectedValueOnce(new DOMException("The operation timed out", "TimeoutError"));
  await expect(
    run(billingExportGet, { taskId: task.taskId, outputFile: outputPath() }),
  ).rejects.toMatchObject({
    exitCode: ExitCode.TIMEOUT,
    hint: expect.stringContaining(task.taskId),
  });
  expect(fetch.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  expect(readdirSync(paths[0])).toEqual([]);
});

test.each([
  { command: billingExport, flags: { async: true } },
  { command: billingExportList, flags: {} },
  { command: billingExportGet, flags: { taskId: task.taskId } },
])(
  "redacts the signed URL in an OpenAPI error before a task is returned %#",
  async ({ command, flags }) => {
    const { run, openApiJson } = setup();
    const message = "Cannot download " + done.downloadUrl;
    const api = { httpStatus: 403, apiCode: "ExportFailed", requestId: "test-request" };
    const failure = { success: false, data: undefined, code: "ExportFailed", message };
    openApiJson
      .mockResolvedValueOnce(failure)
      .mockRejectedValueOnce(new BailianError(message, ExitCode.GENERAL, undefined, { api }));
    await expect(run(command, flags)).rejects.toMatchObject({
      message: "ExportFailed - Cannot download [REDACTED]",
      exitCode: ExitCode.GENERAL,
    });
    await expect(run(command, flags)).rejects.toMatchObject({
      message: "Cannot download [REDACTED]",
      api,
      exitCode: ExitCode.GENERAL,
    });
  },
);

test("the poll deadline also bounds credential waits that do not consume the signal", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { run, openApiJson, fetch } = setup();
  openApiJson
    .mockResolvedValueOnce({ success: true, data: task })
    .mockImplementationOnce(() => new Promise(() => {}));
  const settle = vi.fn();
  const pending = run(billingExport, {}).then(settle, settle);
  await vi.advanceTimersByTimeAsync(120001);
  expect(openApiJson).toHaveBeenCalledTimes(2);
  expect(settle).toHaveBeenCalledWith(
    expect.objectContaining({
      exitCode: ExitCode.TIMEOUT,
      hint: expect.stringContaining(task.taskId),
    }),
  );
  await pending;
  expect((openApiJson.mock.calls[1][0].signal as AbortSignal).aborted).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});
