import { expect, test, vi } from "vite-plus/test";
import { callConsoleGateway, httpTransport, type Client } from "bailian-cli-core";
import { queryModelQuotas, type QuotaReadFailure } from "../src/commands/usage/quota-batches.ts";
import {
  fetchAllModels,
  pollFreeTierBatch,
  queryFreeTierQuotaAsyn,
} from "../src/commands/usage/shared.ts";

test.each(["category", "model", "mutation"])(
  "quota %s propagates read-only retry eligibility to both submission and polling",
  async (kind) => {
    vi.useFakeTimers();
    try {
      const request = vi
        .fn()
        .mockResolvedValueOnce({ taskId: "task" })
        .mockResolvedValueOnce({ freeTierQuotas: [] });
      const client = { console: request } as unknown as Client;
      const result =
        kind === "mutation"
          ? pollFreeTierBatch(client, "fixture.write", "update", ["fixture-model"])
          : kind === "model"
            ? queryModelQuotas(client, ["fixture-model"], "async")
            : queryFreeTierQuotaAsyn(client, { modelType: "Text", localize: () => "" });
      await vi.runAllTimersAsync();
      await result;
      expect(request).toHaveBeenCalledTimes(2);
      for (const call of request.mock.calls) {
        expect(call[2]).toEqual(kind === "mutation" ? undefined : { readOnly: true });
      }
      expect(JSON.stringify(request.mock.calls[1]![1])).toContain('"taskId":"task"');
    } finally {
      vi.useRealTimers();
    }
  },
);

test("free-tier catalog lookup opts in to same-session renewal", async () => {
  const request = vi.fn().mockResolvedValue({ list: [], total: 0 });
  await fetchAllModels({ console: request } as unknown as Client);
  expect(request.mock.calls[0]![2]).toEqual({ readOnly: true });
});

test.each([401, 403, 429])("real gateway HTTP %i stops pending quota batches", async (status) => {
  const fetchMock = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(async () => new Response("service reply", { status }));
  try {
    const client = {
      console: (api: string, data: Record<string, unknown>) =>
        callConsoleGateway({ region: "cn-beijing", site: "domestic" }, 3, { api, data }),
    } as Client;
    const failures: QuotaReadFailure[] = [];
    const models = Array.from({ length: 301 }, (_, index) => "m-" + index);
    await expect(queryModelQuotas(client, models, "async", failures)).rejects.toMatchObject({
      api: { httpStatus: status },
      hint: "service reply",
    });
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(2);
    expect(failures).toHaveLength(0);
  } finally {
    fetchMock.mockRestore();
  }
});

test("a 429 stops an already queued taskId poll in the other worker", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const transport = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValueOnce(new Response(JSON.stringify({ data: { data: { taskId: "pending" } } })))
    .mockImplementation(async () => new Response("rate limit", { status: 429 }));
  try {
    const client = {
      console: (api: string, data: Record<string, unknown>) =>
        callConsoleGateway({ region: "cn-beijing", site: "domestic" }, 3, { api, data }),
    } as Client;
    const models = Array.from({ length: 201 }, (_, index) => "model-" + index);
    const result = expect(queryModelQuotas(client, models, "async", [])).rejects.toMatchObject({
      api: { httpStatus: 429 },
    });
    await vi.runAllTimersAsync();
    await result;
    expect(transport).toHaveBeenCalledTimes(2);
  } finally {
    transport.mockRestore();
    vi.useRealTimers();
  }
});

test("gateway flow control in a successful HTTP response stops other quota batches", async () => {
  const response = {
    data: {
      success: false,
      errorCode: "BailianGateway.FlowControl.Throttled",
      errorMsg: "rate limited",
    },
  };
  const transport = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(async () => new Response(JSON.stringify(response)));
  try {
    const client = {
      console: (api: string, data: Record<string, unknown>) =>
        callConsoleGateway({ region: "cn-beijing", site: "domestic" }, 3, { api, data }),
    } as Client;
    const models = Array.from({ length: 301 }, (_, index) => "m-" + index);
    await expect(queryModelQuotas(client, models, "async", [])).rejects.toMatchObject({
      api: { apiCode: response.data.errorCode, httpStatus: 200 },
    });
    expect(transport.mock.calls.length).toBeLessThanOrEqual(2);
  } finally {
    transport.mockRestore();
  }
});
