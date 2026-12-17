import test from "node:test";
import assert from "node:assert/strict";
import { validateSelection } from "./dispatch-policy.mjs";
test("rejects unknown items before ownership or release creation", () => {
  for (const [d, i] of [
    ["promote", "one"],
    ["github", "unknown"],
    ["oss", "../file"],
    ["npm", "wrong"],
  ])
    assert.throws(() => validateSelection(d, i, "2.0.1"));
  validateSelection("github", "SHA256SUMS", "2.0.1");
  validateSelection("npm", "bailian-cli", "2.0.1");
});
