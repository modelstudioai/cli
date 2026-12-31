import { tokenizeText } from "../store/bm25-index.ts";
import { digest } from "./store.ts";

// A restriction is a search/use directive, not a statement about a failure
// or a constraint on the wording of the final answer.
const directive =
  /(?:禁止|切勿|不要|不得|不能|不允许|不许|严禁|无需|别|勿|不)(?:再|去|用来)?(?:检索|搜索|查询|查找|查阅|查(?!看不到)|搜|使用|采用|参考|引用|调用|读取|访问|用(?!户|担心|考虑|解释|输出|打印|回复|展示|复述|回答))|(?<!无法|不能|未能|尚未|已|未)排除(?!故障|错误|问题|法|不了)|\b(?:exclude|(?:never|do not|don't|must not)\s+(?:search(?: for)?|look up|retrieve|use|include|consult))\b/iu;
const quoted = /[【「『“"'《]([^】」』”"'》]+)[】」』”"'》]/gu;
const filler =
  /^(?:请|也|且|并|但|或|再|只|帮我|麻烦|给我|只查|查询|检索|搜索|查|搜|please|search|for|and|or|\s|\p{P})+$/iu;

function fragments(text: string) {
  return tokenizeText(text.normalize("NFKC")).filter((word) => word.length > 1);
}

export function queryBoundary(raw: string, inherited: string[] = []) {
  const excluded = new Set<string>();
  const hashes = new Set(inherited);
  const allowed: string[] = [];
  if (directive.test(raw)) {
    const clauses = raw.replace(quoted, (value) => value.replace(/[,，;；。！？!?\n]/gu, " "));
    for (const clause of clauses.split(
      /[,，;；。！？!?\n]|(?=但(?:可以|允许|只)|只(?:查|搜|检索)|改查|(?:而|可以)(?:查|搜|检索)|\bbut\s+)/iu,
    )) {
      const match = directive.exec(clause);
      if (!match || /(?:并非|不是|是否|为何|为什么)$/u.test(clause.slice(0, match.index))) {
        allowed.push(clause);
        continue;
      }
      const before = clause.slice(0, match.index).trim();
      const after = clause
        .slice(match.index + match[0].length)
        .replace(
          /^(?:(?:或|和|也|且|并)?(?:禁止|不要|不|勿)?(?:复述|输出|写出|写|展示|泄露|使用|引用|搜索|检索)|以下|内容为|[:：\s])+/u,
          "",
        )
        .trim();
      const suffix = !after || filler.test(after) || /^(?:了|即可|就行|为准)$/u.test(after);
      const target = suffix ? before : after;
      if (!suffix && before && !filler.test(before) && !/[把将对]|\b(?:for|about)$/iu.test(before))
        allowed.push(before);
      const values = Array.from(target.matchAll(quoted), (part) => part[1]);
      for (const value of [
        ...values,
        ...target.split(/[、/|]|\s+(?:and|or|和|与|以及)\s+|以及/iu),
      ]) {
        if (value.trim()) {
          for (const word of fragments(value)) hashes.add(digest(word));
          excluded.add(value.trim().normalize("NFKC").toLowerCase());
        }
      }
      if (!target || filler.test(target)) excluded.add("*");
    }
  }
  for (const value of excluded) {
    for (const word of [value, ...fragments(value)]) hashes.add(digest(word));
  }
  const restricted = hashes.size > 0;
  const blocked = (text: string) => {
    if (!restricted) return false;
    const normalized = text.normalize("NFKC").toLowerCase();
    return (
      [...excluded].some((value) => normalized.includes(value)) ||
      [...fragments(text), ...fragments(normalized)].some((word) => hashes.has(digest(word)))
    );
  };
  let prompt = excluded.size ? allowed.join(" ").trim() : raw;
  if (restricted) {
    prompt = prompt
      .replace(/[a-z0-9_.-]+|\p{Script=Han}+/giu, (word) => (blocked(word) ? " " : word))
      .trim();
    if (filler.test(prompt) || blocked(prompt) || hashes.has(digest("*"))) prompt = "";
  }
  return { prompt, blocked, restricted, hashes: [...hashes] };
}
