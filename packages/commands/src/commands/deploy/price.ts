import {
  BailianError,
  ExitCode,
  GET_MODEL_PRICE_API,
  LIST_SUPPORT_DEPLOYED_MODEL_API,
  PTU_CALCULATOR_API,
  QUERY_DEPLOY_ORDER_PRICE_API,
  QUERY_MODEL_UNITS_POSTPAID_ORDER_API,
  QUERY_MODEL_UNITS_PREPAID_ORDER_API,
  QUERY_PTU_V2_PRICE_API,
  TPM_MU_VALIDATE_ERRORS,
  VALIDATE_TPM_MU_DEPLOY_PARAMS_API,
  fetchDeployUnitPrice,
  fetchDeployableModel,
  fetchFoundationPriceDocUrl,
  fetchMuOrderPrice,
  fetchPtuCapacityRecommend,
  fetchPtuV2OrderPrice,
  fetchTpmMuOrderPrice,
  findDeployPlan,
  findDeployPlanDetail,
  resolveMuModelUnitsSpec,
  resolvePtuFieldConstraints,
  resolvePtuThinkingConstraint,
  resolveServiceSite,
  supportsBillingMethod,
  validateTpmMuDeployParams,
  type CommandContext,
  type ConsoleCall,
  type DeployBillingMethod,
  type DeployPlanDetail,
  type DeployPlanEntry,
  type DeployPriceModel,
  type DeployPricePlan,
  type DeployQuotaPrice,
  type FlagsDef,
  type LocalizedText,
} from "bailian-cli-core";
import { consoleReadTargetPreview, defineConsoleReadCommand } from "../shared/console-read.ts";

// ---------------------------------------------------------------------------
// Plan metadata
// ---------------------------------------------------------------------------

/** Console plan spelling per CLI plan name (ptu → v1, ptu-v2 → ptu_v2). */
const CONSOLE_PLAN_NAMES: Record<DeployPricePlan, string> = {
  lora: "lora",
  cu: "cu",
  ptu: "ptu",
  "ptu-v2": "ptu_v2",
  mu: "mu",
  "tpm-mu": "tpm_mu",
};

/**
 * Default billing method per plan. Mirrors the console form's primary
 * exposure: tpm_mu exposes the prepaid quote (POSTPAY is hidden in the UI),
 * everything else is postpaid-first.
 */
const DEFAULT_BILLING: Record<DeployPricePlan, DeployBillingMethod> = {
  lora: "post",
  cu: "post",
  ptu: "post",
  "ptu-v2": "post",
  mu: "post",
  "tpm-mu": "pre",
};

/** Flags each plan accepts beyond --model/--plan/--billing. */
const PLAN_FLAGS: Record<DeployPricePlan, readonly string[]> = {
  lora: [],
  cu: ["capacity"],
  ptu: ["capacity", "recommend", "inputTokens", "outputTokens", "concurrency"],
  "ptu-v2": [
    "inputTpm",
    "outputTpm",
    "thinkingOutputTpm",
    "serviceTier",
    "pricingCycle",
    "duration",
    "autoRenew",
    "autoRenewalDuration",
  ],
  mu: ["spec", "units", "durationMonths"],
  "tpm-mu": ["inputTpm", "outputTpm", "durationMonths", "serviceSite", "video", "concurrency"],
};

/**
 * ptu keeps its short name on purpose; the ambiguity against
 * `deploy text create --plan ptu` (which targets the console's ptu_v2 reservation
 * chain) is resolved by an explicit mapping hint in every result.
 */
const PLAN_MAPPING_HINT: LocalizedText = {
  "en-US":
    "Pricing plan \"ptu\" is the console's reserved-throughput v1 unit price (postpaid by capacity). `deploy text create --plan ptu` targets the console's ptu_v2 reservation chain instead — confirm the quoted scope matches the capability you plan to deploy.",
  "zh-CN":
    '询价方案 "ptu" 指控制台预置吞吐 v1 的按容量后付费单价；`deploy text create --plan ptu` 对应的是控制台 ptu_v2 预留链路——请确认询价口径与准备部署的能力一致。',
};

const GENERAL_BILLING_RULE: LocalizedText = {
  "en-US": "A quote is not the final bill; the actual billing statement prevails.",
  "zh-CN": "询价不等于最终账单，以实际账单为准。",
};

const MU_POSTPAID_RULE: LocalizedText = {
  "en-US":
    "Model-unit postpaid bills hourly (partial minutes count as one minute); prepaid monthly is about 33% cheaper. First-month refunds are re-billed at 1.2× the daily rate.",
  "zh-CN":
    "模型单元后付费按小时计费（不满 1 分钟按 1 分钟）；包月约 6.7 折，首月退订按日单价 1.2 倍重计。",
};

const MU_CR_PAY_RULE: LocalizedText = {
  "en-US":
    "A CR_PAY model-unit plan deducts from reserved capacity with no additional charge; this command does not quote it.",
  "zh-CN": "模型单元 CR_PAY 从预留容量中抵扣、无额外费用；本命令不对其询价。",
};

const MU_CREATE_NOTE: LocalizedText = {
  "en-US":
    "`deploy audio create --plan mu` currently declares POST_PAY as the only supported billing value.",
  "zh-CN": "`deploy audio create --plan mu` 目前仅声明支持 POST_PAY 计费。",
};

const PTU_PREPAID_RULE: LocalizedText = {
  "en-US":
    "ptu_v2 prepaid bills per day (orders placed after 22:00 defer one day); usage beyond the purchased TPM overflows to pay-as-you-go.",
  "zh-CN": "ptu_v2 预付费按天计费（22:00 后下单顺延一天）；超出购买 TPM 的用量自动溢出按量计费。",
};

const NO_VOUCHER_RULE: LocalizedText = {
  "en-US":
    "Prepaid quotes opt out of auto voucher selection (isAutoOption=false); postpaid carries no voucher fields. Both mirror the console's supportsVoucher gate.",
  "zh-CN":
    "预付费询价固定不自动选用代金券（isAutoOption=false）；后付费不携带选券字段。均对齐控制台的 supportsVoucher 门控。",
};

const PTU_DEFAULT_TIER_WARNING: LocalizedText = {
  "en-US":
    "The console's ptu_v2 creation form is fixed to serviceTier ptu_fast; ptu_default only exists as the prepaid 8-hour off-peak window (--pricing-cycle hour).",
  "zh-CN":
    "控制台 ptu_v2 创建页固定 performance 模式 ptu_fast；ptu_default 仅存在于预付费 8 小时闲时形态（--pricing-cycle hour）。",
};

/** Follow the wire quote currency instead of hard-coding 元/CNY. */
function currencyUnitLabel(currency: string): string {
  if (currency === "CNY") return "元";
  if (currency === "USD") return "美元";
  return currency;
}

// ---------------------------------------------------------------------------
// Flags
// ---------------------------------------------------------------------------

const FLAGS = {
  model: {
    type: "string",
    valueHint: "<id>",
    required: true,
    description: {
      "en-US": "Deployable model id (same id space as `deploy <modality> create --model`)",
      "zh-CN": "可部署模型 ID（与 `deploy <modality> create --model` 同命名空间）",
    },
  },
  plan: {
    type: "string",
    valueHint: "<plan>",
    required: true,
    choices: ["lora", "cu", "ptu", "ptu-v2", "mu", "tpm-mu"] as const,
    description: {
      "en-US":
        'Pricing plan, required (no auto-pick): lora | cu | ptu | ptu-v2 | mu | tpm-mu. "ptu" = console reserved-throughput v1; "ptu-v2" = console ptu_v2 (the chain `deploy text create --plan ptu` targets).',
      "zh-CN":
        '计费方案（必填，不自动选择）：lora | cu | ptu | ptu-v2 | mu | tpm-mu。"ptu" 指控制台预置吞吐 v1；"ptu-v2" 指控制台 ptu_v2（即 `deploy text create --plan ptu` 对应的链路）。',
    },
  },
  billing: {
    type: "string",
    valueHint: "<pre|post>",
    choices: ["pre", "post"] as const,
    description: {
      "en-US":
        "Billing method. Default: post (pre for tpm-mu). lora/cu/ptu(v1) quotes are postpaid-only.",
      "zh-CN": "计费方式。默认：post（tpm-mu 为 pre）。lora/cu/ptu(v1) 仅支持后付费询价。",
    },
  },
  inputTpm: {
    type: "number",
    valueHint: "<k>",
    description: {
      "en-US": "Input throughput in kTPM (tpm-mu / ptu-v2)",
      "zh-CN": "输入吞吐额度，单位 kTPM（tpm-mu / ptu-v2）",
    },
  },
  outputTpm: {
    type: "number",
    valueHint: "<k>",
    description: {
      "en-US": "Output throughput in kTPM (tpm-mu / ptu-v2)",
      "zh-CN": "输出吞吐额度，单位 kTPM（tpm-mu / ptu-v2）",
    },
  },
  thinkingOutputTpm: {
    type: "number",
    valueHint: "<k>",
    description: {
      "en-US": "Thinking-mode output throughput in kTPM (ptu-v2, optional third quota)",
      "zh-CN": "思考模式输出吞吐额度，单位 kTPM（ptu-v2 可选第三配额）",
    },
  },
  durationMonths: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Prepaid duration in months (tpm-mu / mu, default: 1)",
      "zh-CN": "预付费购买时长（月）（tpm-mu / mu，默认：1）",
    },
  },
  serviceSite: {
    type: "string",
    valueHint: "<code>",
    description: {
      "en-US":
        "Service deployment region code (tpm-mu). Default: the plan detail's default service site, then the region mapping.",
      "zh-CN": "服务部署区域 code（tpm-mu）。默认取方案档位的默认服务地域，再按地域兜底。",
    },
  },
  video: {
    type: "switch",
    description: {
      "en-US": "Quote by concurrency instead of TPM (tpm-mu video templates)",
      "zh-CN": "按并发而非 TPM 询价（tpm-mu 视频模板）",
    },
  },
  concurrency: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Concurrency quota (tpm-mu --video; ptu-v1 --recommend for image/video)",
      "zh-CN": "并发数（tpm-mu --video；ptu-v1 --recommend 图像/视频输入）",
    },
  },
  spec: {
    type: "string",
    valueHint: "<code>",
    description: {
      "en-US": "Model-unit spec code (mu). Default: resolved from the plan detail/template roles.",
      "zh-CN": "模型单元规格 code（mu）。默认从方案档位/模板 roles 解析。",
    },
  },
  units: {
    type: "number",
    valueHint: "<n>",
    description: { "en-US": "Number of model units (mu)", "zh-CN": "模型单元数量（mu）" },
  },
  pricingCycle: {
    type: "string",
    valueHint: "<day|hour>",
    choices: ["day", "hour"] as const,
    description: {
      "en-US":
        "ptu-v2 prepaid cycle: day (default) or hour, the console's fixed 8-hour off-peak window",
      "zh-CN": "ptu-v2 预付费周期：day（默认）或 hour（控制台固定 8 小时闲时时段）",
    },
  },
  duration: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "ptu-v2 prepaid duration: days for cycle day (1–30); cycle hour is fixed at 8",
      "zh-CN": "ptu-v2 预付费时长：day 周期单位为天（1–30）；hour 周期固定为 8",
    },
  },
  autoRenew: {
    type: "switch",
    description: {
      "en-US": "Enable auto-renewal (ptu-v2 prepaid, day cycle only)",
      "zh-CN": "开启自动续费（ptu-v2 预付费，仅 day 周期）",
    },
  },
  autoRenewalDuration: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Auto-renewal duration (required when --auto-renew is set)",
      "zh-CN": "单次自动续费时长（设置 --auto-renew 时必填）",
    },
  },
  serviceTier: {
    type: "string",
    valueHint: "<tier>",
    description: {
      "en-US": "ptu-v2 service tier (default: ptu_fast; must be in the plan's supported tiers)",
      "zh-CN": "ptu-v2 性能模式（默认：ptu_fast；须在方案支持的模式列表内）",
    },
  },
  capacity: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US":
        "Instance count for the postpaid quote (cu: instances × capacityStep; ptu-v1: capacity)",
      "zh-CN": "后付费询价的实例数（cu：实例数 × 容量步长；ptu-v1：容量）",
    },
  },
  recommend: {
    type: "switch",
    description: {
      "en-US":
        "Recommend ptu-v1 capacity via the ptu calculator (needs --input-tokens/--output-tokens or --concurrency)",
      "zh-CN":
        "通过 ptu 计算器推荐 ptu-v1 容量（需 --input-tokens/--output-tokens 或 --concurrency）",
    },
  },
  inputTokens: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Consumed input tokens (ptu-v1 --recommend)",
      "zh-CN": "消耗的输入 token 数（ptu-v1 --recommend）",
    },
  },
  outputTokens: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Consumed output tokens (ptu-v1 --recommend)",
      "zh-CN": "消耗的输出 token 数（ptu-v1 --recommend）",
    },
  },
} satisfies FlagsDef;

// ---------------------------------------------------------------------------
// Amount rows (unified across order quotes and unit quotes)
// ---------------------------------------------------------------------------

interface AmountRow {
  kind: "input" | "output" | "unit" | "trade";
  price: number | null;
  priceUnit: string;
  /**
   * trade rows: billing period the total covers (hour postpaid / month for
   * tpm-mu+mu prepaid / day for ptu-v2 prepaid). The console renders the
   * postpaid totals as “X 元/小时” — JSON consumers must not read a bare
   * “元” priceUnit as an all-time total.
   */
  billingCycle?: string;
  /** unit rows: billable quantity used to derive the total. */
  quantity?: number;
  /** lora fallback: price-explanation doc link when there is no numeric price. */
  docUrl?: string;
}

function localizeAll(ctx: CommandContext<typeof FLAGS>, texts: LocalizedText[]): string[] {
  return texts.map((text) => ctx.localize(text));
}

function emitPriceResult(ctx: CommandContext<typeof FLAGS>, result: Record<string, unknown>): void {
  const text =
    ctx.settings.output === "text" ? { text: JSON.stringify(result, null, 2) } : undefined;
  ctx.output.result(result, text);
}

function positiveNumber(value: number | undefined, flagName: string): LocalizedText | undefined {
  if (!Number.isFinite(value) || (value as number) <= 0) {
    return {
      "en-US": `--${flagName} must be a positive number.`,
      "zh-CN": `--${flagName} 必须为正数。`,
    };
  }
  return undefined;
}

function positiveInteger(value: number | undefined, flagName: string): LocalizedText | undefined {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    return {
      "en-US": `--${flagName} must be a positive integer.`,
      "zh-CN": `--${flagName} 必须为正整数。`,
    };
  }
  return undefined;
}

/** Reject flag/value combinations that belong to a different plan. */
function rejectForeignFlags(
  flags: Record<string, unknown>,
  plan: DeployPricePlan,
): LocalizedText | undefined {
  const allowed = new Set<string>(["model", "plan", "billing", ...PLAN_FLAGS[plan]]);
  const foreign = Object.keys(flags).filter((flagName) => {
    if (allowed.has(flagName)) return false;
    const value = flags[flagName];
    return value !== undefined && value !== false;
  });
  if (foreign.length === 0) return undefined;
  const foreignFlag = `--${foreign[0].replace(/([A-Z])/g, "-$1").toLowerCase()}`;
  const planFlags = PLAN_FLAGS[plan]
    .map((flagName) => `--${flagName.replace(/([A-Z])/g, "-$1").toLowerCase()}`)
    .join(" ");
  return {
    "en-US": `${foreignFlag} is not a "${plan}" pricing flag. Flags for this plan: ${planFlags}.`,
    "zh-CN": `${foreignFlag} 不是 "${plan}" 方案的询价参数。该方案可用参数：${planFlags}。`,
  };
}

// ---------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------

export default defineConsoleReadCommand({
  auth: "console",
  defaultOutput: "json",
  description: {
    "en-US": "Estimate Console deployment pricing (lora / cu / ptu / ptu-v2 / mu / tpm-mu)",
    "zh-CN": "估算 Console 专属部署价格（lora / cu / ptu / ptu-v2 / mu / tpm-mu）",
  },
  flags: FLAGS,
  usageArgs:
    "--model <id> --plan <lora|cu|ptu|ptu-v2|mu|tpm-mu> [--billing <pre|post>] [plan flags]",
  exampleArgs: [
    "--model qwen3-14b --plan lora",
    "--model qwen3-14b --plan tpm-mu --input-tpm 5 --output-tpm 2 --billing pre --duration-months 1",
    "--model qwen3-14b --plan ptu-v2 --input-tpm 10 --output-tpm 5 --billing pre --duration 7",
    "--model qwen3-14b --plan mu --spec mu.spec --units 2",
    "--model qwen3-14b --plan ptu --capacity 3 --recommend --input-tokens 1000000 --output-tokens 300000",
  ],
  notes: [
    {
      "en-US":
        'Quotes mirror the console dedicated-deployment form: plan details, service sites and quota constraints come from listSupportDeployedModel. "ptu" here is the console\'s reserved-throughput v1 (postpaid by capacity); "ptu-v2" is the console ptu_v2 order quote targeted by `deploy text create --plan ptu`.',
      "zh-CN":
        '询价对齐控制台专属部署创建页：方案档位、服务地域与额度约束均来自 listSupportDeployedModel。"ptu" 指控制台预置吞吐 v1（按容量后付费单价）；"ptu-v2" 指控制台 ptu_v2 订单询价，即 `deploy text create --plan ptu` 对应的链路。',
    },
    {
      "en-US":
        "tpm-mu quotes send kTPM as-is; ptu-v2 quotes convert to TPM (×1000). Both chains are intentional and must not be swapped. tpm-mu runs the console's validateDeployParams gate first: invalid combinations (10110421) are rejected, every other failure only warns and still quotes — as the console does.",
      "zh-CN":
        "tpm-mu 询价按 kTPM 原值下发；ptu-v2 询价换算为 TPM（×1000）。两条链方向不同、不得互相套用。tpm-mu 先走控制台 validateDeployParams 门控：组合不合法（10110421）直接拒绝，其余失败与控制台一致仅警告并继续询价。",
    },
    {
      "en-US":
        "cu prepaid and CR_PAY do not produce order quotes: they deduct from purchased resource pools (no extra charge). This command rejects a cu prepaid quote and only notes the CR_PAY semantics.",
      "zh-CN":
        "cu 预付费与 CR_PAY 不产生订单询价：从已购资源池抵扣、无额外费用。本命令拒绝 cu 预付费询价，CR_PAY 仅做语义提示。",
    },
    {
      "en-US":
        "service_site is a deployment-region dimension orthogonal to the console site — it never derives from --console-site; commodity codes do.",
      "zh-CN":
        "service_site 是部署地域维度、与站点正交——不随 --console-site 变化；商品码才按站点区分。",
    },
  ],
  validate(flags) {
    const plan = flags.plan;
    const billing = (flags.billing ?? DEFAULT_BILLING[plan]) as DeployBillingMethod;

    const foreign = rejectForeignFlags(flags as Record<string, unknown>, plan);
    if (foreign) return foreign;
    // Note: plan-flag checks that need D1 data (thinking-mode gate, min_sum
    // joint minimum, tier warnings) live in the quote strategies; validate
    // only rejects what is statically wrong.

    switch (plan) {
      case "lora": {
        if (billing === "pre") {
          return {
            "en-US": "lora is postpaid-only (price per token); --billing pre is not supported.",
            "zh-CN": "lora 仅为后付费（按 Token 单价），不支持 --billing pre。",
          };
        }
        break;
      }
      case "cu": {
        if (billing === "pre") {
          return {
            "en-US":
              "cu prepaid has no order quote: it deducts from a purchased prepaid resource pool. Use postpaid for a unit price.",
            "zh-CN": "cu 预付费不存在新订单询价：从已购预付费资源池抵扣。请用后付费看单价。",
          };
        }
        return positiveNumber(flags.capacity, "capacity");
      }
      case "ptu": {
        if (billing === "pre") {
          return {
            "en-US": "ptu (v1) is postpaid-only (price per capacity, type-13 catalog).",
            "zh-CN": "ptu(v1) 仅为后付费（按容量目录单价，type 13），不支持 --billing pre。",
          };
        }
        const capacityError = positiveNumber(flags.capacity, "capacity");
        if (capacityError) return capacityError;
        if (flags.recommend) {
          const hasTokenInput = flags.inputTokens !== undefined || flags.outputTokens !== undefined;
          if (hasTokenInput === (flags.concurrency !== undefined)) {
            return {
              "en-US":
                "--recommend needs exactly one input: --input-tokens/--output-tokens, or --concurrency.",
              "zh-CN":
                "--recommend 需要且仅需要一种输入：--input-tokens/--output-tokens，或 --concurrency。",
            };
          }
          const tokenError =
            (flags.inputTokens !== undefined
              ? positiveNumber(flags.inputTokens, "input-tokens")
              : undefined) ??
            (flags.outputTokens !== undefined
              ? positiveNumber(flags.outputTokens, "output-tokens")
              : undefined) ??
            (flags.concurrency !== undefined
              ? positiveNumber(flags.concurrency, "concurrency")
              : undefined);
          if (tokenError) return tokenError;
        }
        break;
      }
      case "ptu-v2": {
        const inputError = positiveNumber(flags.inputTpm, "input-tpm");
        if (inputError) return inputError;
        const outputError = positiveNumber(flags.outputTpm, "output-tpm");
        if (outputError) return outputError;
        if (flags.thinkingOutputTpm !== undefined) {
          const thinkingError = positiveNumber(flags.thinkingOutputTpm, "thinking-output-tpm");
          if (thinkingError) return thinkingError;
        }
        if (billing === "pre") {
          const cycle = flags.pricingCycle ?? "day";
          const duration = flags.duration;
          if (cycle === "day") {
            const dayDuration = duration ?? 1;
            if (!Number.isSafeInteger(dayDuration) || dayDuration < 1 || dayDuration > 30) {
              return {
                "en-US": "--duration must be an integer between 1 and 30 for --pricing-cycle day.",
                "zh-CN": "--pricing-cycle day 时 --duration 必须为 1–30 的整数。",
              };
            }
          }
          if (cycle === "hour" && duration !== undefined && duration !== 8) {
            return {
              "en-US":
                "--pricing-cycle hour is the console's fixed 8-hour off-peak window; --duration must be 8 (or omitted).",
              "zh-CN":
                "--pricing-cycle hour 为控制台固定 8 小时闲时时段，--duration 必须为 8（或不传）。",
            };
          }
          if (flags.autoRenew) {
            if (cycle === "hour") {
              return {
                "en-US": "Auto-renewal is not available for the hour pricing cycle.",
                "zh-CN": "hour 周期不支持自动续费。",
              };
            }
            const renewalError = positiveInteger(
              flags.autoRenewalDuration,
              "auto-renewal-duration",
            );
            if (renewalError) return renewalError;
          } else if (flags.autoRenewalDuration !== undefined) {
            return {
              "en-US": "--auto-renewal-duration requires --auto-renew.",
              "zh-CN": "--auto-renewal-duration 须与 --auto-renew 一同使用。",
            };
          }
        } else if (flags.autoRenew || flags.autoRenewalDuration !== undefined) {
          return {
            "en-US": "--auto-renew/--auto-renewal-duration apply to prepaid billing only.",
            "zh-CN": "--auto-renew / --auto-renewal-duration 仅适用于预付费。",
          };
        }
        break;
      }
      case "mu": {
        const unitsError = positiveInteger(flags.units, "units");
        if (unitsError) return unitsError;
        if (billing === "pre") {
          return positiveInteger(flags.durationMonths ?? 1, "duration-months");
        }
        if (flags.durationMonths !== undefined) {
          return {
            "en-US": "--duration-months applies to prepaid billing only.",
            "zh-CN": "--duration-months 仅适用于预付费。",
          };
        }
        break;
      }
      case "tpm-mu": {
        if (flags.video) {
          if (flags.inputTpm !== undefined || flags.outputTpm !== undefined) {
            return {
              "en-US": "--video quotes by concurrency; remove --input-tpm/--output-tpm.",
              "zh-CN": "--video 按并发询价，请移除 --input-tpm/--output-tpm。",
            };
          }
          if (billing === "post") {
            return {
              "en-US": "Video concurrency pricing is prepaid-only.",
              "zh-CN": "视频并发售卖仅支持预付费。",
            };
          }
          const concurrencyError = positiveInteger(flags.concurrency, "concurrency");
          if (concurrencyError) return concurrencyError;
        } else {
          if (flags.concurrency !== undefined) {
            return {
              "en-US": "--concurrency requires --video.",
              "zh-CN": "--concurrency 须与 --video 一同使用。",
            };
          }
          const inputError = positiveNumber(flags.inputTpm, "input-tpm");
          if (inputError) return inputError;
          const outputError = positiveNumber(flags.outputTpm, "output-tpm");
          if (outputError) return outputError;
        }
        if (flags.durationMonths !== undefined && billing === "post") {
          return {
            "en-US":
              "--duration-months applies to prepaid billing only (postpaid probes one hour).",
            "zh-CN": "--duration-months 仅适用于预付费（后付费按 1 小时探测）。",
          };
        }
        return positiveInteger(flags.durationMonths ?? 1, "duration-months");
      }
    }
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const modelId = flags.model.trim();
    const plan = flags.plan;
    const billing = (flags.billing ?? DEFAULT_BILLING[plan]) as DeployBillingMethod;
    const billingRules = collectBillingRules(plan, billing);
    const params = buildParamsEcho(plan, flags as Record<string, unknown>, billing);

    // ---- dry-run: preview the call chain, zero network ----------------------
    if (settings.dryRun) {
      emitPriceResult(ctx, {
        action: "deploy.price",
        model: modelId,
        plan,
        consolePlan: CONSOLE_PLAN_NAMES[plan],
        billing,
        params,
        queries: buildQueryPlan(plan, flags as Record<string, unknown>).map((step) => ({
          api: step.api,
          purpose: ctx.localize(step.purpose),
        })),
        ...(plan === "ptu" ? { planMapping: ctx.localize(PLAN_MAPPING_HINT) } : {}),
        billingRules: localizeAll(ctx, billingRules),
        ...consoleReadTargetPreview(settings),
      });
      return;
    }

    const consoleCall = ctx.client.console;

    // ---- D1: resolve the deployable model and its plan details --------------
    const model = await fetchDeployableModel(consoleCall, modelId);
    if (!model) {
      throw new BailianError(
        `No console deployable model matches "--model ${modelId}". Use "deploy models" to confirm the model id, then retry (note: this console pricing catalog and the REST "deploy models" directory are separate model-id spaces and may differ). / 控制台可部署模型列表中未找到 --model "${modelId}"，请先用 "deploy models" 确认模型 ID 后重试（注：控制台计价目录与 "deploy models" 的 REST 目录是两套模型 ID 空间，可能不一致）。`,
        ExitCode.USAGE,
      );
    }
    const planEntry = findDeployPlan(model, CONSOLE_PLAN_NAMES[plan]);
    if (!planEntry) {
      throw new BailianError(
        `Model "${modelId}" does not provide pricing plan "${plan}". Available: ${describeAvailablePlans(model)}. / 模型 "${modelId}" 不提供计费方案 "${plan}"，可用方案：${describeAvailablePlans(model)}。`,
        ExitCode.USAGE,
      );
    }
    if (!supportsBillingMethod(planEntry, billing)) {
      const methods = listPlanBillingMethods(planEntry).join(", ");
      throw new BailianError(
        `Plan "${plan}" of model "${modelId}" does not support ${billing === "pre" ? "PRE_PAY" : "POST_PAY"}. Available billing methods: ${methods}. / 模型 "${modelId}" 的方案 "${plan}" 不支持 ${billing === "pre" ? "预付费" : "后付费"}，可用计费方式：${methods}。`,
        ExitCode.USAGE,
      );
    }

    // ---- per-plan quote strategies -----------------------------------------
    const strategy = PRICE_STRATEGIES[plan];
    const outcome = await strategy({
      ctx,
      model,
      modelId,
      plan,
      billing,
      planEntry,
      consoleCall,
      detail: findDeployPlanDetail(planEntry, billing),
    });
    const result: Record<string, unknown> = {
      model: modelId,
      plan,
      consolePlan: CONSOLE_PLAN_NAMES[plan],
      billing,
      currency: outcome.currency,
      amounts: outcome.amounts,
      quotaPrices: outcome.quotaPrices,
    };
    if (outcome.recommend) result.recommend = outcome.recommend;
    result.params = params;
    if (plan === "ptu") result.planMapping = ctx.localize(PLAN_MAPPING_HINT);
    result.billingRules = localizeAll(ctx, billingRules);
    result.warnings = outcome.warnings.map((warning) => ctx.localize(warning));
    emitPriceResult(ctx, result);
  },
});

// ---------------------------------------------------------------------------
// Quote strategy table
// ---------------------------------------------------------------------------

interface StrategyInput {
  ctx: CommandContext<typeof FLAGS>;
  /** The D1 model record — basicModel / capacityStep come from here. */
  model: DeployPriceModel;
  modelId: string;
  plan: DeployPricePlan;
  billing: DeployBillingMethod;
  planEntry: DeployPlanEntry;
  detail: DeployPlanDetail | undefined;
  consoleCall: ConsoleCall;
}

interface StrategyOutcome {
  currency: string;
  amounts: AmountRow[];
  quotaPrices: DeployQuotaPrice[];
  warnings: LocalizedText[];
  recommend?: { advice?: number; real?: number };
}

function noWarnings(): LocalizedText[] {
  return [];
}

function requireStringField(
  value: string | undefined,
  modelId: string,
  plan: string,
  field: string,
): string {
  if (typeof value === "string" && value.length > 0) return value;
  throw new BailianError(
    `The deploy plan details of model "${modelId}" (plan=${plan}) do not carry "${field}" required for pricing. / 模型 "${modelId}"（plan=${plan}）的部署档位缺少询价所需的 "${field}"。`,
    ExitCode.GENERAL,
  );
}

// -- lora: catalog unit price of inference input/output tokens ----------------
async function quoteLora(input: StrategyInput): Promise<StrategyOutcome> {
  const { ctx, model, modelId, planEntry, consoleCall } = input;
  const detail = planEntry.details?.find((entry) => entry.chargeType === "POST_PAY");
  const moduleCodeForPrice = requireStringField(
    detail?.moduleCodeForPrice,
    modelId,
    "lora",
    "moduleCodeForPrice",
  );
  const [outputQuote, inputQuote] = await Promise.all([
    fetchDeployUnitPrice(consoleCall, { type: 4, modelId: moduleCodeForPrice }),
    fetchDeployUnitPrice(consoleCall, { type: 6, modelId: moduleCodeForPrice }),
  ]);
  // Console fallback: when D2 carries no usable price, the page shows the
  // foundation-model price-explanation link (`basicModel || value`).
  const docModel = model.basicModel || modelId;
  const fetchedDocUrl = await fetchFoundationPriceDocUrl(consoleCall, docModel);
  const rows = [outputQuote, inputQuote].map<AmountRow>((quote, index) => {
    const price = Number(quote.price);
    const docUrl = typeof quote.docUrl === "string" ? quote.docUrl : fetchedDocUrl;
    return {
      kind: index === 0 ? "output" : "input",
      price: Number.isFinite(price) && price > 0 ? price : null,
      priceUnit: typeof quote.priceUnit === "string" ? quote.priceUnit : "",
      ...(docUrl ? { docUrl } : {}),
    };
  });
  rows.forEach((row) => {
    if (row.price !== null) return;
    ctx.output.info({
      "en-US": `No numeric ${row.kind} unit price for model "${modelId}"; see the price explanation page instead.`,
      "zh-CN": `模型 "${modelId}" 的 ${row.kind} 方向无数字单价，请参考价格说明页面。`,
    });
  });
  const currency =
    typeof outputQuote.currency === "string" && outputQuote.currency ? outputQuote.currency : "CNY";
  return { currency, amounts: rows, quotaPrices: [], warnings: noWarnings() };
}

// -- cu: postpaid unit price × instances × capacityStep -----------------------
async function quoteCu(input: StrategyInput): Promise<StrategyOutcome> {
  const { model, modelId, detail, consoleCall, ctx } = input;
  const quote = await fetchDeployUnitPrice(consoleCall, { type: 2, poweredBy: "dashscope" });
  const unitPrice = Number(quote.price);
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
    throw new BailianError(
      `No numeric cu unit price returned for model "${modelId}". / 模型 "${modelId}" 未返回数字形式的 cu 单价。`,
      ExitCode.GENERAL,
    );
  }
  // The console multiplies by the model-level capacityStep (ISupportDeployModel
  // field); the detail-level step is only a fallback.
  const capacityStep = model.capacityStep ?? detail?.capacityStep;
  if (typeof capacityStep !== "number" || !Number.isFinite(capacityStep) || capacityStep <= 0) {
    throw new BailianError(
      `The cu plan detail of model "${modelId}" does not carry a valid capacityStep. / 模型 "${modelId}" 的 cu 档位缺少有效的 capacityStep。`,
      ExitCode.GENERAL,
    );
  }
  const capacity = Number((ctx.flags as Record<string, unknown>).capacity);
  const currency = typeof quote.currency === "string" && quote.currency ? quote.currency : "CNY";
  return {
    currency,
    amounts: [
      {
        kind: "unit",
        price: unitPrice,
        priceUnit: typeof quote.priceUnit === "string" ? quote.priceUnit : "",
        quantity: capacity * capacityStep,
      },
    ],
    quotaPrices: [],
    warnings: noWarnings(),
  };
}

// -- ptu (v1): type-13 catalog unit price × capacity --------------------------
async function quotePtu(input: StrategyInput): Promise<StrategyOutcome> {
  const { ctx, modelId, planEntry, consoleCall } = input;
  const serviceTier = "ptu_fast";
  if (!(planEntry.supportedServiceTiers ?? []).includes(serviceTier)) {
    throw new BailianError(
      `Plan "${planEntry.plan ?? "ptu"}" of model "${modelId}" does not support the ptu_fast service tier required for a ptu quote. / 模型 "${modelId}" 的 ptu 方案不支持询价所需的 ptu_fast 性能模式。`,
      ExitCode.USAGE,
    );
  }
  const quote = await fetchDeployUnitPrice(consoleCall, { type: 13 });
  const unitPrice = Number(quote.price);
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
    throw new BailianError(
      `No numeric ptu unit price returned for model "${modelId}". / 模型 "${modelId}" 未返回数字形式的 ptu 单价。`,
      ExitCode.GENERAL,
    );
  }
  const flags = ctx.flags as Record<string, unknown>;
  const outcome: StrategyOutcome = {
    currency: typeof quote.currency === "string" && quote.currency ? quote.currency : "CNY",
    amounts: [
      {
        kind: "unit",
        price: unitPrice,
        priceUnit: typeof quote.priceUnit === "string" ? quote.priceUnit : "",
        quantity: Number(flags.capacity),
      },
    ],
    quotaPrices: [],
    warnings: noWarnings(),
  };
  if (flags.recommend) {
    const recommendParams = {
      modelName: modelId,
      ...(flags.inputTokens !== undefined ? { inputTokens: Number(flags.inputTokens) } : {}),
      ...(flags.outputTokens !== undefined ? { outputTokens: Number(flags.outputTokens) } : {}),
      ...(flags.concurrency !== undefined ? { concurrency: Number(flags.concurrency) } : {}),
    };
    const recommend = await fetchPtuCapacityRecommend(consoleCall, recommendParams);
    outcome.recommend = {
      ...(recommend.advice !== undefined ? { advice: recommend.advice } : {}),
      ...(recommend.real !== undefined ? { real: recommend.real } : {}),
    };
  }
  return outcome;
}

// -- ptu-v2: order quote with ×1000 TPM conversion ----------------------------
async function quotePtuV2(input: StrategyInput): Promise<StrategyOutcome> {
  const { ctx, modelId, planEntry, billing, detail, consoleCall } = input;
  const flags = ctx.flags as Record<string, unknown>;
  const serviceTier = (flags.serviceTier as string | undefined) ?? "ptu_fast";
  if (!(planEntry.supportedServiceTiers ?? []).includes(serviceTier)) {
    throw new BailianError(
      `Plan "${planEntry.plan ?? "ptu-v2"}" of model "${modelId}" does not list the "${serviceTier}" service tier. / 模型 "${modelId}" 的 ptu-v2 方案不支持 "${serviceTier}" 性能模式。`,
      ExitCode.USAGE,
    );
  }
  const inputTpm = Number(flags.inputTpm);
  const outputTpm = Number(flags.outputTpm);
  const thinkingOutputTpm =
    flags.thinkingOutputTpm !== undefined ? Number(flags.thinkingOutputTpm) : undefined;
  // Field constraints come from the matched detail's ptuApproachInfo; both are
  // in TPM (×1000 from the kTPM flags) so the comparison direction must match.
  const constraints = resolvePtuFieldConstraints(detail, serviceTier);
  if (constraints) {
    const rangeErrors = [
      checkTpmRange(constraints.input_tpm_quota, inputTpm * 1000, "--input-tpm"),
      checkTpmRange(constraints.output_tpm_quota, outputTpm * 1000, "--output-tpm"),
      thinkingOutputTpm !== undefined
        ? checkTpmRange(
            constraints.thinking_output_tpm_quota,
            thinkingOutputTpm * 1000,
            "--thinking-output-tpm",
          )
        : undefined,
    ].filter((entry): entry is string => entry !== undefined);
    if (rangeErrors[0]) throw new BailianError(rangeErrors[0], ExitCode.USAGE);
  }
  // Console thinking gate: isThinking = Boolean(fields_constraints?.length).
  // Non-thinking models never quote a thinking_output_tpm; thinking models
  // additionally enforce output + thinkingOutput >= min_sum (TPM → kTPM).
  const thinking = resolvePtuThinkingConstraint(detail, serviceTier);
  if (!thinking.thinking && thinkingOutputTpm !== undefined) {
    throw new BailianError(
      `Model "${modelId}" does not expose a thinking-mode output quota; --thinking-output-tpm is not applicable. / 模型 "${modelId}" 不是思考模式，无思考输出额度，--thinking-output-tpm 不适用。`,
      ExitCode.USAGE,
    );
  }
  if (thinking.thinking && thinkingOutputTpm !== undefined) {
    const minSumKtpm = (thinking.minSumTpm ?? 0) / 1000;
    if (minSumKtpm > 0 && outputTpm + thinkingOutputTpm < minSumKtpm) {
      throw new BailianError(
        `--output-tpm + --thinking-output-tpm must be at least ${minSumKtpm} kTPM (fields_constraints min_sum). / --output-tpm 与 --thinking-output-tpm 之和须不小于 ${minSumKtpm} kTPM（fields_constraints min_sum）。`,
        ExitCode.USAGE,
      );
    }
  }
  const warnings: LocalizedText[] = [];
  if (serviceTier !== "ptu_fast") warnings.push(PTU_DEFAULT_TIER_WARNING);
  const pricingCycle =
    billing === "pre" && ((flags.pricingCycle as string | undefined) ?? "day") === "hour"
      ? "Hour"
      : "Day";
  const quote = await fetchPtuV2OrderPrice(consoleCall, {
    modelName: modelId,
    inputTpm,
    outputTpm,
    ...(thinkingOutputTpm !== undefined ? { thinkingOutputTpm } : {}),
    billing,
    serviceTier,
    ...(billing === "pre"
      ? {
          pricingCycle,
          duration: pricingCycle === "Hour" ? 8 : Number(flags.duration ?? 1),
          ...(flags.autoRenew ? { autoRenewal: true } : {}),
          ...(flags.autoRenewalDuration !== undefined
            ? { autoRenewalDuration: Number(flags.autoRenewalDuration) }
            : {}),
        }
      : {}),
  });
  return {
    currency: quote.currency,
    amounts: [
      {
        kind: "trade",
        price: quote.tradeAmount,
        priceUnit: currencyUnitLabel(quote.currency),
        billingCycle: billing === "post" ? "hour" : pricingCycle === "Hour" ? "hour" : "day",
      },
    ],
    quotaPrices: quote.quotaPrices,
    warnings,
  };
}

// -- mu: order quote (prepaid months / postpaid units) ------------------------
async function quoteMu(input: StrategyInput): Promise<StrategyOutcome> {
  const { ctx, modelId, billing, detail, consoleCall } = input;
  const flags = ctx.flags as Record<string, unknown>;
  const spec = (flags.spec as string | undefined) ?? resolveMuModelUnitsSpec(detail);
  if (!spec) {
    throw new BailianError(
      `No model-unit spec resolved for model "${modelId}" plan mu. Pass --spec or check the plan template roles. / 模型 "${modelId}" 的 mu 方案未能解析出模型单元规格，请传入 --spec 或检查模板 roles。`,
      ExitCode.USAGE,
    );
  }
  const quote = await fetchMuOrderPrice(consoleCall, {
    spec,
    units: Number(flags.units),
    billing,
    ...(billing === "pre" ? { durationMonths: Number(flags.durationMonths ?? 1) } : {}),
  });
  return {
    currency: quote.currency,
    amounts: [
      {
        kind: "trade",
        price: quote.tradeAmount,
        priceUnit: currencyUnitLabel(quote.currency),
        billingCycle: billing === "post" ? "hour" : "month",
      },
    ],
    quotaPrices: [],
    warnings: noWarnings(),
  };
}

// -- tpm-mu: validate gate → order quote (kTPM as-is) -------------------------
async function quoteTpmMu(input: StrategyInput): Promise<StrategyOutcome> {
  const { ctx, model, modelId, billing, detail, consoleCall } = input;
  const flags = ctx.flags as Record<string, unknown>;
  const skuCode = requireStringField(detail?.skuCode, modelId, "tpm-mu", "skuCode");
  const templateCode = requireStringField(detail?.templateCode, modelId, "tpm-mu", "templateCode");
  const serviceSite =
    (flags.serviceSite as string | undefined) ??
    resolveServiceSite(detail, ctx.settings.consoleRegion);
  const isVideo = flags.video === true;
  const warnings: LocalizedText[] = [];

  if (isVideo) {
    const concurrency = Number(flags.concurrency);
    const quota = detail?.concurrencyQuota;
    if (quota && (concurrency < quota.init || concurrency > quota.max)) {
      throw new BailianError(
        `--concurrency ${concurrency} is outside the purchasable range ${quota.init}–${quota.max}. / --concurrency ${concurrency} 超出可购范围 ${quota.init}–${quota.max}。`,
        ExitCode.USAGE,
      );
    }
    const validation = await validateTpmMuDeployParams(consoleCall, {
      modelName: modelId,
      skuCode,
      templateCode,
      concurrency,
    });
    const gateError = tpmMuGateError(validation);
    if (gateError) {
      if (gateError.kind === "warning") warnings.push(gateError.warning);
      else throw new BailianError(gateError.message, gateError.exitCode);
    }
  } else {
    const inputTpm = Number(flags.inputTpm);
    const outputTpm = Number(flags.outputTpm);
    // D1 quota ranges are TPM; the console purchase form works in kTPM
    // (max = quota.max / 1000) and fixes the lower bound at 1 kTPM with
    // step 1 — quota.init is video-concurrency-only and not applied here.
    const inputRange = detail?.inputTpmQuota;
    const outputRange = detail?.outputTpmQuota;
    const rangeErrors = [
      checkKtpmRange(inputRange, inputTpm, "input tpm"),
      checkKtpmRange(outputRange, outputTpm, "output tpm"),
    ].filter((entry): entry is string => entry !== undefined);
    if (rangeErrors[0]) throw new BailianError(rangeErrors[0], ExitCode.USAGE);
    // validate keeps the D1 value (`selectedModel.value`); the quote alone
    // resolves `basicModel || value` — the console does exactly this split.
    const validation = await validateTpmMuDeployParams(consoleCall, {
      modelName: modelId,
      skuCode,
      templateCode,
      inputTpm,
      outputTpm,
    });
    const gateError = tpmMuGateError(validation);
    if (gateError) {
      if (gateError.kind === "warning") warnings.push(gateError.warning);
      else throw new BailianError(gateError.message, gateError.exitCode);
    }
  }

  const quote = await fetchTpmMuOrderPrice(consoleCall, {
    modelName: model.basicModel || modelId,
    skuCode,
    ...(isVideo
      ? { inputTpm: 0, outputTpm: 0, concurrency: Number(flags.concurrency) }
      : { inputTpm: Number(flags.inputTpm), outputTpm: Number(flags.outputTpm) }),
    durationMonths: Number(flags.durationMonths ?? 1),
    billing,
    serviceSite,
    site: ctx.settings.consoleSite ?? "domestic",
  });
  return {
    currency: quote.currency,
    amounts: [
      {
        kind: "trade",
        price: quote.tradeAmount,
        priceUnit: currencyUnitLabel(quote.currency),
        billingCycle: billing === "post" ? "hour" : "month",
      },
    ],
    quotaPrices: quote.quotaPrices,
    warnings,
  };
}

type GateFailure =
  | { kind: "error"; message: string; exitCode: ExitCode }
  | { kind: "warning"; warning: LocalizedText };

/**
 * Map the validateDeployParams business codes onto the console's gate rule:
 * only 10110421 (invalid combination) blocks the quote; every other failure
 * — including 10110521 stock shortage — keeps quoting and shows the price,
 * with `pass` gating submission only (tpm-model-unit/index.tsx).
 */
function tpmMuGateError(validation: {
  pass: boolean;
  errorCode?: string | null;
  error?: string;
}): GateFailure | undefined {
  if (validation.pass) return undefined;
  const code = validation.errorCode;
  const serverMessage = validation.error ? ` ${validation.error}` : "";
  if (code === TPM_MU_VALIDATE_ERRORS.INVALID_COMBINATION) {
    return {
      kind: "error",
      message: `The tpm-mu purchase combination is invalid (10110421).${serverMessage} / tpm-mu 购买组合不合法（10110421）。${serverMessage}`,
      exitCode: ExitCode.USAGE,
    };
  }
  if (code === TPM_MU_VALIDATE_ERRORS.INSUFFICIENT_QUOTA) {
    const warning: LocalizedText = {
      "en-US":
        "Purchasable tpm-mu quota is insufficient (10110522); the quote stays theoretical. Contact your account manager for a quota increase.",
      "zh-CN": "tpm-mu 可购买额度不足（10110522），报价仅供参考，请联系商务经理提额。",
    };
    return { kind: "warning", warning };
  }
  if (code === TPM_MU_VALIDATE_ERRORS.RESOURCE_STOCK) {
    const warning: LocalizedText = {
      "en-US":
        "tpm-mu resource stock is insufficient (10110521); the console still quotes and shows the price — treat the result as reference only.",
      "zh-CN": "tpm-mu 库存不足（10110521）；控制台仍会询价并展示价格，结果仅供参考。",
    };
    return { kind: "warning", warning };
  }
  const warning: LocalizedText = {
    "en-US": `The tpm-mu pre-quote validation failed (code=${code ?? "unknown"}) but the console keeps quoting; treat the result as reference only.${serverMessage}`,
    "zh-CN": `tpm-mu 询价前置校验未通过（code=${code ?? "unknown"}），控制台仍继续询价，结果仅供参考。${serverMessage}`,
  };
  return { kind: "warning", warning };
}

const PRICE_STRATEGIES: Record<
  DeployPricePlan,
  (input: StrategyInput) => Promise<StrategyOutcome>
> = {
  lora: quoteLora,
  cu: quoteCu,
  ptu: quotePtu,
  "ptu-v2": quotePtuV2,
  mu: quoteMu,
  "tpm-mu": quoteTpmMu,
};

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function collectBillingRules(plan: DeployPricePlan, billing: DeployBillingMethod): LocalizedText[] {
  const rules: LocalizedText[] = [GENERAL_BILLING_RULE];
  if (plan === "mu") {
    if (billing === "post") rules.push(MU_POSTPAID_RULE);
    rules.push(MU_CR_PAY_RULE, MU_CREATE_NOTE);
  }
  if (plan === "ptu-v2" && billing === "pre") {
    rules.push(PTU_PREPAID_RULE, NO_VOUCHER_RULE);
  }
  return rules;
}

function describeAvailablePlans(model: { deployPlans?: DeployPlanEntry[] }): string {
  return (model.deployPlans ?? [])
    .map(
      (entry) =>
        `${entry.plan}(${(entry.details ?? [])
          .map((detail) => detail.chargeType)
          .filter(Boolean)
          .join("/")})`,
    )
    .join(", ");
}

function listPlanBillingMethods(planEntry: DeployPlanEntry): string[] {
  return [
    ...new Set(
      (planEntry.details ?? [])
        .map((detail) => detail.chargeType)
        .filter((chargeType): chargeType is string => typeof chargeType === "string"),
    ),
  ];
}

/**
 * tpm_mu quota-range check: D1 stores TPM, the purchase form works in kTPM
 * with a fixed lower bound of 1 kTPM and step 1. The console ignores
 * `range.init` for TPM quotas (video concurrency is the only init user) and
 * treats `range.max <= 0` as no upper bound — real D1 catalog records ship
 * `{init, max: 0, step}` for every LLM tpm_mu quota, and the console form
 * caps its InputNumber with a 999999999 sentinel instead of the quota max.
 * The service-side validateDeployParams gate is the only real clamp.
 */
function checkKtpmRange(
  range: { max: number } | undefined,
  valueKtpm: number,
  label: string,
): string | undefined {
  if (!range) return undefined;
  const maxKtpm = range.max / 1000;
  // Catalog max is 0 for every real LLM tpm_mu quota: no purchasable upper
  // bound is published. The 1 kTPM floor is already enforced by the
  // positiveNumber flag validation, so nothing local is left to reject
  // (the console InputNumber caps at a 999999999 sentinel for the same
  // reason — validateDeployParams is the only real clamp).
  if (maxKtpm <= 0) return undefined;
  if (valueKtpm < 1 || valueKtpm > maxKtpm) {
    return `${label} ${valueKtpm} kTPM is outside the purchasable range 1–${maxKtpm} kTPM. / ${label} ${valueKtpm} kTPM 超出可购范围 1–${maxKtpm} kTPM。`;
  }
  return undefined;
}

function checkTpmRange(
  range: { init: number; max: number } | undefined,
  valueTpm: number,
  flagName: string,
): string | undefined {
  if (!range) return undefined;
  if (valueTpm < range.init || valueTpm > range.max) {
    return `${flagName} ${valueTpm} TPM is outside the purchasable range ${range.init}–${range.max} TPM. / ${flagName} ${valueTpm} TPM 超出可购范围 ${range.init}–${range.max} TPM。`;
  }
  return undefined;
}

function buildParamsEcho(
  plan: DeployPricePlan,
  flags: Record<string, unknown>,
  billing: DeployBillingMethod,
): Record<string, unknown> {
  const echo: Record<string, unknown> = { model: flags.model, plan, billing };
  switch (plan) {
    case "lora":
      break;
    case "cu": {
      echo.capacity = Number(flags.capacity);
      break;
    }
    case "ptu": {
      echo.capacity = Number(flags.capacity);
      if (flags.recommend) {
        if (flags.inputTokens !== undefined) echo.input_tokens = Number(flags.inputTokens);
        if (flags.outputTokens !== undefined) echo.output_tokens = Number(flags.outputTokens);
        if (flags.concurrency !== undefined) echo.concurrency = Number(flags.concurrency);
      }
      break;
    }
    case "ptu-v2": {
      echo.input_tpm_k = Number(flags.inputTpm);
      echo.output_tpm_k = Number(flags.outputTpm);
      if (flags.thinkingOutputTpm !== undefined) {
        echo.thinking_output_tpm_k = Number(flags.thinkingOutputTpm);
      }
      echo.service_tier = (flags.serviceTier as string | undefined) ?? "ptu_fast";
      if (billing === "pre") {
        const cycle = flags.pricingCycle ?? "day";
        echo.pricing_cycle = cycle;
        echo.duration = cycle === "hour" ? 8 : Number(flags.duration ?? 1);
        if (flags.autoRenew) {
          echo.auto_renewal = true;
          if (flags.autoRenewalDuration !== undefined) {
            echo.auto_renewal_duration = Number(flags.autoRenewalDuration);
          }
        }
      }
      break;
    }
    case "mu": {
      echo.units = Number(flags.units);
      if (flags.spec !== undefined) echo.spec = flags.spec;
      if (billing === "pre") echo.duration_months = Number(flags.durationMonths ?? 1);
      break;
    }
    case "tpm-mu": {
      if (flags.video) {
        echo.mode = "concurrency";
        echo.concurrency = Number(flags.concurrency);
        echo.duration_months = Number(flags.durationMonths ?? 1);
      } else {
        echo.input_tpm_k = Number(flags.inputTpm);
        echo.output_tpm_k = Number(flags.outputTpm);
        echo.duration_months = Number(flags.durationMonths ?? 1);
      }
      if (flags.serviceSite !== undefined) echo.service_site = flags.serviceSite;
      break;
    }
  }
  return echo;
}

function buildQueryPlan(
  plan: DeployPricePlan,
  flags: Record<string, unknown>,
): Array<{ api: string; purpose: LocalizedText }> {
  const steps: Array<{ api: string; purpose: LocalizedText }> = [
    {
      api: LIST_SUPPORT_DEPLOYED_MODEL_API,
      purpose: {
        "en-US": "Resolve the model's deploy plan details",
        "zh-CN": "解析模型的部署方案档位",
      },
    },
  ];
  switch (plan) {
    case "lora":
    case "cu":
    case "ptu": {
      steps.push({
        api: GET_MODEL_PRICE_API,
        purpose: {
          "en-US": "Fetch the catalog unit price",
          "zh-CN": "查询目录单价",
        },
      });
      break;
    }
    case "ptu-v2": {
      steps.push({
        api: QUERY_PTU_V2_PRICE_API,
        purpose: { "en-US": "Quote the ptu_v2 order price", "zh-CN": "询价 ptu_v2 订单价格" },
      });
      break;
    }
    case "mu": {
      steps.push({
        api:
          (flags.billing ?? DEFAULT_BILLING.mu) === "pre"
            ? QUERY_MODEL_UNITS_PREPAID_ORDER_API
            : QUERY_MODEL_UNITS_POSTPAID_ORDER_API,
        purpose: {
          "en-US": "Quote the model-unit order price",
          "zh-CN": "询价模型单元订单价格",
        },
      });
      break;
    }
    case "tpm-mu": {
      steps.push({
        api: VALIDATE_TPM_MU_DEPLOY_PARAMS_API,
        purpose: {
          "en-US": "Validate the tpm-mu purchase parameters",
          "zh-CN": "校验 tpm-mu 购买参数",
        },
      });
      steps.push({
        api: QUERY_DEPLOY_ORDER_PRICE_API,
        purpose: {
          "en-US": "Quote the tpm-mu order price",
          "zh-CN": "询价 tpm-mu 订单价格",
        },
      });
      break;
    }
  }
  if (plan === "ptu" && flags.recommend) {
    steps.push({
      api: PTU_CALCULATOR_API,
      purpose: {
        "en-US": "Recommend the ptu capacity",
        "zh-CN": "推荐 ptu 容量",
      },
    });
  }
  return steps;
}
