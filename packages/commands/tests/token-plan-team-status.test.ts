import { expect, test, vi } from "vite-plus/test";
import type { LocalizedText } from "bailian-cli-core";
import status from "../src/commands/token-plan/status.ts";

const seat = {
  SeatId: "seat-1",
  SpecType: "standard",
  AssignedStatus: "ASSIGNED",
  AccountName: "secret-name",
  AccountEmail: "secret-email",
  AccountId: "secret-account",
  Status: "NORMAL",
  EndTime: 1800000000000,
  EquityList: [
    { EquityType: "SPN", CycleTotalValue: 3 },
    {
      EquityType: "CREDITS",
      CycleTotalValue: 100,
      CycleSurplusValue: 75.5,
      CycleEndTime: 1799000000000,
    },
  ],
};
async function run(
  pages: unknown[],
  seatId?: string,
  packs: unknown[] = [{ Items: [], Total: 0 }],
  billing?: { tiers?: unknown; seats?: unknown; packages?: unknown },
  tier?: string,
  role = "ORG_OWNER",
  language: "en-US" | "zh-CN" = "zh-CN",
) {
  const result = vi.fn();
  const openApiQueryJson = vi.fn(async ({ queryParams, action }) => {
    if (action === "GetTokenPlanAccountDetail")
      return {
        Data: {
          AccountId: "secret-account",
          OrgMemberships: role ? [{ OrgId: "org", RoleCode: role, Workspaces: [] }] : [],
        },
      };
    if (action === "CheckTokenPlanAutoRenewal") return { Data: { AutoRenewal: 0 } };
    if (action === "GetSeatSubscriptionSummary" || action === "GetSubscriptionSummary") {
      const value =
        action === "GetSeatSubscriptionSummary"
          ? billing?.tiers
          : queryParams.ProductCode.includes("addon")
            ? billing?.packages
            : billing?.seats;
      if (!value) throw new Error("BSS unavailable");
      return {
        Success: true,
        Data: { ProductCode: queryParams.ProductCode, ...(value as object) },
      };
    }
    if (action === "GetSubscriptionStats") return { Data: { Items: [] } };
    const page = (action === "ListSubscriptionSharedPackages" ? packs : pages)[
      Number(queryParams.PageNo) - 1
    ];
    if (page instanceof Error) throw page;
    return { Success: true, Data: page };
  });
  await status.run({
    flags: { edition: "team", seatId, tier },
    client: {
      baseUrl: "https://dashscope.aliyuncs.com",
      resolveOpenApiHost: (host: string) => host,
      openApiQueryJson,
    },
    settings: { output: "text" },
    localize: (text: LocalizedText) => (typeof text === "string" ? text : text[language]),
    output: { result },
  } as never);
  const [report, view] = result.mock.calls[0]!;
  expect(JSON.stringify(report)).not.toContain("secret");
  return { report, text: view.text, openApiQueryJson };
}
test("team paginates and aggregates remaining seat Credits without member identities", async () => {
  const second = {
    ...seat,
    SeatId: "seat-2",
    AssignedStatus: "UNASSIGNED",
    EquityList: [{ EquityType: "CREDITS", CycleTotalValue: 150, CycleSurplusValue: 0 }],
  };
  const { report, text, openApiQueryJson } = await run([
    { Total: 2, Items: [seat] },
    { Total: 2, Items: [second] },
  ]);
  expect(openApiQueryJson).toHaveBeenCalledTimes(9);
  expect(report.summary).toMatchObject({
    total: 2,
    assigned: 1,
    unassigned: 1,
    remainingCredits: 75.5,
    totalCredits: 250,
    remainingPercent: 30.2,
  });
  expect(report.seats[0]).toMatchObject({ cycleEndTime: 1799000000000, endTime: 1800000000000 });
  expect(text).toContain("剩余 0%");
  expect(text).toContain("剩余 30.2%");
  expect(text).not.toContain("secret");
});
test("single seat preserves missing balances instead of reporting exhaustion", async () => {
  const { report, text, openApiQueryJson } = await run(
    [
      {
        Total: 1,
        Items: [{ ...seat, EquityList: [{ EquityType: "CREDITS", CycleTotalValue: 100 }] }],
      },
    ],
    "seat-1",
  );
  expect(openApiQueryJson).toHaveBeenCalledWith(
    expect.objectContaining({ queryParams: expect.objectContaining({ SeatId: "seat-1" }) }),
  );
  expect(report.partial).toBe(true);
  expect(report.summary.remainingCredits).toBeNull();
  expect(text).toContain("— / 100");
  expect(text).not.toContain("剩余 0%");
});
test("empty result, repeated pages, unexpected seats and permissions stay distinct", async () => {
  expect((await run([{ Items: [], Total: 0 }])).text).toContain("未查到");
  const page = { Items: [seat], Total: 2 };
  expect((await run([page, page])).report.errors[0].message).toContain("Inconsistent");
  await expect(run([page], "other")).rejects.toThrow("Inconsistent");
  const failed = (await run([new Error("NoPermission")])).report;
  expect(failed.summary.total).toBeNull();
  expect(failed.sharedPackages.total).toBe(0);
  expect(failed.errors[0].message).toBe("NoPermission");
});
const pack = {
  InstanceCode: "secret-pack",
  Status: "NORMAL",
  EquityList: [
    {
      EquityType: "CREDITS",
      CycleTotalValue: 200,
      CycleSurplusValue: 0,
      CycleEndTime: 1800000000000,
    },
  ],
};
const visible = [{ Items: [seat], Total: 1 }];
test("shared packages paginate independently, excluding inactive packages and preserving zero", async () => {
  const { report, text } = await run(visible, undefined, [
    { Items: [pack], Total: 3 },
    {
      Items: [
        { ...pack, InstanceCode: "b", EquityList: seat.EquityList },
        { ...pack, InstanceCode: "c", Status: "STOP" },
      ],
      Total: 3,
    },
  ]);
  expect(report.sharedPackages).toMatchObject({
    total: 2,
    remainingCredits: 75.5,
    totalCredits: 300,
    remainingPercent: 25.2,
    nearestCycleEndTime: 1799000000000,
  });
  expect(report.summary.remainingCredits).toBe(75.5);
  expect(report.partial).toBe(true);
  expect(report.sources).toEqual({
    subscriptionStats: "GetSubscriptionStats",
    seatQuota: "GetSubscriptionSeatDetails",
    sharedPackages: "ListSubscriptionSharedPackages",
  });
  expect(text).toContain("降级");
  expect(text).toContain("剩余 0%");
  expect(text).toContain("剩余 25.2%");
});
test("shared packages render without seats and single-seat requests skip shared data", async () => {
  const { report, text } = await run([{ Items: [], Total: 0 }], undefined, [
    { Items: [pack], Total: 1 },
  ]);
  expect(report.sharedPackages.remainingCredits).toBe(0);
  expect(text).toContain("团队共享用量包");
  expect(text).toContain("剩余 0%");
  const one = await run(visible, "seat-1");
  expect(one.openApiQueryJson).toHaveBeenCalledTimes(2);
  expect(one.report).not.toHaveProperty("sharedPackages");
});
test("empty packs, unavailable quota and failed queries are distinct", async () => {
  expect((await run(visible)).text).toContain("暂无生效");
  const missing = await run(visible, undefined, [
    { Items: [{ ...pack, EquityList: [] }], Total: 1 },
  ]);
  expect(missing.report.partial).toBe(true);
  expect(missing.report.sharedPackages.remainingCredits).toBeNull();
  for (const pages of [[new Error("NoPermission")], [{ Items: [pack, pack], Total: 2 }]]) {
    const failed = await run(visible, undefined, pages);
    expect(failed.report.sharedPackages).toBeNull();
    expect(failed.report.partial).toBe(true);
    expect(failed.report.summary.remainingCredits).toBe(75.5);
    expect(failed.text).toContain("查询失败");
  }
});
const billing = {
  tiers: {
    Uid: "secret-owner",
    SubscriptionGroupList: [
      {
        SpecType: "standard",
        SubscriptionTotalNumber: 1,
        SubscriptionAssignedNumber: 1,
        NextCycleFlushTime: "1800000000000",
        EquityList: [{ EquityType: "CREDITS", TotalValue: "100", SurplusValue: "88" }],
      },
    ],
  },
  seats: {
    TotalCount: 1,
    TotalValue: "100",
    TotalSurplusValue: "88",
    NearestExpireDate: 1800000000000,
  },
  packages: { TotalCount: 0, TotalValue: "0", TotalSurplusValue: "0" },
};
test("prefer verified BSS totals and skip the standby stats request", async () => {
  const { report, openApiQueryJson, text } = await run(visible, undefined, undefined, billing);
  expect(report.partial).toBe(false);
  expect(report.summary).toMatchObject({ remainingCredits: 88, source: "GetSubscriptionSummary" });
  expect(report.seats[0].remainingCredits).toBe(75.5);
  expect(report.subscriptionStats.tiers[0]).toMatchObject({
    remainingCredits: 88,
    resetTime: 1800000000000,
  });
  expect(report.sharedPackages.remainingCredits).toBe(0);
  expect(openApiQueryJson.mock.calls.map(([request]) => request.action)).not.toContain(
    "GetSubscriptionStats",
  );
  expect(report.sources.subscriptionStats).toBe("GetSeatSubscriptionSummary");
  expect(text).toContain("账务档位汇总");
  expect(text).toContain("整个组织 · 组织所有者");
});
test("invalid seat quota degrades independently without replacing working package or tier results", async () => {
  for (const invalid of [
    { TotalSurplusValue: "" },
    { ProductCode: "mismatch" },
    { TotalSurplusValue: "101" },
  ]) {
    const { report } = await run(visible, undefined, undefined, {
      ...billing,
      seats: { ...billing.seats, ...invalid },
    });
    expect(report.summary.remainingCredits).toBe(75.5);
    expect(report.sources).toMatchObject({
      seatQuota: "GetSubscriptionSeatDetails",
      sharedPackages: "GetSubscriptionSummary",
      subscriptionStats: "GetSeatSubscriptionSummary",
    });
    expect(report.errors).toHaveLength(1);
  }
});
test("filters retain the visible subtotal, and failed pages preserve BSS totals", async () => {
  const filtered = await run(visible, undefined, undefined, billing, "standard");
  expect(filtered.report.summary.remainingCredits).toBe(75.5);
  expect(filtered.report.seatQuota.remainingCredits).toBe(88);
  const fallback = await run(visible, undefined, undefined, undefined, "max");
  expect(fallback.report.summary.total).toBe(0);
  expect(fallback.report.seatQuota.remainingCredits).toBe(75.5);
  expect(fallback.report.sources.seatQuota).toBe("GetSubscriptionSeatDetails");
  const failed = await run(
    [new Error("seat failure")],
    undefined,
    [new Error("pack failure")],
    billing,
  );
  expect(failed.report.summary.remainingCredits).toBe(88);
  expect(failed.report.sharedPackages.total).toBe(0);
  expect(failed.report.seatPages).toBeNull();
  expect(failed.report.partial).toBe(true);
});
test("ordinary members only see their own seat and no organization balance", async () => {
  const { report } = await run(
    [{ Total: 2, Items: [seat, { ...seat, SeatId: "other", AccountId: "another" }] }],
    undefined,
    undefined,
    undefined,
    undefined,
    "ORG_MEMBER",
  );
  expect(report).toMatchObject({
    scope: "self",
    visibility: "self",
    sharedPackages: null,
    seatQuota: null,
    subscriptionStats: null,
    summary: { total: 1 },
  });
  expect(report.seats.map((item: { seatId: string }) => item.seatId)).toEqual(["seat-1"]);
});
test.each(["en-US", "zh-CN"] as const)(
  "member status keeps successful seat text and JSON consistent in %s",
  async (language) => {
    const { report, text } = await run(
      [{ Total: 2, Items: [seat, { ...seat, SeatId: "hidden-seat", AccountId: "other" }] }],
      undefined,
      undefined,
      undefined,
      undefined,
      "ORG_MEMBER",
      language,
    );
    expect(report).toMatchObject({ visibility: "self", seatPages: null, summary: { total: 1 } });
    expect(text).not.toMatch(/Seat query failed|席位查询失败|hidden-seat/);
    expect(text).toContain(language === "en-US" ? "Visible seats: 1" : "可见席位 1");
    expect(report.seats).toHaveLength(1);
  },
);
test.each(["en-US", "zh-CN"] as const)(
  "member status distinguishes no own seats from a failed query in %s",
  async (language) => {
    const { report, text } = await run(
      [{ Total: 1, Items: [{ ...seat, AccountId: "other" }] }],
      undefined,
      undefined,
      undefined,
      undefined,
      "ORG_MEMBER",
      language,
    );
    expect(report).toMatchObject({ visibility: "self", seatPages: null, summary: { total: 0 } });
    expect(text).not.toMatch(/Seat query failed|席位查询失败/);
    expect(text).toContain(
      language === "en-US"
        ? "No matching active seats visible."
        : "未查到可见且符合条件的有效席位。",
    );
  },
);
test.each(["en-US", "zh-CN"] as const)(
  "member status still reports actual seat query failures in %s",
  async (language) => {
    const { report, text } = await run(
      [new Error("seat unavailable")],
      undefined,
      undefined,
      undefined,
      undefined,
      "ORG_MEMBER",
      language,
    );
    expect(report).toMatchObject({ partial: true, summary: { total: null } });
    expect(report.errors).toContainEqual(expect.objectContaining({ source: "seats" }));
    expect(text).toContain(language === "en-US" ? "Seat query failed" : "席位查询失败");
    expect(text).not.toMatch(/No matching active seats visible|未查到可见且符合条件的有效席位/);
  },
);
test.each(["", "UNRECOGNIZED"])(
  "unverified role %s never exposes a third party or shared packages",
  async (role) => {
    const { report, text } = await run(
      [{ Total: 2, Items: [seat, { ...seat, SeatId: "hidden-seat", AccountId: "other" }] }],
      undefined,
      undefined,
      undefined,
      undefined,
      role,
    );
    expect(report).toMatchObject({
      scope: "self",
      partial: true,
      sharedPackages: null,
      seatQuota: null,
      subscriptionStats: null,
      summary: { total: 1 },
    });
    expect(JSON.stringify(report) + text).not.toContain("hidden-seat");
  },
);
test("partial status removes signed URLs and echoed credentials", async () => {
  const { report, text } = await run([{ Items: [seat], Total: 1 }], undefined, [
    new Error(
      "Denied https://example.org/path?signature=exampleBearer Authorization: Bearer private-example",
    ),
  ]);
  expect(JSON.stringify(report) + text).not.toMatch(/exampleBearer|private-example/);
  expect(report.partial).toBe(true);
});
test("tracks active shared package details independently from billing totals", async () => {
  const { report, text } = await run(visible, undefined, [{ Items: [pack], Total: 1 }], billing);
  expect(report).toMatchObject({
    partial: true,
    sharedPackageDetails: {
      source: "ListSubscriptionSharedPackages",
      status: "count_mismatch",
      activeCount: 1,
      summaryCount: 0,
    },
  });
  expect(report.sharedPackages.items).toHaveLength(1);
  expect(text).toContain("共享包明细与账务汇总数量不一致");
});
