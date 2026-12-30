import { usage } from "./execution.ts";

export function keyInput(flags: { name?: string; description?: string }) {
  const name = (flags.name ?? "CLI").trim();
  const description = flags.description?.trim();
  if (!name || name.length > 128)
    usage("Use 1–128 characters for --name / 密钥名称需为 1–128 个字符");
  if (description && description.length > 200)
    usage("Limit --description to 200 characters / 密钥描述最多 200 个字符");
  return { name, description };
}
