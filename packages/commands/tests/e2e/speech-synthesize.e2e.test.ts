import { describe, expect, test } from "vite-plus/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  e2eLabelFromMetaUrl,
  isBailianE2EMediaEnabled,
  isDashScopeE2EReady,
  makeE2eOutputDir,
  parseStdoutJson,
  runCommandHelp,
  runCommandInProcess,
  runCommandE2e,
} from "./helpers.ts";
import { SPEECH_ROUTES } from "./topic-routes.ts";

/**
 * Speech synthesize：help / 分组不依赖密钥；合成本地需媒体 E2E + DashScope。
 */

describe("e2e: speech synthesize", () => {
  test("speech synthesize --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(SPEECH_ROUTES, [
      "speech",
      "synthesize",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/synthesize|--text|--voice|model/i);
    expect(stderr).toMatch(
      /JSON output requires --out or --out-dir|JSON 输出需要 --out 或 --out-dir/,
    );
    for (const flag of ["--duration", "--speaker-timbre", "--speaker-prosody", "--speech-mode"]) {
      expect(stderr).toContain(flag);
    }
  });

  const preview = (args: string[]) =>
    runCommandInProcess(
      SPEECH_ROUTES,
      ["speech", "synthesize", ...args, "--dry-run", "--output", "json"],
      {
        DASHSCOPE_API_KEY: "sk-test",
        DASHSCOPE_BASE_URL: "https://test.cn-beijing.maas.aliyuncs.com",
      },
    );
  const v4 = ["--model", "qwen-audio-4-tts", "--text", "Hello", "--voice", "longanlingxin_v4"];

  test("V4 lists distinct case-sensitive voices and accepts duration boundaries", async () => {
    const list = await preview(["--list-voices", "--model", "qwen-audio-4-tts"]);
    expect(list.exitCode, list.stderr).toBe(0);
    const { voices } = parseStdoutJson<{ voices: { voice: string }[] }>(list.stdout);
    const ids = new Set(voices.map((entry) => entry.voice));
    expect(ids.size).toBe(33);
    expect(ids.has("Claire_v4")).toBe(true);
    expect(ids.has("longanlingxin_v4")).toBe(true);
    for (const duration of [0, 1.5, 60]) {
      const result = await preview([
        ...v4,
        "--duration",
        String(duration),
        "--speech-mode",
        "prosody",
      ]);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(parseStdoutJson(result.stdout)).toMatchObject({
        request: {
          model: "qwen-audio-4-tts",
          input: { voice: "longanlingxin_v4", duration, speech_mode: "prosody" },
        },
      });
    }
  });

  test("V4 clone and synthesis use the same target model", async () => {
    const clone = await runCommandInProcess(SPEECH_ROUTES, [
      "speech",
      "voice",
      "clone",
      "--audio",
      "https://example.com/reference.wav",
      "--target-model",
      "qwen-audio-4-tts",
      "--prefix",
      "demo",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(clone.exitCode, clone.stderr).toBe(0);
    expect(parseStdoutJson(clone.stdout)).toMatchObject({
      request: {
        model: "voice-enrollment",
        input: { action: "create_voice", target_model: "qwen-audio-4-tts" },
      },
    });
    const result = await preview([
      "--model",
      "qwen-audio-4-tts",
      "--text",
      "Hello",
      "--voice",
      "clone-a",
      "--speaker-timbre",
      "clone-a",
      "--speaker-prosody",
      "clone-b",
      "--speech-mode",
      "similarity",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson(result.stdout)).toMatchObject({
      request: {
        input: {
          voice: "clone-a",
          speaker_timbre: "clone-a",
          speaker_prosody: "clone-b",
          speech_mode: "similarity",
        },
      },
    });
  });

  test("V4 synthesis and recognition reject the podcast request schema", async () => {
    for (const model of ["qwen-audio-4-tts", "qwen-audio-4-asr"]) {
      const result = await runCommandInProcess(SPEECH_ROUTES, [
        "speech",
        "generate",
        "--model",
        model,
        "--text-prompt",
        "Hello",
        "--dry-run",
      ]);
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stderr).toContain("speech synthesize");
    }
  });

  test.each([
    {
      args: ["--model", "qwen-audio-4-asr", "--voice", "voice", "--text", "Hi"],
      message: "qwen-audio-4-tts",
    },
    {
      args: ["--model", "qwen-audio-4-tts", "--voice", "longanlingxin_v3.1", "--text", "Hi"],
      message: "--list-voices",
    },
    { args: [...v4, "--api-key", "sk-sp-test"], message: "Token Plan" },
    { args: [...v4, "--duration", "61"], message: "--duration" },
    { args: [...v4, "--duration"], message: "--duration" },
    { args: [...v4, "--speech-mode", "similarity"], message: "similarity" },
    { args: [...v4, "--speaker-prosody", "clone-b"], message: "--speaker-prosody" },
    {
      args: [...v4, "--base-url", "https://token-plan.cn-beijing.maas.aliyuncs.com"],
      message: "Token Plan",
    },
    ...["auto", "qwen-audio-3.1-tts-flash"].map((model) => ({
      args: ["--model", model, "--voice", "longanlingxin_v3.1", "--text", "Hi", "--duration", "1"],
      message: "--duration",
    })),
  ])("rejects incompatible TTS arguments $args", async ({ args, message }) => {
    const result = await preview(args);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stderr).toContain(message);
  });

  test("Token Plan 未显式传 model/format 时使用 qwen-audio TTS 和 MP3", async () => {
    const configDir = makeE2eOutputDir("speech-synthesize-token-plan-default");
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({
        "token-plan": {
          api_key: "sk-sp-e2e-placeholder",
          base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com",
          default_speech_model: "qwen-audio-3.0-tts-plus",
        },
      }),
    );

    const { stdout, stderr, exitCode } = await runCommandE2e(
      SPEECH_ROUTES,
      [
        "speech",
        "synthesize",
        "--config",
        "token-plan",
        "--voice",
        "longanlingxin",
        "--text",
        "Token Plan 默认语音模型测试",
        "--dry-run",
        "--output",
        "json",
        "--quiet",
      ],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: "",
      },
    );

    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { model?: string; input?: { format?: string } };
    }>(stdout);
    expect(data.request?.model).toBe("qwen-audio-3.0-tts-plus");
    expect(data.request?.input?.format).toBe("mp3");
  });

  // No --model and Profile without default_speech_model → built-in fallback.
  test("未传 --model 且 Profile 未配置 TTS 默认时解析为 qwen-audio-3.1-tts-flash", async () => {
    const configDir = makeE2eOutputDir("speech-synthesize-builtin-fallback");
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({
        default: {
          api_key: "sk-e2e-placeholder",
        },
      }),
    );

    const { stdout, stderr, exitCode } = await runCommandE2e(
      SPEECH_ROUTES,
      [
        "speech",
        "synthesize",
        "--config",
        "default",
        "--voice",
        "longanlingxin_v3.1",
        "--text",
        "内置 TTS 默认模型测试",
        "--dry-run",
        "--output",
        "json",
        "--quiet",
      ],
      {
        BAILIAN_CONFIG_DIR: configDir,
        DASHSCOPE_API_KEY: "",
        DASHSCOPE_BASE_URL: "",
      },
    );

    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { model?: string; input?: { voice?: string } };
    }>(stdout);
    expect(data.request?.model).toBe("qwen-audio-3.1-tts-flash");
    expect(data.request?.input?.voice).toBe("longanlingxin_v3.1");
  });

  test("speech synthesize 流式模式未显式传 format 时保持 PCM", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(SPEECH_ROUTES, [
      "speech",
      "synthesize",
      "--model",
      "qwen-audio-3.0-tts-plus",
      "--voice",
      "longanlingxin",
      "--text",
      "流式格式测试",
      "--stream",
      "--dry-run",
      "--output",
      "json",
      "--quiet",
    ]);

    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ request?: { input?: { format?: string } } }>(stdout);
    expect(data.request?.input?.format).toBe("pcm");
  });
});

describe.skipIf(!isBailianE2EMediaEnabled() || !isDashScopeE2EReady())(
  "e2e: speech synthesize（DashScope 媒体）",
  () => {
    test("speech synthesize 缺少 --text 时报用法错误并退出 (2)", async () => {
      const { stderr, exitCode } = await runCommandE2e(SPEECH_ROUTES, [
        "speech",
        "synthesize",
        "--model",
        "cosyvoice-v3-flash",
        "--voice",
        "longxiaochun_v3",
      ]);
      expect(exitCode).toBe(2);
      expect(stderr).toMatch(/--text|Usage:/i);
    });

    test("speech synthesize --dry-run 仅输出 request 且不调 TTS", async () => {
      const { stdout, stderr, exitCode } = await runCommandE2e(SPEECH_ROUTES, [
        "speech",
        "synthesize",
        "--dry-run",
        "--model",
        "cosyvoice-v3-flash",
        "--voice",
        "longxiaochun_v3",
        "--text",
        "干跑",
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{ request?: { model?: string; input?: { text?: string } } }>(
        stdout,
      );
      expect(data.request?.model).toBe("cosyvoice-v3-flash");
      expect(data.request?.input?.text).toBe("干跑");
    });

    test("【cosyvoice-v3-flash】语音合成", async () => {
      const outDir = makeE2eOutputDir(e2eLabelFromMetaUrl(import.meta.url));
      const outMp3 = join(outDir, "e2e-tts.mp3");
      const { stdout, stderr, exitCode } = await runCommandE2e(SPEECH_ROUTES, [
        "speech",
        "synthesize",
        "--model",
        "cosyvoice-v3-flash",
        "--voice",
        "longxiaochun_v3",
        "--text",
        "端到端语音测试",
        "--out",
        outMp3,
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{ saved?: string; audio_url?: string }>(stdout);
      expect(data.saved).toBe(outMp3);
      expect(data.audio_url?.length ?? 0).toBeGreaterThan(0);
    }, 180_000);

    test("【qwen-audio-3.1-tts-flash】语音合成", async () => {
      const outDir = makeE2eOutputDir("speech-synthesize-qwen-audio-31-flash");
      const outMp3 = join(outDir, "e2e-tts-3.1-flash.mp3");
      const { stdout, stderr, exitCode } = await runCommandE2e(SPEECH_ROUTES, [
        "speech",
        "synthesize",
        "--model",
        "qwen-audio-3.1-tts-flash",
        "--voice",
        "longanlingxin_v3.1",
        "--text",
        "端到端语音测试",
        "--out",
        outMp3,
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{ saved?: string; audio_url?: string }>(stdout);
      expect(data.saved).toBe(outMp3);
      expect(data.audio_url?.length ?? 0).toBeGreaterThan(0);
    }, 180_000);
  },
);
