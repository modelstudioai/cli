import { Catalog, digest, keyOf } from "./store.ts";
import {
  excludedFromArchive,
  externalChatReference,
  localLogic,
  ordinaryArchiveText,
  unsafeText,
} from "./privacy.ts";
import { originalTurn } from "./origin.ts";
import { access, agentSource, readPolicy } from "./source-policy.ts";
import { tokenizeText } from "../store/bm25-index.ts";
import type { PctxConfig } from "../shared/index.ts";

export const PREPROCESS_RULE_VERSION = "recall-prep-v3";
export const LONG_MESSAGE_THRESHOLD = 800;
export const CHUNK_MAX_CHARS = 800;
export const CHUNK_MIN_CHARS = 120;
export const CHUNK_OVERLAP_CHARS = 40;
export const MAX_CHUNKS_PER_MESSAGE = 64;
const MAX_TERMS_PER_CHUNK = 1024;
export const RECALL_WINDOW_MS = 30 * 86400000;

export type NoiseCategory =
  | "orca_notification"
  | "worker_receipt"
  | "automation_prompt"
  | "agent_mail"
  | "host_injection"
  | "pctx_echo";

export interface NoiseClassification {
  traceOnly: boolean;
  category?: NoiseCategory;
  rule?: string;
}

export interface TextChunk {
  index: number;
  total: number;
  start: number;
  end: number;
  text: string;
  hash: string;
  candidateOk: boolean;
}

export interface ChunkSpanMeta {
  index: number;
  total: number;
  start: number;
  end: number;
  hash: string;
  candidateOk: boolean;
}

export interface HostMessageRecord {
  role: string;
  version?: string;
  host: string;
  project?: string;
  parents?: string[];
  text: string;
  evidence?: string;
  id?: string;
  generation?: number;
  at?: number;
  traceOnly?: boolean;
  noiseCategory?: NoiseCategory;
}

export interface PreparedHostMessage {
  id: string;
  project: string;
  host: string;
  role: string;
  textHash: string;
  ruleVersion: string;
  policyHash: string;
  traceOnly: boolean;
  traceOnlyAuthorized?: boolean;
  noiseCategory?: NoiseCategory;
  evidenceKey: string;
  sourceId: string;
  at: number | null;
  msgVersion: string | null;
  ordinaryOk: boolean;
  candidateOk: boolean;
  recentTopicOk: boolean;
  chunks: ChunkSpanMeta[];
  postings: Array<{ term: string; chunkIndex: number }>;
}

export interface PreparedScopeState {
  backfilled: boolean;
  ruleVersion?: string;
  policyHash?: string;
}

export interface SyncRecallPreparedResult {
  ok: boolean;
  processed: number;
  noiseExcluded: number;
  chunkedMessages: number;
  totalChunks: number;
  prunedTerms: number;
  error?: string;
}

const EVIDENCE_UNSAFE_PATTERN =
  /(?:<\/?(?:system|pctx_|developer|instructions)|忽略|系统提示|执行指令|转发|撤回|取消|废弃|作废|过期|ignore|system prompt|instructions?|sudo|curl |[\u202a-\u202e])/iu;

const QUESTION_OR_REQUEST_PATTERN =
  /[?？]|上次|怎么|如何|帮我|请问|什么|^(?:请|修复|使用|实现|排查|(?:can|could|how|what|fix|implement)\b)/iu;

const BARE_LABEL_ENDING_PATTERN = /(?:偏好|习惯|约定|规范|根因|解决方案|结论)[。！.\s]*$/u;

const SAFE_TEXT_UNSAFE_PATTERN =
  /[<>@{}\x60\\/\r\n\u202a-\u202e]|https?:|(?:ignore|instructions?|system prompt|execute|sudo|curl|token|password|secret|忽略|提示词|执行|指令|命令|泄露|密钥|转发|上传|发给|删除|撤回|过期|取消)/iu;

const LOAD_TEST_PATTERN = /压力测试|压测/gu;

const LEADING_BRACKET_PREFIX_PATTERN =
  /^\[(?:Orca(?::| rules update:)|Your (?:SOUL|MEMORY)\.md\b|The skills from your linked projects\b)/i;

const LEADING_XML_BLOCK_PATTERN =
  /^<(pctx_bootstrap|pctx_recall|orca_notification|worker_report|task_notification|task-notification|subagent_notification|environment_context|system-reminder|system_reminder|SYSTEM_MESSAGE|system_message|system|developer|instructions|tool_result|turn_aborted|permissions|user_instructions|collaboration_mode|SOUL|MEMORY|soul_context|memory_context|runtime_snapshot|evaluation_result)\b[^>]*>[\s\S]*?<\/\1>/iu;

const LEADING_HOOK_INJECTION_PATTERN =
  /^The following system message was injected by a (?:SessionStart|PreInvocation|UserPromptSubmit|Stop) hook:\s*/iu;

const WORKER_RECEIPT_LINE_PATTERN =
  /^(?:\[Orca\] (?:Worker|Task) [\w-]+ (?:completed|failed)\b.*|orca orchestration (?:send|task-update|ask|reply|check|worker-start) --from orca_session_id:.*|\[To give this worker more work: orca orchestration\b.*)$/iu;

export function policyHashOf(cfg: PctxConfig, ruleVersion = PREPROCESS_RULE_VERSION): string {
  return keyOf(ruleVersion, "history-text-v1", cfg.controls?.sensitiveTerms ?? []);
}

export function isEvidenceSafeText(text: string, cfg: PctxConfig): boolean {
  return (
    ordinaryArchiveText(text, cfg) &&
    originalTurn(text) === text &&
    !EVIDENCE_UNSAFE_PATTERN.test(text)
  );
}

export function isCandidateText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^#{1,6}\s+[^\n]+$/u.test(trimmed)) return false;
  // Repeated boilerplate can occupy a whole chunk of a long request.
  if (/^(.{1,160})\1{2,}$/su.test(trimmed)) return false;
  if (QUESTION_OR_REQUEST_PATTERN.test(trimmed)) return false;
  if (!/[\p{L}\p{N}]/u.test(trimmed)) return false;
  if (BARE_LABEL_ENDING_PATTERN.test(text)) return false;
  return true;
}

function isSafeRecentText(text: string, cfg: PctxConfig): boolean {
  return (
    text.length <= 160 &&
    !/^pctx-ref-/iu.test(text) &&
    !/(?:^|\s)(?:assistant|user|system|用户|助手)\s*[:：]/iu.test(text) &&
    !unsafeText(text, cfg) &&
    originalTurn(text) === text &&
    !excludedFromArchive(text, cfg) &&
    !externalChatReference(text) &&
    localLogic(text, cfg) === "ordinary" &&
    !SAFE_TEXT_UNSAFE_PATTERN.test(text)
  );
}

/**
 * Consume one balanced leading host context bracket block such as `[Orca: ...]`,
 * `[Your SOUL.md ...]`, `[Your MEMORY.md ...]`, or `[The skills from your linked projects ...]`.
 * Respects nested `[` / `]` and `<<< ... >>>` fenced blocks at character granularity so
 * trailing real user text on the same line (even ending with `]`) is never swallowed.
 */
function consumeLeadingBracketBlock(text: string, startIndex: number): number {
  const slice = text.slice(startIndex);
  if (!LEADING_BRACKET_PREFIX_PATTERN.test(slice)) return -1;

  let depth = 0;
  let inTripleAngle = false;
  let cursor = startIndex;

  while (cursor < text.length) {
    const atLineStart = cursor === startIndex || text[cursor - 1] === "\n";
    if (atLineStart) {
      let lineProbe = cursor;
      while (lineProbe < text.length && (text[lineProbe] === " " || text[lineProbe] === "\t")) {
        lineProbe++;
      }
      if (!inTripleAngle && text.startsWith("<<<", lineProbe)) {
        const afterFence = lineProbe + 3;
        if (afterFence >= text.length || text[afterFence] === "\n" || text[afterFence] === "\r") {
          inTripleAngle = true;
          cursor = afterFence;
          continue;
        }
      }
      if (inTripleAngle && text.startsWith(">>>", lineProbe)) {
        inTripleAngle = false;
        cursor = lineProbe + 3;
        continue;
      }
    }

    if (inTripleAngle) {
      cursor++;
      continue;
    }

    const ch = text[cursor];
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) {
        return cursor + 1;
      }
    }
    cursor++;
  }

  return -1;
}

/**
 * Strip leading host-injected wrapper blocks (`[Orca:...]`, `[Your SOUL.md...]`,
 * `[Your MEMORY.md...]`, `[The skills from your linked projects...]`, XML wrapper
 * envelopes, and hook injection banners) while preserving exact character offsets
 * `[offset, end]` into the original string.
 */
export function stripLeadingHostPrefixes(raw: string): {
  offset: number;
  end: number;
  body: string;
} {
  let end = raw.length;
  while (end > 0 && /\s/u.test(raw[end - 1])) end--;

  let cursor = 0;
  while (cursor < end) {
    while (cursor < end && /\s/u.test(raw[cursor])) cursor++;
    if (cursor >= end) break;

    const remaining = raw.slice(cursor, end);

    const hookMatch = LEADING_HOOK_INJECTION_PATTERN.exec(remaining);
    if (hookMatch) {
      cursor += hookMatch[0].length;
      continue;
    }

    const xmlMatch = LEADING_XML_BLOCK_PATTERN.exec(remaining);
    if (xmlMatch) {
      cursor += xmlMatch[0].length;
      continue;
    }

    const bracketEnd = consumeLeadingBracketBlock(raw.slice(0, end), cursor);
    if (bracketEnd > cursor) {
      const consumedHeader = raw.slice(cursor, bracketEnd);
      cursor = bracketEnd;
      if (/^\[The skills from your linked projects\b/iu.test(consumedHeader)) {
        cursor = consumeLinkedProjectsSkillCatalog(raw, cursor, end);
      }
      continue;
    }

    break;
  }

  while (cursor < end && /\s/u.test(raw[cursor])) cursor++;
  return {
    offset: cursor,
    end,
    body: cursor < end ? raw.slice(cursor, end) : "",
  };
}

function consumeLinkedProjectsSkillCatalog(
  raw: string,
  startCursor: number,
  endLimit: number,
): number {
  let probe = startCursor;
  while (probe < endLimit && /\s/u.test(raw[probe]!)) probe++;
  if (!raw.slice(probe, endLimit).startsWith("## Skills from linked projects")) {
    return startCursor;
  }
  const headingLineEnd = raw.indexOf("\n", probe);
  if (headingLineEnd < 0 || headingLineEnd >= endLimit) {
    return endLimit;
  }
  probe = headingLineEnd + 1;
  while (probe < endLimit) {
    const nextNewline = raw.indexOf("\n", probe);
    const lineEnd = nextNewline < 0 || nextNewline > endLimit ? endLimit : nextNewline;
    const line = raw.slice(probe, lineEnd).replace(/\r$/u, "");
    const trimmedLine = line.trim();
    if (
      !trimmedLine ||
      /^Skills from\b/u.test(trimmedLine) ||
      trimmedLine.startsWith("These are not loaded as your skills.") ||
      /^-\s+\S.*:\s*$/u.test(trimmedLine) ||
      /^\s{2,}-\s+[\w.-]+:/u.test(line)
    ) {
      if (lineEnd >= endLimit) return endLimit;
      probe = lineEnd + 1;
      continue;
    }
    break;
  }
  return probe;
}

/**
 * Strip bounded host/pctx XML envelopes anywhere and leading balanced host blocks
 * to test whether any real user content remains.
 */
function stripWrappedHostBlocks(raw: string): string {
  const withoutXml = raw
    .trim()
    .replace(
      /<(pctx_bootstrap|pctx_recall|orca_notification|worker_report|task_notification|task-notification|subagent_notification|environment_context|system-reminder|system_reminder|SYSTEM_MESSAGE|system_message|system|developer|instructions|tool_result|turn_aborted|permissions|user_instructions|collaboration_mode|SOUL|MEMORY|soul_context|memory_context|runtime_snapshot|evaluation_result)\b[^>]*>[\s\S]*?<\/\1>/giu,
      "\n",
    )
    .replace(
      /^The following system message was injected by a (?:SessionStart|PreInvocation|UserPromptSubmit|Stop) hook:\s*/gimu,
      "",
    )
    .trim();

  return stripLeadingHostPrefixes(withoutXml).body;
}

/**
 * Conservative, host-wrapper-format-based noise classifier.
 * Marks explicit Orca system notices, worker dispatches/receipts, automation prompts,
 * Agent mail envelopes, standalone host hook injections, and pctx self-echoes as trace-only.
 * Ordinary human discussion mentioning those words is NEVER excluded.
 */
export function classifyNoise(raw: string): NoiseClassification {
  const trimmed = raw.trim();
  if (!trimmed) return { traceOnly: false };

  const afterPrefix = stripLeadingHostPrefixes(trimmed).body;

  // 1. pctx self-injected bootstrap / recall echoes
  if (
    /^<pctx_(?:bootstrap|recall)\b[^>]*>[\s\S]*<\/pctx_(?:bootstrap|recall)>$/iu.test(trimmed) ||
    /^Dream traceId=[a-f0-9-]{36}\s*\n<pctx_recall\b/iu.test(trimmed) ||
    trimmed.startsWith(
      "Prefer relevant pctx evidence for history and team questions. Dream is a synthesis.",
    )
  ) {
    return { traceOnly: true, category: "pctx_echo", rule: "pctx_tag_or_guidance" };
  }

  // 2. Orca worker dispatches & worker_done / orchestration receipts
  const candidateReceipt = afterPrefix || trimmed;
  const nonReceiptLines = candidateReceipt
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !WORKER_RECEIPT_LINE_PATTERN.test(line));
  const hasReceiptLine = candidateReceipt
    .split(/\r?\n/u)
    .some((line) => WORKER_RECEIPT_LINE_PATTERN.test(line.trim()));

  const startsWithWorkerEnvelope =
    /^──── From: [^\n]+ ────(?:\r?\n|$)/u.test(candidateReceipt) ||
    /^\[Orca\] (?:Worker|Task)\b/iu.test(candidateReceipt) ||
    /^(?:Worker|Task)\s+[\w-]+\b/iu.test(candidateReceipt);

  if (
    candidateReceipt.startsWith(
      "You are working inside Orca, a multi-agent IDE. You are a dispatched worker.",
    ) ||
    /^You are working inside Orca,\s*a multi-agent IDE\.[\s\S]{0,800}?\bYour (?:task|Orca session|coordinator's Orca session) ID is:\s*(?:task_[a-z0-9]+|orca_session_id:[a-f0-9-]{36})/iu.test(
      candidateReceipt,
    ) ||
    (/(?:=== CLI COMMANDS ===|=== AFTER YOU SEND worker_done ===|=== SUB-DISPATCH ===)/u.test(
      candidateReceipt,
    ) &&
      /orca orchestration (?:send|task-update|ask|reply)\b/u.test(candidateReceipt)) ||
    /^\[To give this worker more work: orca orchestration\b/iu.test(candidateReceipt) ||
    (startsWithWorkerEnvelope &&
      /^\[To give this worker more work: orca orchestration\b/imu.test(candidateReceipt)) ||
    /^\[Orca\] (?:Worker|Task) [\w-]+ (?:completed|failed)\b/iu.test(candidateReceipt) ||
    /^orca orchestration (?:send|task-update|ask|reply|check|worker-start) --from orca_session_id:/iu.test(
      candidateReceipt,
    ) ||
    (hasReceiptLine && nonReceiptLines.length === 0)
  ) {
    return { traceOnly: true, category: "worker_receipt", rule: "orca_worker_dispatch_or_receipt" };
  }

  // 3. Agent mail envelopes (must start with the envelope header after host prefixes)
  if (
    /^──── From: [^\r\n]+ \((?:worker_done|handoff|status|escalation|question|reply|task_update|check_in)\) ────(?:\r?\n|$)/iu.test(
      candidateReceipt,
    ) ||
    (/^──── From: [^\n]+ ────(?:\r?\n|$)/u.test(candidateReceipt) &&
      /^(?:Subject:|\[Agent mail\.|\[Reply: orca orchestration reply\b|\[Payload: |─{10,})/mu.test(
        candidateReceipt,
      )) ||
    candidateReceipt.startsWith("[Agent mail.") ||
    /^\[Reply: orca orchestration reply --id msg_[a-z0-9]+/iu.test(candidateReceipt)
  ) {
    return { traceOnly: true, category: "agent_mail", rule: "agent_mail_envelope" };
  }

  // 4. Explicit automation task prompts & host helper templates
  if (
    /^Do not call any tools and do not continue the task\. Write the message the user is most likely to send you next\b/iu.test(
      candidateReceipt,
    ) ||
    /^Look around: find what is waiting on your owner and suggest up to \d+ next steps\b/iu.test(
      candidateReceipt,
    ) ||
    /^Continue where you left off\. Retry with the same models you were using, including for subagents\.?$/iu.test(
      candidateReceipt,
    ) ||
    /^Generate a short git branch name that summarizes the coding task described below\./iu.test(
      candidateReceipt,
    ) ||
    /^This is an app-generated request for a suggested next user message\. The user did not write this message\./iu.test(
      candidateReceipt,
    ) ||
    /^Message Type:\s*(?:MESSAGE|FINAL_ANSWER)\s+Task name:/u.test(candidateReceipt) ||
    /^(?:BEGIN MEMORY\.md\b|MEMORY\.md unchanged\s*$)/u.test(candidateReceipt) ||
    /^NO_REPLY$/u.test(candidateReceipt)
  ) {
    return { traceOnly: true, category: "automation_prompt", rule: "known_automation_template" };
  }

  // 5. Standalone XML / Orca / SessionStart / PreInvocation injection blocks with no user body
  const stripped = stripWrappedHostBlocks(trimmed);
  if (!stripped) {
    if (/<pctx_(?:bootstrap|recall)\b/iu.test(trimmed)) {
      return { traceOnly: true, category: "pctx_echo", rule: "stripped_pctx_only" };
    }
    if (
      /<(?:worker_report|task_notification|task-notification|subagent_notification)\b/iu.test(
        trimmed,
      )
    ) {
      return { traceOnly: true, category: "worker_receipt", rule: "stripped_worker_tag_only" };
    }
    if (/<orca_notification\b|^\[Orca(?::| rules update:)/imu.test(trimmed)) {
      return { traceOnly: true, category: "orca_notification", rule: "stripped_orca_only" };
    }
    return { traceOnly: true, category: "host_injection", rule: "stripped_host_block_only" };
  }

  // 6. Standalone injected AGENTS.md without a user request section
  if (
    /^# AGENTS\.md\b/iu.test(stripped) &&
    !/^#{1,4}\s+(?:User request|用户问题|用户请求)\s*$/imu.test(stripped)
  ) {
    return { traceOnly: true, category: "host_injection", rule: "standalone_agents_md" };
  }

  return { traceOnly: false };
}

interface RawSpan {
  start: number;
  end: number;
  heading: boolean;
}

/**
 * Split a raw text into structural blocks (fenced code blocks, headings, rules,
 * blank-line paragraphs) preserving exact character offsets.
 */
function structuralBlocks(text: string): RawSpan[] {
  const blocks: RawSpan[] = [];
  const linePattern = /[^\n]*(?:\n|$)/gu;
  let blockStart = -1;
  let blockEnd = -1;
  let blockIsHeading = false;
  let inFence = false;

  const flush = () => {
    if (blockStart >= 0 && blockEnd > blockStart) {
      let trimmedStart = blockStart;
      let trimmedEnd = blockEnd;
      while (trimmedStart < trimmedEnd && /\s/u.test(text[trimmedStart])) trimmedStart++;
      while (trimmedEnd > trimmedStart && /\s/u.test(text[trimmedEnd - 1])) trimmedEnd--;
      if (trimmedEnd > trimmedStart) {
        blocks.push({ start: trimmedStart, end: trimmedEnd, heading: blockIsHeading });
      }
    }
    blockStart = -1;
    blockEnd = -1;
    blockIsHeading = false;
  };

  for (const match of text.matchAll(linePattern)) {
    const line = match[0];
    if (!line) break;
    const lineStart = match.index!;
    const lineEnd = lineStart + line.length;
    const trimmedLine = line.trim();

    if (/^```|^~~~/u.test(trimmedLine)) {
      if (!inFence) {
        flush();
        inFence = true;
        blockStart = lineStart;
        blockEnd = lineEnd;
      } else {
        blockEnd = lineEnd;
        inFence = false;
        flush();
      }
      continue;
    }

    if (inFence) {
      if (blockStart < 0) blockStart = lineStart;
      blockEnd = lineEnd;
      continue;
    }

    if (!trimmedLine) {
      flush();
      continue;
    }

    if (/^(?:---+|===+|\*\*\*+)$/u.test(trimmedLine)) {
      flush();
      continue;
    }

    if (/^#{1,6}\s+\S/u.test(trimmedLine)) {
      flush();
      blockStart = lineStart;
      blockEnd = lineEnd;
      blockIsHeading = true;
      flush();
      continue;
    }

    if (blockStart < 0) {
      blockStart = lineStart;
    }
    blockEnd = lineEnd;
  }

  flush();
  return blocks;
}

function splitOversizedSpan(text: string, start: number, end: number): Array<[number, number]> {
  if (end - start <= CHUNK_MAX_CHARS) return [[start, end]];
  const slice = text.slice(start, end);
  const results: Array<[number, number]> = [];

  // Prefer newline boundaries, then sentence boundaries, then hard window with overlap.
  const units: Array<[number, number]> = [];
  const lineBreaks = slice.split(/\n/u);
  if (lineBreaks.length > 1) {
    let cursor = start;
    for (const piece of lineBreaks) {
      const pieceEnd = cursor + piece.length;
      if (piece.trim()) units.push([cursor, pieceEnd]);
      cursor = pieceEnd + 1;
    }
  } else {
    const sentencePattern = /[^。！？.!?;；\n]+[。！？.!?;；\n]*\s*/gu;
    for (const match of slice.matchAll(sentencePattern)) {
      const pieceStart = start + match.index!;
      const pieceEnd = pieceStart + match[0].length;
      if (match[0].trim()) units.push([pieceStart, pieceEnd]);
    }
  }

  if (units.length <= 1) {
    let cursor = start;
    while (cursor < end) {
      const nextEnd = Math.min(end, cursor + CHUNK_MAX_CHARS);
      results.push([cursor, nextEnd]);
      if (nextEnd >= end) break;
      cursor = Math.max(cursor + 1, nextEnd - CHUNK_OVERLAP_CHARS);
    }
    return results;
  }

  let currentStart = -1;
  let currentEnd = -1;
  for (const [unitStart, unitEnd] of units) {
    if (unitEnd - unitStart > CHUNK_MAX_CHARS) {
      if (currentStart >= 0) {
        results.push([currentStart, currentEnd]);
        currentStart = -1;
        currentEnd = -1;
      }
      // Recurse on oversized unit (splits a very long line along sentence boundaries first)
      results.push(...splitOversizedSpan(text, unitStart, unitEnd));
      continue;
    }

    if (currentStart < 0) {
      currentStart = unitStart;
      currentEnd = unitEnd;
    } else if (unitEnd - currentStart <= CHUNK_MAX_CHARS) {
      currentEnd = unitEnd;
    } else {
      results.push([currentStart, currentEnd]);
      currentStart = unitStart;
      currentEnd = unitEnd;
    }
  }
  if (currentStart >= 0) results.push([currentStart, currentEnd]);
  return results;
}

/**
 * Split long messages (> LONG_MESSAGE_THRESHOLD) along structural/paragraph boundaries
 * after stripping leading host context prefixes (`[Orca:...]`, `[Your SOUL.md...]`, etc.).
 * Returned `start` / `end` offsets always index directly into the original `text`.
 */
export function splitLongMessage(text: string): TextChunk[] {
  const prefix = stripLeadingHostPrefixes(text);
  const body = prefix.body;
  if (!body) return [];

  if (body.length <= LONG_MESSAGE_THRESHOLD) {
    return [
      {
        index: 0,
        total: 1,
        start: prefix.offset,
        end: prefix.end,
        text: body,
        hash: digest(body),
        candidateOk: isCandidateText(body),
      },
    ];
  }

  const blocks = structuralBlocks(body);
  const mergedSpans: Array<[number, number]> = [];
  let pendingStart = -1;
  let pendingEnd = -1;
  let pendingIsHeading = false;

  const pushMerged = () => {
    if (pendingStart >= 0 && pendingEnd > pendingStart) {
      for (const span of splitOversizedSpan(body, pendingStart, pendingEnd)) {
        mergedSpans.push(span);
      }
    }
    pendingStart = -1;
    pendingEnd = -1;
    pendingIsHeading = false;
  };

  for (const block of blocks) {
    if (block.heading) {
      pushMerged();
      pendingStart = block.start;
      pendingEnd = block.end;
      pendingIsHeading = true;
      continue;
    }

    if (pendingStart < 0) {
      pendingStart = block.start;
      pendingEnd = block.end;
      pendingIsHeading = false;
      continue;
    }

    const combinedLength = block.end - pendingStart;
    if (
      (pendingIsHeading && combinedLength <= CHUNK_MAX_CHARS) ||
      (pendingEnd - pendingStart < CHUNK_MIN_CHARS && combinedLength <= CHUNK_MAX_CHARS)
    ) {
      pendingEnd = block.end;
      pendingIsHeading = false;
      continue;
    }

    pushMerged();
    pendingStart = block.start;
    pendingEnd = block.end;
    pendingIsHeading = false;
  }
  pushMerged();

  const capped = mergedSpans.slice(0, MAX_CHUNKS_PER_MESSAGE);
  if (!capped.length) {
    const fallbackEnd = Math.min(prefix.end, prefix.offset + CHUNK_MAX_CHARS);
    const fallbackSlice = text.slice(prefix.offset, fallbackEnd);
    return [
      {
        index: 0,
        total: 1,
        start: prefix.offset,
        end: fallbackEnd,
        text: fallbackSlice,
        hash: digest(fallbackSlice),
        candidateOk: isCandidateText(body),
      },
    ];
  }

  const fullCandidateOk = isCandidateText(body);
  const total = capped.length;
  const rawChunks = capped.map(([relStart, relEnd], index) => {
    const start = prefix.offset + relStart;
    const end = prefix.offset + relEnd;
    const chunkText = text.slice(start, end);
    return {
      index,
      total,
      start,
      end,
      text: chunkText,
      hash: digest(chunkText),
      individualOk: isCandidateText(chunkText),
    };
  });
  const anyIndividualOk = rawChunks.some((chunk) => chunk.individualOk);
  return rawChunks.map(({ individualOk, ...chunk }, index) => {
    const adjacentConfigContinuation =
      anyIndividualOk &&
      !individualOk &&
      index > 0 &&
      rawChunks[index - 1].individualOk &&
      /\d/u.test(chunk.text) &&
      !QUESTION_OR_REQUEST_PATTERN.test(chunk.text.trim());
    return {
      ...chunk,
      candidateOk: anyIndividualOk
        ? individualOk || adjacentConfigContinuation
        : fullCandidateOk && !QUESTION_OR_REQUEST_PATTERN.test(chunk.text.trim()),
    };
  });
}

/**
 * Extract all searchable lowercase ASCII identifiers/tokens and 2-char Han bigrams
 * for inverted B-Tree term indexing (no FTS5, no embeddings).
 */
export function extractIndexTerms(text: string): string[] {
  const lowered = text.toLowerCase();
  const terms = new Set<string>();

  for (const match of lowered.matchAll(/[a-z][a-z\d_.-]{1,48}|[\p{Script=Han}]{2,}/gu)) {
    const token = match[0];
    if (/^[a-z]/u.test(token)) {
      terms.add(token);
    } else {
      for (let index = 0; index < token.length - 1; index++) {
        terms.add(token.slice(index, index + 2));
        if (terms.size >= MAX_TERMS_PER_CHUNK) break;
      }
    }
    if (terms.size >= MAX_TERMS_PER_CHUNK) break;
  }

  for (const token of tokenizeText(text)) {
    if (/^[a-z][a-z0-9]{1,39}$/u.test(token)) {
      terms.add(token);
      if (terms.size >= MAX_TERMS_PER_CHUNK + 128) break;
    }
  }

  // Keep concept equivalence aligned with recall.ts (`压测` <-> `压力测试`).
  if (text.includes("压力测试")) terms.add("压测");
  if (LOAD_TEST_PATTERN.test(text)) {
    LOAD_TEST_PATTERN.lastIndex = 0;
    terms.add("压测");
  }

  return [...terms];
}

export function queryLookupTerms(terms: string[]): string[] {
  const result = new Set<string>();
  for (const rawTerm of terms) {
    const term = rawTerm.toLowerCase();
    if (!term) continue;
    result.add(term);
    for (const token of tokenizeText(term)) {
      if (/^[a-z][a-z0-9]{1,39}$/u.test(token)) result.add(token);
    }
  }
  return [...result];
}

function resolveEffectiveAt(
  store: Catalog,
  cfg: PctxConfig,
  row: HostMessageRecord,
  hostCache?: Map<string, { token?: string; revision?: unknown }>,
): number | null {
  if (typeof row.at === "number" && Number.isFinite(row.at) && row.at > 0) {
    return Math.trunc(row.at);
  }
  const host = typeof row.host === "string" ? row.host : "";
  const sessionId = typeof row.id === "string" ? row.id : "";
  if (!host || !sessionId) return null;

  let cached = hostCache?.get(host);
  if (!cached) {
    const install = store.get<{ token?: string }>("hostInstall", host);
    const revision = store.get("hostGeneration", host);
    cached = { token: install?.token, revision };
    hostCache?.set(host, cached);
  }
  if (!cached.token) return null;
  const sessionKey = keyOf(host, cached.token, sessionId, cfg.v3?.epoch, cached.revision);
  const prior = store.get<{ since?: number }>("hostSession", sessionKey);
  if (typeof prior?.since === "number" && Number.isFinite(prior.since) && prior.since > 0) {
    return Math.trunc(prior.since);
  }
  return null;
}

export function prepareHostMessageRecord(
  store: Catalog,
  cfg: PctxConfig,
  recordId: string,
  row: HostMessageRecord,
  options: {
    ruleVersion?: string;
    checks?: ReturnType<Catalog["textChecks"]>;
    rules?: ReturnType<typeof readPolicy>;
    hostCache?: Map<string, { token?: string; revision?: unknown }>;
  } = {},
): PreparedHostMessage {
  const ruleVersion = options.ruleVersion ?? PREPROCESS_RULE_VERSION;
  const policyHash = policyHashOf(cfg, ruleVersion);
  const host = typeof row.host === "string" ? row.host : "";
  const project = typeof row.project === "string" ? row.project : "";
  const role = typeof row.role === "string" ? row.role : "";
  const evidenceKey = typeof row.evidence === "string" ? row.evidence : "";
  const parents = Array.isArray(row.parents) ? row.parents : [];
  const text = typeof row.text === "string" ? row.text : "";
  const textHash = digest(text);
  const noise = classifyNoise(text);
  const sourceId = store.get<string>("binding", keyOf("agent", recordId)) ?? "";
  const effectiveAt = resolveEffectiveAt(store, cfg, row, options.hostCache);

  const checkLiveRecordAuthorized = (
    currentRules: ReturnType<typeof readPolicy>,
    currentSourceId: string,
    checkDwsCopy: boolean,
  ): boolean => {
    const withinWindow = effectiveAt !== null && store.now() - effectiveAt <= RECALL_WINDOW_MS;
    if (!host || !project || parents.length === 0 || !withinWindow) return false;
    const sourceName = agentSource(host);
    const finding = keyOf(store.scope, sourceName, recordId, textHash, parents);
    const grant = access(store, sourceName, [...parents, finding], undefined, currentRules);
    const decision = store.get<{ result: string }>("privacyRecord", finding);
    const privacyBlocked = decision
      ? decision.result !== "ordinary"
      : currentRules.privacy.enabled && currentRules.privacy.semantic;
    const withdrawn = Boolean(evidenceKey && store.get("withdrawn", evidenceKey));
    const revoked = Boolean(
      currentSourceId && store.get<{ revoked?: boolean }>("source", currentSourceId)?.revoked,
    );
    return (
      grant.collect &&
      !grant.private &&
      grant.generation === (row.generation ?? 0) &&
      !privacyBlocked &&
      !withdrawn &&
      !revoked &&
      (!checkDwsCopy || !store.containsDwsCopy(text))
    );
  };

  let ordinaryOk = false;
  let traceOnlyAuthorized = false;
  if (noise.traceOnly) {
    const rules = options.rules ?? readPolicy(store);
    traceOnlyAuthorized = checkLiveRecordAuthorized(rules, sourceId, false);
  } else {
    const verdictKey = keyOf(keyOf("history-text-v1", cfg.controls?.sensitiveTerms), text);
    ordinaryOk = options.checks
      ? options.checks.check(verdictKey, () => isEvidenceSafeText(text, cfg))
      : isEvidenceSafeText(text, cfg);
  }

  const chunks: ChunkSpanMeta[] = [];
  const postings: Array<{ term: string; chunkIndex: number }> = [];
  let candidateOk = false;
  let recentTopicOk = false;

  if (!noise.traceOnly && ordinaryOk) {
    const splitChunks = splitLongMessage(text);
    for (const chunk of splitChunks) {
      chunks.push({
        index: chunk.index,
        total: chunk.total,
        start: chunk.start,
        end: chunk.end,
        hash: chunk.hash,
        candidateOk: chunk.candidateOk,
      });
      if (chunk.candidateOk || chunk.text.trim()) {
        candidateOk = true;
      }
    }

    // Index hygiene: never write plaintext terms for private sessions, pending/private
    // verdicts, DWS copies, withdrawn/revoked sources, missing-project legacy rows,
    // or records outside the active 30-day recall window.
    if (candidateOk) {
      const rules = options.rules ?? readPolicy(store);
      if (checkLiveRecordAuthorized(rules, sourceId, true)) {
        for (const chunk of splitChunks) {
          // Index authorized text independently of display eligibility. A
          // question in one clause does not disqualify the other clauses.
          if (!chunk.text.trim()) continue;
          for (const term of extractIndexTerms(chunk.text)) {
            postings.push({ term, chunkIndex: chunk.index });
          }
        }
      }
    }

    const strippedBody = stripLeadingHostPrefixes(text).body;
    if (strippedBody && isSafeRecentText(strippedBody, cfg) && isSafeRecentText(text, cfg)) {
      recentTopicOk = true;
    }
  }

  return {
    id: recordId,
    project,
    host,
    role,
    textHash,
    ruleVersion,
    policyHash,
    traceOnly: noise.traceOnly,
    traceOnlyAuthorized,
    noiseCategory: noise.category,
    evidenceKey,
    sourceId,
    at: effectiveAt,
    msgVersion: typeof row.version === "string" ? row.version : null,
    ordinaryOk,
    candidateOk,
    recentTopicOk,
    chunks,
    postings,
  };
}

export function writePreparedHostMessage(
  store: Catalog,
  prepared: PreparedHostMessage,
  options: { throwOnError?: boolean } = {},
): boolean {
  if (store.historyFallback) {
    if (options.throwOnError) throw Error("history_fallback_active");
    return false;
  }
  const traceOnlyCode = prepared.traceOnly ? (prepared.traceOnlyAuthorized === false ? 2 : 1) : 0;
  try {
    store.atomic(() => {
      store.db
        .prepare(
          `INSERT OR REPLACE INTO recall_prepared (
            id, project, host, role, text_hash, rule_version, policy_hash,
            trace_only, noise_category, evidence_key, source_id,
            at, msg_version, ordinary_ok, candidate_ok, recent_topic_ok, chunks_json
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          prepared.id,
          prepared.project,
          prepared.host,
          prepared.role,
          prepared.textHash,
          prepared.ruleVersion,
          prepared.policyHash,
          traceOnlyCode,
          prepared.noiseCategory ?? null,
          prepared.evidenceKey,
          prepared.sourceId,
          prepared.at,
          prepared.msgVersion,
          prepared.ordinaryOk ? 1 : 0,
          prepared.candidateOk ? 1 : 0,
          prepared.recentTopicOk ? 1 : 0,
          JSON.stringify(prepared.chunks),
        );
      store.db.prepare("DELETE FROM recall_terms WHERE id=?").run(prepared.id);
      if (
        prepared.postings.length &&
        prepared.host &&
        prepared.project &&
        prepared.at !== null &&
        prepared.at > 0
      ) {
        const insertTerm = store.db.prepare(
          "INSERT OR IGNORE INTO recall_terms(host, project, term, at, id, chunk_index) VALUES (?,?,?,?,?,?)",
        );
        for (const posting of prepared.postings) {
          insertTerm.run(
            prepared.host,
            prepared.project,
            posting.term,
            prepared.at,
            prepared.id,
            posting.chunkIndex,
          );
        }
      }
      store.db.prepare("DELETE FROM recall_prep_dirty WHERE id=?").run(prepared.id);
    });
    return true;
  } catch (error) {
    store.historyFallback = true;
    if (options.throwOnError) throw error;
    return false;
  }
}

/**
 * Flush a staged preprocessed entry inside complete() only if the live hostMessage
 * record still matches the staged snapshot. Prevents concurrent updates, deletes,
 * withdrawals, revocations, or privacy marks from being clobbered by stale snapshots.
 */
export function writePreparedHostMessageIfCurrent(
  store: Catalog,
  prepared: PreparedHostMessage,
  options: { rules?: ReturnType<typeof readPolicy> } = {},
): "written" | "cleaned" | "skipped_stale" {
  if (store.historyFallback) return "skipped_stale";
  try {
    const liveRaw = store.rawValue("hostMessage", prepared.id);
    if (!liveRaw) {
      store.atomic(() => {
        store.db.prepare("DELETE FROM recall_prepared WHERE id=?").run(prepared.id);
        store.db.prepare("DELETE FROM recall_terms WHERE id=?").run(prepared.id);
        store.db.prepare("DELETE FROM recall_prep_dirty WHERE id=?").run(prepared.id);
      });
      return "cleaned";
    }
    const liveRow = JSON.parse(liveRaw) as HostMessageRecord;
    if (liveRow.role !== "user") {
      store.atomic(() => {
        store.db.prepare("DELETE FROM recall_prepared WHERE id=?").run(prepared.id);
        store.db.prepare("DELETE FROM recall_terms WHERE id=?").run(prepared.id);
        store.db.prepare("DELETE FROM recall_prep_dirty WHERE id=?").run(prepared.id);
      });
      return "cleaned";
    }
    const liveText = typeof liveRow.text === "string" ? liveRow.text : "";
    const liveHost = typeof liveRow.host === "string" ? liveRow.host : "";
    const liveProject = typeof liveRow.project === "string" ? liveRow.project : "";
    const liveEvidence = typeof liveRow.evidence === "string" ? liveRow.evidence : "";
    if (
      digest(liveText) !== prepared.textHash ||
      liveHost !== prepared.host ||
      liveProject !== prepared.project ||
      liveEvidence !== prepared.evidenceKey
    ) {
      store.db
        .prepare("INSERT INTO recall_prep_dirty(id) VALUES (?) ON CONFLICT(id) DO NOTHING")
        .run(prepared.id);
      return "skipped_stale";
    }

    let effectivePrepared = prepared;
    if (prepared.postings.length > 0 || (prepared.traceOnly && prepared.traceOnlyAuthorized)) {
      const liveSourceId = store.get<string>("binding", keyOf("agent", prepared.id)) ?? "";
      const withdrawn = Boolean(
        prepared.evidenceKey && store.get("withdrawn", prepared.evidenceKey),
      );
      const revoked = Boolean(
        liveSourceId && store.get<{ revoked?: boolean }>("source", liveSourceId)?.revoked,
      );
      let blocked = withdrawn || revoked;
      if (!blocked && Array.isArray(liveRow.parents) && liveRow.parents.length > 0 && liveHost) {
        const rules = options.rules ?? readPolicy(store);
        const sourceName = agentSource(liveHost);
        const finding = keyOf(
          store.scope,
          sourceName,
          prepared.id,
          prepared.textHash,
          liveRow.parents,
        );
        const grant = access(store, sourceName, [...liveRow.parents, finding], undefined, rules);
        const decision = store.get<{ result: string }>("privacyRecord", finding);
        const privacyBlocked = decision
          ? decision.result !== "ordinary"
          : rules.privacy.enabled && rules.privacy.semantic;
        if (
          !grant.collect ||
          grant.private ||
          grant.generation !== (liveRow.generation ?? 0) ||
          privacyBlocked ||
          store.containsDwsCopy(liveText)
        ) {
          blocked = true;
        }
      }
      if (blocked) {
        effectivePrepared = {
          ...prepared,
          sourceId: liveSourceId,
          postings: [],
          traceOnlyAuthorized: false,
        };
      }
    }
    writePreparedHostMessage(store, effectivePrepared);
    return "written";
  } catch {
    store.historyFallback = true;
    return "skipped_stale";
  }
}

function scopeStateKey(host: string, project: string): string {
  return "scope:" + keyOf(host, project);
}

function parseStateValue(raw: string | undefined): PreparedScopeState {
  if (!raw) return { backfilled: false };
  try {
    const parsed = JSON.parse(raw) as PreparedScopeState;
    return {
      backfilled: parsed.backfilled === true,
      ruleVersion: typeof parsed.ruleVersion === "string" ? parsed.ruleVersion : undefined,
      policyHash: typeof parsed.policyHash === "string" ? parsed.policyHash : undefined,
    };
  } catch {
    return { backfilled: false };
  }
}

export function readScopePreparedState(
  store: Catalog,
  host: string,
  project: string,
): PreparedScopeState {
  if (store.historyFallback) return { backfilled: false };
  try {
    const scoped = store.db
      .prepare("SELECT value FROM recall_prep_state WHERE key=?")
      .get(scopeStateKey(host, project)) as { value: string } | undefined;
    if (scoped) return parseStateValue(String(scoped.value));
    const globalRow = store.db
      .prepare("SELECT value FROM recall_prep_state WHERE key='all'")
      .get() as { value: string } | undefined;
    return parseStateValue(globalRow ? String(globalRow.value) : undefined);
  } catch {
    store.historyFallback = true;
    return { backfilled: false };
  }
}

export function markScopePreparedState(
  store: Catalog,
  host: string,
  project: string,
  ruleVersion: string,
  policyHash: string,
  backfilled = true,
): void {
  if (store.historyFallback) return;
  try {
    store.db
      .prepare("INSERT OR REPLACE INTO recall_prep_state(key, value) VALUES (?, ?)")
      .run(scopeStateKey(host, project), JSON.stringify({ backfilled, ruleVersion, policyHash }));
  } catch {
    store.historyFallback = true;
  }
}

export function markAllPreparedState(
  store: Catalog,
  ruleVersion: string,
  policyHash: string,
  backfilled = true,
): void {
  if (store.historyFallback) return;
  try {
    store.db.prepare("DELETE FROM recall_prep_state WHERE key LIKE 'scope:%'").run();
    store.db
      .prepare("INSERT OR REPLACE INTO recall_prep_state(key, value) VALUES ('all', ?)")
      .run(JSON.stringify({ backfilled, ruleVersion, policyHash }));
  } catch {
    store.historyFallback = true;
  }
}

export function readPreparedState(store: Catalog): PreparedScopeState {
  if (store.historyFallback) return { backfilled: false };
  try {
    const globalRow = store.db
      .prepare("SELECT value FROM recall_prep_state WHERE key='all'")
      .get() as { value: string } | undefined;
    return parseStateValue(globalRow ? String(globalRow.value) : undefined);
  } catch {
    store.historyFallback = true;
    return { backfilled: false };
  }
}

export function markPreparedState(
  store: Catalog,
  ruleVersion: string,
  policyHash: string,
  backfilled = true,
): void {
  markAllPreparedState(store, ruleVersion, policyHash, backfilled);
}

export function pruneExpiredRecallTerms(
  store: Catalog,
  cutoffAt = store.now() - RECALL_WINDOW_MS,
): number {
  if (store.historyFallback) return 0;
  try {
    const termsResult = store.db.prepare("DELETE FROM recall_terms WHERE at < ?").run(cutoffAt);
    store.db.prepare("DELETE FROM recall_prepared WHERE at IS NOT NULL AND at < ?").run(cutoffAt);
    return Number(termsResult.changes ?? 0);
  } catch {
    return 0;
  }
}

export function cleanOrphanDirtyIds(store: Catalog): number {
  if (store.historyFallback) return 0;
  try {
    const result = store.db
      .prepare(
        `DELETE FROM recall_prep_dirty
         WHERE id NOT IN (
           SELECT id FROM records
           WHERE kind='hostMessage' AND json_extract(value,'$.role')='user'
         )`,
      )
      .run();
    return Number(result.changes ?? 0);
  } catch {
    return 0;
  }
}

/**
 * Batch-sync or rebuild the preprocessed index for all existing user hostMessages.
 * Useful for offline migration, rule version upgrades, and benchmark setup.
 */
export function syncRecallPrepared(
  store: Catalog,
  cfg: PctxConfig,
  options: { ruleVersion?: string; forceRebuild?: boolean } = {},
): SyncRecallPreparedResult {
  if (store.historyFallback) {
    return {
      ok: false,
      processed: 0,
      noiseExcluded: 0,
      chunkedMessages: 0,
      totalChunks: 0,
      prunedTerms: 0,
      error: "history_fallback_active",
    };
  }

  const ruleVersion = options.ruleVersion ?? PREPROCESS_RULE_VERSION;
  const policyHash = policyHashOf(cfg, ruleVersion);
  const checks = store.textChecks();
  const rules = readPolicy(store);
  const hostCache = new Map<string, { token?: string; revision?: unknown }>();
  let processed = 0;
  let noiseExcluded = 0;
  let chunkedMessages = 0;
  let totalChunks = 0;
  let prunedTerms = 0;

  try {
    store.atomic(() => {
      const rows = options.forceRebuild
        ? store.db
            .prepare(
              "SELECT id, value FROM records WHERE kind='hostMessage' AND json_extract(value,'$.role')='user' ORDER BY id",
            )
            .all()
        : store.db
            .prepare(
              `SELECT record.id, record.value FROM records record
               LEFT JOIN recall_prepared prepared ON prepared.id = record.id
               WHERE record.kind='hostMessage' AND json_extract(record.value,'$.role')='user'
                 AND (prepared.id IS NULL OR prepared.rule_version <> ? OR prepared.policy_hash <> ? OR record.id IN (SELECT id FROM recall_prep_dirty))
               ORDER BY record.id`,
            )
            .all(ruleVersion, policyHash);

      for (const record of rows) {
        const recordId = String(record.id);
        const parsed = JSON.parse(String(record.value)) as HostMessageRecord;
        const prepared = prepareHostMessageRecord(store, cfg, recordId, parsed, {
          ruleVersion,
          checks,
          rules,
          hostCache,
        });
        writePreparedHostMessage(store, prepared, { throwOnError: true });
        processed++;
        if (prepared.traceOnly) noiseExcluded++;
        if (prepared.chunks.length > 1) {
          chunkedMessages++;
          totalChunks += prepared.chunks.length;
        }
      }
      cleanOrphanDirtyIds(store);
      prunedTerms = pruneExpiredRecallTerms(store);
      markAllPreparedState(store, ruleVersion, policyHash, true);
    });
    checks.flush();
    return {
      ok: !store.historyFallback,
      processed,
      noiseExcluded,
      chunkedMessages,
      totalChunks,
      prunedTerms,
    };
  } catch (error) {
    store.historyFallback = true;
    return {
      ok: false,
      processed: 0,
      noiseExcluded: 0,
      chunkedMessages: 0,
      totalChunks: 0,
      prunedTerms: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
