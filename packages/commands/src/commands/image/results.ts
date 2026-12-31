import {
  generateFilename,
  resolveOutputDir,
  type CommandOutput,
  type Settings,
} from "bailian-cli-core";
import { downloadFile, downloadParallel } from "bailian-cli-runtime";
import { join } from "node:path";

type ImageFiles = { outDir?: string; outPrefix?: string };

export async function downloadImages(
  urls: string[],
  flags: ImageFiles,
  settings: Settings,
  prefix: string,
) {
  const directory = resolveOutputDir(settings, {
    flagDir: flags.outDir,
    subDir: flags.outDir ? undefined : "images",
  });
  const items = urls.map((url, index) => {
    const suffix = urls.length === 1 ? "" : `_${String(index + 1).padStart(3, "0")}`;
    return { url, destPath: join(directory, `${prefix}${suffix}.png`) };
  });
  // The transport decodes data URLs locally and streams both formats through the same atomic writer.
  return downloadParallel(items, downloadFile, {
    quiet: settings.quiet || settings.output === "json",
  });
}

export async function saveImages(
  urls: string[],
  flags: ImageFiles & { prompt: string },
  settings: Settings,
  output: CommandOutput,
  kind: "image" | "edited",
  taskIds?: string[],
): Promise<void> {
  const prefix = flags.outPrefix || generateFilename(kind, flags.prompt);
  const saved = await downloadImages(urls, flags, settings, prefix);
  output.result({
    urls,
    saved,
    total: urls.length,
    ...(taskIds?.length === 1
      ? { task_id: taskIds[0] }
      : taskIds?.length
        ? { task_ids: taskIds }
        : {}),
  });
}
