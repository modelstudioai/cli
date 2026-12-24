import { BailianError, ExitCode } from "bailian-cli-core";
import { createReadStream } from "node:fs";
import { invalid } from "./period.ts";

export async function readInput(path: string): Promise<unknown> {
  const stream = path === "-" ? process.stdin : createReadStream(path);
  const parts: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      const part = Buffer.from(chunk);
      size += part.length;
      if (size > 4 * 1024 * 1024)
        throw new BailianError("--input exceeds 4 MiB. / --input 超过 4 MiB。", ExitCode.USAGE);
      parts.push(part);
    }
  } catch (error) {
    if (error instanceof BailianError) throw error;
    throw new BailianError(
      "Cannot read --input. / 无法读取 --input。 " + (error as NodeJS.ErrnoException).code,
      ExitCode.GENERAL,
    );
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    invalid();
  }
}
