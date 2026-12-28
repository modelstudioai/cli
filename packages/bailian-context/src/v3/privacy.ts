import { AsyncLocalStorage } from "node:async_hooks";
import type { PctxConfig } from "../shared/index.ts";
const fold = (value: string) =>
  value
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .toLowerCase();
export function externalChatReference(text: string) {
  return /(?:dingtalk|dingdoc|alidocs):\/\/|(?:alidocs|dingtalk|dingdoc)\.[\w.-]+\/|(?:钉钉|dingtalk|alidocs|dingdoc)\s*(?:群聊|聊天|消息|文档|纪要|原文|引用|转发|记录|附件|message|quote|source)*\s*[：:>]|(?:引用|转发|摘自|来源|来自|quoted from|forwarded from)\s*[:：]?\s*(?:钉钉|dingtalk|alidocs|dingdoc)|["']?(?:msgId|conversationId|dingTalkMessageId|quotedMessage|dentryId)["']?\s*[:=]|(?:^|\n)\s*>\s*(?:\[?钉钉|dingtalk|alidocs|dingdoc)|(?:^|\n)\s*(?:source|origin|来源)["']?\s*[:=]\s*["']?(?:dws|dingtalk|钉钉)\b/imu.test(
    fold(text),
  );
}
export function matchesSensitive(text: string, cfg?: PctxConfig) {
  const words = cfg?.controls?.sensitiveTerms;
  if (!words?.length) return false;
  const normalized = fold(text);
  return words.some((term) => normalized.includes(fold(term)));
}
// Independent of the user's classification settings. Check nested JSON strings
// too, since model messages can contain serialized excerpts and tool output.
export function credentialRisk(raw: string) {
  const text = raw
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\\(["'])/gu, "$1");
  if (
    /(?:密码|口令|访问令牌|密钥|验证码)\s*(?:是|为|[:=])\s*\S+|(?:password|api[ _-]?key|access[ _-]?token|client[ _-]?secret)\s+(?:is\s+)?[a-z0-9._~-]{12,}|\bBearer\s+\S+/iu.test(
      text,
    )
  )
    return true;
  return /-----BEGIN [^\n]*PRIVATE KEY-----|(?:sk-[\w-]{14,}|LTAI\w{12,}|AKIA[A-Z0-9]{16}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|xox[baprs]-[\w-]{12,}|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]+)|\b(?:Bearer|Basic)\s+[\w+/=.-]{6,}|(?<![a-z])[a-z][a-z0-9+.-]*:\/\/[^/\s]+:[^/\s]+@|(?:^|[^\w])(?:authorization|cookie|client[_-]?secret|secret[_-]?key|api[_-]?key|password|access[_-]?key[_-]?secret|(?:access[_-]?|refresh[_-]?)?token|x-oss-signature|signature|密码|密钥|口令|访问令牌)["']?\s*[:=]/iu.test(
    text,
  );
}

export function unsafeText(raw: string, cfg?: PctxConfig) {
  if (credentialRisk(raw) || matchesSensitive(raw, cfg)) return true;
  const text = raw.normalize("NFKC").replace(/\p{Cf}/gu, "");
  return (
    /保密|机密|禁止外发|不得外发|禁止分享|无权转发|请勿外发|不可外发|仅供内部|仅限内部|禁止外传|不得上传|禁止转发|不外传|勿外传|请勿上传|不可外传|不得分享|无权外发|未经授权|严禁外发|仅本地|敏感资料|内部专用|\b(?:confidential|do not (?:share|upload)|internal use only|local[- ]only)\b|["']?private["']?\s*[:=]\s*true|(?:^|\n)\s*(?:#{1,6}\s*)?private\b/iu.test(
      text,
    ) ||
    /(?:未(?:公开|披露|发布)|尚未披露|内部|底价|保密).{0,32}(?:定价|价格|报价|折扣|营收|财报|薪资|成本|预算)|(?:报价|底价|薪酬|薪资|工资|财报).{0,32}(?:未公开|未披露|待讨论|未发布|不公开)/u.test(
      text,
    ) ||
    /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\d)|(?<!\d)\d{17}[\dx](?!\d)|(?:银行卡|卡号|身份证|家庭住址|病史|病历|工资|薪资|验证码)\s*[:=为是]?\s*[\d\p{L}]{2,}/iu.test(
      text,
    ) ||
    (text.includes("@") && /[\w.+%-]{1,128}@[\w.-]{1,190}\.[a-z]{2,}\b/iu.test(text)) ||
    /\bBearer\s+\S+|(?:cookie|client[_-]?secret|secret[_-]?key|密钥|口令|访问令牌)["']?\s*[:=]|https?:\/\/[^/\s]+:[^/\s]+@/iu.test(
      text,
    ) ||
    !text.trim() ||
    text.includes("\0") ||
    /(?:^|[\s|{,>])["']?scope["']?\s*[:=]\s*["']?private\b|dingtalk:\/\/|(?:禁止上传|仅限本地|不(?:要|得)外传|私密|密码[：:])/imu.test(
      text,
    ) ||
    /^\s*(?:>\s*)?(?:scope:\s*private\b|source:\s*dingtalk:\/\/)|-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:sk-[\w-]{14,}|LTAI\w{12,})|(?:authorization\s*:\s*bearer|(?:api[_-]?key|password|access[_-]?key[_-]?secret|(?:access[_-]?|refresh[_-]?)?token|authorization)["']?\s*[:=])|https?:\/\/\S+\?(?:\S*&)?(?:token|signature|x-oss-signature|access_token)=/imu.test(
      text,
    )
  );
}

// A scoped decision may relax content classification, never an explicit sharing ban.
export const classified = new AsyncLocalStorage<{ original: string; valid: () => boolean }>();
export function hardRestriction(raw: string) {
  const text = fold(raw);
  return (
    !text.trim() ||
    text.includes("\0") ||
    credentialRisk(text) ||
    /禁止外发|不得外发|禁止分享|无权转发|请勿外发|不可外发|仅供内部|仅限内部|禁止外传|不得上传|禁止转发|不外传|勿外传|请勿上传|不可外传|不得分享|无权外发|未经授权|严禁外发|仅本地|仅限本地|内部专用|禁止上传|不(?:要|得)外传|dingtalk:\/\/|scope["']?\s*[:=]\s*["']?private\b|\b(?:do not (?:share|upload)|internal use only|local[- ]only)\b/iu.test(
      text,
    )
  );
}
export function restrictedFact(text: string) {
  const context = classified.getStore();
  if (!context || !context.valid() || !context.original.includes(text)) return unsafeText(text);
  return hardRestriction(text);
}
export function localLogic(text: string, cfg: PctxConfig): "private" | "ordinary" | "pending" {
  return classifyText(text, cfg, () => unsafeText(text, cfg));
}

// Apply both policies but compute their common unsafeText predicate once.
export function ordinaryArchiveText(text: string, cfg: PctxConfig) {
  const unsafe = unsafeText(text, cfg);
  return (
    !unsafe &&
    !archiveRestriction(text) &&
    !externalChatReference(text) &&
    classifyText(text, cfg, () => unsafe) === "ordinary"
  );
}

function classifyText(text: string, cfg: PctxConfig, unsafe: () => boolean) {
  if (matchesSensitive(text, cfg)) return "private";
  const normalized = fold(text);
  if (
    /(?:示例|测试数据|占位符|虚构|example|dummy)/iu.test(normalized) &&
    /(?:手机号|身份证|银行卡|病历|工资|薪资|家庭住址)/u.test(normalized) &&
    !/\d{3}|@/u.test(normalized) &&
    !/机密|私密|保密/u.test(normalized)
  )
    return "ordinary";
  const identity = normalized.match(/(?<!\d)\d{17}[\dx](?!\d)/u)?.[0];
  if (identity) {
    const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
    const checksum = weights.reduce(
      (total, weight, index) => total + Number(identity[index]) * weight,
      0,
    );
    return "10x98765432"[checksum % 11] === identity[17] ? "private" : "pending";
  }
  if (unsafe()) return "private";
  return "ordinary";
}

// Automatic ingestion excludes secondary outputs and ephemeral material. A user
// can still search for words such as "草稿" without storing the search.
export function excludedFromArchive(text: string, cfg?: PctxConfig) {
  return unsafeText(text, cfg) || archiveRestriction(text);
}
export function archiveRestriction(text: string) {
  return (
    hardRestriction(text) ||
    /pctx-ref-|pctx-v3:|(?:^|\n)\s*(?:#{1,6}\s*)?(?:Dream 知识归纳|召回结果|检索结果|临时待办|草稿|draft\b)|(?:derived|generated|temporary)\s*[:=]\s*true|仅本次|仅供本次|此次临时|临时(?:要求|任务|安排)|未定稿|第三方资料|无权分享|转发自|客户提供|外部提供|转发消息|引用消息|待确认提案|未经核实|来源不明|禁止转载|无权转载|仅供参考不得转发/imu.test(
      text,
    )
  );
}

export const personalSignal =
  /(?:我|本人).{0,24}(?:长期|今后|以后|习惯|偏好|一贯|一直|始终|改为|改用|通常|喜欢|不再|叫我|负责|希望每次|更喜欢)|(?:请|以后)叫我/u;
