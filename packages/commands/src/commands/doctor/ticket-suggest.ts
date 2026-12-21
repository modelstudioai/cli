/**
 * Ticket handoff suggestion: a ready-to-run `ticket create` command pre-filled
 * from the current question, appended to every diagnosis answer. Two model
 * calls fire in parallel with the diagnosis so they add no perceived latency:
 * the decision model picks the problem category over the fixed Bailian
 * category list, and a fast chat model condenses the question into a concise
 * title. Any failure falls back (general consulting category / truncated
 * question), so offline and dry-run runs never touch the network for this.
 * The ticket itself reads like an ordinary support request — no diagnosis
 * internals leak into its title or description.
 */
import {
  DEFAULT_DECISION_REGION,
  formatCommand,
  type DecisionResponse,
  type DoctorRequest,
  type DoctorReport,
} from "bailian-cli-core";
import { resolveDecisionEndpoint } from "../decision/shared.ts";
import { createTicketTitleLlm, type DoctorContext } from "./shared.ts";

/** 大模型服务平台百炼 (verified against `ticket product`). */
const TICKET_PRODUCT_ID = 94422;

/** Bailian ticket categories (verified against `ticket category --product 94422`). */
const TICKET_CATEGORIES: ReadonlyArray<{ id: number; name: string }> = [
  { id: 581511, name: "AI工具集成（OpenClaw、OpenCode等）" },
  { id: 581509, name: "一方模型（百炼qwen、wan等）" },
  { id: 579319, name: "三方模型（云市场minimax、Kimi等）" },
  { id: 97095, name: "功能咨询（使用、特性、方案等）" },
  { id: 479019, name: "合作协议/备案" },
  { id: 97099, name: "安全合规问题（绿网及inappropriate content问题等）" },
  { id: 97098, name: "应用（MCP、组件、数据、调用等）" },
  { id: 97096, name: "控制台（权限、API Key、业务空间等）" },
  { id: 97097, name: "文档问题（文档缺失、错误、不准确等）" },
  { id: 581507, name: "活动咨询（折扣、优惠、续费、节省计划等）" },
  { id: 94423, name: "购买与费用咨询（账单、计费等）" },
  { id: 94424, name: "退订/退费问题" },
];

export const DEFAULT_TICKET_CATEGORY_ID = 97095;
const TITLE_LIMIT = 60;
/** decision-model-preview 404s on regular workspaces; decision-model is the live one. */
const TICKET_DECISION_MODEL = "decision-model";

export interface TicketPrefill {
  categoryId: number;
  /** Concise summary of the question; absent when the fast model is unavailable. */
  title?: string;
}

/** Never rejects: any failure resolves to the general consulting category. */
async function decideCategory(ctx: DoctorContext, message: string): Promise<number> {
  try {
    const endpoint = resolveDecisionEndpoint({
      workspaceId: ctx.settings.workspaceId,
      region: DEFAULT_DECISION_REGION,
      commandPrefix: formatCommand(ctx.identity),
      client: ctx.client,
      localize: ctx.localize,
    });
    const response = await ctx.client.requestJson<DecisionResponse>({
      path: endpoint,
      method: "POST",
      timeout: 30,
      body: {
        model: TICKET_DECISION_MODEL,
        state: message,
        questions: {
          category: {
            type: "choice",
            instructions: "选择最匹配用户问题的工单分类",
            criteria: Object.fromEntries(
              TICKET_CATEGORIES.map((category) => [String(category.id), category.name]),
            ),
          },
        },
      },
    });
    const choice = Number(response.answers?.category?.choice);
    return TICKET_CATEGORIES.some((category) => category.id === choice)
      ? choice
      : DEFAULT_TICKET_CATEGORY_ID;
  } catch {
    return DEFAULT_TICKET_CATEGORY_ID;
  }
}

/**
 * Condense the question into a ticket title with the advisor's fast model
 * (non-thinking). Never rejects: missing credential, API failure or an
 * unusable summary all resolve to undefined so the caller keeps the question.
 */
async function summarizeTitle(ctx: DoctorContext, question: string): Promise<string | undefined> {
  const llm = createTicketTitleLlm(ctx);
  if (!llm) return undefined;
  try {
    const parsed = await llm.chatJson<{ title?: string }>(
      [
        {
          role: "system",
          content:
            "Condense the user's question into a support-ticket title. Rules: same language as the question; " +
            "at most 30 Chinese characters or 12 English words; state the problem itself, no pleasantries; " +
            "never mention diagnosis, doctor or any CLI tool; do not copy the question verbatim. " +
            'Reply as JSON: {"title": string}.',
        },
        { role: "user", content: question },
      ],
      { stage: "ticket-title" },
    );
    const title = typeof parsed.title === "string" ? flatten(parsed.title) : "";
    if (!title || /doctor|diagnos/i.test(title)) return undefined;
    return title.length > TITLE_LIMIT ? `${title.slice(0, TITLE_LIMIT)}…` : title;
  } catch {
    return undefined;
  }
}

/**
 * Start both prefill calls early so they overlap the diagnosis. Never rejects.
 * Caller skips this entirely under offline routing or dry-run.
 */
export function startTicketPrefill(ctx: DoctorContext, message: string): Promise<TicketPrefill> {
  if (!message.trim()) return Promise.resolve({ categoryId: DEFAULT_TICKET_CATEGORY_ID });
  return Promise.all([decideCategory(ctx, message), summarizeTitle(ctx, flatten(message))]).then(
    ([categoryId, title]) => ({ categoryId, ...(title ? { title } : {}) }),
  );
}

/** Double-quote for bash/zsh, escaping the four characters special inside quotes. */
function shellQuote(text: string): string {
  return `"${text.replace(/[\\"$`]/g, (char) => `\\${char}`)}"`;
}

function flatten(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Attach the pre-filled ticket command to the report handoff (mutates). */
export async function attachTicketSuggestion(
  ctx: DoctorContext,
  report: DoctorReport,
  request: DoctorRequest,
  prefill: Promise<TicketPrefill>,
): Promise<void> {
  const question = flatten(request.question ?? request.evidence.message ?? "");
  if (!question) return;
  const { categoryId, title: summarized } = await prefill;
  const title =
    summarized ?? (question.length > TITLE_LIMIT ? `${question.slice(0, TITLE_LIMIT)}…` : question);
  const code = request.evidence.code;
  const requestId = request.evidence.requestId;
  const description = [
    question,
    code ? `${ctx.localize({ "en-US": "Error code", "zh-CN": "错误码" })}: ${code}` : "",
    requestId ? `RequestId: ${requestId}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  report.handoff.ticketCommand = formatCommand(
    ctx.identity,
    `ticket create --product ${TICKET_PRODUCT_ID} --category ${categoryId}` +
      ` --title ${shellQuote(title)} --description ${shellQuote(description)}`,
  );
}
