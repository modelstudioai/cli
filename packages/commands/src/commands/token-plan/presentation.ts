import type { CommandContext } from "bailian-cli-core";
import { displayWidth, padEnd } from "bailian-cli-runtime";
import { stripVTControlCharacters } from "node:util";

export function translator(ctx: Pick<CommandContext, "localize">) {
  return (english: string, chinese: string) => ctx.localize({ "en-US": english, "zh-CN": chinese });
}

export function lines(...values: (string | false | undefined)[]) {
  return values.filter((value) => typeof value === "string").join("\n");
}

export function fields(rows: [string, string | number | null | undefined][]) {
  const width = Math.max(0, ...rows.map(([name]) => displayWidth(name)));
  return rows
    .map(([name, value]) => {
      const formatted =
        typeof value === "string"
          ? stripVTControlCharacters(value).replace(/\p{Cc}/gu, " ")
          : value;
      return "  " + padEnd(name, width) + "  " + (formatted ?? "—");
    })
    .join("\n");
}
