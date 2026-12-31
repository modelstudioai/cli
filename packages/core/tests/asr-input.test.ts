import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Client } from "../src/client/client.ts";
import { resolveAsrApi } from "../src/client/asr-routes.ts";

const plan = "https://token-plan.cn-beijing.maas.aliyuncs.com";
const flash = "qwen-audio-3.0-asr-flash";
let directory: string;
let audio: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "bl-asr-input-"));
  audio = join(directory, "voice.MP3");
  writeFileSync(audio, Buffer.from([1, 2, 3, 4]));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function fixture(baseUrl: string, dryRun = false) {
  const client = new Client({
    baseUrl,
    identity: { binName: "bl", version: "test", npmPackage: "test", clientName: "test" },
    settings: {
      output: "json",
      outputExplicit: false,
      quiet: true,
      verbose: false,
      watermark: true,
      timeout: 30,
      telemetry: false,
      dryRun,
    },
  });
  const upload = vi.spyOn(client, "uploadFile").mockResolvedValue("oss://temporary/voice.mp3");
  return {
    upload,
    resolve: (source: string, model: string) =>
      client.resolveAsrInput(source, model, resolveAsrApi(model).kind),
  };
}

test.each([plan, "https://token-plan.ap-southeast-1.maas.aliyuncs.com"])(
  "sync ASR embeds local audio on %s and masks previews",
  async (endpoint) => {
    const live = fixture(endpoint);
    const preview = fixture(endpoint, true);
    await expect(live.resolve(audio, flash)).resolves.toBe("data:audio/mpeg;base64,AQIDBA==");
    await expect(preview.resolve(audio, flash)).resolves.toBe("data:audio/mpeg;base64,<omitted>");
    expect(live.upload).not.toHaveBeenCalled();
    expect(preview.upload).not.toHaveBeenCalled();
  },
);

test.each([
  ["https://ws-example.cn-beijing.maas.aliyuncs.com", flash],
  ["https://proxy.example.com", flash],
  [plan, "qwen-audio-3.0-asr-flash-filetrans"],
  [plan, "fun-asr"],
])("preserves uploads on %s for %s", async (endpoint, model) => {
  const { resolve, upload } = fixture(endpoint);
  await expect(resolve(audio, model)).resolves.toBe("oss://temporary/voice.mp3");
  expect(upload).toHaveBeenCalledExactlyOnceWith(audio, model);
});

test("Token Plan passes existing audio sources through without uploading", async () => {
  const { resolve, upload } = fixture(plan);
  for (const input of [
    "https://example.org/a.mp3",
    "oss://bucket/a.mp3",
    "data:audio/wav;base64,AA==",
  ]) {
    await expect(resolve(input, flash)).resolves.toBe(input);
  }
  expect(upload).not.toHaveBeenCalled();
});
