import type { DashScopeTaskResponse } from "bailian-cli-core";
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

const VIDEO_RESULT_FORMATS = new Set(["mp4", "mov", "webm", "m4v", "avi", "mkv"]);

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

/** Top-level video fields with output_video_url before video_url. */
export function orderedVideoFields(
  output: DashScopeTaskResponse["output"],
): Array<string | undefined> {
  return [output.output_video_url, output.video_url];
}

function knownNonVideoUrls(output: DashScopeTaskResponse["output"]): Set<string> {
  const urls = new Set<string>();
  if (output.image_url) urls.add(output.image_url);
  if (output.Data?.TranslatedFileUrl) urls.add(output.Data.TranslatedFileUrl);
  for (const choice of output.choices ?? []) {
    for (const item of choice.message?.content ?? []) {
      if (item.image) urls.add(item.image);
    }
  }
  return urls;
}

function dedicatedVideoUrls(output: DashScopeTaskResponse["output"]): Set<string> {
  return new Set(
    orderedVideoFields(output).filter(
      (url): url is string => typeof url === "string" && url.length > 0,
    ),
  );
}

/**
 * Classify a results[] URL as video.
 * Dedicated video fields stay suffix-less; known covers/translations are excluded.
 * Unknown suffix-less URLs are kept only when the snapshot has no explicit non-video source.
 */
export function isVideoResultUrl(url: string, output?: DashScopeTaskResponse["output"]): boolean {
  if (output && knownNonVideoUrls(output).has(url)) return false;
  const format = formatFromUrl(url);
  if (format) return VIDEO_RESULT_FORMATS.has(format);
  if (!output) return true;
  if (dedicatedVideoUrls(output).has(url)) return true;
  return knownNonVideoUrls(output).size === 0;
}

/** All distinct video URLs on a task snapshot, with output_video_url first (O7). */
export function taskVideoUrls(output: DashScopeTaskResponse["output"]): string[] {
  const urls = [
    ...orderedVideoFields(output),
    ...(output.results ?? [])
      .map((result) => result.url)
      .filter((url): url is string => typeof url === "string" && isVideoResultUrl(url, output)),
  ].filter((url): url is string => typeof url === "string" && url.length > 0);
  return [...new Set(urls)];
}

/** Omni SUCCEEDED tasks fail when Success is missing or not true. */
export function isOmniTranslationFailure(output: DashScopeTaskResponse["output"]): boolean {
  if (output.Success === undefined) return Boolean(output.Data?.TranslatedFileUrl);
  return output.Success !== true;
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
  return groupTaskArtifactUrls(output, isOmniTranslationFailure(output)).map((group) => {
    const { url, format } = group.artifact;
    return format ? { url, format } : { url };
  });
}

/** Infer a file format from a URL path, falling back to `fallback`. */
export function artifactFormatFromUrl(url: string, fallback = "bin"): string {
  return formatFromUrl(url) ?? fallback;
}

/** Build a URL-to-original-index map once for a task snapshot. */
export function taskArtifactIndexMap(
  output: DashScopeTaskResponse["output"],
  translationFailed = isOmniTranslationFailure(output),
): Map<string, number> {
  return new Map(
    groupTaskArtifactUrls(output, translationFailed).map((group) => [
      group.artifact.url,
      group.index,
    ]),
  );
}

/** Original mixed-list index for a URL, using the shared grouping order. */
export function taskArtifactIndexForUrl(
  output: DashScopeTaskResponse["output"],
  url: string,
  translationFailed = isOmniTranslationFailure(output),
): number | undefined {
  return taskArtifactIndexMap(output, translationFailed).get(url);
}
