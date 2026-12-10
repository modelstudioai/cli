import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rollingManifestFileName } from "../lib/binary-options.mjs";
import { deliverOssObject } from "./oss-delivery.mjs";

// Generation comes from the verified prepare workflow run_number. Both modes
// share that workflow sequence; never substitute a repair run or wall clock.
export async function repairOssPointer(dir, plan, item, generation, service) {
  const pointer = rollingManifestFileName(plan.mode);
  const map = new Map([
    ["CHANGELOG.md", "CHANGELOG.md"],
    ["CHANGELOG.zh.md", "CHANGELOG.zh.md"],
  ]);
  if (plan.mode === "channel") map.set(pointer, "native/" + pointer);
  const file = map.get(item);
  assert.ok(file, "Stable manifest.json/latest.json require FC atomic joint maintenance");
  return deliverOssObject({
    key: item,
    bytes: readFileSync(join(dir, file)),
    approvedSha256: plan.files[file],
    generation,
    service,
  });
}
