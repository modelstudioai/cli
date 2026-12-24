import {
  bindingIssue,
  changeDirection,
  matchesPeriod,
  totalWords,
  verifiedProse,
} from "./claims.ts";
import { stripVTControlCharacters } from "node:util";
import type { preparePrompt, Evidence } from "./prompt.ts";
import { format } from "./report.ts";

type Prompt = ReturnType<typeof preparePrompt>;
type Finding = { text: string; evidence: string[]; source?: "scope" };
const unsupported =
  /新接入|新上线|新激活|首次使用|新引入|新增模型|计费异常|免费额度|涨价|降价|单价|调价|费率|折扣|优惠|抵扣|实付|new(?:ly)? (?:activated|launched|model|integrat)|first[- ]ever|free (?:tier|quota)|pric(?:e|ing)|unit cost|discount|tariff|actual payment/i;
const uncertain =
  /无法|不能|不足以|缺[少乏]|未提供|不确定|尚不清楚|没有.{0,6}证据|cannot|can't|unknown|unavailable|not (?:available|provided|possible)|no evidence|insufficient|unable to/i;

function matchesValue(match: RegExpMatchArray, row: Evidence[string], text: string) {
  const token = match[0].trim();
  if (/^\d{4}-/.test(token)) return row.date === token;
  const amount = Number.parseFloat(token.replaceAll(",", ""));
  let fields: string[] = [];
  if (/[%％]$/.test(token)) fields = ["sharePercent", "changePercent"];
  else if (
    /(?:元|CNY|USD)$/i.test(token) &&
    row.currency === (token.endsWith("元") ? "CNY" : token.slice(-3).toUpperCase())
  )
    fields = ["current", "previous", "amount", "delta", "budget", "budgetRemaining"];
  else if (
    (/次$|calls?$/i.test(token) && row.code === "MODEL_USAGE_CALL_COUNT") ||
    (/秒$|seconds?$/i.test(token) && row.code === "MEDIA_DURATION") ||
    (/tokens?$/i.test(token) && row.code === "TOKEN")
  )
    fields = ["current", "previous", "value", "perCall", "previousPerCall", "delta"];
  const change = fields.includes("changePercent") ? "changePercent" : "delta";
  const direction = changeDirection(text.slice(0, match.index), change);
  if (direction && fields.includes(change)) fields = [change];
  return fields.some((key) => {
    if (!matchesPeriod(text, row, key, text.match(/\d{4}-\d\d-\d\d/)?.[0])) return false;
    const value = row[key];
    if (typeof value !== "number" || direction * value < 0) return false;
    const expected = direction < 0 ? Math.abs(value) : value;
    return expected === amount || Number(format(expected).replaceAll(",", "")) === amount;
  });
}

// A reference can validate a value or alias, not prove business causes.
function supported(text: string, rows: Evidence[string][]) {
  if (
    text.split(/[。！？!?\n；;,，]/).some((part) => unsupported.test(part) && !uncertain.test(part))
  )
    return false;
  const labels: string[] = text.match(/\b(?:M\d+|Group \d+)\b/g) ?? [];
  if (
    !labels.every((name) =>
      rows.some(
        (item) =>
          item.name === name ||
          item.largestMatchedIncrease === name ||
          item.largestMatchedDecrease === name,
      ),
    )
  )
    return false;
  const attributesGrowth =
    /增量.{0,6}(主要|集中|来自|贡献|拉动|驱动)|(?:增长|上涨).{0,5}(?:主要|来自|贡献|拉动|驱动)|增幅最大|主要增量|dr(?:ove|iven).{0,10}growth|growth.{0,15}(?:from|by|concentrated)/i;
  if (
    labels.length &&
    attributesGrowth.test(text) &&
    !labels.some((name) =>
      rows.some(
        (row) =>
          (row.name === name && typeof row.delta === "number" && row.delta > 0) ||
          row.largestMatchedIncrease === name,
      ),
    )
  )
    return false;
  if (/增幅最大|增速最快|fastest growth|largest percentage/i.test(text)) return false;
  const plain = text.replace(/\b(?:M\d+|Group \d+)\b/g, "");
  if (/[{}]|https?:\/\/|\x60{3}|\bF\d+\b/i.test(plain)) return false;
  const tokens = plain.matchAll(
    /\d{4}-\d\d-\d\d|[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*(?:[%％]|元|CNY|USD|秒|次|tokens?|seconds?|calls?)?/gi,
  );
  return [...tokens].every((raw) =>
    rows.some(
      (item) =>
        (!labels.length || labels.includes(String(item.name))) && matchesValue(raw, item, plain),
    ),
  );
}

// A bill total and a named group are distinct subjects even with only one alias.
// Usage summaries can identify the largest increase by alias, so those rows
// remain eligible for a single-subject usage claim.
// Reject an ambiguous list as a whole rather than guessing a positional mapping.
function resolveSentence(
  sentence: string,
  rows: Evidence[string][],
  evidence: Evidence,
  ids: string[],
) {
  if (bindingIssue(sentence, evidence)) return "";
  const labels = new Set(sentence.match(/\b(?:M\d+|Group \d+)\b/g) ?? []);
  const hasBillTotal = rows.some((row) => row.kind === "bill" || row.kind === "bill-peak");
  if (!labels.size || (labels.size === 1 && !hasBillTotal))
    return resolveClaim(sentence, rows, evidence, ids);
  const pieces = sentence.split(/([，；;]|,(?!\d))/);
  const verified: string[] = [];
  let owner: string | undefined;
  let ambiguous = false;
  let amountSeen = false;
  for (const piece of pieces) {
    if (!piece) continue;
    const names = new Set(piece.match(/\b(?:M\d+|Group \d+)\b/g) ?? []);
    const numeric = /\d/.test(piece.replace(/\b(?:M\d+|Group \d+)\b/g, ""));
    // An introductory total has no owner. Subsequent modifiers such as
    // "up by ..." remain bound to the last explicitly named subject.
    if (names.size) {
      amountSeen = false;
      owner = [...names][0];
      ambiguous = names.size > 1;
    } else if (hasBillTotal && amountSeen && totalWords.test(piece)) {
      owner = undefined;
      ambiguous = false;
    }
    if (numeric) {
      if (ambiguous || /分别|respectively/i.test(piece)) return "";
      const scopedIds = ids.filter((id) => evidence[id]?.name === owner);
      const verifiedClaim = resolveClaim(
        piece,
        scopedIds.map((id) => evidence[id]!),
        evidence,
        scopedIds,
      );
      if (!verifiedClaim) return "";
      amountSeen = true;
      verified.push(verifiedClaim);
    } else {
      if (!supported(piece, rows)) return "";
      verified.push(piece);
    }
  }
  return verified.join("");
}

function resolveClaim(
  sentence: string,
  rows: Evidence[string][],
  evidence: Evidence,
  ids: string[],
) {
  const placeholder = /\{(F\d+)\.([A-Za-z]+)\}/g;
  if (!supported(sentence.replace(placeholder, ""), rows)) return "";
  const names = new Set(sentence.match(/\b(?:M\d+|Group \d+)\b/g) ?? []);
  const dated = /\{F\d+\.date\}|\d{4}-\d{2}-\d{2}/.test(sentence);
  const resolved = sentence.replace(
    placeholder,
    (original, id: string, field: string, offset: number) => {
      const row = evidence[id];
      if (!row || !ids.includes(id) || !Object.hasOwn(row, field)) return original;
      const value = row[field];
      const suffix = sentence.slice(offset + original.length).trimStart();
      if (/^[%％]/.test(suffix) && !field.endsWith("Percent")) return original;
      if (row.name && names.size === 1 && !names.has(String(row.name))) return original;
      if (
        dated &&
        !row.date &&
        /^(current|previous|delta|perCall)$/.test(field) &&
        !/本期|上期|周期|整周|period|week/i.test(sentence)
      )
        return original;
      const currency = suffix.match(/^(元|CNY|USD)/)?.[1];
      if (
        currency &&
        (row.currency !== (currency === "元" ? "CNY" : currency) ||
          !/^(current|previous|delta|amount|budget|budgetRemaining)$/.test(field))
      )
        return original;
      if (
        /^(次|秒|tokens?\b|calls?\b|seconds?\b)/i.test(suffix) &&
        /(?:Factor|Percent)$/.test(field)
      )
        return original;
      if (/^(次|calls?\b)/i.test(suffix) && row.code !== "MODEL_USAGE_CALL_COUNT") return original;
      if (/^(秒|seconds?\b)/i.test(suffix) && row.code !== "MEDIA_DURATION") return original;
      if (/^(Token[s]?\b)/i.test(suffix) && row.code !== "TOKEN") return original;
      if (typeof value === "number") {
        return format(
          changeDirection(sentence.slice(0, offset), field) < 0 ? Math.abs(value) : value,
        );
      }
      return field === "date" && typeof value === "string" ? value : original;
    },
  );
  if (/[{}]/.test(resolved)) return "";
  return resolved;
}

export function readAdvice(content: string, prompt: Prompt) {
  const findings: Finding[] = [];
  const checks: string[] = [];
  let omitted = false;
  const clean = stripVTControlCharacters(content)
    .trim()
    .replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, "");
  let data: unknown;
  try {
    data = JSON.parse(clean);
  } catch {
    return { findings, checks, omitted };
  }
  if (!data || typeof data !== "object") return { findings, checks, omitted };
  if ("checks" in data && Array.isArray(data.checks))
    for (const code of data.checks)
      if (typeof code === "string" && !checks.includes(code)) checks.push(code);
  if ("findings" in data && Array.isArray(data.findings)) {
    for (const item of data.findings) {
      if (
        !item ||
        typeof item.text !== "string" ||
        !Array.isArray(item.evidence) ||
        !item.evidence.length
      ) {
        omitted = true;
        continue;
      }
      const ids: string[] = item.evidence;
      if (!ids.every((id) => typeof id === "string" && Object.hasOwn(prompt.evidence, id))) {
        omitted = true;
        continue;
      }
      const rows = ids.map((id) => prompt.evidence[id]!);
      const text = stripVTControlCharacters(item.text).replaceAll("**", "").trim();
      if (!text || text.length > 600 || /[\p{Cc}\p{Cf}]/u.test(text)) {
        omitted = true;
        continue;
      }
      const resolved = verifiedProse(
        text,
        (sentence) => resolveSentence(sentence, rows, prompt.evidence, ids),
        () => {
          omitted = true;
        },
      );
      if (resolved.trim())
        findings.push({ text: prompt.restore(resolved.trim()), evidence: [...new Set(ids)] });
      if (findings.length === 4) break;
    }
  }
  return { findings, checks, omitted };
}
