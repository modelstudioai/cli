import assert from "node:assert/strict";
import { ALL_PACKAGES } from "../lib/packages.mjs";
import { matrixAssetNames } from "../lib/binary-build.mjs";

export function validateSelection(destination, item, version) {
  if (["all", "promote"].includes(destination)) {
    assert.equal(item, "all", "This operation requires the complete release");
    return;
  }
  assert.ok(["npm", "github"].includes(destination));
  const names =
    destination === "npm"
      ? ALL_PACKAGES.map((p) => p.name)
      : [...matrixAssetNames(version), "SHA256SUMS"];
  assert.ok(item === "all" || names.includes(item), "Unknown repair item");
}
