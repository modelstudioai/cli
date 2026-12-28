/**
 * Terminal line helpers shared by the doctor live regions (thinking window
 * and plan board): display-width aware truncation keeps every rendered line
 * to a single visual row, so erasing "the last K written lines" is exact and
 * scroll-safe as long as K fits the screen.
 */

/** Terminal display width: CJK/fullwidth glyphs occupy two columns. */
export function charWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  const wide =
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x20000 && code <= 0x3fffd);
  return wide ? 2 : 1;
}

/** Clamp one line to a single visual terminal line, marking cuts with … */
export function truncateToWidth(text: string, maxWidth: number): string {
  let width = 0;
  let end = 0;
  for (const char of text) {
    const next = width + charWidth(char);
    if (next > maxWidth) break;
    width = next;
    end += char.length;
  }
  return end < text.length ? `${text.slice(0, end)}…` : text;
}

/** ANSI: move up K lines and clear to end of screen (K must be > 0). */
export function eraseLines(count: number): string {
  return count > 0 ? `\x1b[${count}A\x1b[0J` : "";
}
