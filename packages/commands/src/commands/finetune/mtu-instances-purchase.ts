import {
  BailianError,
  defineCommand,
  ExitCode,
  getMtuInstance,
  purchaseMtuInstance,
  type FlagsDef,
} from "bailian-cli-core";

import { sleepWithSignal } from "./compress-shared.ts";
import {
  MTU_BILLING_CYCLE_FLAG,
  MTU_DEFAULT_INTERVAL_SEC,
  MTU_MIN_INTERVAL_SEC,
  MTU_POLL_FLAGS,
  MTU_PURCHASE_TERMINAL_STATUSES,
  formatElapsed,
  mtuPollProgress,
  requirePositiveInteger,
} from "./mtu-shared.ts";

const PURCHASE_FLAGS = {
  specCode: {
    type: "string",
    valueHint: "<spec>",
    description: {
      "en-US": "MTU spec code to purchase, e.g. MTU1 (required)",
      "zh-CN": "要购买的训练单元规格编码，如 MTU1（必填）",
    },
    required: true,
  },
  capacity: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Capacity units to purchase (positive integer, required)",
      "zh-CN": "购买的容量数（正整数，必填）",
    },
    required: true,
  },
  duration: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Number of billing cycles to purchase (positive integer, required)",
      "zh-CN": "购买的计费周期数（正整数，必填）",
    },
    required: true,
  },
  autoRenewal: {
    type: "switch",
    description: {
      "en-US": "Enable auto-renewal at expiry",
      "zh-CN": "到期后自动续费",
    },
  },
  ...MTU_BILLING_CYCLE_FLAG,
  ...MTU_POLL_FLAGS,
} satisfies FlagsDef;

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US":
      "Purchase an MTU prepaid instance (async order; use --follow to wait for the terminal state)",
    "zh-CN": "购买训练单元（MTU）预付费实例（异步下单；使用 --follow 等待终态）",
  },
  auth: "apiKey",
  risk: {
    level: "high",
    reason: "billing",
    message: {
      "en-US":
        "This purchases MTU prepaid capacity for the requested spec and duration and starts a billing cycle.",
      "zh-CN": "该操作会按所选规格与时长购买训练单元（MTU）预付费算力，并开始计费周期。",
    },
  },
  usageArgs:
    "--spec-code <spec> --capacity <n> --duration <n> [--billing-cycle <week|month>] [--auto-renewal] [--follow] [--interval <sec>] [--poll-timeout <sec>]",
  flags: PURCHASE_FLAGS,
  validate(flags) {
    return (
      requirePositiveInteger(flags.capacity, "capacity") ??
      requirePositiveInteger(flags.duration, "duration")
    );
  },
  exampleArgs: [
    "--spec-code MTU1 --capacity 8 --duration 1",
    "--spec-code MTU1 --capacity 8 --duration 3 --billing-cycle month --auto-renewal",
    "--spec-code MTU1 --capacity 8 --duration 1 --follow",
  ],
  notes: [
    {
      "en-US":
        "The order settles to active immediately when account balance covers it; otherwise it stays wait_to_pay until payment lands. With --follow the CLI polls the instance until it reaches active or cancelled either way.",
      "zh-CN":
        "账户余额充足时订单会直接变为 active；否则保持 wait_to_pay 直至支付完成。两种情况下使用 --follow 都会轮询实例直至 active 或 cancelled。",
    },
    {
      "en-US":
        "Without --follow the raw purchase response is printed; query progress later with `finetune mtu instances get`.",
      "zh-CN":
        "未使用 --follow 时原样输出购买响应；可稍后用 `finetune mtu instances get` 查询进度。",
    },
    {
      "en-US":
        "Run `finetune mtu specs` first to check stock and current purchase state; postpaid unit pricing lives in `finetune price --mtu-spec-code`.",
      "zh-CN":
        "请先运行 `finetune mtu specs` 确认库存与已购状态；后付费单价询价请用 `finetune price --mtu-spec-code`。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const intervalSec = Math.max(MTU_MIN_INTERVAL_SEC, flags.interval ?? MTU_DEFAULT_INTERVAL_SEC);
    const pollTimeoutSec = flags.pollTimeout;
    const purchaseParams = {
      specCode: flags.specCode,
      capacity: flags.capacity,
      duration: flags.duration,
      ...(flags.billingCycle ? { billingCycle: flags.billingCycle } : {}),
      ...(flags.autoRenewal ? { autoRenewal: true } : {}),
    };
    if (settings.dryRun) {
      const resultData1 = {
        action: "finetune.mtu.instances.purchase",
        request: {
          spec_code: flags.specCode,
          capacity: flags.capacity,
          duration: flags.duration,
          ...(flags.billingCycle ? { billing_cycle: flags.billingCycle } : {}),
          ...(flags.autoRenewal ? { auto_renewal: true } : {}),
        },
        follow: flags.follow,
        interval: intervalSec,
        timeout: pollTimeoutSec,
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }
    const response = await purchaseMtuInstance(ctx.client, purchaseParams);
    if (!flags.follow) {
      ctx.output.result(
        response,
        ctx.settings.output === "text" ? { text: JSON.stringify(response, null, 2) } : undefined,
      );
      return;
    }

    // ---- --follow: poll the placed order until a terminal state ------------
    const purchased = response.output ?? response.data ?? null;
    const instanceId =
      purchased?.instanceId ?? purchased?.mtuInstanceId ?? purchased?.mtu_instance_id;
    if (!instanceId) {
      throw new BailianError(
        "Purchase response did not include instanceId; cannot poll. / 购买响应未返回 instanceId，无法轮询。",
        ExitCode.GENERAL,
      );
    }
    const controller = new AbortController();
    const onSigint = () => controller.abort();
    process.on("SIGINT", onSigint);
    try {
      let lastStatus = "";
      const startedAt = Date.now();
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const probe = await getMtuInstance(ctx.client, instanceId, controller.signal);
        const instance = probe.output ?? probe.data ?? null;
        const status = String(instance?.status ?? "");

        if (status !== lastStatus) {
          ctx.output.progress(mtuPollProgress(instanceId, status));
          lastStatus = status;
        }

        if (instance && MTU_PURCHASE_TERMINAL_STATUSES.has(status)) {
          const elapsed = Date.now() - startedAt;
          const finalOutput = { ...instance, request_id: probe.request_id };
          ctx.output.result(
            finalOutput,
            ctx.settings.output === "text"
              ? { text: JSON.stringify(finalOutput, null, 2) }
              : undefined,
          );
          if (status !== "active") {
            throw new BailianError(
              `MTU instance ${instanceId} ended in status ${status} (elapsed ${formatElapsed(elapsed)}).`,
              ExitCode.GENERAL,
            );
          }
          return;
        }

        if (pollTimeoutSec !== undefined && (Date.now() - startedAt) / 1000 >= pollTimeoutSec) {
          throw new BailianError(
            `Waiting for MTU instance ${instanceId} timed out after ` +
              `${formatElapsed(Date.now() - startedAt)} (last status: ${status || "UNKNOWN"}).`,
            ExitCode.TIMEOUT,
          );
        }

        await sleepWithSignal(intervalSec * 1000, controller.signal);
      }
    } catch (error) {
      if (controller.signal.aborted) {
        ctx.output.info({
          "en-US": `Interrupted. Query progress later with \`finetune mtu instances get --instance-id ${instanceId}\`.`,
          "zh-CN": `已中断。稍后可用 \`finetune mtu instances get --instance-id ${instanceId}\` 查询进度。`,
        });
        return;
      }
      throw error;
    } finally {
      process.off("SIGINT", onSigint);
    }
  },
});
