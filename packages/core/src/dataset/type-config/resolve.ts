/**
 * Resolve the `--schema` value against the configuration and the legacy aliases.
 *
 * Order: omitted → auto-detect; a numeric value → `numCode`; an exact match of
 * a configuration `name` → that type; otherwise the legacy alias vocabulary
 * keeps its original checker semantics (chatml / dpo / cpt / decision / tts /
 * tts-eval / image / video). An unknown value is a usage error that lists the
 * known identities — never a silent fallback.
 */
import { BailianError } from "../../errors/base.ts";
import { ExitCode } from "../../errors/codes.ts";
import { parseDatasetSchemaFlag } from "../validate/common.ts";
import type { DatasetSchema } from "../validate/types.ts";
import type { DatasetTypeConfig, DatasetTypeConfigEntry } from "./types.ts";

export type DatasetSchemaSelection =
  | { mode: "auto" }
  | { mode: "config"; entry: DatasetTypeConfigEntry; matchedBy: "name" | "numCode" }
  | { mode: "legacy"; schema: DatasetSchema; alias: string };

const LEGACY_ALIASES: readonly DatasetSchema[] = [
  "chatml",
  "dpo",
  "cpt",
  "decision",
  "tts",
  "tts-eval",
  "image",
  "video",
];

/** Try the legacy alias vocabulary without throwing (undefined = not an alias). */
export function parseLegacyDatasetSchema(value: string | undefined): DatasetSchema | undefined {
  if (value === undefined) return undefined;
  return LEGACY_ALIASES.find((alias) => alias === value.trim());
}

function describe(config: DatasetTypeConfig | undefined): string {
  if (!config) return "no dataset type configuration is available";
  return `known names: ${config.types.map((entry) => entry.name).join(", ")}; known numCodes: ${config.types.map((entry) => entry.numCode).join(", ")}`;
}

export function resolveDatasetSchemaSelection(
  value: string | undefined,
  config: DatasetTypeConfig | undefined,
): DatasetSchemaSelection {
  if (value === undefined || value.trim() === "") return { mode: "auto" };
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    const numCode = Number(trimmed);
    const entry = config?.types.find((candidate) => candidate.numCode === numCode);
    if (!entry) {
      throw new BailianError(
        `Unknown dataset type number "${trimmed}": ${describe(config)}.`,
        ExitCode.USAGE,
        "Refresh the type configuration (bl auth login --console, then re-run) or pass a listed --schema name. / 类型编号不在当前配置中：请登录控制台刷新类型配置后重试，或使用已列出的 --schema 名称。",
      );
    }
    return { mode: "config", entry, matchedBy: "numCode" };
  }
  const named = config?.types.find((candidate) => candidate.name === trimmed);
  if (named) return { mode: "config", entry: named, matchedBy: "name" };
  const legacy = parseLegacyDatasetSchema(trimmed);
  if (legacy) return { mode: "legacy", schema: legacy, alias: trimmed };
  // parseDatasetSchemaFlag produces the shared usage error (legacy vocabulary).
  // Re-throw with the configuration identities appended so the user sees both.
  try {
    parseDatasetSchemaFlag(trimmed);
  } catch (error) {
    const hint =
      error instanceof BailianError
        ? error.hint
        : "Pass a known --schema value or omit it to auto-detect.";
    throw new BailianError(
      `Unknown --schema "${value}": ${describe(config)}; legacy aliases: ${LEGACY_ALIASES.join(", ")}.`,
      ExitCode.USAGE,
      hint,
    );
  }
  return { mode: "legacy", schema: trimmed as DatasetSchema, alias: trimmed };
}
