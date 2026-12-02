import { describe, expect, test } from "vite-plus/test";
import { BailianError } from "bailian-cli-core";
import {
  buildResponsesInput,
  redactResponsesInput,
  resolvePendingImageUploads,
  validateResponsesImageFlags,
} from "../src/commands/text/responses-input.ts";
import type { ChatMessage, Client, LocalizedText } from "bailian-cli-core";

const localize = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);

function fakeClient(resolveImageInput?: Client["resolveImageInput"]): Client {
  return {
    resolveImageInput:
      resolveImageInput ??
      (async (path: string) => {
        throw new Error(`unexpected resolveImageInput(${path})`);
      }),
  } as Client;
}

describe("responses-input helpers", () => {
  test("rejects --image when last user message already has image parts", () => {
    const messages: ChatMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image_url", image_url: { url: "https://example.com/a.png" } },
        ],
      },
    ];
    const error = validateResponsesImageFlags({
      api: "responses",
      images: ["https://example.com/b.png"],
      messages,
    });
    expect(error).toMatchObject({
      "en-US": expect.stringContaining("image content"),
    });
  });

  test("allows --image when only an earlier user message has image parts", () => {
    const messages: ChatMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "earlier" },
          { type: "image_url", image_url: { url: "https://example.com/a.png" } },
        ],
      },
      { role: "assistant", content: "ok" },
      { role: "user", content: "now attach another" },
    ];
    expect(
      validateResponsesImageFlags({
        api: "responses",
        images: ["https://example.com/b.png"],
        messages,
      }),
    ).toBeUndefined();
  });

  test("buildResponsesInput preserves unrecognized non-image parts on rewrite", async () => {
    const messages: ChatMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "caption" },
          { type: "input_audio", input_audio: { data: "AAA", format: "wav" } } as never,
          { type: "custom_part", payload: "keep-me" } as never,
        ],
      },
    ];
    const result = await buildResponsesInput({
      messages,
      images: ["https://example.com/b.png"],
      previewOnly: true,
      client: fakeClient(),
      model: "qwen3.8-max",
      localize,
    });
    expect(result.input[0]?.content).toEqual([
      { type: "input_text", text: "caption" },
      { type: "input_audio", input_audio: { data: "AAA", format: "wav" } },
      { type: "custom_part", payload: "keep-me" },
      { type: "input_image", image_url: "https://example.com/b.png" },
    ]);
  });

  test("redactResponsesInput preserves unknown parts", () => {
    const redacted = redactResponsesInput([
      {
        role: "user",
        content: [
          { type: "input_text", text: "data:image/png;base64,AAAA" },
          { type: "custom_part", payload: "keep-me" } as never,
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,BBBB" },
          } as never,
        ],
      },
    ]);
    expect(redacted[0]?.content).toEqual([
      { type: "input_text", text: "data:image/png;base64,<omitted>" },
      { type: "custom_part", payload: "keep-me" },
      {
        type: "image_url",
        image_url: { url: "data:image/png;base64,<omitted>" },
      },
    ]);
  });

  test("resolvePendingImageUploads throws when placeholder indexes do not match", async () => {
    await expect(
      resolvePendingImageUploads(
        [{ role: "user", content: "plain text" }],
        [{ messageIndex: 0, contentIndex: 0, path: "/tmp/big.png" }],
        fakeClient(),
        "qwen3.8-max",
        localize,
      ),
    ).rejects.toBeInstanceOf(BailianError);

    await expect(
      resolvePendingImageUploads(
        [
          {
            role: "user",
            content: [{ type: "input_text", text: "hi" }],
          },
        ],
        [{ messageIndex: 0, contentIndex: 0, path: "/tmp/big.png" }],
        fakeClient(),
        "qwen3.8-max",
        localize,
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining("input_image"),
    });
  });
});
