import { initPctxHome } from "../store/init.ts";
import pkg from "../../package.json" with { type: "json" };

export async function runCli(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;

  if (!command || command === "-h" || command === "--help") {
    process.stdout.write(
      `pctx v${pkg.version} — Bailian Personal Agent Context CLI\n\n` +
        `Usage:\n` +
        `  pctx init [--home <dir>] [--force] [--json]\n`,
    );
    return 0;
  }

  if (command === "-v" || command === "--version") {
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }

  if (command === "init") {
    let home: string | undefined;
    let force = false;
    let asJson = false;

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === "--force") force = true;
      else if (arg === "--json") asJson = true;
      else if (arg === "--home" && rest[i + 1]) {
        home = rest[i + 1];
        i += 1;
      }
    }

    const result = initPctxHome({ home, force });
    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Initialized bailian-context at ${result.home}\n` +
          `  created: ${result.created.length}, skipped: ${result.skipped.length}\n`,
      );
    }
    return 0;
  }

  process.stderr.write(`Unknown command: ${command}\n`);
  return 1;
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  (process.argv[1].endsWith("main.ts") ||
    process.argv[1].endsWith("pctx.mjs") ||
    process.argv[1].endsWith("pctx"));

if (isMain) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`pctx error: ${msg}\n`);
      process.exitCode = 1;
    });
}
