import { BailianError, ExitCode, type LocalizedText } from "bailian-cli-core";

const OUTPUT_EXTENSION_BY_INPUT: Record<string, string> = {
  pdf: "pdf",
  docx: "docx",
  pptx: "pptx",
  xlsx: "xlsx",
  txt: "txt",
  html: "html",
  htm: "html",
  md: "md",
  markdown: "md",
  mdown: "md",
  mkd: "md",
  png: "jpg",
  jpg: "jpg",
  jpeg: "jpg",
  mp3: "mp3",
  wav: "mp3",
};

/** Concrete FileType / format_hint values (defensive; API usually returns modality). */
const OUTPUT_EXTENSION_BY_FILE_TYPE: Record<string, string> = {
  pdf: "pdf",
  docx: "docx",
  pptx: "pptx",
  xlsx: "xlsx",
  txt: "txt",
  html: "html",
  md: "md",
  markdown: "md",
  jpg: "jpg",
  jpeg: "jpg",
  png: "jpg",
  mp3: "mp3",
  wav: "mp3",
};

/** Official Data.FileType modality buckets — last-resort only. */
const OUTPUT_EXTENSION_BY_MODALITY: Record<string, string> = {
  document: "docx",
  image: "jpg",
  audio: "mp3",
};

/** Map a translation FileType or modality to a safe file extension. */
export function mapTranslationFileType(fileType: string | undefined): string | undefined {
  if (!fileType) return undefined;
  const key = fileType.toLowerCase();
  const fromFileType = Object.hasOwn(OUTPUT_EXTENSION_BY_FILE_TYPE, key)
    ? OUTPUT_EXTENSION_BY_FILE_TYPE[key]
    : undefined;
  if (typeof fromFileType === "string") return fromFileType;
  const fromModality = Object.hasOwn(OUTPUT_EXTENSION_BY_MODALITY, key)
    ? OUTPUT_EXTENSION_BY_MODALITY[key]
    : undefined;
  return typeof fromModality === "string" ? fromModality : undefined;
}

/** Resolve a translated file extension from input, format hint, then FileType. */
export function resolveOutputExtension(
  fileType: string | undefined,
  inputExtension: string | undefined,
  formatHint: string | undefined,
): string {
  // Prefer input format: API FileType is a modality (document/image/audio), not a suffix.
  if (inputExtension) {
    const mapped = Object.hasOwn(OUTPUT_EXTENSION_BY_INPUT, inputExtension)
      ? OUTPUT_EXTENSION_BY_INPUT[inputExtension]
      : undefined;
    if (typeof mapped === "string") return mapped;
  }
  if (formatHint) {
    const hint = formatHint.toLowerCase();
    const mapped =
      (Object.hasOwn(OUTPUT_EXTENSION_BY_INPUT, hint)
        ? OUTPUT_EXTENSION_BY_INPUT[hint]
        : undefined) ||
      (Object.hasOwn(OUTPUT_EXTENSION_BY_FILE_TYPE, hint)
        ? OUTPUT_EXTENSION_BY_FILE_TYPE[hint]
        : undefined) ||
      (Object.hasOwn(OUTPUT_EXTENSION_BY_MODALITY, hint)
        ? OUTPUT_EXTENSION_BY_MODALITY[hint]
        : undefined);
    if (typeof mapped === "string") return mapped;
  }
  return mapTranslationFileType(fileType) ?? "bin";
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

export function hasNonAscii(value: string): boolean {
  for (const char of value) {
    if ((char.codePointAt(0) ?? 0) > 0x7f) return true;
  }
  return false;
}

/** Parse repeatable `--term source=target` flags into source/target pairs. */
export function parseTermPairs(
  terms: string[] | undefined,
  localize: (text: LocalizedText) => string,
  options?: { allowEmptyTarget?: boolean },
): Array<{ source: string; target: string }> | undefined {
  if (terms === undefined) return undefined;
  const allowEmptyTarget = options?.allowEmptyTarget === true;
  const parsed: Array<{ source: string; target: string }> = [];
  for (const termValue of terms) {
    const equalsIndex = termValue.indexOf("=");
    const emptyTarget = equalsIndex === termValue.length - 1;
    if (equalsIndex <= 0 || (!allowEmptyTarget && emptyTarget)) {
      throw new BailianError(
        localize(
          allowEmptyTarget
            ? {
                "en-US": `Invalid --term "${termValue}". Use source=target (target may be empty).`,
                "zh-CN": `无效的 --term "${termValue}"。请使用 source=target（目标可为空白）。`,
              }
            : {
                "en-US": `Invalid --term "${termValue}". Use source=target with non-empty sides.`,
                "zh-CN": `无效的 --term "${termValue}"。请使用 source=target，且两侧均非空。`,
              },
        ),
        ExitCode.USAGE,
      );
    }
    parsed.push({
      source: termValue.slice(0, equalsIndex),
      target: termValue.slice(equalsIndex + 1),
    });
  }
  return parsed;
}
