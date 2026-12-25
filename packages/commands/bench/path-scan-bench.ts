import { scanPathHitsInProcess as scanHead } from "../src/commands/doctor/path-scan-head-baseline.ts";
import { scanPathHitsInProcess as scanNow } from "../src/commands/doctor/path-scan.ts";

const request = {
  path: process.env.PATH ?? "",
  platform: process.platform as NodeJS.Platform,
  binNames: ["bl", "bailian"],
  entry: process.argv[1],
  npmPackage: "bailian-cli",
  perDirTimeoutMs: 250,
  totalBudgetMs: 2000,
};

async function timed(label: string, run: typeof scanHead) {
  const results: number[] = [];
  let last: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    const started = performance.now();
    last = await run(request, () => {});
    results.push(Math.round(performance.now() - started));
  }
  const shape = last as { hits: string[]; versionsComplete: boolean; unexamined: string[] };
  console.log(
    `${label}: ${results.join("/")}ms · hits=${shape.hits.length} unexamined=${shape.unexamined.length} versionsComplete=${shape.versionsComplete}`,
  );
}

await timed("HEAD   ", scanHead);
await timed("worktree", scanNow);
