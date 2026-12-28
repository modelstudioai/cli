/**
 * `qwen-audio-tts` profile — Qwen-Audio-TTS full-parameter (sft) fine-tuning.
 *
 * Internal routing value only: it is NOT part of the `PROFILES` registry, so it
 * never pollutes the `--training-type` vocabulary (audio create has no
 * `--training-type` flag anyway). `finetune audio create` routes here via
 * `resolveProfileForAudioModel` when `--base-model` matches the
 * Qwen-Audio-TTS family; CosyVoice models keep the `sft-lora` profile.
 *
 * The model is invite-only ("邀测"): the fine-tunes-params schema and the
 * listFoundationModels capability entry are unreliable, so gates and the
 * capability check are skipped and the server is the final authority.
 */
import type { TrainingProfile, DataModality } from "./types.ts";
import type { ValidateOpts, ValidationResult } from "../../dataset/validate/types.ts";
import { validateDataset } from "../../dataset/validate/registry.ts";

export const qwenAudioTtsProfile: TrainingProfile = {
  clientTrainingType: "qwen-audio-tts",
  serverTrainingType: "sft",
  acceptedExtensions: [".zip"],

  async validate(
    filePath: string,
    _modality: DataModality,
    opts: ValidateOpts,
  ): Promise<ValidationResult> {
    // TTS training data is a ZIP with the official `user_data/` layout
    // (data.jsonl + train/*.wav + optional speakers.jsonl). The tts schema
    // validator handles both the CosyVoice flat layout and the wrapped one.
    return validateDataset(filePath, { ...opts, schema: "tts" });
  },

  resolveHyperParameters(
    _modality: DataModality,
    flags: Record<string, unknown>,
  ): Record<string, unknown> {
    // `{}` on purpose: the API rejects unknown hyper-parameters for this
    // family, fm_epoch is fixed at 50 and must not be sent, and lm_epoch is
    // the single documented knob (validated locally by the create command —
    // NOT part of explicitHyperParameterOverrides, whose server schema check
    // is unavailable for this invite-only model).
    const hp: Record<string, unknown> = {};
    if (flags.lmEpoch !== undefined) hp.lm_epoch = flags.lmEpoch as number;
    return hp;
  },

  shouldSkipGate(gate: string, _modality: DataModality): boolean {
    // No batch_size hyper-parameter exists for this family.
    return gate === "batch_size";
  },

  shouldSkipCapabilityCheck(_modality: DataModality): boolean {
    // Invite-only model: listFoundationModels does not report sft support for
    // it even though the API accepts training_type "sft". The server decides.
    return true;
  },
};
