import { expect, test } from "vite-plus/test";
import { BailianError } from "../src/errors/base.ts";
import { ExitCode } from "../src/errors/codes.ts";
import type { LocalizedText } from "../src/types/command.ts";
import {
  looksLikeEmbeddingModelUnavailable,
  qwen3VlIntlHint,
  rethrowWithQwen3VlRegionHint,
  shouldAttachQwen3VlIntlHint,
} from "../src/client/embedding-region-hint.ts";

const localize = (text: LocalizedText) =>
  typeof text === "string" ? text : (text["en-US"] ?? text["zh-CN"] ?? "");

test("model-unavailable detection prefers apiCode and avoids permission-only matches", () => {
  expect(
    looksLikeEmbeddingModelUnavailable(
      new BailianError("Access denied", ExitCode.GENERAL, undefined, {
        api: { apiCode: "ModelNotFound" },
      }),
    ),
  ).toBe(true);
  expect(
    looksLikeEmbeddingModelUnavailable(
      new BailianError("Model qwen3-vl-embedding does not exist", ExitCode.GENERAL),
    ),
  ).toBe(true);
  expect(
    looksLikeEmbeddingModelUnavailable(
      new BailianError("无权限调用该接口", ExitCode.GENERAL, undefined, {
        api: { apiCode: "AccessDenied" },
      }),
    ),
  ).toBe(false);
  expect(looksLikeEmbeddingModelUnavailable(new BailianError("无权限", ExitCode.GENERAL))).toBe(
    false,
  );
});

test("attaches intl hint only for qwen3-vl on non-Beijing endpoints", () => {
  const error = new BailianError(
    "Model qwen3-vl-embedding does not exist",
    ExitCode.GENERAL,
    undefined,
    {
      api: { apiCode: "ModelNotFound" },
    },
  );
  expect(
    shouldAttachQwen3VlIntlHint({
      model: "qwen3-vl-embedding",
      endpoint:
        "https://dashscope-intl.aliyuncs.com/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding",
      error,
    }),
  ).toBe(true);
  expect(
    shouldAttachQwen3VlIntlHint({
      model: "qwen3-vl-embedding",
      endpoint:
        "https://dashscope.aliyuncs.com/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding",
      error,
    }),
  ).toBe(false);
  expect(
    shouldAttachQwen3VlIntlHint({
      model: "tongyi-embedding-vision-plus",
      endpoint: "https://dashscope-intl.aliyuncs.com/api/v1/x",
      error,
    }),
  ).toBe(false);
});

test("rethrowWithQwen3VlRegionHint keeps message and adds hint", () => {
  const error = new BailianError(
    "Model qwen3-vl-embedding does not exist",
    ExitCode.GENERAL,
    undefined,
    {
      api: { apiCode: "ModelNotFound" },
    },
  );
  try {
    rethrowWithQwen3VlRegionHint(error, {
      model: "qwen3-vl-embedding",
      endpoint: "https://dashscope-intl.aliyuncs.com/api/v1/x",
      localize,
    });
  } catch (thrown) {
    expect(thrown).toBeInstanceOf(BailianError);
    const bailianError = thrown as BailianError;
    expect(bailianError.message).toBe(error.message);
    expect(bailianError.hint).toBe(qwen3VlIntlHint(localize));
    expect(bailianError.hint).toMatch(/tongyi-embedding-vision-plus/);
    return;
  }
  throw new Error("expected rethrow");
});
