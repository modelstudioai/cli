import { afterAll, describe, expect, test } from "vite-plus/test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { buildPcmWav, buildStoredZip } from "./helpers/zip.ts";
import {
  BailianError,
  DEFAULT_LM_EPOCH,
  ExitCode,
  FIXED_FM_EPOCH,
  LM_EPOCH_MAX,
  LM_EPOCH_MIN,
  PRICE_PER_THOUSAND_TOKENS_YUAN,
  TOKENS_PER_SECOND,
  TTS_MIN_TRAINING_AUDIO_SECONDS,
  TTS_RECOMMENDED_CLIP_COUNT,
  estimateTtsTrainingCostYuan,
  estimateTtsTrainingTokens,
  getProfile,
  isQwenAudioTtsModel,
  resolveProfileForAudioModel,
  sumZipWavAudioSeconds,
  validateDataset,
  validateLmEpoch,
} from "../src/index.ts";

const tmp = join(tmpdir(), `bl-audio-tts-test-${process.pid}`);
mkdirSync(tmp, { recursive: true });
function zipFile(name: string, files: Record<string, string | Buffer>): string {
  const filePath = join(tmp, name);
  writeFileSync(filePath, buildStoredZip(files));
  return filePath;
}

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("audio-tts constants — documented values", () => {
  test("duration gate, clip recommendation and epoch range mirror the guide", () => {
    expect(TTS_MIN_TRAINING_AUDIO_SECONDS).toBe(1800);
    expect(TTS_RECOMMENDED_CLIP_COUNT).toBe(150);
    expect(LM_EPOCH_MIN).toBe(5);
    expect(LM_EPOCH_MAX).toBe(15);
    expect(DEFAULT_LM_EPOCH).toBe(5);
    expect(FIXED_FM_EPOCH).toBe(50);
    expect(TOKENS_PER_SECOND).toBe(25);
    expect(PRICE_PER_THOUSAND_TOKENS_YUAN).toBe(0.1);
  });
});

describe("isQwenAudioTtsModel", () => {
  test("matches the qwen-audio-*-tts family (case-insensitive)", () => {
    expect(isQwenAudioTtsModel("qwen-audio-3.0-tts-flash")).toBe(true);
    expect(isQwenAudioTtsModel("Qwen-Audio-3.0-TTS-Flash")).toBe(true);
  });

  test("does not match other audio models", () => {
    expect(isQwenAudioTtsModel("cosyvoice-v2")).toBe(false);
    expect(isQwenAudioTtsModel("qwen2-audio-instruct")).toBe(false);
    expect(isQwenAudioTtsModel(undefined)).toBe(false);
  });
});

describe("token / cost estimate — documented example", () => {
  test("1 hour of audio with lm_epoch 5 → 4,950,000 tokens ≈ 495 yuan", () => {
    const tokens = estimateTtsTrainingTokens(5, 3600);
    expect(tokens).toBe((5 + 50) * 25 * 3600);
    expect(tokens).toBe(4_950_000);
    expect(estimateTtsTrainingCostYuan(tokens)).toBe(495);
  });

  test("max epochs (15) scale the formula accordingly", () => {
    expect(estimateTtsTrainingTokens(15, 3600)).toBe((15 + 50) * 25 * 3600);
    expect(estimateTtsTrainingCostYuan(estimateTtsTrainingTokens(15, 3600))).toBe(585);
  });
});

describe("validateLmEpoch — local range check", () => {
  test("accepts the documented 5–15 integers", () => {
    expect(validateLmEpoch(5)).toBe(5);
    expect(validateLmEpoch(15)).toBe(15);
  });

  test("rejects out-of-range, non-integer values with a USAGE error", () => {
    for (const bad of [4, 16, 5.5, Number.NaN]) {
      try {
        validateLmEpoch(bad);
        expect.unreachable(`${bad} should have thrown`);
      } catch (error) {
        expect(error).toBeInstanceOf(BailianError);
        expect((error as BailianError).exitCode).toBe(ExitCode.USAGE);
        expect((error as BailianError).message).toContain("--lm-epoch");
      }
    }
  });
});

describe("resolveProfileForAudioModel — audio profile routing", () => {
  test("qwen-audio-tts model → dedicated profile with server training type sft", () => {
    const profile = resolveProfileForAudioModel("qwen-audio-3.0-tts-flash");
    expect(profile.clientTrainingType).toBe("qwen-audio-tts");
    expect(profile.serverTrainingType).toBe("sft");
    expect(profile.acceptedExtensions).toEqual([".zip"]);
  });

  test("qwen-audio-tts profile skips gates and the capability check (invite-only)", () => {
    const profile = resolveProfileForAudioModel("qwen-audio-3.0-tts-flash");
    expect(profile.shouldSkipGate("batch_size", "audio")).toBe(true);
    expect(profile.shouldSkipCapabilityCheck("audio")).toBe(true);
  });

  test("qwen-audio-tts hyper-parameters carry only lm_epoch (fm_epoch is never sent)", () => {
    const profile = resolveProfileForAudioModel("qwen-audio-3.0-tts-flash");
    expect(profile.resolveHyperParameters("audio", {})).toEqual({});
    expect(profile.resolveHyperParameters("audio", { lmEpoch: 7 })).toEqual({ lm_epoch: 7 });
  });

  test("CosyVoice model keeps the sft-lora profile", () => {
    expect(resolveProfileForAudioModel("cosyvoice-v2")).toBe(getProfile("sft-lora"));
  });
});

describe("qwen-audio-tts profile — validate routes to the tts ZIP schema", () => {
  test("a minimal user_data/ archive passes profile.validate", async () => {
    const profile = resolveProfileForAudioModel("qwen-audio-3.0-tts-flash");
    const zipPath = zipFile("route-user-data.zip", {
      "user_data/data.jsonl": '{"speaker":"alice","wav_fn":"train/1.wav","text":"hi"}\n',
      "user_data/train/1.wav": buildPcmWav({ seconds: 1800 }),
      "user_data/speakers.jsonl":
        '{"speaker":"alice","ref_audios":["train/1.wav"],"language":"zh"}\n',
    });
    const result = await profile.validate(zipPath, "audio", { fullValidate: true, schema: "tts" });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  test("the routed profile enforces the 30-minute gate for qwen models", async () => {
    const profile = resolveProfileForAudioModel("qwen-audio-3.0-tts-flash");
    const zipPath = zipFile("route-duration.zip", {
      "user_data/data.jsonl": '{"speaker":"alice","wav_fn":"train/1.wav","text":"hi"}\n',
      "user_data/train/1.wav": buildPcmWav({ seconds: 60 }),
      "user_data/speakers.jsonl":
        '{"speaker":"alice","ref_audios":["train/1.wav"],"language":"zh"}\n',
    });
    const result = await profile.validate(zipPath, "audio", {
      fullValidate: true,
      schema: "tts",
      model: "qwen-audio-3.0-tts-flash",
    });
    expect(result.valid).toBe(false);
    expect(result.errors.map((issue) => issue.code)).toContain("TTS_AUDIO_DURATION_BELOW_30MIN");
  });
});

describe("sumZipWavAudioSeconds — header-based estimate", () => {
  test("sums declared durations across entries and reports the count", async () => {
    const zipPath = zipFile("wav-summary.zip", {
      "user_data/train/a.wav": buildPcmWav({ seconds: 1000 }),
      "user_data/train/b.wav": buildPcmWav({ seconds: 800, sampleRate: 8000 }),
      "user_data/train/broken.wav": buildPcmWav({ seconds: 5, corruptMagic: true }),
    });
    const summary = await sumZipWavAudioSeconds(zipPath);
    // 1000 s @16 kHz mono 16-bit + 800 s @8 kHz — the corrupt header is skipped.
    expect(summary.audioSeconds).toBeCloseTo(1800, 6);
    expect(summary.wavCount).toBe(3);
    expect(summary.parsedCount).toBe(2);
  });
});

describe("validateDataset — schema 'tts' routes to the ZIP validator", () => {
  test("a flat CosyVoice-style archive with enough duration passes", async () => {
    const zipPath = zipFile("schema-tts.zip", {
      "data.jsonl": '{"wav_fn":"train/1.wav","text":"hi"}\n',
      "train/1.wav": buildPcmWav({ seconds: 1800 }),
    });
    const result = await validateDataset(zipPath, { fullValidate: true, schema: "tts" });
    // CosyVoice flat layout with enough duration: no duration gate issue even
    // though the archive has no speakers.jsonl (speaker-less data is allowed).
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });
});
