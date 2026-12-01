import { expect, test } from "vite-plus/test";
import {
  assertEmbeddingDimensions,
  assertEmbeddingFusion,
  assertEmbeddingInputCounts,
  DEFAULT_MULTIMODAL_EMBEDDING_MODEL,
  DEFAULT_TEXT_EMBEDDING_MODEL,
  EmbeddingRouteError,
  lookupEmbeddingModel,
  resolveEmbeddingRoute,
} from "../src/client/embedding-routes.ts";

test("defaults: text-only uses text-embedding-v4; media uses qwen3-vl-embedding", () => {
  const textRoute = resolveEmbeddingRoute({ hasMedia: false });
  expect(textRoute.model).toBe(DEFAULT_TEXT_EMBEDDING_MODEL);
  expect(textRoute.path).toBe("/compatible-mode/v1/embeddings");

  const mediaRoute = resolveEmbeddingRoute({ hasMedia: true });
  expect(mediaRoute.model).toBe(DEFAULT_MULTIMODAL_EMBEDDING_MODEL);
  expect(mediaRoute.path).toBe(
    "/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding",
  );
});

test("explicit multimodal model with text-only still uses multimodal endpoint", () => {
  const route = resolveEmbeddingRoute({
    model: "qwen3-vl-embedding",
    hasMedia: false,
  });
  expect(route.spec.kind).toBe("native-multimodal");
  expect(route.path).toContain("multimodal-embedding");
});

test("text model with media is rejected", () => {
  expect(() => resolveEmbeddingRoute({ model: "text-embedding-v4", hasMedia: true })).toThrow(
    EmbeddingRouteError,
  );
});

test("unknown model is rejected without prefix guessing and lists supported IDs", () => {
  expect(() => resolveEmbeddingRoute({ model: "text-embedding-v9", hasMedia: false })).toThrow(
    /Unknown embedding model[\s\S]*Supported:[\s\S]*text-embedding-v4/,
  );
  expect(lookupEmbeddingModel("text-embedding")).toBeUndefined();
});

test("dimension boundaries per model", () => {
  const cases = [
    { model: "text-embedding-v4", ok: 2048, bad: 4096 },
    { model: "text-embedding-v4", ok: 64, bad: 32 },
    { model: "text-embedding-v3", ok: 1024, bad: 2048 },
    { model: "qwen3.7-text-embedding", ok: 2560, bad: 128 },
    { model: "qwen3.7-text-embedding-flash", ok: 256, bad: 2048 },
    { model: "tongyi-embedding-vision-flash", ok: 768, bad: 1024 },
    { model: "tongyi-embedding-vision-flash-2026-03-06", ok: 768, bad: 1024 },
    { model: "tongyi-embedding-vision-plus", ok: 1024, bad: 768 },
    { model: "tongyi-embedding-vision-plus-2026-03-06", ok: 1024, bad: 768 },
    { model: "qwen3-vl-embedding", ok: 2560, bad: 1152 },
    { model: "qwen2.5-vl-embedding", ok: 2048, bad: 2560 },
  ] as const;

  for (const item of cases) {
    const spec = lookupEmbeddingModel(item.model)!;
    expect(() => assertEmbeddingDimensions(spec, item.ok)).not.toThrow();
    expect(() => assertEmbeddingDimensions(spec, item.bad)).toThrow(EmbeddingRouteError);
  }
});

test("fixed-dimension models reject --dimensions", () => {
  for (const model of ["text-embedding-v1", "text-embedding-v2", "multimodal-embedding-v1"]) {
    const spec = lookupEmbeddingModel(model)!;
    expect(() => assertEmbeddingDimensions(spec, 1536)).toThrow(/fixed dimension|维度固定/);
    expect(() => assertEmbeddingDimensions(spec, undefined)).not.toThrow();
  }
});

test("invalid dimension values are rejected", () => {
  const spec = lookupEmbeddingModel("text-embedding-v4")!;
  for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => assertEmbeddingDimensions(spec, value)).toThrow(/positive integer|正整数/);
  }
});

test("fusion rules differ by family and are not mixed across dated snapshots", () => {
  const qwen3 = lookupEmbeddingModel("qwen3-vl-embedding")!;
  expect(() => assertEmbeddingFusion(qwen3, true)).not.toThrow();
  expect(() => assertEmbeddingFusion(qwen3, false)).not.toThrow();

  const qwen25 = lookupEmbeddingModel("qwen2.5-vl-embedding")!;
  expect(() => assertEmbeddingFusion(qwen25, true)).not.toThrow();
  expect(() => assertEmbeddingFusion(qwen25, false)).toThrow(/always|始终/);

  for (const model of [
    "tongyi-embedding-vision-plus",
    "tongyi-embedding-vision-plus-2026-03-06",
    "tongyi-embedding-vision-flash",
    "tongyi-embedding-vision-flash-2026-03-06",
    "text-embedding-v4",
    "multimodal-embedding-v1",
  ]) {
    const spec = lookupEmbeddingModel(model)!;
    expect(spec.fusion).toBe("none");
    expect(() => assertEmbeddingFusion(spec, true)).toThrow(
      /does not support --fuse|不支持 --fuse/,
    );
  }
});

test("input count limits", () => {
  const v4 = lookupEmbeddingModel("text-embedding-v4")!;
  expect(() => assertEmbeddingInputCounts(v4, { texts: 10, images: 0, videos: 0 })).not.toThrow();
  expect(() => assertEmbeddingInputCounts(v4, { texts: 11, images: 0, videos: 0 })).toThrow(
    /at most 10/,
  );

  const qwen3 = lookupEmbeddingModel("qwen3-vl-embedding")!;
  expect(() =>
    assertEmbeddingInputCounts(qwen3, { texts: 9, images: 10, videos: 1 }),
  ).not.toThrow();
  expect(() => assertEmbeddingInputCounts(qwen3, { texts: 10, images: 10, videos: 1 })).toThrow(
    /at most 20 content/,
  );
  expect(() => assertEmbeddingInputCounts(qwen3, { texts: 0, images: 11, videos: 0 })).toThrow(
    /at most 10 image/,
  );

  const qwen25 = lookupEmbeddingModel("qwen2.5-vl-embedding")!;
  expect(() =>
    assertEmbeddingInputCounts(qwen25, { texts: 1, images: 1, videos: 1 }),
  ).not.toThrow();
  expect(() => assertEmbeddingInputCounts(qwen25, { texts: 2, images: 0, videos: 0 })).toThrow(
    /at most 1 text/,
  );

  for (const model of [
    "tongyi-embedding-vision-plus-2026-03-06",
    "tongyi-embedding-vision-flash-2026-03-06",
  ]) {
    const snapshot = lookupEmbeddingModel(model)!;
    expect(snapshot.maxTexts).toBe(20);
    expect(snapshot.maxImages).toBe(64);
    expect(snapshot.maxVideos).toBe(8);
    expect(snapshot.maxTotal).toBe(20);
    expect(snapshot.maxImageBytes).toBe(10 * 1024 * 1024);
    expect(() =>
      assertEmbeddingInputCounts(snapshot, { texts: 20, images: 0, videos: 0 }),
    ).not.toThrow();
    expect(() => assertEmbeddingInputCounts(snapshot, { texts: 21, images: 0, videos: 0 })).toThrow(
      /at most 20/,
    );
    expect(() => assertEmbeddingInputCounts(snapshot, { texts: 0, images: 65, videos: 0 })).toThrow(
      /at most 64 image/,
    );
    expect(() => assertEmbeddingInputCounts(snapshot, { texts: 0, images: 0, videos: 9 })).toThrow(
      /at most 8 video/,
    );
  }

  const undatedPlus = lookupEmbeddingModel("tongyi-embedding-vision-plus")!;
  expect(undatedPlus.maxTexts).toBe(Number.POSITIVE_INFINITY);
  expect(undatedPlus.maxImageBytes).toBe(3 * 1024 * 1024);
  expect(() =>
    assertEmbeddingInputCounts(undatedPlus, { texts: 30, images: 0, videos: 0 }),
  ).not.toThrow();
});
