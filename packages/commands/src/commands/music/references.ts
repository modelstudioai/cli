import { statSync } from "node:fs";
import { extname } from "node:path";
import {
  audioFileToDataUri,
  BailianError,
  ExitCode,
  redactDataUri,
  type LocalizedText,
} from "bailian-cli-core";

interface Reference {
  url: string;
  tags?: string[];
  start_ms?: number;
  end_ms?: number;
}

const invalidReferences = {
  "en-US":
    "Provide 1–3 --audio values or a --ref-audios JSON array of 1–3 objects with url, optional tags (up to 3 of 10 characters each), and optional paired start_ms/end_ms (0 ≤ start < end).",
  "zh-CN":
    "请传 1～3 个 --audio，或用 --ref-audios 传 1～3 个对象组成的 JSON 数组。每项含 url，可含 tags（最多 3 个，每个最多 10 字符）和成对的 start_ms、end_ms（0 ≤ 起点 < 终点）。",
};
const invalidAudio = {
  "en-US": "Use an HTTP(S) URL, a local MP3/WAV file or a base64 audio Data URI (320 KB to 25 MB).",
  "zh-CN": "请提供 HTTP(S) 地址、本地 MP3/WAV 文件或 Base64 音频 Data URI（320 KB～25 MB）。",
};

function validReference(value: unknown): value is Reference {
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).some((key) => !["url", "tags", "start_ms", "end_ms"].includes(key))
  )
    return false;
  const { url, tags, start_ms, end_ms } = value as Reference;
  if (typeof url !== "string" || !url.trim()) return false;
  if (
    tags !== undefined &&
    (!Array.isArray(tags) ||
      tags.length > 3 ||
      tags.some((tag) => typeof tag !== "string" || !tag.trim() || Array.from(tag).length > 10))
  )
    return false;
  if (start_ms === undefined && end_ms === undefined) return true;
  return (
    start_ms !== undefined &&
    end_ms !== undefined &&
    Number.isSafeInteger(start_ms) &&
    Number.isSafeInteger(end_ms) &&
    start_ms >= 0 &&
    end_ms > start_ms
  );
}

export function parseReferences(flags: {
  audio?: string[];
  refAudios?: string;
}): Reference[] | undefined {
  if (flags.refAudios === undefined && !flags.audio) return [];
  if (flags.refAudios !== undefined && flags.audio) return undefined;
  let parsed: unknown;
  try {
    parsed =
      flags.refAudios !== undefined
        ? JSON.parse(flags.refAudios)
        : flags.audio?.map((url) => ({ url }));
  } catch {
    return undefined;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length < 1 ||
    parsed.length > 3 ||
    !parsed.every(validReference)
  )
    return undefined;
  return parsed;
}

function validSize(bytes: number) {
  return bytes >= 320 * 1024 && bytes <= 25 * 1024 * 1024;
}

export function validateReferences(flags: {
  out?: string;
  download?: string;
  audio?: string[];
  refAudios?: string;
}): LocalizedText | undefined {
  const refs = parseReferences(flags);
  if (!refs?.length) return invalidReferences;
  const destinationPath = flags.out || flags.download;
  const destination = destinationPath
    ? statSync(destinationPath, { throwIfNoEntry: false })
    : undefined;
  for (const { url } of refs) {
    if (/^https?:\/\//i.test(url)) {
      if (!URL.canParse(url)) return invalidAudio;
    } else if (/^data:/i.test(url)) {
      const match = /^data:audio\/(?:mpeg|mp3|wav|x-wav);base64,([a-z0-9+/]+={0,2})$/i.exec(url);
      if (!match || match[1]!.length % 4 || !validSize(Buffer.byteLength(match[1]!, "base64")))
        return invalidAudio;
    } else if (/^[a-z]+:\/\//i.test(url) || ![".mp3", ".wav"].includes(extname(url).toLowerCase()))
      return invalidAudio;
    else {
      const file = statSync(url);
      if (!file.isFile() || !validSize(file.size)) return invalidAudio;
      if (destination && destination.dev === file.dev && destination.ino === file.ino) {
        return {
          "en-US":
            "Choose a different --out/--download path to avoid overwriting an input audio file.",
          "zh-CN": "请为 --out/--download 指定其他路径，避免覆盖输入音频。",
        };
      }
    }
  }
  return undefined;
}

export function resolveAudio(
  url: string,
  dryRun: boolean,
  localize: (text: LocalizedText) => string,
): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (/^data:/i.test(url)) return dryRun ? redactDataUri(url) : url;
  const file = statSync(url);
  if (!file.isFile() || !validSize(file.size))
    throw new BailianError(localize(invalidAudio), ExitCode.USAGE);
  return dryRun ? "<local-file:pending-encode>" : audioFileToDataUri(url);
}
