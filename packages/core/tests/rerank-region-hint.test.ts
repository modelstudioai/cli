import { expect, test } from "vite-plus/test";
import { BailianError } from "../src/errors/base.ts";
import { ExitCode } from "../src/errors/codes.ts";
import type { LocalizedText } from "../src/types/command.ts";
import {
  qwen3VlRerankUnavailableHint,
  rethrowWithQwen3VlRerankUnavailableHint,
  shouldAttachQwen3VlRerankUnavailableHint,
} from "../src/client/rerank-region-hint.ts";

const localize = (text: LocalizedText) =>
  typeof text === "string" ? text : (text["en-US"] ?? text["zh-CN"] ?? "");

test("attaches unavailable hint for qwen3-vl-rerank on any endpoint", () => {
  const error = new BailianError(
    "Model qwen3-vl-rerank does not exist",
    ExitCode.GENERAL,
    undefined,
    { api: { apiCode: "ModelNotFound" } },
  );
  expect(
    shouldAttachQwen3VlRerankUnavailableHint({
      model: "qwen3-vl-rerank",
      error,
    }),
  ).toBe(true);
  expect(
    shouldAttachQwen3VlRerankUnavailableHint({
      model: "qwen3-rerank",
      error,
    }),
  ).toBe(false);
});

test("rethrow keeps message and uses endpoint-scoped wording", () => {
  const error = new BailianError(
    "Model qwen3-vl-rerank does not exist",
    ExitCode.GENERAL,
    undefined,
    { api: { apiCode: "ModelNotFound" } },
  );
  try {
    rethrowWithQwen3VlRerankUnavailableHint(error, {
      model: "qwen3-vl-rerank",
      localize,
    });
  } catch (thrown) {
    expect(thrown).toBeInstanceOf(BailianError);
    const bailianError = thrown as BailianError;
    expect(bailianError.message).toBe(error.message);
    expect(bailianError.hint).toBe(qwen3VlRerankUnavailableHint(localize));
    expect(bailianError.hint).toMatch(/qwen3-rerank/);
    expect(bailianError.hint).toMatch(/该端点当前未提供|This endpoint currently does not provide/);
    expect(bailianError.hint).not.toMatch(/Beijing-only|仅北京|国际站暂不支持/);
    return;
  }
  throw new Error("expected rethrow");
});
