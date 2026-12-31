import { expect, test } from "vite-plus/test";
import type { Client } from "bailian-cli-core";
import { applyProfileWatermarkToStepInput, type PipelineEnv } from "../src/pipeline/bl-config.ts";
import { imageEdit, imageGenerate, videoGenerate } from "../src/pipeline/steps/bl-api.ts";
import type { StepContext } from "../src/pipeline/types.ts";

type CapturedRequest = {
  path?: string;
  method?: string;
  body?: {
    parameters?: { watermark?: boolean };
  };
  async?: boolean;
};

function makeEnv(watermark: boolean): {
  env: PipelineEnv;
  captured: CapturedRequest[];
} {
  const captured: CapturedRequest[] = [];
  const client = {
    uploadFile: async (source: string) => source,
    resolveImageInput: async (source: string) => source,
    requestJson: async (opts: CapturedRequest) => {
      captured.push(opts);
      if (opts.async) {
        return { output: { task_id: "task-wm", task_status: "PENDING" } };
      }
      // Sync image response shape (qwen-image / wan2.7-image).
      return {
        request_id: "req-wm",
        output: {
          choices: [{ message: { content: [{ image: "https://example.com/out.png" }] } }],
        },
      };
    },
  } as unknown as Client;

  return {
    env: {
      client,
      settings: {
        quiet: true,
        output: "json",
        outputExplicit: true,
        timeout: 300,
        watermark,
        verbose: false,
        dryRun: false,
        telemetry: false,
      } as PipelineEnv["settings"],
    },
    captured,
  };
}

function makeCtx(): StepContext {
  return { dryRun: false, signal: new AbortController().signal, timeoutSeconds: 1 };
}

test("pipeline imageGenerate inherits Profile watermark=false when step omits it", async () => {
  const { env, captured } = makeEnv(false);
  await imageGenerate(env, { prompt: "A cat" }, makeCtx());
  expect(captured[0]?.body?.parameters?.watermark).toBe(false);
});

test("pipeline images inherit Profile defaults, allow overrides and support async edits", async () => {
  const { env, captured } = makeEnv(false);
  env.settings.defaultImageModel = "qwen-image-3.0";
  const input = { prompt: "cat", "negative-prompt": "dog" };
  await imageGenerate(env, input, makeCtx());
  expect(captured[0]?.body).toMatchObject({
    model: "qwen-image-3.0",
    parameters: { negative_prompt: "dog" },
  });
  expect(applyProfileWatermarkToStepInput("image/edit", {}, env.settings).model).toBe(
    "qwen-image-3.0",
  );
  const result = await imageEdit(
    env,
    {
      prompt: "blue",
      model: "qwen-image-3.5",
      image: "https://example.com/in.png",
      "consistent-edit": true,
      "prompt-extend-mode": "direct",
      "enable-thinking": false,
      async: true,
    },
    makeCtx(),
  );
  expect(result).toMatchObject({ task_id: "task-wm" });
  expect(captured[1]).toMatchObject({
    async: true,
    path: "/api/v1/services/aigc/image-generation/generation",
    body: {
      model: "qwen-image-3.5",
      parameters: { consistent_edit: true, prompt_extend_mode: "direct", enable_thinking: false },
    },
  });
});

test("pipeline rejects consistent editing outside image/edit with a 3.5 reference", async () => {
  const { env, captured } = makeEnv(false);
  const input = { prompt: "Blue sky", "consistent-edit": true };
  await expect(imageGenerate(env, input, makeCtx())).rejects.toThrow(/consistent-edit/);
  await expect(imageEdit(env, input, makeCtx())).rejects.toThrow(/reference images/);
  await expect(
    imageEdit(env, { ...input, image: "photo.png", model: "qwen-image-3.0" }, makeCtx()),
  ).rejects.toThrow(/consistent-edit/);
  expect(captured).toHaveLength(0);
});

test("pipeline imageGenerate keeps step watermark over Profile", async () => {
  const { env, captured } = makeEnv(false);
  await imageGenerate(env, { prompt: "A cat", watermark: true }, makeCtx());
  expect(captured[0]?.body?.parameters?.watermark).toBe(true);
});

test("pipeline imageEdit inherits Profile watermark=false when step omits it", async () => {
  const { env, captured } = makeEnv(false);
  await imageEdit(env, { prompt: "Blue sky", image: "https://example.com/in.png" }, makeCtx());
  expect(captured[0]?.body?.parameters?.watermark).toBe(false);
});

test("both qwen-image-3.5 steps keep Profile watermark and use synchronous image requests", async () => {
  const { env, captured } = makeEnv(false);
  const input = { prompt: "Blue sky", size: "16:9" };
  await imageGenerate(env, input, makeCtx());
  await imageEdit(
    env,
    { ...input, image: "https://example.com/in.png", "consistent-edit": true },
    makeCtx(),
  );
  expect(captured).toHaveLength(2);
  expect(captured[0]?.body?.parameters).not.toHaveProperty("consistent_edit");
  expect(captured[1]?.body?.parameters).toMatchObject({ consistent_edit: true });
  for (const request of captured) {
    expect(request).toMatchObject({
      path: "/api/v1/services/aigc/multimodal-generation/generation",
      body: {
        model: "qwen-image-3.5",
        parameters: { size: "2688*1536", prompt_extend: true, watermark: false },
      },
    });
    expect(request.async).not.toBe(true);
  }
});

test("pipeline videoGenerate inherits Profile watermark=false when step omits it", async () => {
  const { env, captured } = makeEnv(false);
  // First call submits async task; pollTaskWithOptions will keep polling — mock SUCCEEDED quickly.
  const client = env.client as unknown as {
    requestJson: (opts: CapturedRequest) => Promise<unknown>;
  };
  let calls = 0;
  client.requestJson = async (opts: CapturedRequest) => {
    captured.push(opts);
    calls += 1;
    if (calls === 1) {
      return { output: { task_id: "task-wm", task_status: "PENDING" } };
    }
    return {
      output: {
        task_id: "task-wm",
        task_status: "SUCCEEDED",
        video_url: "https://example.com/out.mp4",
      },
    };
  };

  await videoGenerate(
    env,
    { prompt: "A cat walks", "poll-interval": 0 },
    { ...makeCtx(), timeoutSeconds: 5 },
  );
  expect(captured[0]?.body?.parameters?.watermark).toBe(false);
});

test("pipeline defaults watermark to true when Profile leaves the compliance default", async () => {
  const { env, captured } = makeEnv(true);
  await imageGenerate(env, { prompt: "A cat" }, makeCtx());
  expect(captured[0]?.body?.parameters?.watermark).toBe(true);
});

test("applyProfileWatermarkToStepInput fills omitted watermark from Settings", () => {
  const settings = { watermark: false } as PipelineEnv["settings"];
  expect(
    applyProfileWatermarkToStepInput("image/generate", { prompt: "A cat" }, settings).watermark,
  ).toBe(false);
  expect(
    applyProfileWatermarkToStepInput(
      "image/generate",
      { prompt: "A cat", watermark: true },
      settings,
    ).watermark,
  ).toBe(true);
  expect(
    applyProfileWatermarkToStepInput("text/chat", { message: "hi" }, settings).watermark,
  ).toBeUndefined();
});
