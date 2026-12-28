/**
 * Training profile registry — single point of truth for which training types
 * the CLI supports.
 *
 * Routing: `--training-type <value>` → exact match on `clientTrainingType`.
 * Unknown values are rejected with a USAGE error listing all registered types.
 *
 * Adding a new training type:
 *   1. Create `<name>.ts` exporting a `TrainingProfile` constant.
 *   2. Import and append to `PROFILES`.
 * That's it. `create.ts` never needs to change.
 */
import { BailianError } from "../../errors/base.ts";
import { ExitCode } from "../../errors/codes.ts";
import type { TrainingProfile } from "./types.ts";
import { sftProfile } from "./sft.ts";
import { sftLoraProfile } from "./sft-lora.ts";
import { dpoProfile } from "./dpo.ts";
import { dpoLoraProfile } from "./dpo-lora.ts";
import { cptProfile } from "./cpt.ts";
import { pgOpdProfile } from "./pg-opd.ts";
import { qwenAudioTtsProfile } from "./audio-tts.ts";
import { isQwenAudioTtsModel } from "../audio-tts.ts";

const PROFILES: TrainingProfile[] = [
  sftProfile,
  sftLoraProfile,
  dpoProfile,
  dpoLoraProfile,
  cptProfile,
  pgOpdProfile,
];

/** Look up a profile by its CLI training-type name. Throws USAGE if unknown. */
export function getProfile(clientTrainingType: string): TrainingProfile {
  const p = PROFILES.find((p) => p.clientTrainingType === clientTrainingType);
  if (!p) {
    const known = PROFILES.map((p) => p.clientTrainingType).join(", ");
    throw new BailianError(
      `Unknown training type "${clientTrainingType}".`,
      ExitCode.USAGE,
      `Supported training types: ${known}.`,
    );
  }
  return p;
}

/** All registered CLI training-type names (for help text / whitelisting). */
export function listTrainingTypes(): string[] {
  return PROFILES.map((p) => p.clientTrainingType);
}

/**
 * Profile router for `finetune audio create`: Qwen-Audio-TTS models run
 * full-parameter `sft` via the dedicated (unregistered) profile; every other
 * audio model (CosyVoice family) keeps the `sft-lora` profile.
 */
export function resolveProfileForAudioModel(model: string): TrainingProfile {
  return isQwenAudioTtsModel(model) ? qwenAudioTtsProfile : getProfile("sft-lora");
}

export type { TrainingProfile } from "./types.ts";
export type { DataModality } from "./types.ts";
