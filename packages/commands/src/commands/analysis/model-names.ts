import { BailianError, ExitCode } from "bailian-cli-core";

export function replaceModels(task: string, known: Set<string>, alias: (model: string) => string) {
  const matched = new Set<string>();
  // Match once, longest first. A generated alias must never match another model.
  const lower = task.toLowerCase();
  const names = [...known]
    .filter((name) => lower.includes(name.toLowerCase()))
    .sort((left, right) => right.length - left.length);
  if (names.length) {
    const lookup = new Map(names.map((name) => [name.toLowerCase(), name]));
    const choices = names.map((name) => name.replace(/[.*+?^{}()|[\]\\$]/g, "\\$&"));
    task = task.replace(
      new RegExp("(?<![a-z0-9_-])(?:" + choices.join("|") + ")(?![a-z0-9_-]|[.][a-z0-9])", "gi"),
      (match) => {
        const name = known.has(match) ? match : lookup.get(match.toLowerCase())!;
        matched.add(name);
        return alias(name);
      },
    );
  }
  if (matched.size > 15)
    throw new BailianError(
      "Narrow the scope to 15 named models per question. / 每次请最多指定 15 个模型进行分析。",
      ExitCode.USAGE,
    );
  return task;
}
