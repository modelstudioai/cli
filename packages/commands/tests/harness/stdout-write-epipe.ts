import { Writable } from "node:stream";
import { writeStdoutBytes } from "../../src/commands/speech/synthesize.ts";

/** Drive writeStdoutBytes against a Writable whose callback fails before the error event. */
const dest = new Writable({
  write(_chunk, _encoding, callback) {
    setImmediate(() => {
      callback(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    });
  },
});

process.stdout.write = dest.write.bind(dest) as typeof process.stdout.write;
process.stdout.on = dest.on.bind(dest) as typeof process.stdout.on;
process.stdout.once = dest.once.bind(dest) as typeof process.stdout.once;
process.stdout.off = dest.off.bind(dest) as typeof process.stdout.off;

try {
  await writeStdoutBytes(Buffer.from("audio"));
  process.stderr.write("expected writeStdoutBytes to fail\n");
  process.exit(2);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  await new Promise<void>((resolve) => setImmediate(resolve));
  process.exit(0);
}
