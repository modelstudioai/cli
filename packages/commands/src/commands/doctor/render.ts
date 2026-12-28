import {
  DoctorReason,
  DoctorStatus,
  doctorChecks,
  formatCommand,
  getAgentTargets,
  type DoctorCheckResult,
  type DoctorReport,
  type DoctorSubcheck,
  type DoctorReason as DoctorReasonType,
  type DoctorStatus as DoctorStatusType,
  type Identity,
  type LocalizedText,
} from "bailian-cli-core";
import { displayWidth, padEnd } from "bailian-cli-runtime";
import { shortenPath } from "./checks.ts";

export type Localize = (text: LocalizedText) => string;
type Tone = "green" | "yellow" | "red" | "dim" | "bold";

/**
 * Status markers are one display column each, chosen from Unicode data rather
 * than taste — the column only holds:
 *
 * - `✓` U+2713 and `✗` U+2717: East_Asian_Width=Neutral and not Emoji at all.
 * - `⚠` U+26A0: East_Asian_Width=Neutral and Emoji, but *without*
 *   Emoji_Presentation, so its default presentation is the 1-cell text glyph.
 * - `?` U+003F for "no verdict": ASCII, always one cell.
 *
 * Deliberately excluded from this column: `○` U+25CB, `↑` U+2191, `·` U+00B7 and
 * `…` U+2026 are East_Asian_Width=Ambiguous — a terminal configured to render
 * ambiguous characters as wide turns them into two cells and shifts every row
 * below. `✅` / `❌` / `✖` carry Emoji or Emoji_Presentation and land on the
 * 2-cell colour-emoji path. A localized word tag (`通过`) is worse still: two
 * full-width characters, and the column drifts by locale.
 */
const STATUS_TAG: Record<DoctorStatusType, string> = {
  [DoctorStatus.Pass]: "\u2713",
  [DoctorStatus.Warn]: "\u26a0",
  [DoctorStatus.Fail]: "\u2717",
  [DoctorStatus.Unknown]: "?",
};

const STATUS_TONE: Record<DoctorStatusType, Tone> = {
  [DoctorStatus.Pass]: "green",
  [DoctorStatus.Warn]: "yellow",
  [DoctorStatus.Fail]: "red",
  [DoctorStatus.Unknown]: "dim",
};

const STATUS_WORD: Record<DoctorStatusType, LocalizedText> = {
  [DoctorStatus.Pass]: { "en-US": "ok", "zh-CN": "通过" },
  [DoctorStatus.Warn]: { "en-US": "warn", "zh-CN": "警告" },
  [DoctorStatus.Fail]: { "en-US": "fail", "zh-CN": "失败" },
  [DoctorStatus.Unknown]: { "en-US": "unknown", "zh-CN": "无法判定" },
};

const REASON_WORD: Record<DoctorReasonType, LocalizedText> = {
  // Product wording: avoid "not run" / 「未运行」 which reads like a bug.
  [DoctorReason.NotRun]: {
    "en-US": "not verified",
    "zh-CN": "未能核验",
  },
  [DoctorReason.NotApplicable]: {
    "en-US": "not checked",
    "zh-CN": "本次不检查",
  },
  [DoctorReason.NoPermission]: { "en-US": "no permission", "zh-CN": "无权查看" },
  [DoctorReason.Timeout]: { "en-US": "timeout", "zh-CN": "超时" },
  [DoctorReason.NoData]: { "en-US": "no data", "zh-CN": "无数据" },
  [DoctorReason.Inconclusive]: { "en-US": "inconclusive", "zh-CN": "证据不足" },
  [DoctorReason.Unverified]: { "en-US": "unverified", "zh-CN": "未验证" },
};

const SECTION_WORD: Record<string, LocalizedText> = {
  install: { "en-US": "Install", "zh-CN": "安装" },
  environment: { "en-US": "Environment", "zh-CN": "运行环境" },
  credentials: { "en-US": "Credentials", "zh-CN": "凭证" },
  access: { "en-US": "Access", "zh-CN": "接入" },
  account: { "en-US": "Account", "zh-CN": "账号" },
  resource: { "en-US": "Resource", "zh-CN": "资源" },
};

const LABELS = {
  title: { "en-US": "Bailian CLI doctor", "zh-CN": "百炼 CLI 体检" },
  offline: { "en-US": "offline", "zh-CN": "离线" },
  online: { "en-US": "online", "zh-CN": "联网" },
  notVerified: { "en-US": "Still open", "zh-CN": "仍待核验" },
  fix: { "en-US": "Fix", "zh-CN": "修复" },
  // An `unknown` row was never judged, so its suggestion is a next step to get
  // an answer elsewhere — calling that "Fix" implies the row found something
  // broken, which is exactly the signal the status was built to avoid.
  nextStep: { "en-US": "Next", "zh-CN": "下一步" },
  more: { "en-US": "more", "zh-CN": "项" },
  allClear: { "en-US": "No issue found", "zh-CN": "未发现需要处理的问题" },
  noOnlineVerdict: { "en-US": "No online verdict", "zh-CN": "联网检查未得出结论" },
  verifiedClear: {
    "en-US": "No issues in verified checks",
    "zh-CN": "已核验项未发现异常",
  },
  onlinePassed: { "en-US": "Online checks passed", "zh-CN": "联网检查通过" },
  issuesFound: { "en-US": "issue(s) to handle", "zh-CN": "项待处理" },
  checks: { "en-US": "Checks", "zh-CN": "检查项" },
  localOnly: {
    "en-US": "configured locally · not verified online",
    "zh-CN": "本地已配置 · 未联网核验",
  },
  openGaps: {
    "en-US": "still open",
    "zh-CN": "项仍待核验",
  },
} satisfies Record<string, LocalizedText>;

const TAG_WIDTH = 2; // marker + separating space
const CHECK_INDENT = 2;
const DETAIL_INDENT = 6;
const MIN_NAME_WIDTH = 8;
const MAX_NAME_WIDTH = 34;
const RULE_WIDTH = 60;
/** How many open-gap ids are listed before the list collapses. */
const MAX_NOT_VERIFIED_LINES = 8;
/** Collapse absolute path segments that remain after `~` substitution. */
const MAX_PATH_SEGMENT = 48;

export interface DoctorRenderMeta {
  /** Version of the running copy, without a leading `v`. */
  version: string;
  platform: string;
  arch: string;
}

export interface RenderOptions {
  localize: Localize;
  meta: DoctorRenderMeta;
  /** Tone painter; must degrade to identity when colour is off. */
  colorize: (text: string, tone: Tone) => string;
  /** Reserved; text report always lists every check uniformly. */
  verbose?: boolean;
  /** Terminal columns used to keep one fact per line; defaults to 80. */
  width?: number;
  /** Pre-formatted follow-up command hints (bin name resolved by the caller). */
  hints?: string[];
  /**
   * Product binary name, used to recognise a copyable command inside prose so
   * wrapping keeps it whole. Omitting it only loses that glue, never correctness.
   */
  binName?: string;
}

/** Middle-elide `text` to `maxWidth` display columns so a fact never wraps. */
function fitLine(text: string, maxWidth: number): string {
  if (maxWidth <= 1 || displayWidth(text) <= maxWidth) return text;
  const chars = Array.from(text);
  const budget = maxWidth - 1;
  const headBudget = Math.floor(budget / 2);
  const tailBudget = budget - headBudget;
  const head: string[] = [];
  let headWidth = 0;
  for (const char of chars) {
    const next = displayWidth(char);
    if (headWidth + next > headBudget) break;
    head.push(char);
    headWidth += next;
  }
  const tail: string[] = [];
  let tailWidth = 0;
  for (let index = chars.length - 1; index >= 0; index--) {
    const char = chars[index]!;
    const next = displayWidth(char);
    if (tailWidth + next > tailBudget) break;
    tail.unshift(char);
    tailWidth += next;
  }
  return `${head.join("")}\u2026${tail.join("")}`;
}

/**
 * Neutralise control characters in text we did not author.
 *
 * Headlines, evidence and suggestions carry verbatim server messages (the error
 * contract forbids rewriting them), file paths from the user's machine, and host
 * ids. An ESC / BEL / CR in that payload would move the cursor or repaint a line,
 * letting a remote message forge extra doctor rows or recolour a verdict. The JSON
 * contract keeps the original string; only the terminal view is sanitised.
 *
 * Line breaks and tabs are made visible before layout so external text cannot
 * create unindented rows or move content into another column. Everything else in
 * the C0 range, the DEL byte, and the C1 range becomes a single `?`.
 */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu;

export function sanitizeTerminalText(text: string): string {
  return text
    .replace(/\r\n|[\r\n\u2028\u2029]/gu, "\\n")
    .replace(/\t/gu, "\\t")
    .replace(CONTROL_CHARS, "?");
}

/**
 * Shorten home-relative paths and middle-elide remaining long path-like atoms so
 * triage lines stay readable without changing the JSON evidence contract.
 */
function displayText(text: string): string {
  const withHome = shortenPath(sanitizeTerminalText(text));
  return withHome.replace(/(~|\/)[^\s，。；：]+/g, (segment) => {
    if (displayWidth(segment) <= MAX_PATH_SEGMENT) return segment;
    return fitLine(segment, MAX_PATH_SEGMENT);
  });
}

interface TextAtom {
  text: string;
  /** True when the source had a space before this atom, so wrapping never invents one. */
  spaced: boolean;
  width: number;
  /**
   * A copyable command glued into one atom: it may overflow the line, but it must
   * never be split or elided, because a pasted half-command fails in the shell.
   */
  keepWhole?: boolean;
}

const FLAG_ATOM = /^-{1,2}[A-Za-z0-9]/;
const PLAIN_WORD = /^[a-z][a-z0-9_+-]*$/;
const COMMAND_SYNTAX = /[<>=/@%+.,[\]{}|~]/;
/** Command paths in this CLI are at most three words deep (`managed-agent session get`). */
const MAX_COMMAND_WORDS = 3;
/** A clause mark is prose, never part of the command, so it ends the run. */
const CLAUSE_PUNCTUATION = /[.,;:!?"']+$/;
/**
 * Words that can follow a command in English prose ("re-run bl doctor to confirm").
 * None of them is a subcommand name or an argument value in any generated advice
 * string, so stopping here cannot cut a real command short; command-shaped verbs
 * that the product map does use (`run`, `use`, `get`, `check`, `set`) stay allowed.
 */
const PROSE_CONNECTIVES = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "before",
  "but",
  "by",
  "for",
  "from",
  "how",
  "if",
  "in",
  "is",
  "it",
  "its",
  "no",
  "not",
  "of",
  "on",
  "or",
  "our",
  "please",
  "so",
  "that",
  "the",
  "then",
  "this",
  "to",
  "when",
  "which",
  "will",
  "with",
  "you",
  "your",
]);

/**
 * Glue a suggested command into a single unbreakable atom.
 *
 * Doctor advice embeds commands in prose ("run bl workspace list to check"), and the
 * greedy wrapper would happily break between the subcommand and its flags — the user
 * then copies half a command. The run starts at the bin name and continues over flags,
 * their values, placeholders, quoted arguments and up to {@link MAX_COMMAND_WORDS}
 * subcommand words. Sentence punctuation is left outside the run, and English
 * connectives end it, so the glued text is always exactly the pasteable command. The
 * bin name never starts a run when it is quoted as a word (`` `bl` binaries on PATH ``),
 * because that atom carries the backticks.
 */
function joinCommandRuns(atoms: TextAtom[], binName: string): TextAtom[] {
  const merged: TextAtom[] = [];
  for (let index = 0; index < atoms.length; index++) {
    const atom = atoms[index]!;
    if (atom.text !== binName) {
      merged.push(atom);
      continue;
    }
    let text = atom.text;
    let width = atom.width;
    let words = 0;
    let afterFlag = false;
    let cursor = index + 1;
    let clauseTail: TextAtom | null = null;
    for (; cursor < atoms.length; cursor++) {
      const next = atoms[cursor]!;
      if (!next.spaced) break;
      const token = next.text.replace(CLAUSE_PUNCTUATION, "");
      if (!token) break;
      const isFlag = FLAG_ATOM.test(token);
      const quoted = /^['"]/.test(token);
      const plain = PLAIN_WORD.test(token);
      const allowed =
        !PROSE_CONNECTIVES.has(token) &&
        (isFlag ||
          quoted ||
          afterFlag ||
          (plain && words < MAX_COMMAND_WORDS) ||
          (!plain && COMMAND_SYNTAX.test(token)));
      if (!allowed) break;
      text = `${text} ${token}`;
      width += 1 + displayWidth(token);
      if (plain) words += 1;
      // A flag keeps exactly the following token as its value, whatever it looks like.
      afterFlag = isFlag;
      if (token !== next.text) {
        clauseTail = {
          text: next.text.slice(token.length),
          spaced: false,
          width: next.width - displayWidth(token),
        };
        break;
      }
      // An opening quote without a closing one means the value was split by a space.
      if (quoted && !/['"]$/.test(token)) {
        const closer = atoms[cursor + 1];
        if (!closer || !closer.spaced || !/['"]$/.test(closer.text)) break;
        cursor += 1;
        text = `${text} ${closer.text}`;
        width += 1 + closer.width;
        afterFlag = false;
      }
    }
    if (cursor === index + 1) {
      merged.push(atom);
      continue;
    }
    merged.push({ text, spaced: atom.spaced, width, keepWhole: true });
    if (clauseTail) merged.push(clauseTail);
    index = clauseTail ? cursor : cursor - 1;
  }
  return merged;
}

/**
 * Split into wrap atoms: a wide (CJK) code point is its own breakable atom, a
 * run of narrow code points stays one atom. That keeps a path or an English
 * word from being cut in half while letting Chinese prose wrap, and records
 * whether the source actually had a space before each atom so wrapping never
 * invents the spaces CJK typography does not use.
 */
function splitAtoms(text: string, binName?: string): TextAtom[] {
  const atoms: TextAtom[] = [];
  const emit = (value: string, spaced: boolean) => {
    atoms.push({ text: value, spaced, width: displayWidth(value) });
  };
  let buffer = "";
  let bufferSpaced = false;
  let pendingSpace = false;
  const flushBuffer = () => {
    if (!buffer) return;
    emit(buffer, bufferSpaced);
    buffer = "";
    bufferSpaced = false;
  };
  for (const char of Array.from(text)) {
    if (char === " ") {
      flushBuffer();
      pendingSpace = true;
      continue;
    }
    if (displayWidth(char) > 1) {
      flushBuffer();
      emit(char, pendingSpace);
      pendingSpace = false;
      continue;
    }
    if (!buffer) bufferSpaced = pendingSpace;
    buffer += char;
    pendingSpace = false;
  }
  flushBuffer();
  return binName ? joinCommandRuns(atoms, binName) : atoms;
}

/**
 * Greedy display-width wrap. Prose (a fix suggestion, a long evidence line) is
 * more useful wrapped than truncated, because the actionable half of a sentence
 * is usually at the end. An atom too long for one line is elided, never split —
 * except a command run, which keeps every character and takes its own over-wide
 * line, because an elided or split command cannot be pasted back.
 */
function wrapText(text: string, maxWidth: number, binName?: string): string[] {
  if (maxWidth <= 1) return text.split("\n");
  return text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let line = "";
    let lineWidth = 0;
    for (const atom of splitAtoms(paragraph, binName)) {
      const joiner = lineWidth > 0 && atom.spaced ? " " : "";
      const needed = atom.width + joiner.length;
      if (lineWidth + needed <= maxWidth) {
        line += `${joiner}${atom.text}`;
        lineWidth += needed;
        continue;
      }
      if (line) lines.push(line);
      if (atom.keepWhole) {
        lines.push(atom.text);
        line = "";
        lineWidth = 0;
        continue;
      }
      if (atom.width <= maxWidth) {
        line = atom.text;
        lineWidth = atom.width;
        continue;
      }
      lines.push(fitLine(atom.text, maxWidth));
      line = "";
      lineWidth = 0;
    }
    if (line) lines.push(line);
    return lines.length > 0 ? lines : [""];
  });
}

/** Compact display headline for body rows (paths shortened). */
function bodyHeadline(check: DoctorCheckResult, localize: Localize): string {
  const headline = check.headlineI18n
    ? localize(check.headlineI18n)
    : (check.headline ?? (check.evidence ?? []).join(" \u00b7 "));
  if (
    check.id === "identity" &&
    /服务端核验未运行|server[- ]?side verify not run/i.test(headline)
  ) {
    return localize(LABELS.localOnly);
  }
  return displayText(headline);
}

/** One check row: `  [ OK ]  id        headline`. */
function checkRow(
  check: DoctorCheckResult,
  nameWidth: number,
  headlineBudget: number,
  options: RenderOptions,
  headlineOverride?: string,
): string {
  const { colorize, localize } = options;
  const tag = colorize(padEnd(STATUS_TAG[check.status], TAG_WIDTH - 1), STATUS_TONE[check.status]);
  // Ids are a machine contract: never elide one, even when it overflows the column.
  const name = check.id.length > nameWidth ? check.id : padEnd(check.id, nameWidth);
  const headline = headlineOverride ?? bodyHeadline(check, localize);
  const hideReason =
    (check.id === "account.free_tier" && check.reason === DoctorReason.Inconclusive) ||
    (check.id === "auth.openapi" && check.reason === DoctorReason.NotApplicable);
  const reasonWord =
    check.status === DoctorStatus.Unknown && check.reason && !hideReason
      ? localize(REASON_WORD[check.reason])
      : "";
  const suffix = reasonWord && !headline.includes(reasonWord) ? ` (${reasonWord})` : "";
  const headlineLines = headline
    .split("\n")
    .map((line, index) => fitLine(index === 0 ? line + suffix : line, headlineBudget));
  const first = `${" ".repeat(CHECK_INDENT)}${tag} ${name} ${headlineLines[0] ?? ""}`.trimEnd();
  const continuationIndent = " ".repeat(CHECK_INDENT + TAG_WIDTH + 1 + nameWidth + 1);
  return [first, ...headlineLines.slice(1).map((line) => continuationIndent + line)].join("\n");
}

function suggestionLabelWidth(localize: Localize): number {
  return Math.max(
    displayWidth(`${localize(LABELS.fix)}:`),
    displayWidth(`${localize(LABELS.nextStep)}:`),
  );
}

/** Indented next-step / fix lines under a check. */
function suggestionRows(
  check: DoctorCheckResult,
  options: RenderOptions,
  budget: number,
): string[] {
  if (!check.suggestion || check.status === DoctorStatus.Pass) return [];
  const { colorize, localize, binName } = options;
  const indent = " ".repeat(DETAIL_INDENT);
  const isVerdict = check.status === DoctorStatus.Warn || check.status === DoctorStatus.Fail;
  const label = `${localize(isVerdict ? LABELS.fix : LABELS.nextStep)}:`;
  const gutterWidth = suggestionLabelWidth(localize) + 1;
  const painted = colorize(padEnd(label, gutterWidth), "dim");
  const suggestionLines = wrapText(
    displayText(check.suggestionI18n ? localize(check.suggestionI18n) : check.suggestion),
    Math.max(budget - gutterWidth, 12),
    binName,
  );
  return suggestionLines.map((line, index) => {
    const gutter = index === 0 ? painted : " ".repeat(gutterWidth);
    return `${indent}${gutter}${line}`;
  });
}

/** Online checks that offline reports intentionally leave unrun. */
function isOfflinePlaceholder(check: DoctorCheckResult, sub: DoctorSubcheck): boolean {
  return (
    sub.status === DoctorStatus.Unknown &&
    sub.reason === DoctorReason.NotRun &&
    ((check.id === "identity" && sub.name === "server_side_verify") ||
      (check.id === "agent.mcp" && sub.name === "mcp_connectivity"))
  );
}

/** Indented evidence under a check. */
function detailRows(
  check: DoctorCheckResult,
  options: RenderOptions,
  budget: number,
  offline: boolean,
): string[] {
  const { localize, binName } = options;
  const indent = " ".repeat(DETAIL_INDENT);
  const rows: string[] = [];
  // Pass rows keep the headline as the only body line; evidence stays in JSON.
  if (check.status !== DoctorStatus.Pass) {
    const headline = check.headlineI18n ? localize(check.headlineI18n) : (check.headline ?? "");
    const hiddenDetails = offline
      ? (check.subchecks ?? [])
          .filter((sub) => isOfflinePlaceholder(check, sub))
          .map((sub) => sub.detail)
      : [];
    for (const fact of check.evidence ?? []) {
      if (fact === headline || hiddenDetails.includes(fact)) continue;
      for (const line of wrapText(displayText(fact), budget, binName))
        rows.push(`${indent}${line}`);
    }
  }
  rows.push(...suggestionRows(check, options, budget));
  return rows;
}

interface UnjudgedEntry {
  id: string;
  detail: string;
}

/**
 * Gaps still open after this report. Default layout skips top-level unknowns
 * already expanded in the body so the footer does not restate the same rows.
 */
function unjudgedEntries(
  report: DoctorReport,
  localize: Localize,
  options: { skipTopLevelIds?: ReadonlySet<string> } = {},
): UnjudgedEntry[] {
  const skipTop = options.skipTopLevelIds ?? new Set<string>();
  const entries: UnjudgedEntry[] = [];
  for (const check of doctorChecks(report)) {
    if (
      check.status === DoctorStatus.Unknown &&
      check.reason !== DoctorReason.NotApplicable &&
      !skipTop.has(check.id)
    ) {
      entries.push({
        id: check.id,
        detail: check.reason ? localize(REASON_WORD[check.reason]) : "",
      });
    }
    for (const sub of check.subchecks ?? []) {
      if (report.mode === "offline" && isOfflinePlaceholder(check, sub)) continue;
      if (sub.status === DoctorStatus.Unknown && sub.reason !== DoctorReason.NotApplicable) {
        const why = sub.reason ? localize(REASON_WORD[sub.reason]) : "";
        entries.push({ id: `${check.id}.${sub.name}`, detail: sub.detail ?? why });
      }
    }
  }
  return entries;
}

const ACCESS_LABELS: Record<string, string> = {
  agent: "agent.skill",
  "agent.links": "agent.skill",
  "agent.mcp": "agent.mcp",
};

function isAccessCheck(report: DoctorReport, check: DoctorCheckResult): boolean {
  return (
    (report.command === "doctor" && (check.id === "agent" || check.id === "agent.mcp")) ||
    (report.command === "doctor.agent" && (check.id === "agent.links" || check.id === "agent.mcp"))
  );
}

function accessCheckRows(
  check: DoctorCheckResult,
  nameWidth: number,
  width: number,
  options: RenderOptions,
  fullList: boolean,
): string[] {
  const { colorize, localize, binName } = options;
  const label = ACCESS_LABELS[check.id]!;
  const tag = colorize(padEnd(STATUS_TAG[check.status], TAG_WIDTH - 1), STATUS_TONE[check.status]);
  const prefixWidth = CHECK_INDENT + TAG_WIDTH + nameWidth + 1;
  const indent = " ".repeat(prefixWidth);
  const budget = Math.max(width - prefixWidth, 12);
  const chinese = localize({ "en-US": "en", "zh-CN": "zh" }) === "zh";
  const list = (names: string[], sampleLimit: number): string => {
    const limit = fullList ? names.length : sampleLimit;
    const sample = names.slice(0, limit).join(chinese ? "、" : ", ");
    const suffix = names.length > limit ? "\u2026" : "";
    return chinese ? `（${sample}${suffix}）` : ` (${sample}${suffix})`;
  };

  let headline = bodyHeadline(check, localize);
  const details: string[] = [];
  const subchecks = check.subchecks ?? [];

  if (check.id === "agent.links" && !check.subchecks) {
    // A single-host report retains its host-specific details.
    if (check.status !== DoctorStatus.Pass) {
      for (const fact of check.evidence ?? []) {
        if (fact !== headline) details.push(fact);
      }
    }
  } else if (check.id === "agent" || check.id === "agent.links") {
    const hostId = (sub: DoctorSubcheck) => sub.name.replace(/\.skill_link$/, "");
    const attention = subchecks
      .filter((sub) => sub.status === DoctorStatus.Fail || sub.status === DoctorStatus.Warn)
      .sort((left, right) => {
        const leftFailed = left.status === DoctorStatus.Fail ? 0 : 1;
        const rightFailed = right.status === DoctorStatus.Fail ? 0 : 1;
        return leftFailed - rightFailed || hostId(left).localeCompare(hostId(right));
      })
      .map(hostId);
    if (attention.length > 0) {
      headline =
        localize({
          "en-US": `Skill configurations of ${attention.length} host(s) need checking`,
          "zh-CN": `${attention.length} 个宿主的技能配置需检查`,
        }) + list(attention, 3);
      if (!fullList) {
        const command = binName ? `${binName} doctor agent` : "doctor agent";
        details.push(
          localize({
            "en-US": `Full list: ${command}`,
            "zh-CN": `完整列表：${command}`,
          }),
        );
      }
    } else if (check.status === DoctorStatus.Pass) {
      const installed = subchecks.filter((sub) => sub.status === DoctorStatus.Pass).map(hostId);
      headline =
        localize({
          "en-US": `Skill configurations of ${installed.length} host(s) are healthy`,
          "zh-CN": `${installed.length} 个宿主的技能配置正常`,
        }) + (installed.length > 0 ? list(installed, 3) : "");
    } else if (check.status === DoctorStatus.Warn) {
      headline = localize({
        "en-US": "No Bailian skills installed for any agent",
        "zh-CN": "尚未向任何 Agent 安装百炼技能",
      });
    }
  } else {
    const servers = check.structured?.servers;
    const agents = check.structured?.agents;
    if (
      check.status === DoctorStatus.Pass &&
      Array.isArray(servers) &&
      servers.length > 0 &&
      Array.isArray(agents)
    ) {
      const targets = new Map(getAgentTargets().map((target) => [target.id, target.displayName]));
      const aliases: Record<string, string> = {
        gemini: "gemini-cli",
        "deepseek-harness": "dsh",
      };
      const names = agents.map((agent) => {
        const id = String(agent);
        return targets.get(aliases[id] ?? id) ?? id;
      });
      headline =
        localize({
          "en-US": `${servers.length} service(s) have consistent local configurations`,
          "zh-CN": `${servers.length} 个服务的本地配置一致`,
        }) +
        (names.length > 0 ? list(names, 5) : "") +
        localize({
          "en-US": "; connectivity not tested",
          "zh-CN": "；未测连通",
        });
    } else if (check.status !== DoctorStatus.Pass) {
      const hiddenDetails = subchecks
        .filter((sub) => isOfflinePlaceholder(check, sub))
        .map((sub) => sub.detail);
      for (const fact of check.evidence ?? []) {
        if (fact !== headline && !hiddenDetails.includes(fact)) details.push(fact);
      }
    }
  }

  if (check.status === DoctorStatus.Unknown && check.reason) {
    const reasonWord = localize(REASON_WORD[check.reason]);
    if (!headline.includes(reasonWord)) headline += ` (${reasonWord})`;
  }
  const lines = wrapText(displayText(headline), budget, binName);
  if (fullList && chinese) {
    for (let index = 1; index < lines.length; index++) {
      const current = lines[index]!;
      if (!/^[、）]/u.test(current)) continue;
      const previous = lines[index - 1]!;
      const lastName = previous.match(/[^、（]+$/u)?.[0];
      if (!lastName || lastName.length === previous.length) continue;
      const punctuation = current.match(/^[、）]+/u)![0];
      lines[index - 1] = previous.slice(0, -lastName.length);
      lines[index] = lastName + current;
      if (displayWidth(lines[index]!) > budget) {
        lines[index - 1] = previous + punctuation;
        lines[index] = current.slice(punctuation.length);
      }
    }
  }
  const first =
    `${" ".repeat(CHECK_INDENT)}${tag} ${padEnd(label, nameWidth)} ${lines[0] ?? ""}`.trimEnd();
  const rows = [first, ...lines.slice(1).map((line) => indent + line)];
  for (const detail of details) {
    rows.push(...wrapText(displayText(detail), budget, binName).map((line) => indent + line));
  }
  rows.push(
    ...suggestionRows(check, options, budget).map((line) => indent + line.slice(DETAIL_INDENT)),
  );
  return rows;
}

/** Sections in first-seen order, so the check array owns the reading order. */
function sectionOrder(checks: DoctorCheckResult[]): string[] {
  const seen: string[] = [];
  for (const check of checks) {
    const key = check.section ?? "";
    if (!seen.includes(key)) seen.push(key);
  }
  return seen;
}

function sectionTitle(section: string, localize: Localize): string {
  const known = SECTION_WORD[section];
  return known ? localize(known) : section || localize(LABELS.checks);
}

function isProblem(check: DoctorCheckResult): boolean {
  return check.status === DoctorStatus.Fail || check.status === DoctorStatus.Warn;
}

/** One human footer line: health first, then remaining verify gaps. */
function footerSummaryLine(
  report: DoctorReport,
  problems: DoctorCheckResult[],
  localize: Localize,
  colorize: RenderOptions["colorize"],
  dot: string,
): string {
  let open = report.summary.unverified;
  if (report.mode === "offline") {
    for (const check of doctorChecks(report)) {
      for (const sub of check.subchecks ?? []) {
        if (isOfflinePlaceholder(check, sub)) open -= 1;
      }
    }
  }
  const health =
    problems.length > 0
      ? `${problems.length} ${localize(LABELS.issuesFound)}`
      : report.mode === "offline"
        ? localize(LABELS.allClear)
        : report.completion === "none" || report.summary.counts.pass === 0
          ? localize(LABELS.noOnlineVerdict)
          : report.completion === "partial" || open > 0
            ? localize(LABELS.verifiedClear)
            : localize(LABELS.onlinePassed);
  if (open <= 0) return colorize(health, "dim");
  return colorize(`${health}${dot}${open} ${localize(LABELS.openGaps)}`, "dim");
}

/**
 * Render the human report. JSON contract is unchanged; this only shapes text.
 *
 * Layout matches common CLI doctors (Codex / Qwen / Hermes style): every check
 * is listed uniformly by section — pass and fail alike — with aligned status,
 * id, headline, and indented evidence. Footer stays short and does not restate
 * top-level rows already shown above.
 */
export function renderDoctorText(report: DoctorReport, options: RenderOptions): string {
  const { colorize, localize, meta } = options;
  const checks = doctorChecks(report);
  const width = Math.max(options.width && options.width > 0 ? options.width : 80, 48);
  const nameWidth = Math.min(
    Math.max(
      ...checks.map((check) =>
        displayWidth(isAccessCheck(report, check) ? ACCESS_LABELS[check.id]! : check.id),
      ),
      MIN_NAME_WIDTH,
    ),
    MAX_NAME_WIDTH,
  );
  const headlineBudget = width - CHECK_INDENT - TAG_WIDTH - 2 - nameWidth;
  const detailBudget = width - DETAIL_INDENT - 1;
  const rule = "-".repeat(Math.min(width, RULE_WIDTH));
  const dot = colorize(" \u00b7 ", "dim");

  const rows: string[] = [];
  rows.push(
    [
      colorize(localize(LABELS.title), "bold"),
      `v${meta.version}`,
      `${meta.platform}-${meta.arch}`,
      localize(report.mode === "offline" ? LABELS.offline : LABELS.online),
    ].join(dot),
  );
  rows.push("");

  for (const section of sectionOrder(checks)) {
    rows.push(colorize(sectionTitle(section, localize), "bold"));
    for (const check of checks.filter((item) => (item.section ?? "") === section)) {
      if (isAccessCheck(report, check)) {
        rows.push(
          ...accessCheckRows(check, nameWidth, width, options, report.command === "doctor.agent"),
        );
        continue;
      }
      rows.push(checkRow(check, nameWidth, headlineBudget, options));
      rows.push(...detailRows(check, options, detailBudget, report.mode === "offline"));
    }
    rows.push("");
  }

  const problems = checks.filter(isProblem);
  rows.push(colorize(rule, "dim"));
  const { pass, warn, fail, unknown } = report.summary.counts;
  const counts = [
    colorize(`${pass} ${localize(STATUS_WORD[DoctorStatus.Pass])}`, "green"),
    colorize(`${warn} ${localize(STATUS_WORD[DoctorStatus.Warn])}`, warn > 0 ? "yellow" : "dim"),
    colorize(`${fail} ${localize(STATUS_WORD[DoctorStatus.Fail])}`, fail > 0 ? "red" : "dim"),
    colorize(`${unknown} ${localize(STATUS_WORD[DoctorStatus.Unknown])}`, "dim"),
  ].join(dot);
  rows.push(counts);
  rows.push(footerSummaryLine(report, problems, localize, colorize, dot));

  // Top-level unknowns already appear in the uniform list; footer keeps
  // subcheck-only gaps (e.g. identity.server_side_verify).
  const shownTopLevelUnknown = new Set(
    checks
      .filter(
        (check) =>
          check.status === DoctorStatus.Unknown && check.reason !== DoctorReason.NotApplicable,
      )
      .map((check) => check.id),
  );
  const unjudged = unjudgedEntries(report, localize, {
    skipTopLevelIds: shownTopLevelUnknown,
  });
  if (unjudged.length > 0) {
    rows.push("");
    rows.push(colorize(localize(LABELS.notVerified), "bold"));
    for (const entry of unjudged.slice(0, MAX_NOT_VERIFIED_LINES)) {
      const head = `  ${entry.id}`;
      if (!entry.detail) {
        rows.push(head);
        continue;
      }
      const gap = width - displayWidth(head) - 3;
      const chunks = wrapText(displayText(entry.detail), Math.max(gap, 12), options.binName);
      rows.push(`${head} \u2014 ${chunks[0]}`);
      for (const chunk of chunks.slice(1)) rows.push(`    ${chunk}`);
    }
    const hidden = unjudged.length - MAX_NOT_VERIFIED_LINES;
    if (hidden > 0) rows.push(`  +${hidden} ${localize(LABELS.more)}`);
  }

  if (options.hints && options.hints.length > 0) {
    rows.push("");
    for (const hint of options.hints) rows.push(colorize(sanitizeTerminalText(hint), "dim"));
  }
  return rows.join("\n");
}

/** @deprecated Prefer {@link doctorReportExitCode} from bailian-cli-core. */
export { doctorReportExitCode as reportExitCode } from "bailian-cli-core";

/** Suggest a follow-up doctor command without hardcoding a bin name. */
export function doctorHint(identity: Identity, sub: string): string {
  return formatCommand(identity, sub);
}
