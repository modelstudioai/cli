import { expect, test, vi } from "vite-plus/test";
import type { LocalizedText } from "bailian-cli-core";
import command from "../src/commands/token-plan/autorenew/get.ts";

async function run(
  edition: string,
  instances: unknown[],
  team: unknown,
  subscription: unknown = { instanceCode: "private-id", status: "VALID" },
) {
  const result = vi.fn();
  const prepareConsoleCredential = vi.fn(async () => ({ site: "domestic" }));
  const openApiQueryJson = vi.fn(async ({ action }) => {
    if (action === "QueryAvailableInstances") return { Data: { InstanceList: instances } };
    if (team instanceof Error) throw team;
    return { Data: team };
  });
  await command.run({
    flags: { edition },
    settings: { output: "text" },
    output: { result },
    localize: (t: LocalizedText) => (typeof t === "string" ? t : t["zh-CN"]),
    client: {
      baseUrl: "https://dashscope.aliyuncs.com",
      resolveOpenApiHost: (host: string) => host,
      prepareConsoleCredential,
      console: async () => ({ data: { DataV2: { data: { success: true, data: subscription } } } }),
      openApiQueryJson,
    },
  } as never);
  const [data, view] = result.mock.calls[0]!;
  expect(JSON.stringify(data)).not.toContain("private-id");
  return { data, text: view.text, openApiQueryJson, prepareConsoleCredential };
}
test("matches the requested instance and keeps renewal units separate", async () => {
  const { data, openApiQueryJson } = await run(
    "all",
    [
      { InstanceID: "other", RenewStatus: "NotRenewal" },
      {
        InstanceID: "private-id",
        RenewStatus: "AutoRenewal",
        RenewalDuration: 3,
        RenewalDurationUnit: "M",
      },
    ],
    { AutoRenewal: 1, RenewalPeriod: 1, RenewalPeriodUnit: "Y" },
  );
  expect(data.personal.period).toEqual({ count: 3, unit: "month" });
  expect(data.team.period).toEqual({ count: 1, unit: "year" });
  expect(openApiQueryJson).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "QueryAvailableInstances",
      method: "GET",
      queryParams: { InstanceIDs: "private-id" },
    }),
  );
});
test("team disabled skips Console and stale periods", async () => {
  const { data, prepareConsoleCredential } = await run("team", [], {
    AutoRenewal: 0,
    RenewalPeriod: 1,
    RenewalPeriodUnit: "M",
  });
  expect(data.team).toMatchObject({ enabled: false, period: null });
  expect(prepareConsoleCredential).not.toHaveBeenCalled();
});
test("no personal instance never triggers an unfiltered billing query", async () => {
  const { data, openApiQueryJson } = await run("personal", [], {}, { status: "INVALID" });
  expect(data.personal.mode).toBe("NotApplicable");
  expect(openApiQueryJson).not.toHaveBeenCalled();
});
test("missing billing matches are unknown and a denial preserves the other edition", async () => {
  const { data } = await run("all", [{ InstanceID: "wrong", RenewStatus: "AutoRenewal" }], {
    AutoRenewal: 1,
  });
  expect(data.personal).toBeNull();
  expect(data.partial).toBe(true);
  expect(data.team.period).toBeNull();
  const second = await run(
    "all",
    [{ InstanceID: "private-id", RenewStatus: "NotRenewal" }],
    new Error("NoPermission"),
  );
  expect(second.data.personal.enabled).toBe(false);
  expect(second.text).toContain("NoPermission");
  await expect(run("team", [], {})).rejects.toThrow("Team renewal");
});
