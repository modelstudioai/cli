import { expect, test } from "vite-plus/test";
import {
  DEFAULT_RERANK_MODEL,
  listRerankModels,
  lookupRerankModel,
  resolveRerankModel,
  RerankRouteError,
} from "../src/client/rerank-routes.ts";

test("default and known rerank models resolve", () => {
  expect(DEFAULT_RERANK_MODEL).toBe("qwen3-rerank");
  expect(lookupRerankModel("qwen3-vl-rerank")?.kind).toBe("vl");
  expect(resolveRerankModel("gte-rerank-v2").supportsInstruct).toBe(false);
  expect(listRerankModels().map((item) => item.model)).toContain("qwen3.7-text-rerank");
});

test("qwen3-vl-rerank enforces total ≤100 plus per-modality caps", () => {
  const spec = lookupRerankModel("qwen3-vl-rerank")!;
  expect(spec.maxDocuments).toBe(100);
  expect(spec.maxTextDocuments).toBe(100);
  expect(spec.maxImageDocuments).toBe(40);
  expect(spec.maxVideoDocuments).toBe(4);
});

test("unknown rerank model lists supported IDs", () => {
  expect(() => resolveRerankModel("no-such-rerank")).toThrow(RerankRouteError);
  expect(() => resolveRerankModel("no-such-rerank")).toThrow(
    /Unknown rerank model[\s\S]*Supported:[\s\S]*qwen3-rerank/,
  );
});
