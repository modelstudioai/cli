import type { DashScopeTaskResponse } from "bailian-cli-core";
import { mapTranslationFileType } from "./translation.ts";

export type TaskArtifactSource =
  | "output_video_url"
  | "video_url"
  | "image_url"
  | "translated_file_url"
  | "choice_image"
  | "result"
  | "audio_url"
  | "raw_audio_url";

export interface TaskArtifactUrl {
  url: string;
  format?: string;
  /** Internal source of this occurrence. Public task output omits it. */
  source?: TaskArtifactSource;
}

export const VIDEO_FORMATS: ReadonlySet<string> = new Set([
  "mp4",
  "mov",
  "webm",
  "m4v",
  "avi",
  "mkv",
]);

/** Video format from a known URL extension, defaulting to mp4. */
export function videoFormatFromUrl(url: string | undefined): string {
  const format = formatFromUrl(url);
  return format && VIDEO_FORMATS.has(format) ? format : "mp4";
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

/** Top-level video fields with output_video_url before video_url. */
export function orderedVideoFields(
  output: DashScopeTaskResponse["output"],
): Array<string | undefined> {
  return [output.output_video_url, output.video_url];
}

function knownNonVideoUrls(output: DashScopeTaskResponse["output"]): Set<string> {
  const urls = new Set<string>();
  if (output.image_url) urls.add(output.image_url);
  if (output.audio_url) urls.add(output.audio_url);
  if (output.raw_audio_url) urls.add(output.raw_audio_url);
  if (output.Data?.TranslatedFileUrl) urls.add(output.Data.TranslatedFileUrl);
  for (const choice of output.choices ?? []) {
    for (const item of choice.message?.content ?? []) {
      if (item.image) urls.add(item.image);
    }
  }
  return urls;
}

function isVideoResultUrlWithSources(url: string, nonVideoUrls: ReadonlySet<string>): boolean {
  if (nonVideoUrls.has(url)) return false;
  const format = formatFromUrl(url);
  return format === undefined || VIDEO_FORMATS.has(format);
}

/** Classify a results[] URL as video, excluding known covers and translations by address. */
export function isVideoResultUrl(url: string, output?: DashScopeTaskResponse["output"]): boolean {
  return isVideoResultUrlWithSources(url, output ? knownNonVideoUrls(output) : new Set<string>());
}

/** All distinct video URLs on a task snapshot, with output_video_url first (O7). */
export function taskVideoUrls(output: DashScopeTaskResponse["output"]): string[] {
  const nonVideoUrls = knownNonVideoUrls(output);
  const urls = [
    ...orderedVideoFields(output),
    ...(output.results ?? [])
      .map((result) => result.url)
      .filter(
        (url): url is string =>
          typeof url === "string" && isVideoResultUrlWithSources(url, nonVideoUrls),
      ),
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
  pushOccurrence(items, outputVideoUrl, "output_video_url", videoFormatFromUrl(outputVideoUrl));
  pushOccurrence(items, videoUrl, "video_url", videoFormatFromUrl(videoUrl));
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
  // Append music URLs after existing sources so mixed video/image indexes stay stable.
  pushOccurrence(
    items,
    output.audio_url,
    "audio_url",
    formatFromUrl(output.audio_url ?? "") ?? "mp3",
  );
  pushOccurrence(
    items,
    output.raw_audio_url,
    "raw_audio_url",
    formatFromUrl(output.raw_audio_url ?? "") ?? "wav",
  );
  return items;
}

export interface TaskArtifactGroup {
  index: number;
  artifact: TaskArtifactUrl;
  /** True when every occurrence of this URL is a failed translation. */
  failedTranslationOnly: boolean;
}

/** Prefer a dedicated source over a generic results[] occurrence of the same URL. */
function selectTaskArtifactMetadata(
  occurrences: readonly TaskArtifactUrl[],
  translationFailed: boolean,
): TaskArtifactUrl {
  const usable = translationFailed
    ? occurrences.filter((item) => item.source !== "translated_file_url")
    : occurrences;
  const candidates = usable.length > 0 ? usable : occurrences;
  return (
    candidates.find((item) => item.source !== undefined && item.source !== "result") ??
    candidates[0]!
  );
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
    } else {
      const occurrences = [occurrence];
      byUrl.set(occurrence.url, occurrences);
      groups.push(occurrences);
    }
  }

  // One additional linear scan per snapshot, never once per group.
  const videoUrls = new Set(taskVideoUrls(output));

  return groups.map((occurrences, index) => {
    const representative = selectTaskArtifactMetadata(occurrences, translationFailed);
    const failedTranslationOnly =
      translationFailed && occurrences.every((item) => item.source === "translated_file_url");
    const artifact =
      representative.source === "result" &&
      representative.format === undefined &&
      videoUrls.has(representative.url)
        ? { ...representative, format: "mp4" }
        : representative;

    return { index, artifact, failedTranslationOnly };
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

const IMAGE_FORMATS: ReadonlySet<string> = new Set(["png", "jpg", "jpeg", "webp"]);

/** Default download directory for a collected task artifact or a direct URL. */
export function taskArtifactSubDir(artifact: {
  format?: string;
  source?: TaskArtifactSource;
}): string {
  if (artifact.source === "audio_url" || artifact.source === "raw_audio_url") return "music";
  const format = artifact.format;
  if (format && VIDEO_FORMATS.has(format)) return "videos";
  if (format && IMAGE_FORMATS.has(format)) return "images";
  if (format === "wav" || format === "mp3" || format === "pcm") return "speech";
  return "translations";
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
