import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import { BailianError } from "../src/errors/base.ts";
import { isNonBeijingDashScopeEndpoint } from "../src/config/model-endpoints.ts";
import type { LocalizedText } from "../src/types/command.ts";
import {
  assertLocalImageReadable,
  isDataUri,
  isHttpUrl,
  isLocalMediaPath,
  LOCAL_IMAGE_PENDING_ENCODE,
  resolveImageMediaInput,
} from "../src/files/media-input.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const localize = (text: LocalizedText) =>
  typeof text === "string" ? text : (text["en-US"] ?? text["zh-CN"] ?? "");

test("media path helpers classify URL / data URI / local", () => {
  expect(isHttpUrl("https://example.com/a.png")).toBe(true);
  expect(isDataUri("data:image/png;base64,xx")).toBe(true);
  expect(isLocalMediaPath("./a.png")).toBe(true);
  expect(isLocalMediaPath("oss://bucket/key")).toBe(false);
});

test("resolveImageMediaInput dry-run validates local files without encoding", () => {
  const directory = mkdtempSync(join(tmpdir(), "media-input-"));
  tempDirs.push(directory);
  const missing = join(directory, "missing.png");
  expect(() =>
    resolveImageMediaInput(missing, {
      maxImageBytes: 1024,
      dryRun: true,
      localize,
      ossUnsupported: { "en-US": "oss unsupported", "zh-CN": "不支持 oss" },
    }),
  ).toThrow(BailianError);

  const imagePath = join(directory, "ok.png");
  writeFileSync(imagePath, Buffer.from("tiny"));
  expect(
    resolveImageMediaInput(imagePath, {
      maxImageBytes: 1024,
      dryRun: true,
      localize,
      ossUnsupported: { "en-US": "oss unsupported", "zh-CN": "不支持 oss" },
    }),
  ).toBe(LOCAL_IMAGE_PENDING_ENCODE);
  expect(() => assertLocalImageReadable(imagePath, 1, localize)).toThrow(/exceeds|MB limit/);
});

test("isNonBeijingDashScopeEndpoint detects known intl hosts only", () => {
  expect(isNonBeijingDashScopeEndpoint("https://dashscope.aliyuncs.com/api")).toBe(false);
  expect(isNonBeijingDashScopeEndpoint("https://dashscope-intl.aliyuncs.com/api")).toBe(true);
  expect(isNonBeijingDashScopeEndpoint("https://dashscope-us.aliyuncs.com/api")).toBe(true);
  expect(isNonBeijingDashScopeEndpoint("https://token-plan.ap-southeast-1.maas.aliyuncs.com")).toBe(
    true,
  );
  // Custom proxy hostnames that merely contain region substrings must not match.
  expect(isNonBeijingDashScopeEndpoint("https://proxy-ap-southeast-1.example.com/api")).toBe(false);
  expect(isNonBeijingDashScopeEndpoint("https://my-us-east-1-gateway.local/api")).toBe(false);
});
