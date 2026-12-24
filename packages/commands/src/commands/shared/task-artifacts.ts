import type { DashScopeTaskResponse } from "bailian-cli-core";
import { orderedVideoFields } from "../video/model-defaults.ts";
import { mapTranslationFileType } from "./translation.ts";

export type TaskArtifactSource =
  | "output_video_url"
  | "video_url"
  | "image_url"
  | "translated_file_url"
  | "choice_image"
  | "result";

export interface TaskArtifactUrl {
  url: string;
  format?: string;
  /** Internal source of this occurrence. Public task output omits it. */
  source?: TaskArtifactSource;
}

function pushOccurrence(
  items: TaskArtifactUrl[],
  url: string | undefined,
  source: TaskArtifactSource,
  format?: string,
): void {
  if (typeof url !== "string" || url.length === 0) return;
  items.push(format ? { url, format, source } : { url, source });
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

/** Collect every artifact URL occurrence from a DashScope task snapshot, with its source. */
export function collectTaskArtifactUrls(
  output: DashScopeTaskResponse["output"],
): TaskArtifactUrl[] {
  const items: TaskArtifactUrl[] = [];
  const [outputVideoUrl, videoUrl] = orderedVideoFields(output);
  pushOccurrence(items, outputVideoUrl, "output_video_url", "mp4");
  pushOccurrence(items, videoUrl, "video_url", "mp4");
  pushOccurrence(
    items,
    output.image_url,
    "image_url",
    formatFromUrl(output.image_url ?? "") ?? "jpg",
  );
  pushOccurrence(
    items,
    output.Data?.TranslatedFileUrl,
    "translated_file_url",
    formatFromUrl(output.Data?.TranslatedFileUrl ?? "") ??
      mapTranslationFileType(output.Data?.FileType) ??
      "bin",
  );
  for (const choice of output.choices ?? []) {
    for (const item of choice.message?.content ?? []) {
      pushOccurrence(items, item.image, "choice_image", formatFromUrl(item.image ?? "") ?? "png");
    }
  }
  for (const result of output.results ?? []) {
    pushOccurrence(items, result.url, "result", formatFromUrl(result.url));
  }
  return items;
}

export interface TaskArtifactGroup {
  index: number;
  artifact: TaskArtifactUrl;
  /** True when every occurrence of this URL is a failed translation. */
  failedTranslationOnly: boolean;
}

/** Group source occurrences by URL in first-appearance order. */
export function groupTaskArtifactUrls(
  output: DashScopeTaskResponse["output"],
  translationFailed: boolean,
): TaskArtifactGroup[] {
  const groups: TaskArtifactUrl[][] = [];
  const byUrl = new Map<string, TaskArtifactUrl[]>();
  for (const occurrence of collectTaskArtifactUrls(output)) {
    const existing = byUrl.get(occurrence.url);
    if (existing) {
      existing.push(occurrence);
      continue;
    }
    const group = [occurrence];
    byUrl.set(occurrence.url, group);
    groups.push(group);
  }
  return groups.map((occurrences, index) => {
    const representative = translationFailed
      ? (occurrences.find((occurrence) => occurrence.source !== "translated_file_url") ??
        occurrences[0]!)
      : occurrences[0]!;
    const failedTranslationOnly =
      translationFailed &&
      occurrences.every((occurrence) => occurrence.source === "translated_file_url");
    return { index, artifact: representative, failedTranslationOnly };
  });
}

/** Public task artifact list: distinct URLs without internal source metadata. */
export function publicTaskArtifactUrls(
  output: DashScopeTaskResponse["output"],
): Array<{ url: string; format?: string }> {
  return groupTaskArtifactUrls(output, false).map((group) => {
    const { url, format } = group.artifact;
    return format ? { url, format } : { url };
  });
}

/** Infer a file format from a URL path, falling back to `fallback`. */
export function artifactFormatFromUrl(url: string, fallback = "bin"): string {
  return formatFromUrl(url) ?? fallback;
}

/** Original mixed-list index for a URL, using the shared grouping order. */
export function taskArtifactIndexForUrl(
  output: DashScopeTaskResponse["output"],
  url: string,
  translationFailed = false,
): number | undefined {
  return groupTaskArtifactUrls(output, translationFailed).find(
    (group) => group.artifact.url === url,
  )?.index;
}
