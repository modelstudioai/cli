import { chatPath } from "bailian-cli-core";
import {
  ContextError,
  LlmDistillDreamOutputSchema,
  LlmSummarizeBatchOutputSchema,
  LlmSynthesizeOutputSchema,
  type LlmDistillDreamOutput,
  type LlmSummarizeBatchOutput,
  type LlmSynthesizeOutput,
  type PctxConfig,
} from "../../shared/index.ts";
import type { StandardMessage } from "../../plugins/contract.ts";
import type { BailianTransport } from "../bailian/client.ts";
import {
  buildDistillDreamPrompts,
  buildSummarizeBatchPrompts,
  buildSynthesizeMultiHopPrompts,
  type ExistingDigestSummary,
} from "./prompts.ts";

export interface LlmProvider {
  summarizeBatch(messages: StandardMessage[]): Promise<LlmSummarizeBatchOutput>;
  distillDream(
    dailyDocs: Array<{ relPath: string; content: string }>,
    existingDigest: ExistingDigestSummary[],
    maxUnits: number,
  ): Promise<LlmDistillDreamOutput>;
  synthesizeMultiHop(
    query: string,
    hits: Array<{ id: string; title: string; content: string }>,
  ): Promise<LlmSynthesizeOutput>;
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate);
  } catch (error) {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new ContextError(
      "LLM_ERROR",
      `Failed to parse JSON from LLM output: ${error instanceof Error ? error.message : String(error)}`,
      502,
    );
  }
}

export class BailianLlmProvider implements LlmProvider {
  private readonly transport: BailianTransport;
  private readonly getConfig: () => PctxConfig;
  private readonly getBaseUrl: () => string;

  constructor(options: {
    transport: BailianTransport;
    getConfig: () => PctxConfig;
    getBaseUrl: () => string;
  }) {
    this.transport = options.transport;
    this.getConfig = options.getConfig;
    this.getBaseUrl = options.getBaseUrl;
  }

  async summarizeBatch(messages: StandardMessage[]): Promise<LlmSummarizeBatchOutput> {
    const cfg = this.getConfig();
    const prompts = buildSummarizeBatchPrompts(messages);
    const parsed = await this.callJson(cfg.bailian.llm.summaryModel, prompts.system, prompts.user);
    return LlmSummarizeBatchOutputSchema.parse(parsed);
  }

  async distillDream(
    dailyDocs: Array<{ relPath: string; content: string }>,
    existingDigest: ExistingDigestSummary[],
    maxUnits: number,
  ): Promise<LlmDistillDreamOutput> {
    const cfg = this.getConfig();
    const prompts = buildDistillDreamPrompts(dailyDocs, existingDigest, maxUnits);
    const parsed = await this.callJson(cfg.bailian.llm.dreamModel, prompts.system, prompts.user);
    const valid = LlmDistillDreamOutputSchema.parse(parsed);
    return {
      operations: valid.operations.slice(0, maxUnits),
      interests: valid.interests,
    };
  }

  async synthesizeMultiHop(
    query: string,
    hits: Array<{ id: string; title: string; content: string }>,
  ): Promise<LlmSynthesizeOutput> {
    const cfg = this.getConfig();
    const prompts = buildSynthesizeMultiHopPrompts(query, hits);
    const parsed = await this.callJson(cfg.bailian.llm.dreamModel, prompts.system, prompts.user);
    return LlmSynthesizeOutputSchema.parse(parsed);
  }

  private async callJson(model: string, system: string, user: string): Promise<unknown> {
    const url = `${this.getBaseUrl()}${chatPath()}`;
    const resp = await this.transport.requestJson<{
      choices?: Array<{ message?: { content?: string } }>;
    }>({
      url,
      meter: { kind: "model", operation: "other", model, purpose: "other" },
      method: "POST",
      body: {
        model,
        temperature: 0.1,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      },
    });
    const content = resp.choices?.[0]?.message?.content;
    if (!content) {
      throw new ContextError("LLM_ERROR", `LLM (${model}) returned empty content.`, 502);
    }
    return extractJsonObject(content);
  }
}

/**
 * Deterministic zero-network heuristic fallback used when Bailian LLM is disabled
 * or unavailable, keeping local workflows & offline tests functional.
 */
export class HeuristicLlmProvider implements LlmProvider {
  async summarizeBatch(messages: StandardMessage[]): Promise<LlmSummarizeBatchOutput> {
    const lines = messages.map((m) => `${m.sender}: ${m.text.trim()}`).filter(Boolean);
    const summary = lines.slice(0, 6).join(" | ").slice(0, 300);
    const actionItems: string[] = [];
    const decisions: string[] = [];
    const attachments: LlmSummarizeBatchOutput["attachments"] = [];

    for (const m of messages) {
      if (m.mentionsMe || /TODO|跟进|确认|评审|请帮忙|action/i.test(m.text)) {
        actionItems.push(`${m.sender}: ${m.text.trim()}`);
      }
      if (/决定|定稿|改为|结论|确认使用|switched to|decided/i.test(m.text)) {
        decisions.push(m.text.trim());
      }
      for (const att of m.attachments ?? []) {
        const isKb = /定稿|手册|白皮书|规范|final|spec|manual/i.test(`${m.text} ${att.name}`);
        const isTemp = m.mentionsMe || /报错|截图|临时|草稿|review|draft/i.test(m.text);
        attachments.push({
          name: att.name,
          uri: att.uri,
          disposition: isKb ? "kb_candidate" : isTemp ? "temp_review" : "ignore",
          scope: "default",
          reason: isKb
            ? "Detected finalized specification/manual in chat context"
            : isTemp
              ? "Detected review/temporary attachment"
              : "No durable context signal",
        });
      }
    }

    return LlmSummarizeBatchOutputSchema.parse({
      summary: summary || "(empty discussion)",
      actionItems: actionItems.slice(0, 5),
      decisions: decisions.slice(0, 5),
      attachments,
    });
  }

  async distillDream(
    dailyDocs: Array<{ relPath: string; content: string }>,
    _existingDigest: ExistingDigestSummary[],
    maxUnits: number,
  ): Promise<LlmDistillDreamOutput> {
    const operations: LlmDistillDreamOutput["operations"] = [];
    const topics = new Set<string>();

    for (const doc of dailyDocs) {
      const sections = doc.content.split(/^###\s+/m).slice(1);
      for (const sec of sections) {
        if (operations.length >= maxUnits) break;
        const firstLine = sec.split(/\r?\n/)[0]?.trim() ?? "Daily Note";
        const body = sec.split(/\r?\n/).slice(1).join("\n").trim();
        if (!body) continue;
        topics.add(firstLine.replace(/\([^)]*\)$/, "").trim());
        operations.push({
          type: "extends",
          targetKind: "wiki",
          title: firstLine.replace(/\([^)]*\)$/, "").trim() || "Daily Highlight",
          summary: body.slice(0, 72),
          content: body,
          scope: /^>\s*scope:\s*private\b/.test(body) ? "private" : "default",
          source: doc.relPath,
          links: [],
        });
      }
    }

    return LlmDistillDreamOutputSchema.parse({
      operations: operations.slice(0, maxUnits),
      interests: [...topics].slice(0, 8),
    });
  }

  async synthesizeMultiHop(
    query: string,
    hits: Array<{ id: string; title: string; content: string }>,
  ): Promise<LlmSynthesizeOutput> {
    const summary = hits
      .slice(0, 3)
      .map((h) => `[${h.title}] ${h.content.slice(0, 120)}`)
      .join("\n");
    return LlmSynthesizeOutputSchema.parse({
      answer: summary || `No synthesis hits for "${query}".`,
      citations: hits.slice(0, 3).map((h) => h.id),
    });
  }
}
