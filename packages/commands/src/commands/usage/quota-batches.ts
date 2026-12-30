import {
  BailianError,
  ExitCode,
  runWithConcurrency,
  type Client,
  type CommandOutput,
  type LocalizedText,
} from "bailian-cli-core";
import {
  FREE_TIER_API,
  FREE_TIER_ONLY_STATUS_API,
  extractFreeTierOnlyStatuses,
  extractQuotas,
  queryFreeTierQuotaAsyn,
} from "./shared.ts";

// Client starting size. The quota and switch-status APIs may have different limits.
const BATCH_SIZE = 100;
const CONCURRENCY = 2;

export interface QuotaReadFailure {
  models: string[];
  error: BailianError;
}

// A generic "limit exceeded" can mean throttling or exhausted quota. Only split
// explicit model-list size failures, and leave the original service error intact.
function exceedsModelCount(error: BailianError): boolean {
  if (error.exitCode !== ExitCode.GENERAL) return false;
  if (/\bper (?:second|minute|hour|day)\b|每(?:秒|分钟|小时|天)/i.test(error.message)) return false;
  const code = error.api?.apiCode?.replace(/[_.-]/g, "") ?? "";
  return (
    /^(?:TooManyModels|ModelCountLimitExceeded|ModelListTooLong)$/i.test(code) ||
    /(?:模型|models?)\s*(?:列表)?(?:数量|个数|数目|长度|数)\s*(?:不能超过|不得超过|超过|超出|过多|超限)/i.test(
      error.message,
    ) ||
    /最多(?:支持|允许|查询|传入|选择){0,2}\s*\d+\s*个模型/.test(error.message) ||
    /\b(?:too many models|(?:at most|maximum of)\s+\d+\s+models)\b/i.test(error.message) ||
    /\b(?:number of models|model count|models? (?:list )?size)\s+(?:exceeds?|cannot exceed|must not exceed|is too (?:large|high))\b/i.test(
      error.message,
    )
  );
}

async function readModelBatches<Row extends { model: string }>(
  models: string[],
  request: (batch: string[], signal: AbortSignal) => Promise<Row[]>,
  failures?: QuotaReadFailure[],
): Promise<Row[]> {
  const unique = [...new Set(models)];
  const controller = new AbortController();
  async function read(batch: string[]): Promise<Row[]> {
    if (controller.signal.aborted) return [];
    try {
      const rows = await request(batch, controller.signal);
      const requested = new Set(batch);
      if (rows.some((row) => !requested.has(row.model))) {
        throw new BailianError(
          "Unexpected model in the free quota response. / 免费额度查询返回了当前批次之外的模型。",
          ExitCode.GENERAL,
        );
      }
      return rows;
    } catch (error) {
      if (
        !(error instanceof BailianError) ||
        error.exitCode === ExitCode.AUTH ||
        [401, 403, 429].includes(error.api?.httpStatus ?? 0) ||
        error.api?.apiCode === "BailianGateway.FlowControl.Throttled"
      ) {
        controller.abort(error);
        throw error;
      }
      if (batch.length > 1 && exceedsModelCount(error)) {
        // Keep retries in the same worker so two splitting batches still use two slots.
        const middle = Math.ceil(batch.length / 2);
        const first = await read(batch.slice(0, middle));
        return first.concat(await read(batch.slice(middle)));
      }
      // Only read-only commands opt into partial output. Switch preflight must
      // finish successfully for every batch before any mutation can start.
      if (!failures) {
        controller.abort(error);
        throw error;
      }
      failures.push({ models: batch, error });
      return [];
    }
  }

  const tasks = [];
  for (let offset = 0; offset < unique.length; offset += BATCH_SIZE) {
    const batch = unique.slice(offset, offset + BATCH_SIZE);
    tasks.push(() => read(batch));
  }
  return (await runWithConcurrency(tasks, CONCURRENCY)).flat();
}

export function queryModelQuotas(
  client: Client,
  models: string[],
  mode: "legacy" | "async",
  failures?: QuotaReadFailure[],
) {
  return readModelBatches(
    models,
    async (batch, signal) => {
      if (mode === "async") {
        return queryFreeTierQuotaAsyn(client, {
          models: batch,
          signal,
          needFreeTierOnlyStatus: true,
          returnUnissuedModels: false,
        });
      }
      return extractQuotas(
        await client.console(
          FREE_TIER_API,
          { queryFreeTierQuotaRequest: { models: batch } },
          { readOnly: true },
        ),
      );
    },
    failures,
  );
}

export function queryQuotaStatuses(
  client: Client,
  models: string[],
  failures?: QuotaReadFailure[],
) {
  return readModelBatches(
    models,
    async (batch) =>
      extractFreeTierOnlyStatuses(
        await client.console(
          FREE_TIER_ONLY_STATUS_API,
          { queryFreeTierOnlyStatusRequest: { models: batch } },
          { readOnly: true },
        ),
      ),
    failures,
  );
}

// Read and mutation paths must agree on missing status. Never synthesize "off".
export async function requireQuotaStatuses(
  client: Client,
  models: string[],
  localize: (message: LocalizedText) => string,
  known = new Map<string, boolean>(),
): Promise<Map<string, boolean>> {
  const missing = models.filter((model) => !known.has(model));
  if (!missing.length) return known;
  const statuses = await queryQuotaStatuses(client, missing);
  for (const { model, freeTierOnly } of statuses) {
    if (known.has(model) && known.get(model) !== freeTierOnly) {
      throw new BailianError(
        localize({
          "en-US": `Conflicting free quota only settings for ${model}. No changes were made.`,
          "zh-CN": `模型 ${model} 的用完即停状态不一致，未执行任何修改。`,
        }),
        ExitCode.GENERAL,
      );
    }
    known.set(model, freeTierOnly);
  }
  const unresolved = missing.filter((model) => !known.has(model));
  if (unresolved.length) {
    throw new BailianError(
      localize({
        "en-US": `Cannot confirm the free quota only setting for ${unresolved.join(", ")}. No changes were made.`,
        "zh-CN": `无法确认 ${unresolved.join("、")} 的用完即停状态，未执行任何修改。`,
      }),
      ExitCode.GENERAL,
    );
  }
  return known;
}

export function finishQuotaReads(output: CommandOutput, failures: QuotaReadFailure[]) {
  if (!failures.length) return;
  const models = failures.flatMap((failure) => failure.models);
  output.warning({
    code: "FREE_TIER_INCOMPLETE",
    message: {
      "en-US": "Could not retrieve quota or switch status for these models. " + models.join(", "),
      "zh-CN": "以下模型的额度或用完即停状态未能查全。" + models.join("、"),
    },
    details: { failed_models: models },
  });
  throw failures[0]!.error;
}
