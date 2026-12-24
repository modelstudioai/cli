import type { LocalizedText } from "bailian-cli-core";
import type { Localize } from "./checks.ts";

/**
 * A count as a number the platform actually stated.
 *
 * Several list endpoints omit `total` (or return it only on the first page).
 * Falling back to the row count and printing it as if it were the server's
 * total invents precision we do not have — the reader would conclude "3 rows
 * exist" when the truth is "3 rows were handed to us". When `total` is absent,
 * the label says so and stays a lower bound.
 */
export function serverCountLabelText(total: number | undefined, rowsRead: number): LocalizedText {
  if (typeof total === "number") return String(total);
  return {
    "en-US": `at least ${rowsRead}`,
    "zh-CN": `至少 ${rowsRead}`,
  };
}

export function serverCountLabel(
  total: number | undefined,
  rowsRead: number,
  localize: Localize,
): string {
  return localize(serverCountLabelText(total, rowsRead));
}
