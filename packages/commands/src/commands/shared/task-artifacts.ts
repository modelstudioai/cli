import type { DashScopeTaskResponse } from "bailian-cli-core";
import { collectTaskImageUrls } from "./task-images.ts";

export interface TaskArtifactUrl {
  url: string;
  format?: string;
}

function pushUnique(items: TaskArtifactUrl[], url: string | undefined, format?: string): void {
  if (typeof url !== "string" || url.length === 0) return;
  if (items.some((item) => item.url === url)) return;
  items.push(format ? { url, format } : { url });
}

function formatFromUrl(url: string | undefined): string | undefined {
  if (typeof url !== "string" || url.length === 0) return undefined;
  let pathPart = url.split("?")[0]?.split("#")[0] ?? url;
  try {
    pathPart = new URL(url).pathname;
  } catch {
    // Relative or non-URL values keep the stripped path.
  }
  const slash = pathPart.lastIndexOf("/");
  const base = slash >= 0 ? pathPart.slice(slash + 1) : pathPart;
  const dot = base.lastIndexOf(".");
  if (dot < 0 || dot === base.length - 1) return undefined;
  const ext = base.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : undefined;
}

/** Collect every recoverable artifact URL from a DashScope task snapshot, in response order. */
export function collectTaskArtifactUrls(
  output: DashScopeTaskResponse["output"],
): TaskArtifactUrl[] {
  const items: TaskArtifactUrl[] = [];
  pushUnique(items, output.video_url, "mp4");
  pushUnique(items, output.output_video_url, "mp4");
  pushUnique(items, output.image_url, formatFromUrl(output.image_url ?? "") ?? "jpg");
  pushUnique(
    items,
    output.Data?.TranslatedFileUrl,
    formatFromUrl(output.Data?.TranslatedFileUrl ?? ""),
  );
  for (const url of collectTaskImageUrls(output)) {
    pushUnique(items, url, formatFromUrl(url) ?? "png");
  }
  for (const result of output.results ?? []) {
    pushUnique(items, result.url, formatFromUrl(result.url));
  }
  return items;
}

/** Infer a file format from a URL path, falling back to `fallback`. */
export function artifactFormatFromUrl(url: string, fallback = "bin"): string {
  return formatFromUrl(url) ?? fallback;
}
