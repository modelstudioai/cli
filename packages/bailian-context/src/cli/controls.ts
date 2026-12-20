import { lstatSync, readFileSync } from "node:fs";
import { ArchiveControlsSchema, ContextError, type ArchiveControls } from "../shared/index.ts";

export const controlFlags = [
  "wiki",
  "daily",
  "facts",
  "skill-review",
  "backfill",
  "sensitive-file",
  "cloud-limit-fen",
  "reserve-fen",
];
export function parseControls(
  flags: Record<string, unknown>,
  argv: string[],
): ArchiveControls | undefined {
  const patch: Record<string, unknown> = {};
  for (const name of controlFlags) {
    if (!(name in flags)) continue;
    const value = flags[name];
    if (
      typeof value !== "string" ||
      !value ||
      argv.filter((v) => v.split("=")[0] === "--" + name).length !== 1
    )
      throw new ContextError("INVALID_INPUT", "请为 --" + name + " 指定唯一值", 400);
    if (name === "sensitive-file") {
      try {
        if (value === "off") patch.sensitiveTerms = [];
        else {
          const stat = lstatSync(value);
          if (!stat.isFile() || stat.size > 65536) throw Error();
          patch.sensitiveTerms = JSON.parse(readFileSync(value, "utf8"));
        }
      } catch {
        throw new ContextError(
          "INVALID_INPUT",
          "敏感词文件须为本地 JSON 字符串数组，最大 64 KiB",
          400,
        );
      }
    } else if (name === "cloud-limit-fen" || name === "reserve-fen") {
      patch[name === "reserve-fen" ? "reserveFen" : "cloudLimitFen"] =
        name === "cloud-limit-fen" && value === "off"
          ? null
          : /^(?:0|[1-9]\d{0,8})$/u.test(value)
            ? Number(value)
            : NaN;
    } else patch[name === "skill-review" ? "skillReview" : name] = value;
  }
  if (!Object.keys(patch).length) return;
  const result = ArchiveControlsSchema.safeParse(patch);
  if (!result.success)
    throw new ContextError("INVALID_INPUT", "归档偏好无效，请检查开关、金额或敏感词格式", 400);
  return result.data;
}
