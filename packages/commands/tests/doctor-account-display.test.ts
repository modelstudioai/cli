import { describe, expect, test, vi } from "vite-plus/test";
import { DoctorStatus, type LocalizedText } from "bailian-cli-core";
import { readModelLimits } from "../src/commands/doctor/account-model.ts";
import {
  describeDelivery,
  describePersonalSubscription,
  describePlanUsage,
} from "../src/commands/doctor/account-display.ts";
import {
  readTokenPlanSubscription,
  readTokenPlanWindows,
} from "../src/commands/doctor/token-plan-read.ts";

const zh = (text: LocalizedText) => (typeof text === "string" ? text : text["zh-CN"]);
const en = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);

describe("model limit scope", () => {
  test("workspace filtering happens after account limits are split out", async () => {
    const requestJson = vi.fn(async () => ({
      output: {
        quotas: [
          {
            model: "qwen-fixture",
            workspaceId: "workspace-other",
            modelLimit: { requestLimit: 100, requestLimitPeriod: 60 },
            workspaceLimit: { requestLimit: 10, requestLimitPeriod: 60 },
          },
          {
            model: "qwen-fixture",
            modelLimit: { requestLimit: 200, requestLimitPeriod: 60 },
          },
        ],
      },
    }));
    const finding = await readModelLimits(
      {
        client: { peekCachedOpenApiCredential: async () => undefined, requestJson },
        settings: { workspaceId: "workspace-target" },
        localize: en,
      } as never,
      "qwen-fixture",
      "apiKey",
    );
    expect(finding.status).toBe(DoctorStatus.Pass);
    expect(finding.structured?.limits).toEqual([
      expect.objectContaining({ scope: "account", requests: 100, workspace: null }),
      expect.objectContaining({ scope: "account", requests: 200, workspace: null }),
    ]);
  });
});

describe("账号诊断展示", () => {
  test("个人订阅 VALID 保留规格与剩余天数", () => {
    const subscription = readTokenPlanSubscription({
      instanceCode: "sfm_tokenplansolo_public_cn-bi94w24vz21",
      specCode: "pro",
      remainingDays: 349,
      startTime: 1785219265000,
      endTime: 1827417600000,
      autoRenewFlag: false,
      status: "VALID",
    });
    const chinese = describePersonalSubscription(subscription, zh, 1_700_000_000_000);
    const english = describePersonalSubscription(subscription, en, 1_700_000_000_000);
    expect(chinese).toMatchObject({
      status: "pass",
      reason: null,
      headline: "个人 Token Plan pro VALID · 剩余 349 天",
      structured: {
        status: "VALID",
        spec_code: "pro",
        remaining_days: 349,
        auto_renew: false,
        end_time: 1827417600000,
      },
    });
    expect(english.headline).toContain("349 day(s) left");
    expect(english.structured).toEqual(chinese.structured);
  });

  test("未核验的订阅状态不判绿", () => {
    const report = describePersonalSubscription(
      readTokenPlanSubscription({ status: "RELEASE", remainingDays: 10 }),
      zh,
    );
    expect(report).toMatchObject({
      status: "unknown",
      reason: "inconclusive",
      structured: { status: "RELEASE", remaining_days: 10 },
    });
  });

  test("月度零用量是数据；两种语言保留同一份原始比例", () => {
    const windows = readTokenPlanWindows({ per1MonthPercentage: 0 });
    const chinese = describePlanUsage(windows, zh);
    const english = describePlanUsage(windows, en);
    expect(chinese).toMatchObject({
      headline: "月度额度已用 0%",
      status: "pass",
      reason: null,
      structured: { windows: { per1MonthPercentage: 0 } },
    });
    expect(english.headline).toBe("Monthly quota: 0% used");
    expect(english.structured).toEqual(chinese.structured);
  });
  test("negative quota window values are not presented as usage or reset times", () => {
    expect(readTokenPlanWindows({ per1MonthPercentage: -0.12, per1MonthResetTime: -1 })).toEqual(
      [],
    );
  });
  test("多个窗口按实际使用比例选摘要，不把五小时或周窗口写成月度", () => {
    const windows = readTokenPlanWindows({
      per1MonthPercentage: 0.201,
      per1WeekPercentage: 0.2,
      per5HourPercentage: 0.91,
      per1MonthResetTime: 1800000000000,
    });
    const report = describePlanUsage(windows, zh);
    expect(report.headline).toBe("5 小时额度已用 91%");
    expect(report.structured).toMatchObject({ windows: { per1MonthResetTime: 1800000000000 } });
    expect(report.evidence).toEqual([
      "5 小时额度已用 91%",
      "1 周额度已用 20%",
      expect.stringContaining("月度额度已用 20.1%；重置时间："),
    ]);
  });
  test("只有重置时间并不等于用量为零", () => {
    const report = describePlanUsage(
      readTokenPlanWindows({ per1MonthResetTime: 1800000000000 }),
      zh,
    );
    expect(report).toMatchObject({
      status: "unknown",
      reason: "no_data",
      evidence: [expect.stringContaining("重置时间")],
    });
    expect(JSON.stringify(report)).not.toContain("%");
  });
  test.each([
    [true, "Ready", true, true, "实例已就绪，投递开关已开启", "pass"],
    [true, "Ready", false, true, "实例已就绪，投递开关已关闭", "warn"],
    [true, "NotExist", null, true, "未创建实例，投递开关未配置", "warn"],
    [true, "NotReady", true, true, "实例未就绪，投递开关已开启", "unknown"],
    [true, "Ready", true, false, "实例已就绪，投递开关已开启", "warn"],
    [false, undefined, false, true, "服务未开通，投递开关已关闭", "warn"],
    [true, undefined, true, true, "实例状态未知，投递开关已开启", "unknown"],
  ] as const)(
    "投递：服务 %s / 实例 %s / 开关 %s / 授权 %s",
    (openStatus, instanceStatus, deliverySwitch, authorized, detail, status) => {
      expect(
        describeDelivery({ openStatus, instanceStatus }, deliverySwitch, authorized, zh),
      ).toMatchObject({ detail, status, reason: status === "unknown" ? "inconclusive" : null });
    },
  );
  test("英文回退仍显示英文投递状态", () => {
    expect(
      describeDelivery({ openStatus: true, instanceStatus: "Ready" }, null, true, en).detail,
    ).toBe("instance ready, delivery switch not configured");
  });
});
