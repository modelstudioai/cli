import assert from "node:assert/strict";
import { ALL_PACKAGES } from "../lib/packages.mjs";
import { matrixAssetNames } from "../lib/binary-build.mjs";

export function validateSelection(destination, item, version) {
  if (["all", "promote"].includes(destination) || destination.startsWith("activate-")) {
    assert.equal(item, "all", "This operation requires the complete release");
    return;
  }
  assert.ok(["npm", "oss", "github"].includes(destination));
  const names =
    destination === "npm"
      ? ALL_PACKAGES.map((p) => p.name)
      : [...matrixAssetNames(version), "SHA256SUMS"];
  assert.ok(item === "all" || names.includes(item), "Unknown repair item");
}

export function requireDistTagOidc(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  assert.ok(
    m &&
      ((Number(m[1]) === 11 && Number(m[2]) >= 21) || (Number(m[1]) === 12 && Number(m[2]) >= 2)),
    "Expected an OIDC dist-tag capable npm CLI (11.21+ or 12.2+)",
  );
}
