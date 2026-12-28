import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BaseSequencer } from "vite-plus/test/node";
import base from "../../../vite.config.ts";

// Use this PR's normal, already verified CI run as a separate training sample.
class Balanced extends BaseSequencer {
  async shard(files) {
    const { index, count } = this.ctx.config.shard;
    const report = JSON.parse(readFileSync(process.env.TRAINING_REPORT, "utf8"));
    const weights = new Map(
      report.testResults.map((suite) => [
        resolve(suite.name),
        Math.max(1, suite.endTime - suite.startTime),
      ]),
    );
    const weighted = files.map((spec) => ({ spec, weight: weights.get(resolve(spec.moduleId)) }));
    assert.ok(
      weighted.every((entry) => Number.isFinite(entry.weight)),
      "Missing CI duration",
    );
    weighted.sort(
      (left, right) =>
        right.weight - left.weight || left.spec.moduleId.localeCompare(right.spec.moduleId),
    );
    const buckets = Array.from({ length: count }, () => ({ load: 0, files: [] }));
    for (const { spec, weight } of weighted) {
      const target = buckets.reduce((best, next) => (next.load < best.load ? next : best));
      target.files.push(spec);
      target.load += weight;
    }
    return buckets[index - 1].files;
  }
}

export default {
  ...base,
  test: {
    ...base.test,
    ...(process.env.ARM === "B" ? { sequence: { sequencer: Balanced } } : {}),
  },
};
