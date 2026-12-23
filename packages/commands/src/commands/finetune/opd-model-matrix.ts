import { OPD_MODEL_MATRIX_DOC } from "bailian-cli-runtime";
import type { OpdTrainingType } from "./opd-training-type.ts";

// Published pure-Model-OPD student/teacher pairs, CN North-2 (Beijing), from
// the official docs "模型与训练单元" section (OPD_MODEL_MATRIX_DOC), checked
// 2026-11-18. All pairs are invite-only; Singapore publishes none. This is a
// point-in-time snapshot of a published doc, not a live API contract: server
// config may move ahead of it, so mismatches only warn, never block.
const PUBLISHED_OPD_PAIRS = new Set([
  "qwen3.5-2b|qwen3.5-27b",
  "qwen3.5-2b|qwen3.5-35b-a3b",
  "qwen3.5-2b|qwen3.5-122b-a10b",
  "qwen3.5-2b|qwen3.5-397b-a17b",
  "qwen3.5-4b|qwen3.5-27b",
  "qwen3.5-4b|qwen3.5-35b-a3b",
  "qwen3.5-4b|qwen3.5-122b-a10b",
  "qwen3.5-4b|qwen3.5-397b-a17b",
  "qwen3.5-9b|qwen3.5-27b",
  "qwen3.5-9b|qwen3.5-35b-a3b",
  "qwen3.5-9b|qwen3.5-122b-a10b",
  "qwen3.5-9b|qwen3.5-397b-a17b",
  "qwen3.5-9b|qwen3.8-flash",
  "qwen3.5-9b|qwen3.8-max",
  "qwen3.5-27b|qwen3.5-122b-a10b",
  "qwen3.5-27b|qwen3.5-397b-a17b",
  "qwen3.5-35b-a3b|qwen3.5-122b-a10b",
  "qwen3.5-35b-a3b|qwen3.5-397b-a17b",
]);

/**
 * Beijing-verified LoRA (pg_opd_lora) pairs and their post-paid capacity for the
 * default resource layout, recorded 2026-12-22. Sizing is a recommendation for
 * the default layout, not an equality constraint: other regions, models and
 * custom layouts follow the actual resource configuration.
 */
const PUBLISHED_OPD_LORA_PAIRS: Readonly<Record<string, number>> = {
  "qwen3.5-27b|qwen3.8-flash": 24,
  "qwen3.5-27b|qwen3.8-max": 80,
};

export function isPublishedOpdPair(
  studentModel: string,
  teacherModel: string,
  trainingType: OpdTrainingType = "pg_opd",
): boolean {
  const pair = `${studentModel}|${teacherModel}`;
  return trainingType === "pg_opd_lora"
    ? pair in PUBLISHED_OPD_LORA_PAIRS
    : PUBLISHED_OPD_PAIRS.has(pair);
}

// The doc recommends MTU4 × 24 for every published full-parameter pair. It is a
// sizing recommendation for the default layout, not an equality constraint:
// custom student layouts have succeeded with less (e.g. 9B←Flash at 16).
export const OPD_RECOMMENDED_MTU_CAPACITY = 24;

/**
 * Default-layout MTU4 capacity for a student/teacher pair under the given
 * training type; `undefined` when the pair is not in the published table, so
 * callers must not fall back to a single number and mislead the user.
 */
export function opdRecommendedMtuCapacity(
  trainingType: OpdTrainingType,
  studentModel: string,
  teacherModel: string,
): number | undefined {
  if (trainingType !== "pg_opd_lora") {
    return isPublishedOpdPair(studentModel, teacherModel)
      ? OPD_RECOMMENDED_MTU_CAPACITY
      : undefined;
  }
  return PUBLISHED_OPD_LORA_PAIRS[`${studentModel}|${teacherModel}`];
}

export { OPD_MODEL_MATRIX_DOC };
