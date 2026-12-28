/**
 * WAV (RIFF) header parsing — duration estimation for TTS training ZIPs.
 *
 * The Qwen-Audio-TTS guide sets a hard gate on total recording duration
 * (> 30 minutes per speaker) and soft advice on clip length, so the ZIP
 * validator estimates each clip's duration from its headers instead of
 * decoding audio: `RIFF`/`WAVE` magic, the `fmt ` chunk (format, byte rate)
 * and the `data` chunk size give `seconds = data_size / byte_rate` for PCM
 * data. Compressed or truncated headers are skipped and surfaced as a single
 * aggregate warning — the estimate is advisory, the server is the authority.
 *
 * Pure functions only (testable without a ZIP); archive access lives in
 * `../zip.ts`.
 */

/** Soft threshold below which a clip is flagged as suspiciously short. */
export const WAV_SHORT_CLIP_SECONDS = 1;

export interface WavHeaderParse {
  /** Duration in seconds derived from the `data` chunk size and byte rate. */
  seconds: number;
  /** Sample rate in Hz (from the `fmt ` chunk). */
  sampleRate: number;
  /** Bits per sample (from the `fmt ` chunk); PCM is 16 typically. */
  bitsPerSample: number;
  /** Channel count (from the `fmt ` chunk). */
  channels: number;
}

/**
 * Parse the duration out of the first bytes of a WAV file (the RIFF header
 * plus its chunk list). Returns `undefined` when the buffer is not a PCM WAV
 * with a usable `fmt ` + `data` header pair — callers treat this as "unknown"
 * rather than invalid (a compressed WAV is still valid audio).
 */
export function parseWavHeader(head: Buffer): WavHeaderParse | undefined {
  if (head.length < 12) return undefined;
  if (head.toString("latin1", 0, 4) !== "RIFF") return undefined;
  if (head.toString("latin1", 8, 12) !== "WAVE") return undefined;

  let format: number | undefined;
  let channels: number | undefined;
  let sampleRate: number | undefined;
  let byteRate: number | undefined;
  let bitsPerSample: number | undefined;
  let offset = 12;
  while (offset + 8 <= head.length) {
    const chunkId = head.toString("latin1", offset, offset + 4);
    const chunkSize = head.readUInt32LE(offset + 4);
    if (chunkId === "fmt ") {
      // Standard PCM fmt chunk: 16 bytes after the 8-byte chunk header.
      if (offset + 8 + 16 > head.length) return undefined;
      format = head.readUInt16LE(offset + 8);
      channels = head.readUInt16LE(offset + 10);
      sampleRate = head.readUInt32LE(offset + 12);
      byteRate = head.readUInt32LE(offset + 16);
      bitsPerSample = head.readUInt16LE(offset + 22);
    } else if (chunkId === "data") {
      if (format === undefined || byteRate === undefined || byteRate <= 0) return undefined;
      // PCM only: compressed formats (format != 1) cannot be estimated from
      // the byte rate and are reported as unparsed by the caller.
      if (format !== 1) return undefined;
      if (chunkSize <= 0) return undefined;
      return {
        seconds: chunkSize / byteRate,
        sampleRate: sampleRate ?? 0,
        bitsPerSample: bitsPerSample ?? 0,
        channels: channels ?? 0,
      };
    }
    // Chunks are word-aligned: odd sizes carry one padding byte.
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return undefined;
}

/** True when the duration estimate is below the soft 1-second threshold. */
export function isShortWavClip(parse: WavHeaderParse): boolean {
  return parse.seconds < WAV_SHORT_CLIP_SECONDS;
}
