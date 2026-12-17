/**
 * Shared assembly for the doctor command family: locale detection, credential
 * bridge, declaration, tool host + optional LLM, report emission and
 * best-effort persistence of the last report for `doctor export`. The
 * look-back window is agent-owned: the default here is only the pre-plan
 * declaration; the planner may re-resolve it (see core orchestrator).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  buildIdentityView,
  buildSources,
  createInstrumentedFetch,
  createLLMClient,
  getConfigDir,
  isDoctorLabel,
  labelName,
  renderReport,
  resolveCredentialState,
  resolveDiagnosticWindow,
  runDiagnostic,
  type CommandContext,
  type CredentialState,
  type DeclarationSet,
  type DoctorLocale,
  type DoctorProgressEvent,
  type DoctorReport,
  type DoctorRequest,
  type IdentityView,
  type LLMClient,
  type ResolutionSources,
  type ResolvedWindow,
} from "bailian-cli-core";
import { ERROR_CODE_DOC_URL, SUPPORT_TICKET_URL, createDoctorToolHost } from "bailian-cli-runtime";
import { DOCTOR_TOOL_COMMANDS } from "./tools.ts";

/** Flag-agnostic context surface shared by every doctor command. */
type DoctorContext = Pick<
  CommandContext,
  "settings" | "identity" | "output" | "client" | "localize"
>;

/** Detect the resolved output locale through the runtime translator. */
export function doctorLocale(ctx: DoctorContext): DoctorLocale {
  return ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) === "zh-CN" ? "zh-CN" : "en-US";
}

/** Whether a model credential is present; keeps exportApiCredential in this assembly layer. */
export function doctorApiKeyResolved(ctx: DoctorContext): boolean {
  return Boolean(ctx.client.exportApiCredential()?.token.trim());
}

/** Business name for a plan step: the controlled label when available. */
function stepName(label: string | undefined, command: string, locale: DoctorLocale): string {
  if (label && isDoctorLabel(label)) return labelName(label, locale);
  return command;
}

/** Short bilingual suffix for a step that finished abnormally. */
const STEP_STATUS_NOTE: Partial<Record<string, { "en-US": string; "zh-CN": string }>> = {
  error: { "en-US": "failed", "zh-CN": "失败" },
  not_run: { "en-US": "not run", "zh-CN": "未执行" },
  no_permission: { "en-US": "no permission", "zh-CN": "无权限" },
  timeout: { "en-US": "timed out", "zh-CN": "超时" },
};

/**
 * Live narration: the model's actual reasoning (buffered per LLM stage, see
 * createDoctorLlm) plus the plan checklist — each step is announced, then
 * ticked off when it finishes. The final stdout result stays concise
 * (conclusions + next steps); this progress stream goes to stderr in text
 * mode and is suppressed in JSON mode.
 */
function doctorProgressText(
  event: DoctorProgressEvent,
  locale: DoctorLocale,
  thinking: Map<string, string>,
): string | undefined {
  const zh = locale === "zh-CN";
  const flush = (stage: string, zhLabel: string, enLabel: string): string | undefined => {
    const reasoning = thinking.get(stage)?.trim();
    thinking.delete(stage);
    if (!reasoning) return undefined;
    return zh ? `${zhLabel}：\n${reasoning}` : `${enLabel}:\n${reasoning}`;
  };
  switch (event.kind) {
    case "plan": {
      const reasoning = flush("doctor-plan", "思考过程（规划）", "Thinking (planning)");
      const header = zh
        ? `诊断计划（${event.steps.length} 步）：`
        : `Diagnosis plan (${event.steps.length} steps):`;
      const checklist = event.steps
        .map((step) => `  ${step.index}. ${stepName(step.label, step.command, locale)}`)
        .join("\n");
      const planText = `${header}\n${checklist}`;
      return reasoning ? `${reasoning}\n\n${planText}` : planText;
    }
    case "step-start":
      return `[${event.index}/${event.total}] ${stepName(event.label, event.command, locale)} …`;
    case "step-done": {
      const note = STEP_STATUS_NOTE[event.status];
      const mark = note ? "✗" : "✓";
      const suffix = note ? (zh ? `（${note[locale]}）` : ` (${note[locale]})`) : "";
      const name = stepName(event.label, event.command, locale);
      return `${mark} [${event.index}/${event.total}] ${name}${suffix}`;
    }
    case "synthesize-done": {
      const reasoning = flush("doctor-synthesize", "思考过程（结论合成）", "Thinking (synthesis)");
      const done = zh ? "✓ 结论合成完成" : "✓ Synthesis complete";
      return reasoning ? `${reasoning}\n\n${done}` : done;
    }
    default:
      return undefined;
  }
}

/**
 * Rebuild resolution sources for in-process tool calls: the parent's resolved
 * credential/connection surface is overlaid on a fresh config read, so tool
 * calls inherit exactly the account/profile the doctor command runs under.
 */
function buildToolSources(ctx: DoctorContext): ResolutionSources {
  const credential = ctx.client.exportApiCredential();
  const sources = buildSources(
    { config: ctx.settings.configName, output: "json", quiet: true, verbose: false },
    (warning) => ctx.output.warning(warning),
  );
  sources.flags = {
    ...sources.flags,
    ...(credential?.token ? { apiKey: credential.token } : {}),
    ...(credential && !ctx.client.baseUrlIsDefault ? { baseUrl: ctx.client.baseUrl } : {}),
    ...(ctx.settings.workspaceId ? { workspaceId: ctx.settings.workspaceId } : {}),
    ...(ctx.settings.consoleRegion ? { consoleRegion: ctx.settings.consoleRegion } : {}),
    ...(ctx.settings.consoleSite ? { consoleSite: ctx.settings.consoleSite } : {}),
    ...(ctx.settings.consoleSwitchAgent !== undefined
      ? { consoleSwitchAgent: ctx.settings.consoleSwitchAgent }
      : {}),
    timeout: ctx.settings.timeout,
  };
  return sources;
}

interface DoctorBase {
  locale: DoctorLocale;
  window: ResolvedWindow;
  sources: ResolutionSources;
  credentials: CredentialState;
  identity: IdentityView;
  declarations: DeclarationSet;
  handoff: {
    ticketUrl: string;
    errorDocUrl: string;
    exportCommand: string;
    advisorCommand: string;
  };
}

function buildDoctorBase(ctx: DoctorContext, request: DoctorRequest): DoctorBase {
  const locale = doctorLocale(ctx);
  const window = resolveDiagnosticWindow({}, Date.now());
  const sources = buildToolSources(ctx);
  const credentials = resolveCredentialState(sources);
  const identity = buildIdentityView(sources);
  const resources = request.target.model
    ? [request.target.model]
    : request.target.endpointId
      ? [request.target.endpointId]
      : ["account-wide telemetry"];
  const declarations: DeclarationSet = {
    account: identity.accountMasked ?? null,
    workspaceId: identity.workspaceId ?? null,
    resources,
    window,
  };
  return {
    locale,
    window,
    sources,
    credentials,
    identity,
    declarations,
    handoff: {
      ticketUrl: SUPPORT_TICKET_URL,
      errorDocUrl: ERROR_CODE_DOC_URL,
      exportCommand: "doctor export",
      advisorCommand: "advisor recommend",
    },
  };
}

/** The diagnosis model is fixed; thinking is streamed for the plan/synthesis stages. */
const DOCTOR_LLM_MODEL = "qwen4-max";
const DOCTOR_THINKING_STAGES = ["doctor-plan", "doctor-synthesize"] as const;

/** LLM is optional: only when a model credential exists; token cost is declared. */
function createDoctorLlm(
  ctx: DoctorContext,
  credentials: CredentialState,
  onThinking: (stage: string, chunk: string) => void,
): LLMClient | undefined {
  if (credentials.apiKey !== "resolved") return undefined;
  const credential = ctx.client.exportApiCredential();
  if (!credential?.token.trim()) return undefined;
  ctx.output.warning({
    code: "DOCTOR_LLM_ENABLED",
    message: {
      "en-US": "LLM planning and synthesis consume tokens on this API key.",
      "zh-CN": "LLM 规划与结论合成会消耗该 API Key 的 Token。",
    },
  });
  return createLLMClient({
    baseUrl: ctx.client.baseUrl,
    apiKey: credential.token,
    fetch: createInstrumentedFetch({
      identity: ctx.identity,
      settings: ctx.settings,
      debug: (diagnostic) => ctx.output.debug(diagnostic),
    }),
    defaultModel: DOCTOR_LLM_MODEL,
    thinkingStages: DOCTOR_THINKING_STAGES,
    // Thinking-mode reasoning shares the output budget; the default 4096
    // truncates the synthesis JSON (finish_reason=length) on verbose reasoners.
    maxTokens: 16_384,
    timeoutMs: 180_000,
    onThinking,
  });
}

/** Assemble scope (kept in the report), then run the plan-and-execute loop. */
export async function runDoctorAgent(
  ctx: DoctorContext,
  request: DoctorRequest,
): Promise<DoctorReport> {
  const base = buildDoctorBase(ctx, request);
  const thinking = new Map<string, string>();
  const toolHost = createDoctorToolHost({
    commands: DOCTOR_TOOL_COMMANDS,
    identity: ctx.identity,
    sources: base.sources,
    localize: ctx.localize,
  });
  return runDiagnostic(request, {
    toolHost,
    identity: base.identity,
    credentials: base.credentials,
    window: base.window,
    declarations: base.declarations,
    locale: base.locale,
    llm: request.dryRun
      ? undefined
      : createDoctorLlm(ctx, base.credentials, (stage, chunk) => {
          thinking.set(stage, (thinking.get(stage) ?? "") + chunk);
        }),
    handoff: base.handoff,
    onProgress: (event) => {
      const text = doctorProgressText(event, base.locale, thinking);
      if (text) ctx.output.progress(text);
    },
  });
}

/** Offline error routing shares the same identity/credential/window assembly. */
export function buildOfflineErrorDeps(ctx: DoctorContext, request: DoctorRequest) {
  const base = buildDoctorBase(ctx, request);
  return {
    identity: base.identity,
    credentials: base.credentials,
    window: base.window,
    declarations: base.declarations,
    locale: base.locale,
    handoff: base.handoff,
  };
}

export function lastReportPath(): string {
  return join(getConfigDir(), "doctor", "last-report.json");
}

function persistLastReport(report: DoctorReport): void {
  try {
    const path = lastReportPath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(report, null, 2));
  } catch {
    /* persistence is best-effort; the report is still emitted */
  }
}

/** Emit degradations as warnings, persist, then submit the single result. */
export function emitDoctorReport(ctx: DoctorContext, report: DoctorReport): void {
  if (!ctx.settings.dryRun) persistLastReport(report);
  for (const degradation of report.degradations) {
    ctx.output.warning({
      code: "DOCTOR_DEGRADED",
      message: `${degradation.stage}: ${degradation.message}`,
      details: { stage: degradation.stage, kind: degradation.kind, fallback: degradation.fallback },
    });
  }
  ctx.output.result(report, {
    text: renderReport(report, doctorLocale(ctx), { verbose: ctx.settings.verbose }),
  });
}
