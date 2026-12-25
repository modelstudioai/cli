import { z } from "zod";
import type { BailianTransport } from "../adapters/bailian/client.ts";
import { type Sender } from "./runtime.ts";
import type { Remote } from "./gateway.ts";
import { pctxWriter, UsageLedger, type UsageEvent, type Attempt } from "./usage.ts";
import { id } from "./store.ts";

const numeric = z.number().int().nonnegative().nullish();
const response = z.object({
  model: z.string().optional(),
  usage: z
    .object({
      input_tokens: numeric,
      prompt_tokens: numeric,
      completion_tokens: numeric,
      output_tokens: numeric,
      total_tokens: numeric,
      cached_tokens: numeric,
      prompt_tokens_details: z.object({ cached_tokens: numeric }).optional(),
    })
    .optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().optional(),
        message: z.object({ content: z.string() }),
      }),
    )
    .optional(),
  answers: z
    .object({
      route: z.object({ choice: z.string(), confidence: z.number().optional() }),
      subject: z.object({ choice: z.string(), confidence: z.number().optional() }).optional(),
    })
    .optional(),
});
/** Explicitly constructed only. Never resolve a profile or infer permission from an API key. */
export function createModelSender(transport: BailianTransport, workspace: string): Sender {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(workspace)) throw Error("invalid_workspace");
  return async (purpose, body) => {
    const route = purpose === "route";
    if (body.model !== (route ? "decision-model" : "qwen-plus")) throw Error("wrong_binding");
    const path = route ? "systemone" : "chat/completions";
    const raw = await transport.requestJson({
      observe: observeSend,
      method: "POST",
      url: "https://" + workspace + ".cn-beijing.maas.aliyuncs.com/compatible-mode/v1/" + path,
      body,
    });
    const answer = response.parse(raw);
    const usage = answer.usage;
    const candidate = answer.choices?.[0];
    const reason = candidate?.finish_reason;
    const finish =
      reason === "stop" || reason === "length" || reason === "content_filter"
        ? reason
        : reason === undefined
          ? "missing"
          : "other";
    return {
      finish: route ? undefined : finish,
      resolved: answer.model,
      result: route
        ? answer.answers && { ...answer.answers.route, subject: answer.answers.subject }
        : finish !== "missing" && finish !== "stop"
          ? undefined
          : candidate?.message.content,
      tokens: {
        input: usage?.input_tokens ?? usage?.prompt_tokens,
        output: usage?.output_tokens ?? usage?.completion_tokens,
        total: usage?.total_tokens,
        cachedInput: usage?.prompt_tokens_details?.cached_tokens ?? usage?.cached_tokens,
      },
    };
  };
}

export function instrumentRemote(remote: Remote, ledger: UsageLedger, staged = false): Remote {
  // Each adapter call below is one logical operation. Only an instrumented transport can report actual sends.
  const call = async <Result>(
    kind: "knowledge" | "memory",
    operation: string,
    work: () => Promise<Result>,
    source: string,
    traceId: string,
    operationId?: string,
    extraction?: UsageEvent["extraction"],
  ) => {
    const prior = operationId ? ledger.prior(operationId, pctxWriter) : undefined;
    const event: UsageEvent = {
      id: operationId ?? id(),
      extraction,
      traceId,
      kind,
      operation,
      source,
      startedAt: prior?.startedAt ?? ledger.store.now(),
      status: "failed",
      revision: (prior?.revision ?? 0) + 1,
      producer: "archive",
      event: id(),
      attempts: [],
    };
    try {
      const result = await withOutbound(event, work, ledger.store.now);
      event.status = "success";
      return result;
    } finally {
      if (prior) {
        if (event.attempts.length && prior.attempts.length)
          event.attempts[0].retryOf = prior.attempts.at(-1)!.id;
        event.attempts.unshift(...prior.attempts);
      }
      ledger.record(event, pctxWriter);
    }
  };
  return {
    submit: (action, payload, job) =>
      call(
        action === "knowledge" ? "knowledge" : "memory",
        action === "knowledge" ? "syncFile" : "add",
        () => remote.submit(action, payload, job),
        "archive",
        job.traceId,
        job.operationId,
        action === "messages"
          ? ledger.store.get<{ kinds: UsageEvent["extraction"] }>("nativeSend", job.key)?.kinds
          : undefined,
      ),
    event: (key, trace) =>
      call("memory", "event.get", () => remote.event(key, trace), "archive", trace ?? id()),
    file: (key, trace) =>
      staged
        ? remote.file(key, trace)
        : call("knowledge", "job.status", () => remote.file(key, trace), "archive", trace ?? id()),
    remove: (key, kind) =>
      call(kind ?? "knowledge", "delete", () => remote.remove(key, kind), "archive", id()),
  };
}
import { AsyncLocalStorage } from "node:async_hooks";
export const synthesisSend = new AsyncLocalStorage<() => void>();
const outbound = new AsyncLocalStorage<{ event: UsageEvent; now: () => number }>();
export function withOutbound<Result>(
  event: UsageEvent,
  work: () => Promise<Result>,
  now = Date.now,
) {
  return outbound.run({ event, now }, work);
}
export async function observeSend<Result>(
  send: () => Promise<Result>,
  flags: Pick<Attempt, "retryOf" | "pollFor"> = {},
) {
  const scope = outbound.getStore();
  if (!scope) return send();
  const { event: parent, now } = scope;
  if (parent.purpose === "synthesis") synthesisSend.getStore()?.();
  const attempt: Attempt = { ...flags, id: id(), sentAt: now(), status: "failed" };
  if (["event.get", "job.status", "parse", "parsex.status"].includes(parent.operation))
    attempt.pollFor = parent.traceId;
  parent.attempts.push(attempt);
  try {
    const response = await send();
    attempt.status = response instanceof Response && !response.ok ? "failed" : "success";
    return response;
  } finally {
    attempt.ms = Math.max(0, now() - attempt.sentAt);
  }
}
