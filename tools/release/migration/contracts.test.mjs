import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

const dir = fileURLToPath(new URL(".", import.meta.url));
const suites = readdirSync(dir)
  .filter((file) => file.endsWith(".node.mjs"))
  .sort();
test.each(suites)("release migration contract: %s", (file) => {
  execFileSync(process.execPath, ["--test", dir + file], { stdio: "pipe" });
});
