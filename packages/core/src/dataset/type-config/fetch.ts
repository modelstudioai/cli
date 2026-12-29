/**
 * Fetch the dataset type configuration through the console gateway.
 *
 * Request: business body `{}` sent as `{"input":{}}` with the current login /
 * workspace context — no extra uid, region or language parameters. Response:
 * the unwrapped object whose `types` array is the configuration.
 */
import type { ConsoleCall } from "../../console/gateway.ts";
import { unwrapConsoleResponse } from "../../console/response.ts";
import { BailianError } from "../../errors/base.ts";
import { ExitCode } from "../../errors/codes.ts";
import type { DatasetTypeConfig, DatasetTypeConfigEntry } from "./types.ts";

/** operation: zeldaEasy.broadscope-platform.modelConfig.datasetTypeConfig */
export const DATASET_TYPE_CONFIG_API =
  "zeldaEasy.broadscope-platform.modelConfig.datasetTypeConfig";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate the response shape and keep the entries the CLI understands.
 * A malformed document is a configuration failure, never an empty type list.
 */
export function parseDatasetTypeConfig(raw: unknown): DatasetTypeConfig {
  const container = isRecord(raw) ? raw : undefined;
  const types = container?.types;
  if (!Array.isArray(types)) {
    throw new BailianError(
      'Dataset type configuration response has no "types" array.',
      ExitCode.GENERAL,
      "The console may be temporarily unavailable or the API changed; retry later or run bl auth login --console. / 控制台类型配置响应缺少 types 数组，可能服务暂不可用或接口变更；请稍后重试或执行 bl auth login --console。",
    );
  }
  const entries: DatasetTypeConfigEntry[] = [];
  for (const [index, item] of types.entries()) {
    if (!isRecord(item) || typeof item.numCode !== "number" || typeof item.name !== "string") {
      throw new BailianError(
        `Dataset type configuration entry #${index + 1} lacks a numeric numCode or a string name.`,
        ExitCode.GENERAL,
        "The configuration is unusable for local pre-validation; retry later. / 类型配置条目格式不正确，无法用于本地预检；请稍后重试。",
      );
    }
    entries.push({
      ...(item as unknown as DatasetTypeConfigEntry),
      numCode: item.numCode,
      name: item.name,
    });
  }
  return { types: entries };
}

export async function fetchDatasetTypeConfig(call: ConsoleCall): Promise<DatasetTypeConfig> {
  const raw = await call(DATASET_TYPE_CONFIG_API, { input: {} });
  return parseDatasetTypeConfig(unwrapConsoleResponse(raw));
}
