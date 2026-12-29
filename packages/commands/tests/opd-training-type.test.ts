/**
 * OPD training-type contracts shared by `finetune opd run` / `opd params`:
 * option → server training_type mapping (default = full-parameter), and the
 * per-type published pair / capacity table that drives the layout hint.
 */
import { describe, expect, test } from "vite-plus/test";
import type { LocalizedText } from "bailian-cli-core";
import {
  OPD_LORA_HYPER_KEYS,
  OPD_TRAINING_TYPES,
  opdMismatchedHyperParameterWarning,
  resolveOpdTrainingType,
} from "../src/commands/finetune/opd-training-type.ts";
import {
  isPublishedOpdPair,
  opdRecommendedMtuCapacity,
  OPD_RECOMMENDED_MTU_CAPACITY,
} from "../src/commands/finetune/opd-model-matrix.ts";

const identity = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);

describe("OPD training-type option", () => {
  test("omitting --training-type keeps full-parameter training", () => {
    expect(resolveOpdTrainingType(undefined)).toBe("pg_opd");
  });

  test("maps every CLI option to its server training_type and nothing else", () => {
    expect(Object.keys(OPD_TRAINING_TYPES)).toEqual(["pg-opd", "pg-opd-lora"]);
    expect(resolveOpdTrainingType("pg-opd")).toBe("pg_opd");
    expect(resolveOpdTrainingType("pg-opd-lora")).toBe("pg_opd_lora");
    expect(() => resolveOpdTrainingType("pg_opd_lora")).toThrow(/unknown OPD training type/);
    expect(() => resolveOpdTrainingType("lora")).toThrow(/unknown OPD training type/);
  });

  test("the LoRA hyper-parameter list is the documented four", () => {
    expect([...OPD_LORA_HYPER_KEYS]).toEqual([
      "lora_rank",
      "lora_alpha",
      "lora_dropout",
      "lora_target_modules",
    ]);
  });

  test("the mismatch warning names the keys, the type and the right option", () => {
    const text = opdMismatchedHyperParameterWarning(
      "pg_opd",
      ["lora_rank", "training_type"],
      identity,
    );
    expect(text).toContain("lora_rank, training_type");
    expect(text).toContain("training_type=pg_opd");
    expect(text).toContain("--training-type pg-opd-lora");
  });
});

describe("OPD published pairs and capacity per training type", () => {
  test("full-parameter pairs keep the published table and the MTU4 x 24 recommendation", () => {
    expect(isPublishedOpdPair("qwen3.5-9b", "qwen3.8-flash", "pg_opd")).toBe(true);
    expect(opdRecommendedMtuCapacity("pg_opd", "qwen3.5-9b", "qwen3.8-flash")).toBe(
      OPD_RECOMMENDED_MTU_CAPACITY,
    );
    expect(isPublishedOpdPair("qwen3.5-27b", "qwen3.8-flash", "pg_opd")).toBe(false);
    expect(opdRecommendedMtuCapacity("pg_opd", "qwen3.5-27b", "qwen3.8-flash")).toBeUndefined();
  });

  test("LoRA pairs carry their own Beijing-verified capacity instead of 24", () => {
    expect(isPublishedOpdPair("qwen3.5-27b", "qwen3.8-flash", "pg_opd_lora")).toBe(true);
    expect(opdRecommendedMtuCapacity("pg_opd_lora", "qwen3.5-27b", "qwen3.8-flash")).toBe(24);
    expect(isPublishedOpdPair("qwen3.5-27b", "qwen3.8-max", "pg_opd_lora")).toBe(true);
    expect(opdRecommendedMtuCapacity("pg_opd_lora", "qwen3.5-27b", "qwen3.8-max")).toBe(80);
  });

  test("an unlisted LoRA pair has no recommendation rather than a misleading 24", () => {
    expect(isPublishedOpdPair("qwen3.5-9b", "qwen3.8-max", "pg_opd_lora")).toBe(false);
    expect(opdRecommendedMtuCapacity("pg_opd_lora", "qwen3.5-9b", "qwen3.8-max")).toBeUndefined();
  });

  test("the default training type is full-parameter", () => {
    expect(isPublishedOpdPair("qwen3.5-9b", "qwen3.8-max")).toBe(true);
    expect(isPublishedOpdPair("qwen3.5-27b", "qwen3.8-max")).toBe(false);
  });
});
