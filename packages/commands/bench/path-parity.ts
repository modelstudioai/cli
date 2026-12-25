import { mkdirSync, writeFileSync, symlinkSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { scanPathHitsInProcess as scanHead } from "../src/commands/doctor/path-scan-head-baseline.ts";
import { scanPathHitsInProcess as scanNow } from "../src/commands/doctor/path-scan.ts";

const root = join(tmpdir(), `path-parity-${Date.now()}`);
const bin = join(root, "bin");
const loop = join(root, "loop");
const fileDir = join(root, "afile");
mkdirSync(bin, { recursive: true });
mkdirSync(loop, { recursive: true });
writeFileSync(fileDir, "not a directory");
symlinkSync(loop, join(loop, "self"));
// A real executable plus a broken symlink plus a non-executable same-name file.
const executable = join(bin, "bl");
writeFileSync(executable, "#!/bin/sh\necho bl\n");
chmodSync(executable, 0o755);
symlinkSync(join(root, "gone"), join(bin, "bailian"));

const request = {
  path: [bin, join(root, "loop"), fileDir, join(root, "missing"), process.env.PATH ?? ""].join(":"),
  platform: process.platform as NodeJS.Platform,
  binNames: ["bl", "bailian"],
  entry: process.argv[1],
  npmPackage: "bailian-cli",
  perDirTimeoutMs: 250,
  totalBudgetMs: 2000,
};

const head = await scanHead(request, () => {});
const now = await scanNow(request, () => {});
const shape = (result: typeof head) =>
  JSON.stringify(
    {
      hits: [...result.hits].sort(),
      skipped: [...result.skipped].sort(),
      unexamined: [...result.unexamined].sort(),
      versions: Object.keys(result.versions).sort(),
      targets: Object.keys(result.targets).sort(),
      versionsComplete: result.versionsComplete,
    },
    null,
    1,
  );

console.log(shape(head));
console.log("parity:", shape(head) === shape(now) ? "identical" : "DIFFERENT");
if (shape(head) !== shape(now)) console.log(shape(now));
