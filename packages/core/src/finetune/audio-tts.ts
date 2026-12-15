/**
 * Qwen-Audio-TTS fine-tuning constants and pure helpers.
 *
 * Everything here mirrors the official "Qwen-Audio-TTS 模型调优" guide: the
 * model family runs `training_type: "sft"` (full-parameter, invite-only), the
 * only tunable hyper-parameter is `lm_epoch` (5–15, default 5) while `fm_epoch`
 * is fixed at 50 and must NOT be sent, and billing is 0.1 yuan per 1000 tokens
 * with tokens = (lm_epoch + 50) × 25 × total audio seconds.
 *
 * The qwen-audio-tts model is invite-only ("邀测"): its fine-tunes-params
 * schema and listFoundationModels capability entries are unreliable, so the
 * CLI validates `lm_epoch` locally against the documented range and leaves the
 * rest to the server.
 */
import { BailianError } from "../errors/base.ts";
import { ExitCode } from "../errors/codes.ts";

/** Matches every Qwen-Audio-TTS model id (e.g. qwen-audio-3.0-tts-flash). */
export const QWEN_AUDIO_TTS_MODEL_RE = /qwen-audio-\S*tts/i;

/** True when the model id belongs to the Qwen-Audio-TTS family. */
export function isQwenAudioTtsModel(model: string | undefined): boolean {
  return typeof model === "string" && QWEN_AUDIO_TTS_MODEL_RE.test(model);
}

/** Default `lm_epoch` when the flag is omitted. */
export const DEFAULT_LM_EPOCH = 5;

/** Documented `lm_epoch` range (integer). */
export const LM_EPOCH_MIN = 5;
export const LM_EPOCH_MAX = 15;

/**
 * `fm_epoch` is fixed at 50 by the platform. It is documented for the billing
 * formula only — the create request must NOT carry it.
 */
export const FIXED_FM_EPOCH = 50;

/** Token cost of one second of training audio. */
export const TOKENS_PER_SECOND = 25;

/** Yuan per 1000 training tokens. */
export const PRICE_PER_THOUSAND_TOKENS_YUAN = 0.1;

/**
 * Hard duration gate from the official guide: recordings of one speaker must
 * exceed 30 minutes (1800 s), otherwise the server rejects the job with
 * `speaker_audio_duration_below_0_5h`.
 */
export const TTS_MIN_TRAINING_AUDIO_SECONDS = 1800;

/** Recommended minimum clip count from the official guide (soft advice). */
export const TTS_RECOMMENDED_CLIP_COUNT = 150;

/**
 * Training tokens for a job: `(lm_epoch + 50) × 25 × total audio seconds`.
 * Documented example: 1 hour of audio with the default 5 epochs → 4,950,000
 * tokens ≈ 495 yuan.
 */
export function estimateTtsTrainingTokens(lmEpoch: number, audioSeconds: number): number {
  return (lmEpoch + FIXED_FM_EPOCH) * TOKENS_PER_SECOND * audioSeconds;
}

/** Yuan estimate for a token count (documented price: 0.1 yuan / 1000 tokens). */
export function estimateTtsTrainingCostYuan(tokens: number): number {
  return (tokens / 1000) * PRICE_PER_THOUSAND_TOKENS_YUAN;
}

/**
 * Validate a `--lm-epoch` value against the documented range. The qwen-audio-tts
 * parameter schema is not available (invite-only model), so this local check is
 * the CLI's only signal; the server remains the final authority.
 */
export function validateLmEpoch(value: number): number {
  if (!Number.isInteger(value) || value < LM_EPOCH_MIN || value > LM_EPOCH_MAX) {
    throw new BailianError(
      `--lm-epoch must be an integer between ${LM_EPOCH_MIN} and ${LM_EPOCH_MAX} (got ${value}).`,
      ExitCode.USAGE,
      "The documented default is 5; fm_epoch is fixed at 50 by the platform and cannot be changed. / 官方默认值为 5；fm_epoch 固定为 50，不可修改。",
    );
  }
  return value;
}
