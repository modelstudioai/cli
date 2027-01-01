import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyShardReports } from "../verify-shard-reports.mjs";
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
let baseline;
for (const run of ["A1", "B1", "B2", "A2", "A3", "B3"]) {
  const reportsDirectory = join(process.env.RUNNER_TEMP, "reports", run);
  const summary = verifyShardReports({
    reportsDirectory,
    inventoryPath: ".ci-test-inventory.json",
    shardCount: 4,
    qualityResult: process.env.QUALITY_RESULT,
    testResult: process.env.TEST_RESULT,
  });
  const times = [];
  const cases = [];
  for (const shard of [1, 2, 3, 4]) {
    times.push(Number(readFileSync(join(reportsDirectory, "ms-" + shard), "utf8")));
    const report = read(join(reportsDirectory, "json", "shard-" + shard + ".json"));
    for (const suite of report.testResults) {
      for (const item of suite.assertionResults)
        cases.push(JSON.stringify([suite.name, item.status]));
    }
  }
  assert.ok(times.every((time) => Number.isFinite(time) && time > 0));
  cases.sort();
  baseline ??= cases;
  assert.deepEqual(cases, baseline, "Per-file test counts or statuses changed");
  console.log(
    "TEST_AB",
    JSON.stringify({ run, ...summary, times, criticalMs: Math.max(...times) }),
  );
}
