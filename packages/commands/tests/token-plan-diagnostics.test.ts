import { expect, test } from "vite-plus/test";
import { BailianError, ExitCode, type Client } from "bailian-cli-core";
import { diagnose, failureCode, type Translate } from "../src/commands/token-plan/diagnostics.ts";
import { loadActivity } from "../src/commands/token-plan/activity.ts";
import { accountCatalog } from "../src/commands/token-plan/catalog-account.ts";
const localize: Translate = (label) => (typeof label === "string" ? label : label["zh-CN"]);
const base = {
  subscription: { status: "VALID", endTime: 3000 },
  usage: { windows: [], per1MonthRemainingCredits: 0, promoRemainingCredits: 0 },
  addons: { activeCount: 0 },
};
function reason(extra: object) {
  return diagnose({ ...base, ...extra } as never, undefined, localize, 2000)[0]?.reasonCode;
}
test("personal recovery requires evidence and respects expiration", () => {
  expect(reason({})).toBe("QUOTA_EXHAUSTED");
  expect(reason({ usage: null })).toBe("QUOTA_UNVERIFIED");
  expect(reason({ subscription: { status: "VALID", endTime: 1999 } })).toBe("SUBSCRIPTION_EXPIRED");
  const usage = { ...base.usage, promoRemainingCredits: 75 };
  expect(reason({ usage })).toBe("PROMO_AVAILABLE");
  expect(reason({ usage, addons: { activeCount: 1, remainingCredits: 100 } })).toBe(
    "PROMO_AVAILABLE",
  );
  expect(reason({ usage, subscription: { status: "VALID", endTime: 1999 } })).toBe(
    "SUBSCRIPTION_EXPIRED",
  );
  expect(reason({ usage: { ...usage, windows: [{ key: "per1Week", percentage: 1 }] } })).toBe(
    "PROMO_COVERAGE_UNVERIFIED",
  );
  expect(reason({ usage: { ...usage, promoRemainingCredits: undefined } })).toBe(
    "PROMO_UNVERIFIED",
  );
  expect(reason({ addons: null })).toBe("ADDON_UNVERIFIED");
  expect(reason({ addons: { activeCount: 1, remainingCredits: 100 } })).toBe("ADDON_AVAILABLE");
  expect(
    reason({
      usage: { ...base.usage, windows: [{ percentage: 1 }], per1MonthRemainingCredits: 10 },
    }),
  ).toBe("QUOTA_EXHAUSTED");
  expect(reason({ usage: { windows: [{ percentage: 0.99999 }] } })).toBe("QUOTA_REMAINING");
});
test("another member's quota or shared balance cannot establish usability", () => {
  const seat = {
    seatId: "s",
    status: "NORMAL",
    assignedStatus: "ASSIGNED",
    endTime: 3000,
    cycleEndTime: 2500,
    remainingCredits: 20,
  };
  const code = (override: object) =>
    diagnose(
      undefined,
      {
        seats: [{ ...seat, ...override }],
        summary: { total: 1 },
        sharedPackages: { total: 1, remainingCredits: 30 },
      } as never,
      localize,
      2000,
    )[0]?.reasonCode;
  expect(code({ mine: false })).toBe("OWN_SEAT_UNVERIFIED");
  expect(code({ mine: true })).toBe("OWN_SEAT_REMAINING");
  expect(code({ mine: true, remainingCredits: 0 })).toBe("SHARED_COVERAGE_UNVERIFIED");
  expect(code({ mine: true, endTime: 1999 })).toBe("SEAT_EXPIRED");
  expect(code({ mine: true, status: "LIMIT" })).toBe("OWN_SEAT_UNVERIFIED");
});
test("distinguish transport evidence from messages", () => {
  expect(
    failureCode(
      new BailianError("test", ExitCode.GENERAL, undefined, { api: { httpStatus: 403 } }),
    ),
  ).toBe("FORBIDDEN");
  expect(failureCode(new Error("403"))).toBe("QUERY_FAILED");
  expect(failureCode(new BailianError("test", ExitCode.AUTH))).toBe("AUTH_REQUIRED");
});
function clientFor(handler: (api: string, data: Record<string, unknown>) => unknown) {
  return {
    prepareConsoleCredential: async () => ({ site: "domestic" }),
    console: async (api: string, data: Record<string, unknown>) => ({
      data: { DataV2: { data: { success: true, data: handler(api, data) } } },
    }),
  } as unknown as Client;
}
test("page add-ons and separate model and tool units without exposing order IDs", async () => {
  const client = clientFor((api, data) => {
    if (api.endsWith("addon/list"))
      return {
        total: 2,
        pageNum: data.pageNum,
        items: [{ orderId: "secret" + data.pageNum, remainingCredits: 0 }],
      };
    if (api.endsWith("getModelUsageConfig"))
      return { usageUnitMapping: { tokens: ["input_tokens"], tool_count: ["search"] } };
    if (api.endsWith("getModelStatistic"))
      return {
        usages: [
          { key: "input_tokens", value: 123 },
          { key: "search", value: 3 },
        ],
      };
    if (api.endsWith("listTokenPlanModels")) return { total: 1, list: [{ modelId: "example" }] };
    if (api.endsWith("qwenwork_details")) return { credits: 7 };
    if (api.endsWith("getModelMonitorDataWithOss")) return { originData: [] };
    throw Error("Unexpected request");
  });
  const result = await loadActivity(client, false);
  expect(result.errors).toEqual([]);
  expect(result.addonList.pagination).toEqual({ total: 2, pages: 2 });
  expect(result.activity.models[0]?.metrics).toMatchObject([
    { kind: "model", value: 123, unit: "tokens" },
    { kind: "tool", value: 3, unit: "tool_count" },
  ]);
  expect(JSON.stringify(result)).not.toContain("secret");
});
test("use only exact in-plan models and safe documentation links", async () => {
  const client = clientFor((api) => {
    if (api.endsWith("detail"))
      return {
        items: [
          {
            planCodes: ["safe"],
            title: "Search",
            docUrl: { bailian: "https://help.aliyun.com/path?secret=bad" },
          },
        ],
      };
    if (api.endsWith("aiNativeGuide"))
      return "secret https://help.aliyun.com/guide https://other.com/key";
    if (api.endsWith("listModelProviders"))
      return [{ providerId: "allowed" }, { providerId: "excluded" }];
    return {
      total: 2,
      list: [
        { model: "allowed", modelInfo: { contextWindow: 8192, token: "secret" } },
        { model: "excluded", modelInfo: { contextWindow: 12 } },
      ],
    };
  });
  const result = await accountCatalog(
    client,
    true,
    [{ modelId: "allowed", provider: "allowed" }],
    false,
    localize,
  );
  expect(result.account?.specs).toEqual({ allowed: { contextWindow: 8192 } });
  expect(result.account?.access?.documentation).toEqual(["https://help.aliyun.com/guide"]);
  expect(JSON.stringify(result)).not.toMatch(/secret|excluded/);
  expect((await accountCatalog(client, true, [], true, localize)).account).toBeNull();
});
