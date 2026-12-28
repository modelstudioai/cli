import type { Evidence } from "./prompt.ts";

const periodValue =
  /^(?:current|previous|delta|changePercent|factor|callFactor|perCallFactor|perCall|previousPerCall|perCallDelta|increaseAmount|decreaseAmount)$/;
// Only interpret a verb directly adjoining a signed change. Levels, shares
// and free-form explanations don't imply a direction by themselves.
export function changeDirection(prefix: string, field: string) {
  if (!/^(delta|changePercent|perCallDelta|increaseAmount|decreaseAmount)$/.test(field)) return 0;
  if (
    /(?:减少|下降|降低|下滑|回落|下跌)了?\s*$|\b(?:fell|decreased|dropped|declined|down)(?: by)?\s*$/i.test(
      prefix,
    )
  )
    return -1;
  if (
    /(?:增长|增加|上涨|上升|提高|提升)了?\s*$|\b(?:rose|increased|grew|up)(?: by)?\s*$/i.test(
      prefix,
    )
  )
    return 1;
  return 0;
}

const dayWords = /当天|当日|单日|这天|该日|峰值日|(?:that|same|peak|single) day|on the day/i;
const periodWords =
  /本周|本期|上期|上周|整周|全期|周期|(?:this|last|current|previous|whole) (?:week|period)|weekly/i;
export const totalWords =
  /^\s*(?:而|但)?(?:本期|本周)?(?:总费用|费用总额|总金额|账单总额|账单总计|总账单|全部模型合计|整体账单|总调用次数|总用量|(?:the )?(?:total|overall) (?:bill|usage|calls|cost|spend))/i;

// A summary can also hold an explicitly named growth leader. Only that
// leader's delta belongs to the model, never the summary's own total.
function ownerOf(row: Evidence[string], field: string) {
  if (field === "increaseAmount") return row.largestMatchedIncrease;
  if (field === "decreaseAmount") return row.largestMatchedDecrease;
  return row.name;
}

export function matchesPeriod(
  text: string,
  row: Evidence[string],
  field: string,
  day?: string,
  singleDay = false,
) {
  const period = periodWords.test(text);
  const daily = singleDay || dayWords.test(text) || Boolean(day);
  if ((periodValue.test(field) || (row.kind === "usage-group" && field === "value")) && daily)
    return false;
  if (row.date && field !== "sharePercent") {
    if (period && !daily) return false;
    if (day && day !== row.date) return false;
  }
  return true;
}

export function bindingIssue(value: string, evidence: Evidence) {
  for (const sentence of value.split(/[。！？!?；;\n]|\.(?=\s|$)/)) {
    let subject: string | undefined;
    let day: string | undefined;
    let singleDay = false;
    const pending = new Set<string>();
    let priorValue: { owner: unknown } | undefined;
    for (const part of sentence.split(/[，,、]/)) {
      // A name on its own can introduce the next clause, including a model’s own total.
      if (!pending.size && totalWords.test(part)) {
        subject = undefined;
        pending.clear();
      }
      const dates = [...part.matchAll(/\{(F\d+)\.date\}|\d{4}-\d\d-\d\d/g)].map((match) =>
        match[1] ? evidence[match[1]]?.date : match[0],
      );
      const period = periodWords.test(part);
      if (period) {
        day = undefined;
        singleDay = false;
      }
      if (dayWords.test(part)) singleDay = true;
      if (typeof dates[0] === "string") day = dates[0];
      const attribution = part.match(
        /^\s*(?:均|都|全部|全都|完全|均为|all\s+|entirely\s+)?(?:来自|属于|归属(?:于)?|对应|由|from|by|for|attributable to)\s*(M\d+|Group \d+)/i,
      );
      if (priorValue && attribution && attribution[1] !== priorValue.owner) return "subject";
      priorValue = undefined;
      for (const match of part.matchAll(/M\d+|Group \d+|\{(F\d+)\.([a-zA-Z]+)\}/g)) {
        if (!match[1]) {
          subject = match[0];
          pending.add(subject);
          continue;
        }
        const row = evidence[match[1]];
        const field = match[2]!;
        if (!row) return "reference";
        if (field === "date") {
          if (row.name && subject && subject !== row.name) return "subject";
          continue;
        }
        if (field.startsWith("budget")) continue;
        const amount = row[field];
        if (
          typeof amount === "number" &&
          changeDirection(part.slice(0, match.index), field) * amount < 0
        )
          return "direction";
        const owner = ownerOf(row, field);
        priorValue = { owner };
        if (pending.size > 1 || (subject && subject !== owner)) return "subject";
        pending.clear();
        const after = part.slice(match.index! + match[0].length);
        const trailing = after.match(
          /^[^{}]{0,16}?(?:来自|归属(?:于)?|由|属于|对应|from|by|for|attributable to)\s*(M\d+|Group \d+)/i,
        );
        if (trailing && trailing[1] !== owner) return "subject";
        if (!matchesPeriod(part, row, field, day, singleDay)) return "period";
      }
      // Plain (non-report) advice can also cite literal amounts; resolveClaim
      // verifies them against the selected rows and their units.
      if (pending.size === 1 && /\d/.test(part.replace(/M\d+|Group \d+|\{[^{}]+\}/g, ""))) {
        pending.clear();
      }
    }
  }
  return undefined;
}

// Preserve sentence boundaries when removing an unsupported subject. A following
// amount or pronoun can otherwise silently attach to the preceding model.
export function verifiedProse(
  text: string,
  resolve: (sentence: string) => string,
  onOmit?: () => void,
) {
  let missingContext = false;
  return text
    .split(/(?<=[。！？!?])|(?<=\.)(?=\s)/)
    .map((sentence) => {
      if (!sentence.trim()) return sentence;
      const independent = /\b(?:M\d+|Group \d+)\b/.test(sentence) || totalWords.test(sentence);
      const dependsOnSubject =
        /\{F\d+\.|\d|它|该模型|该项|其占|\b(?:it|its|they|their|this model)\b/i.test(sentence);
      if (missingContext && !independent && dependsOnSubject) return "";
      const kept = resolve(sentence);
      if (!kept) {
        missingContext = true;
        onOmit?.();
      } else if (independent) missingContext = false;
      return kept;
    })
    .join("")
    .trim();
}
