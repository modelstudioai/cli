import { BailianError, ExitCode } from "bailian-cli-core";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishFile, PublishFileError } from "../../src/utils/download.ts";

const state = globalThis as typeof globalThis & { __abortOnWrite?: () => void };
const scenario = process.argv[2] ?? "hang";
const directory = mkdtempSync(join(tmpdir(), "bl-publish-cancel-"));
const destPath = join(directory, "out.bin");

const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "application/octet-stream" });
  response.write("payload");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Expected TCP address");
const url = `http://127.0.0.1:${address.port}/file`;

const controller = new AbortController();
if (scenario === "abort") {
  state.__abortOnWrite = () =>
    controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));
}

const started = Date.now();
let result: Record<string, unknown>;
try {
  await publishFile({
    destPath,
    source: { kind: "url", url },
    clobber: false,
    quiet: true,
    signal: controller.signal,
  });
  result = { ok: true };
} catch (error) {
  result = {
    ok: false,
    stage: error instanceof PublishFileError ? error.stage : undefined,
    exitCode: error instanceof BailianError ? error.exitCode : undefined,
    message: error instanceof Error ? error.message : String(error),
  };
}
const leftovers = readdirSync(directory);
process.stdout.write(
  `${JSON.stringify({ ...result, elapsedMs: Date.now() - started, leftovers })}\n`,
);
server.closeAllConnections();
server.close();
rmSync(directory, { recursive: true, force: true });
