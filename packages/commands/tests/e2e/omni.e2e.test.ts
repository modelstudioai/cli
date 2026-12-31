import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import {
  e2eLabelFromMetaUrl,
  isBailianE2EMediaEnabled,
  isDashScopeE2EReady,
  makeE2eOutputDir,
  parseStdoutJson,
  runCommandHelp,
  runCommandE2e,
  runCommandInProcess,
} from "./helpers.ts";
import { OMNI_ROUTES } from "./topic-routes.ts";

const servers: Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function startOmniServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ origin: string }> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => handler(request, response));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  return { origin: `http://127.0.0.1:${address.port}` };
}

function writeOmniProfile(defaultOmniModel: string): string {
  const directory = mkdtempSync(join(tmpdir(), "bl-omni-cfg-"));
  tempDirs.push(directory);
  writeFileSync(
    join(directory, "config.json"),
    JSON.stringify({ default_omni_model: defaultOmniModel, telemetry: false }),
  );
  return directory;
}

const CLONED_VOICE = "qwen-omni-vc-demo-voice-1-abcd";

describe("e2e: omni", () => {
  test("independently padded audio chunks are decoded before concatenation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "bl-omni-audio-"));
    tempDirs.push(directory);
    const audioOut = join(directory, "padded-chunks.wav");
    const { origin } = await startOmniServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        [
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "ok", audio: { data: "AQ==" } } }],
          })}`,
          "",
          `data: ${JSON.stringify({
            choices: [{ delta: { audio: { data: "AgM=" } } }],
          })}`,
          "",
          "data: [DONE]",
          "",
        ].join("\n"),
      );
    });

    const { stdout, stderr, exitCode } = await runCommandInProcess(OMNI_ROUTES, [
      "omni",
      "--base-url",
      origin,
      "--api-key",
      "sk-test",
      "--model",
      "qwen3.5-omni-plus",
      "--message",
      "hi",
      "--audio-out",
      audioOut,
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const body = parseStdoutJson<{ content?: string; audio_saved?: string }>(stdout);
    expect(body.content).toBe("ok");
    expect(body.audio_saved).toBe(audioOut);
    const wav = readFileSync(audioOut);
    expect([...wav.subarray(44)]).toEqual([1, 2, 3]);
  });

  test("omni --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(OMNI_ROUTES, ["omni", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/omni|--message|--audio|text-only/i);
    expect(stderr).toMatch(/Subcommands:|子命令：/);
    expect(stderr).toMatch(/omni translate/);
    expect(stderr).toMatch(/qwen-omni-vc-/);
    expect(stderr).toMatch(/--model/);
  });

  test("omni --dry-run 无 --model/--text-only 时自动切换为 qwen3.5-omni-plus 并带 audio modalities", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      OMNI_ROUTES,
      ["omni", "--dry-run", "--message", "hi", "--output", "json"],
      { DASHSCOPE_API_KEY: "" },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { model?: string; modalities?: string[]; audio?: unknown };
    }>(stdout);
    expect(data.request?.model).toBe("qwen3.5-omni-plus");
    expect(data.request?.modalities).toEqual(["text", "audio"]);
    expect(data.request?.audio).toBeTruthy();
  });

  test("omni --dry-run 无 --model 且带 --text-only 时使用 qwen3.8-omni-flash 且无 modalities", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      OMNI_ROUTES,
      ["omni", "--dry-run", "--text-only", "--message", "hi", "--output", "json"],
      { DASHSCOPE_API_KEY: "" },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { model?: string; modalities?: string[]; audio?: unknown };
    }>(stdout);
    expect(data.request?.model).toBe("qwen3.8-omni-flash");
    expect(data.request?.modalities).toBeUndefined();
    expect(data.request?.audio).toBeUndefined();
  });

  test("cloned voice without --model is rejected before the plus auto-switch", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      OMNI_ROUTES,
      [
        "omni",
        "--dry-run",
        "--message",
        "hi",
        "--voice",
        "qwen-omni-vc-demo-voice-1-abcd",
        "--output",
        "json",
      ],
      { DASHSCOPE_API_KEY: "" },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--model/);
    expect(stderr).toMatch(/qwen3\.5-omni-plus|enrollment|复刻/);
  });

  test("cloned voice with --text-only does not require --model", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      OMNI_ROUTES,
      [
        "omni",
        "--dry-run",
        "--text-only",
        "--message",
        "hi",
        "--voice",
        "qwen-omni-vc-demo-voice-1-abcd",
        "--output",
        "json",
      ],
      { DASHSCOPE_API_KEY: "" },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { model?: string; audio?: unknown };
    }>(stdout);
    expect(data.request?.model).toBe("qwen3.8-omni-flash");
    expect(data.request?.audio).toBeUndefined();
  });

  test("cloned voice dry-run keeps the explicit enrollment model", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      OMNI_ROUTES,
      [
        "omni",
        "--dry-run",
        "--message",
        "hi",
        "--model",
        "qwen3.5-omni-flash",
        "--voice",
        "qwen-omni-vc-demo-voice-1-abcd",
        "--output",
        "json",
      ],
      { DASHSCOPE_API_KEY: "" },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { model?: string; audio?: { voice?: string } };
    }>(stdout);
    expect(data.request?.model).toBe("qwen3.5-omni-flash");
    expect(data.request?.audio?.voice).toBe("qwen-omni-vc-demo-voice-1-abcd");
  });

  test("system voice without --model still auto-switches to qwen3.5-omni-plus", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      OMNI_ROUTES,
      ["omni", "--dry-run", "--message", "hi", "--voice", "Sunny", "--output", "json"],
      { DASHSCOPE_API_KEY: "" },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { model?: string; audio?: { voice?: string } };
    }>(stdout);
    expect(data.request?.model).toBe("qwen3.5-omni-plus");
    expect(data.request?.audio?.voice).toBe("Sunny");
  });

  test("cloned voice keeps Profile default_omni_model when it is not the flash auto-switch", async () => {
    const configDir = writeOmniProfile("qwen3.5-omni-flash");
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      OMNI_ROUTES,
      ["omni", "--dry-run", "--message", "hi", "--voice", CLONED_VOICE, "--output", "json"],
      {
        DASHSCOPE_API_KEY: "",
        BAILIAN_CONFIG_DIR: configDir,
        HOME: configDir,
        USERPROFILE: configDir,
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { model?: string; audio?: { voice?: string } };
    }>(stdout);
    expect(data.request?.model).toBe("qwen3.5-omni-flash");
    expect(data.request?.audio?.voice).toBe(CLONED_VOICE);
  });

  test("Profile default qwen3.8-omni-flash still rejects cloned voice audio", async () => {
    const configDir = writeOmniProfile("qwen3.8-omni-flash");
    const { stderr, exitCode } = await runCommandInProcess(
      OMNI_ROUTES,
      ["omni", "--dry-run", "--message", "hi", "--voice", CLONED_VOICE, "--output", "json"],
      {
        DASHSCOPE_API_KEY: "",
        BAILIAN_CONFIG_DIR: configDir,
        HOME: configDir,
        USERPROFILE: configDir,
      },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/qwen3\.5-omni-plus/);
  });

  test("explicit --model qwen3.5-omni-plus is kept for a cloned voice", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      OMNI_ROUTES,
      [
        "omni",
        "--dry-run",
        "--message",
        "hi",
        "--model",
        "qwen3.5-omni-plus",
        "--voice",
        CLONED_VOICE,
        "--output",
        "json",
      ],
      { DASHSCOPE_API_KEY: "" },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      request?: { model?: string; audio?: { voice?: string } };
    }>(stdout);
    expect(data.request?.model).toBe("qwen3.5-omni-plus");
    expect(data.request?.audio?.voice).toBe(CLONED_VOICE);
  });
});

describe.skipIf(!isBailianE2EMediaEnabled() || !isDashScopeE2EReady())(
  "e2e: omni（DashScope 媒体）",
  () => {
    test("omni --list-voices 输出音色列表并退出", async () => {
      const { stdout, stderr, exitCode } = await runCommandE2e(OMNI_ROUTES, [
        "omni",
        "--list-voices",
      ]);
      expect(exitCode, stderr).toBe(0);
      expect(stdout).toMatch(/Omni output voices:/);
      expect(stdout).toMatch(/Tina/);
      expect(stdout).toMatch(/Dylan/);
      expect(stdout).toMatch(/Total: 13 voices/);
    });

    test("omni 缺少 --message 时报用法错误并退出 (2)", async () => {
      const { stderr, exitCode } = await runCommandE2e(OMNI_ROUTES, [
        "omni",
        "--model",
        "qwen3.8-omni-flash",
      ]);
      expect(exitCode).toBe(2);
      expect(stderr).toMatch(/--message|Usage:/i);
    });

    test("omni --audio 无法识别扩展名时退出为用法错误 (2)", async () => {
      const { stderr, exitCode } = await runCommandE2e(OMNI_ROUTES, [
        "omni",
        "--model",
        "qwen3.8-omni-flash",
        "--audio",
        "https://example.com/sample.flac",
        "--text-only",
        "--message",
        "这段音频在说什么？",
      ]);
      expect(exitCode).toBe(2);
      expect(stderr).toMatch(/Unsupported audio extension|Cannot infer audio format/i);
    });

    test("omni --dry-run --audio 构造 input_audio 而非 audio_url", async () => {
      const { stdout, stderr, exitCode } = await runCommandE2e(OMNI_ROUTES, [
        "omni",
        "--dry-run",
        "--model",
        "qwen3.8-omni-flash",
        "--audio",
        "https://example.com/sample.wav",
        "--text-only",
        "--message",
        "这段音频在说什么？",
        "--output",
        "json",
      ]);
      expect(exitCode, stderr).toBe(0);
      const data = parseStdoutJson<{
        request?: {
          messages?: Array<{
            content?: Array<{
              type?: string;
              audio_url?: unknown;
              input_audio?: { data?: string; format?: string };
            }>;
          }>;
        };
      }>(stdout);
      const parts = data.request?.messages?.flatMap((m) =>
        Array.isArray(m.content) ? m.content : [],
      );
      const audioPart = parts?.find((p) => p.type === "input_audio" || p.type === "audio_url");
      expect(audioPart?.type).toBe("input_audio");
      expect(audioPart?.audio_url).toBeUndefined();
      expect(audioPart?.input_audio?.data).toBe("https://example.com/sample.wav");
      expect(audioPart?.input_audio?.format).toBe("wav");
    });

    test("【qwen3.8-omni-flash】本地音频理解", async () => {
      const outDir = makeE2eOutputDir(e2eLabelFromMetaUrl(import.meta.url));
      const clipText = "端到端Omni音频测试";
      const clipWav = join(outDir, "e2e-omni-input.wav");

      const syn = await runCommandE2e(OMNI_ROUTES, [
        "speech",
        "synthesize",
        "--model",
        "cosyvoice-v3-flash",
        "--voice",
        "longxiaochun_v3",
        "--text",
        clipText,
        "--format",
        "wav",
        "--out",
        clipWav,
        "--output",
        "json",
      ]);
      expect(syn.exitCode, syn.stderr).toBe(0);

      const omni = await runCommandE2e(OMNI_ROUTES, [
        "omni",
        "--model",
        "qwen3.8-omni-flash",
        "--audio",
        clipWav,
        "--text-only",
        "--system",
        "请逐字转写用户提供的音频内容，不要添加解释。",
        "--message",
        "请转写这段音频。",
        "--output",
        "json",
      ]);
      expect(omni.exitCode, omni.stderr).toBe(0);
      const body = parseStdoutJson<{ content?: string }>(omni.stdout);
      expect(body.content?.replace(/\s/g, "")).toMatch(/端到端Omni音频测试/);
    }, 180_000);
  },
);
