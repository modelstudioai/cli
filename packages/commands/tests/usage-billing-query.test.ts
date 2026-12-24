import { describe, expect, test, vi } from "vite-plus/test";
import {
  MODEL_USAGE_AVAILABLE_FROM,
  buildUsageFilterDimensions,
  mapUsageDimension,
  mapUsageInferenceType,
  mapUsageMetric,
  resolveUsageTimePeriod,
} from "../src/commands/usage/model-usage-query.ts";
import {
  buildBillingFilterDimensions,
  mapBillingDimension,
  mapBillingGroupBy,
  resolveBillingQuery,
} from "../src/commands/billing/query.ts";
import {
  resolveModelStudioRegionId,
  toModelStudioQueryParams,
} from "../src/commands/shared/modelstudio-openapi.ts";

describe("model usage query helpers", () => {
  test("maps metric and dimension aliases", () => {
    expect(mapUsageMetric("token")).toBe("TOKEN");
    expect(mapUsageMetric("call-count")).toBe("MODEL_USAGE_CALL_COUNT");
    expect(mapUsageDimension("api-key-id")).toBe("API_KEY_ID");
    expect(mapUsageDimension("model")).toBe("MODEL_NAME");
  });

  test("defaults inference type to online and keeps workspace explicit-only", () => {
    const dimensions = buildUsageFilterDimensions({
      flags: {
        model: "qwen-plus,qwen-max",
        apiKeyId: "key-1",
      },
    });
    expect(dimensions).toEqual([
      { code: "MODEL_NAME", values: ["qwen-plus", "qwen-max"], selectType: "IN" },
      { code: "API_KEY_ID", values: ["key-1"], selectType: "IN" },
      { code: "INFERENCE_TYPE", values: ["online"], selectType: "IN" },
    ]);
  });

  test("maps batch inference aliases to the console batch file value", () => {
    expect(mapUsageInferenceType("batch")).toBe("batchFile");
    expect(mapUsageInferenceType("batch-file")).toBe("batchFile");
    expect(mapUsageInferenceType("batch-chat")).toBe("batchChat");
    expect(
      buildUsageFilterDimensions({ flags: { inferenceType: "batch" } }).find(
        (dimension) => dimension.code === "INFERENCE_TYPE",
      )?.values,
    ).toEqual(["batchFile"]);
    expect(
      buildUsageFilterDimensions({
        flags: { workspaceId: "ws-a" },
      }).find((dimension) => dimension.code === "WORKSPACE_ID")?.values,
    ).toEqual(["ws-a"]);
  });

  test("--days uses an inclusive calendar window", () => {
    const originalNow = Date.now;
    Date.now = () => Date.parse("2026-12-09T15:30:00");
    try {
      const seven = resolveUsageTimePeriod({
        flags: { days: "7", granularity: "day" },
      });
      expect(seven.timePeriod).toEqual({ start: "2026-12-03", end: "2026-12-09" });

      expect(resolveUsageTimePeriod({ flags: { granularity: "minute" } }).timePeriod.start).toMatch(
        /^2026-12-09 00:00/,
      );
      expect(
        resolveUsageTimePeriod({ flags: { days: "7", granularity: "hour" } }).timePeriod.start,
      ).toMatch(/^2026-12-03 00/);
      expect(resolveUsageTimePeriod({ flags: { granularity: "month" } }).timePeriod).toEqual({
        start: "2026-12",
        end: "2026-12",
      });
      expect(() => resolveUsageTimePeriod({ flags: { days: "7", granularity: "month" } })).toThrow(
        /--days/,
      );
      const thirtyOne = resolveUsageTimePeriod({
        flags: { days: "31", granularity: "day" },
      });
      expect(thirtyOne.timePeriod).toEqual({ start: "2026-11-09", end: "2026-12-09" });
    } finally {
      Date.now = originalNow;
    }
  });

  test("rejects non-existent calendar dates", () => {
    expect(() =>
      resolveUsageTimePeriod({
        flags: { start: "2026-11-31", end: "2026-12-01", granularity: "day" },
      }),
    ).toThrow(/does not exist/);
  });

  test("clamps relative windows that cross the availability floor", () => {
    // Freeze "now" far enough after the floor that a 30-day lookback still crosses it.
    const originalNow = Date.now;
    Date.now = () => Date.parse("2026-09-15T12:00:00");
    try {
      const resolved = resolveUsageTimePeriod({
        flags: { days: "30", granularity: "day" },
      });
      expect(resolved.adjusted).toBe(true);
      expect(resolved.timePeriod.start.startsWith(MODEL_USAGE_AVAILABLE_FROM)).toBe(true);
    } finally {
      Date.now = originalNow;
    }
  });

  test.each([
    ["month", "2026-08", "2026-12", "--start 2026-09 --end 2026-12"],
    ["day", "2026-08-31", "2026-09-04", "--start 2026-09-01 --end 2026-09-04"],
    ["hour", "2026-08-31 23", "2026-09-01 03", '--start "2026-09-01 00" --end "2026-09-01 03"'],
    [
      "minute",
      "2026-08-31 23:59",
      "2026-09-01 00:17",
      '--start "2026-09-01 00:00" --end "2026-09-01 00:17"',
    ],
  ])(
    "suggests reusable %s bounds without losing the requested end",
    (granularity, start, end, retry) => {
      for (const language of ["en-US", "zh-CN"] as const) {
        expect(() =>
          resolveUsageTimePeriod({ flags: { granularity, start, end }, language }),
        ).toThrow(retry);
      }
    },
  );

  test("rejects explicit windows entirely before availability", () => {
    expect(() =>
      resolveUsageTimePeriod({
        flags: {
          start: "2026-08-01",
          end: "2026-08-31",
          granularity: "day",
        },
      }),
    ).toThrow(/2026-09-01/);
  });

  test("does not suggest splitting a long range with no available model usage", () => {
    expect(() =>
      resolveUsageTimePeriod({ flags: { start: "2026-07-01", end: "2026-08-31" } }),
    ).toThrow(/2026-09-01/);
  });

  test("checks whether the available portion fits before suggesting a retry", () => {
    expect(() =>
      resolveUsageTimePeriod({ flags: { start: "2026-08-01", end: "2026-09-30" } }),
    ).toThrow("--start 2026-09-01 --end 2026-09-30");
    expect(() =>
      resolveUsageTimePeriod({ flags: { start: "2026-08-01", end: "2026-10-02" } }),
    ).toThrow(/2026-09-01.*32.*31/);
  });

  test("a DST jump must not change the end hour or shrink an oversized retry", () => {
    vi.stubEnv("TZ", "America/Santiago");
    try {
      expect(() =>
        resolveUsageTimePeriod({
          flags: { granularity: "hour", start: "2026-08-31 23", end: "2026-09-06 00" },
        }),
      ).toThrow('--start "2026-09-01 00" --end "2026-09-06 00"');
      expect(() =>
        resolveUsageTimePeriod({ flags: { start: "2026-08-31", end: "2026-10-02" } }),
      ).toThrow(/32.*31/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("a repeated local hour must not make a week exceed 168 query hours", () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    const originalNow = Date.now;
    try {
      Date.now = () => Date.parse("2026-11-05T23:30:00");
      const period = { start: "2026-10-30 00", end: "2026-11-05 23" };
      expect(
        resolveUsageTimePeriod({ flags: { granularity: "hour", days: "7" } }).timePeriod,
      ).toEqual(period);
      expect(resolveBillingQuery({ flags: { granularity: "hour", ...period } }).timePeriod).toEqual(
        period,
      );
    } finally {
      Date.now = originalNow;
      vi.unstubAllEnvs();
    }
  });
});

describe("billing query helpers", () => {
  test("distinguishes base models from model names", () => {
    expect(() => mapBillingDimension("model")).toThrow();
    expect(mapBillingDimension("base-model")).toBe("BASE_MODEL");
    expect(mapBillingDimension("model-name")).toBe("MODEL_NAME");
    const dimensions = buildBillingFilterDimensions({
      flags: { baseModel: "qwen-plus,qwen-max" },
    });
    expect(dimensions).toEqual([
      { code: "BASE_MODEL", values: ["qwen-plus", "qwen-max"], selectType: "IN" },
    ]);
  });

  test("maps group-by and lets explicit flags override defaults", () => {
    expect(mapBillingGroupBy("fee-type", "BASE_MODEL")).toBe("FEE_TYPE");
    const dimensions = buildBillingFilterDimensions({
      flags: { feeType: "subscription" },
      defaults: [{ code: "FEE_TYPE", values: ["billing"], selectType: "IN" }],
    });
    expect(dimensions).toEqual([{ code: "FEE_TYPE", values: ["subscription"], selectType: "IN" }]);
  });

  test("bill-month mode skips start/end and keeps MONTH granularity", () => {
    const query = resolveBillingQuery({
      flags: {},
      billMonth: "2026-09",
    });
    for (const flags of [
      { days: "1" },
      { granularity: "month" },
      { start: "2026-09-01", end: "2026-09-05" },
    ]) {
      expect(() => resolveBillingQuery({ flags, billMonth: "2026-09" })).toThrow(/--bill-month/);
    }
    expect(() => resolveBillingQuery({ flags: {}, billMonth: "2026-13" })).toThrow(/--bill-month/);
    expect(query.billMonth).toBe("2026-09");
    expect(query.granularity).toBe("MONTH");
    expect(query.timePeriod).toEqual({ start: "2026-09", end: "2026-09" });
  });

  test("billing time ranges ignore the model-usage availability floor", () => {
    const query = resolveBillingQuery({
      flags: {
        start: "2026-08-01",
        end: "2026-08-31",
        granularity: "day",
      },
    });
    expect(query.timePeriod).toEqual({ start: "2026-08-01", end: "2026-08-31" });
    expect(query.adjusted).toBe(false);
  });
});

describe("modelstudio openapi helpers", () => {
  test("resolves region from dashscope base url and override", () => {
    expect(resolveModelStudioRegionId({ baseUrl: "https://dashscope.aliyuncs.com" })).toBe(
      "cn-beijing",
    );
    expect(
      resolveModelStudioRegionId({
        baseUrl: "https://dashscope-intl.aliyuncs.com",
      }),
    ).toBe("ap-southeast-1");
    expect(
      resolveModelStudioRegionId({
        baseUrl: "https://dashscope.aliyuncs.com",
        regionOverride: "us-east-1",
      }),
    ).toBe("us-east-1");
    expect(() =>
      resolveModelStudioRegionId({
        baseUrl: "https://dashscope.aliyuncs.com",
        regionOverride: "cn-hangzhou",
      }),
    ).toThrow(/BAILIAN_PRE/);
  });

  test("json-shrinks nested query objects", () => {
    const params = toModelStudioQueryParams({
      locale: "zh-CN",
      zeroFilter: true,
      groupBy: [{ code: "FEE_TYPE" }],
      timePeriod: { start: "2026-09-01", end: "2026-09-07" },
    });
    expect(params.locale).toBe("zh-CN");
    expect(params.zeroFilter).toBe("true");
    expect(params.groupBy).toBe(JSON.stringify([{ code: "FEE_TYPE" }]));
    expect(params.timePeriod).toBe(JSON.stringify({ start: "2026-09-01", end: "2026-09-07" }));
  });
});
