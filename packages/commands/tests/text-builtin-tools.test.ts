import { describe, expect, test } from "vite-plus/test";
import {
  applyChatBuiltinTools,
  dedupeBuiltinTools,
  mergeResponsesTools,
  validateBuiltinToolFlags,
  validateWebExtractorCompanion,
} from "../src/commands/text/builtin-tools.ts";
import type { ChatRequest } from "bailian-cli-core";

describe("builtin-tools helpers", () => {
  test("dedupes while preserving order", () => {
    expect(dedupeBuiltinTools(["web_search", "web_extractor", "web_search"])).toEqual([
      "web_search",
      "web_extractor",
    ]);
  });

  test("mergeResponsesTools auto-adds web_search for web_extractor and keeps custom object", () => {
    const merged = mergeResponsesTools(
      ["web_extractor"],
      [
        { type: "web_search", max_uses: 3 },
        { type: "function", name: "lookup" },
      ],
    );
    expect(merged).toEqual([
      { type: "web_search", max_uses: 3 },
      { type: "web_extractor" },
      { type: "function", name: "lookup" },
    ]);
  });

  test("mergeResponsesTools keeps multiple custom function tools in order", () => {
    const merged = mergeResponsesTools(
      [],
      [
        { type: "function", name: "lookup" },
        { type: "function", name: "get_weather" },
        { type: "web_search", max_uses: 3 },
      ],
    );
    expect(merged).toEqual([
      { type: "function", name: "lookup" },
      { type: "function", name: "get_weather" },
      { type: "web_search", max_uses: 3 },
    ]);
  });

  test("mergeResponsesTools lets custom builtin-type override and still keeps functions", () => {
    const merged = mergeResponsesTools(
      ["web_search"],
      [
        { type: "function", name: "lookup" },
        { type: "web_search", max_uses: 5 },
        { type: "function", name: "get_weather" },
      ],
    );
    expect(merged).toEqual([
      { type: "web_search", max_uses: 5 },
      { type: "function", name: "lookup" },
      { type: "function", name: "get_weather" },
    ]);
  });

  test("applyChatBuiltinTools maps search and forces stream for code_interpreter", () => {
    const body: ChatRequest = {
      model: "qwen3.5-plus",
      messages: [{ role: "user", content: "hi" }],
    };
    const result = applyChatBuiltinTools(body, ["code_interpreter", "web_search"], {});
    expect(result.forceStream).toBe(true);
    expect(body.enable_code_interpreter).toBe(true);
    expect(body.enable_thinking).toBe(true);
    expect(body.enable_search).toBe(true);
  });

  test("validate rejects chat-only misuse of responses tools", () => {
    const error = validateBuiltinToolFlags({
      api: "chat",
      builtinTools: ["web_extractor"],
    });
    expect(error).toMatchObject({
      "en-US": expect.stringContaining("--api responses"),
    });
  });

  test("validate rejects image_search without image source", () => {
    const error = validateBuiltinToolFlags({
      api: "responses",
      builtinTools: ["image_search"],
      hasImageFlag: false,
      hasMessagesFile: false,
    });
    expect(error).toMatchObject({
      "zh-CN": expect.stringContaining("image_search"),
    });
  });

  test("validateWebExtractorCompanion rejects bare --tool web_extractor", () => {
    const error = validateWebExtractorCompanion([], [{ type: "web_extractor" }]);
    expect(error).toMatchObject({
      "en-US": expect.stringContaining("--tool"),
      "zh-CN": expect.stringContaining("web_search"),
    });
  });

  test("validateWebExtractorCompanion allows --tool extractor when search is present", () => {
    expect(
      validateWebExtractorCompanion([], [{ type: "web_search" }, { type: "web_extractor" }]),
    ).toBeUndefined();
    expect(
      validateWebExtractorCompanion(["web_search"], [{ type: "web_extractor" }]),
    ).toBeUndefined();
    expect(
      validateWebExtractorCompanion(["web_extractor"], [{ type: "web_extractor" }]),
    ).toBeUndefined();
  });
});
