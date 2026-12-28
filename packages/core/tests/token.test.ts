import { expect, test } from "vite-plus/test";
import { isModelApiKey, maskToken, redactApiKeys } from "../src/utils/token.ts";

test.each(["sk-legacy", "sk-abc_def.part-2.sig"])(
  "accepts an ordinary model key and redacts it in text (%s)",
  (key) => {
    expect(isModelApiKey(key)).toBe(true);
    expect(redactApiKeys(`凭证（${key}）`)).toBe("凭证（[REDACTED]）");
  },
);

test.each([
  "sk-",
  "sk-sp-example.token",
  "sk-abc..def",
  "sk-abc.",
  "sk-***",
  "prefix-sk-abc",
  "sk-abc xyz",
])("rejects invalid or non-ordinary model key %s", (key) => {
  expect(isModelApiKey(key)).toBe(false);
});

test("redacts Token Plan keys while retaining the existing display mask", () => {
  expect(redactApiKeys("sk-sp-example.token")).toBe("[REDACTED]");
  expect(maskToken("sk-example.part.1234")).toBe("sk-e...1234");
  expect(maskToken("sk-short")).toBe("***");
});
