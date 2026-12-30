import { expect, test, vi } from "vite-plus/test";
import { REGIONS, type LocalizedText } from "bailian-cli-core";
import {
  paymentGet,
  paymentUnbind,
  renewPeriods,
  renewSet,
} from "../src/commands/token-plan/billing.ts";

function fixture(language: "zh-CN" | "en-US", dryRun = false) {
  const result = vi.fn();
  return {
    settings: { output: "text", dryRun },
    client: {
      baseUrl: REGIONS.cn,
      resolveOpenApiHost: (host: string) => host,
      openApiQueryJson: vi.fn(),
      console: vi.fn(),
    },
    flags: { edition: "team", mode: "on", period: "3M" },
    localize: (value: LocalizedText) => (typeof value === "string" ? value : value[language]),
    output: { result },
  };
}

test("renewal periods keep machine values alongside localized CLI examples", async () => {
  const context = fixture("en-US");
  context.client.openApiQueryJson.mockResolvedValue({
    Data: [
      { Period: 3, PeriodUnit: "Month" },
      { Period: 1, PeriodUnit: "Year" },
    ],
  });
  await renewPeriods.run(context as never);
  const [data, options] = context.output.result.mock.calls[0];
  expect(data.periods).toEqual(["3M", "1Y"]);
  expect(options.text).toMatch(/Every 3 months +--period 3M/);
  expect(options.text).toMatch(/Yearly +--period 1Y/);
});

test("renewal preview shows both settings and possible charges without submitting", async () => {
  const context = fixture("zh-CN", true);
  context.client.openApiQueryJson
    .mockResolvedValueOnce({ Data: { AutoRenewal: 0 } })
    .mockResolvedValueOnce({ Data: [{ Period: 3, PeriodUnit: "Month" }] });
  const prepared = await renewSet.prepare!(context as never);
  prepared.renderDryRun!();
  const [data, options] = context.output.result.mock.calls[0];
  expect(data).toMatchObject({ plan: { mode: "on", period: "3M" }, risk: { reason: "billing" } });
  expect(options.text).toMatch(/当前设置 +已关闭/);
  expect(options.text).toMatch(/目标设置 +自动续费 · 每 3 个月/);
  expect(options.text).toContain("可能产生后续扣款");
  expect(context.client.openApiQueryJson).toHaveBeenCalledTimes(2);
});

test("payment details stay masked and a pending unbind never claims success", async () => {
  const context = fixture("zh-CN");
  context.client.openApiQueryJson.mockResolvedValue({
    Data: { PId: "123", AgreementType: "ALIPAY", PaymentMethodName: "customer@example.com" },
  });
  await paymentGet.run(context as never);
  expect(context.output.result.mock.calls[0][1].text).toMatch(/支付方式 +支付宝/);
  const prepared = await paymentUnbind.prepare!(context as never);
  await expect(paymentUnbind.run({ ...context, prepared: prepared.data } as never)).rejects.toThrow(
    "Check payment",
  );
  const [data, options] = context.output.result.mock.calls[1];
  expect(data).toMatchObject({ bound: true, state: "pending" });
  expect(options.text).toContain("解绑待核验");
  expect(options.text).not.toContain("已解除");
  expect(JSON.stringify(context.output.result.mock.calls)).not.toContain("customer");
});
