import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEvalIsolation } from "../src/shared/isolation.ts";
import { Catalog } from "../src/v3/store.ts";
import { UsageLedger, pctxWriter } from "../src/v3/usage.ts";
process.env["PCTX_DISABLE_CAPTURE"] ??= "1";
const home = mkdtempSync(join(tmpdir(), "pctx-bench-"));
assertEvalIsolation({ forceEval: true, targetHome: home });
const start = Date.UTC(2026, 11, 20);
const store = new Catalog(home, "synthetic", "benchmark", () => start);
const ledger = new UsageLedger(store);
try {
  for (let batch = 0; batch < 1000; batch++)
    store.atomic(() => {
      for (let offset = 0; offset < 100; offset++) {
        const index = batch * 100 + offset;
        const startedAt = start + index;
        const id = "r" + index;
        if (
          !ledger.record(
            {
              id,
              traceId: id,
              source: "agent",
              status: "success",
              producer: "bench",
              revision: 1,
              event: id,
              kind: "model",
              operation: "split",
              model: "qwen-plus",
              purpose: "split",
              startedAt,
              attempts: [
                {
                  id: "a" + index,
                  sentAt: startedAt,
                  status: "success",
                  tokens: { input: 100, output: 20, total: 120 },
                },
              ],
            },
            pctxWriter,
          )
        )
          throw Error("insert");
      }
    });
  const samples = [];
  for (let iteration = 0; iteration < 20; iteration++) {
    const before = performance.now();
    const result = ledger.query("list", new URLSearchParams("kind=model&tz=UTC&limit=20"));
    samples.push(performance.now() - before);
    if (
      result.items.length !== 20 ||
      result.matched !== 100000 ||
      result.summary.known.total.sum !== 12000000
    )
      throw Error("reconciliation");
  }
  samples.sort((left, right) => left - right);
  console.log({ node: process.version, p50: samples[9], p95: samples[18], ms: samples });
} finally {
  store.close();
  rmSync(home, { recursive: true, force: true });
}
