import { describe, expect, test, vi } from "vite-plus/test";
import {
  getMtuInstance,
  listMtuInstances,
  listMtuSpecs,
  purchaseMtuInstance,
  queryMtuUsageRecords,
  queryMtuUsageSummary,
  queryMtuUsageTotal,
  renewMtuInstance,
  scaleMtuInstance,
  unsubscribeMtuInstance,
  type Client,
} from "../src/index.ts";

function mockClient(response: unknown = {}) {
  const requestJson = vi.fn<Client["requestJson"]>().mockResolvedValue(response);
  return { client: { requestJson } as unknown as Client, requestJson };
}

describe("MTU API", () => {
  test("serializes instance-list query parameters", async () => {
    const instances = mockClient();
    await listMtuInstances(instances.client, {
      status: "wait_to_pay a?b",
      specCode: "MTU1",
      scope: "current",
    });
    expect(instances.requestJson).toHaveBeenCalledWith({
      path: "/api/v1/fine-tunes/mtu/instances?status=wait_to_pay+a%3Fb&spec_code=MTU1&instance_scope=current",
      method: "GET",
      signal: undefined,
    });
  });

  test("omits empty instance-list filters", async () => {
    const instances = mockClient();
    await listMtuInstances(instances.client);
    expect(instances.requestJson).toHaveBeenCalledWith({
      path: "/api/v1/fine-tunes/mtu/instances",
      method: "GET",
      signal: undefined,
    });
  });

  test("maps specs, instance get, purchase, scale, renew, and unsubscribe endpoints", async () => {
    const { client, requestJson } = mockClient();
    await listMtuSpecs(client);
    await getMtuInstance(client, "mtu /?#");
    await purchaseMtuInstance(client, {
      specCode: "MTU1",
      capacity: 8,
      duration: 1,
      billingCycle: "month",
      autoRenewal: true,
    });
    await scaleMtuInstance(client, "mtu /?#", { targetCapacity: 16 });
    await renewMtuInstance(client, "mtu /?#", { duration: 3 });
    await unsubscribeMtuInstance(client, "mtu /?#");

    expect(
      requestJson.mock.calls.map(([options]) => [options.method, options.path, options.body]),
    ).toEqual([
      ["GET", "/api/v1/fine-tunes/mtu/specs", undefined],
      ["GET", "/api/v1/fine-tunes/mtu/instances/mtu%20%2F%3F%23", undefined],
      [
        "POST",
        "/api/v1/fine-tunes/mtu/instances",
        { spec_code: "MTU1", capacity: 8, duration: 1, billing_cycle: "month", auto_renewal: true },
      ],
      ["POST", "/api/v1/fine-tunes/mtu/instances/mtu%20%2F%3F%23/scale", { target_capacity: 16 }],
      ["POST", "/api/v1/fine-tunes/mtu/instances/mtu%20%2F%3F%23/renew", { duration: 3 }],
      ["POST", "/api/v1/fine-tunes/mtu/instances/mtu%20%2F%3F%23/unsubscribe", undefined],
    ]);
  });

  test("omits undefined purchase options", async () => {
    const { client, requestJson } = mockClient();
    await purchaseMtuInstance(client, { specCode: "MTU1", capacity: 4, duration: 1 });
    expect(requestJson.mock.calls[0]?.[0].body).toEqual({
      spec_code: "MTU1",
      capacity: 4,
      duration: 1,
    });
  });

  test("serializes the three usage-query bodies", async () => {
    const { client, requestJson } = mockClient();
    await queryMtuUsageRecords(client, {
      jobId: "ft-1",
      status: "completed",
      pageNo: 2,
      pageSize: 20,
    });
    await queryMtuUsageTotal(client, { specCode: "MTU1", startTime: "2026-03-01" });
    await queryMtuUsageSummary(client, { chargeType: "mtu_postpaid" });

    expect(
      requestJson.mock.calls.map(([options]) => [options.method, options.path, options.body]),
    ).toEqual([
      [
        "POST",
        "/api/v1/fine-tunes/mtu/usage-query",
        { query_type: "records", job_id: "ft-1", status: "completed", page_no: 2, page_size: 20 },
      ],
      [
        "POST",
        "/api/v1/fine-tunes/mtu/usage-query",
        { query_type: "total", spec_code: "MTU1", start_time: "2026-03-01" },
      ],
      [
        "POST",
        "/api/v1/fine-tunes/mtu/usage-query",
        { query_type: "summary", charge_type: "mtu_postpaid" },
      ],
    ]);
  });
});
