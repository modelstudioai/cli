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
  renderReport,
  resolveCredentialState,
  resolveDiagnosticWindow,
  runDiagnostic,
  type CommandContext,
  type CredentialState,
  type DeclarationSet,
  type DoctorLocale,
  type DoctorReport,
  type DoctorRequest,
  type IdentityView,
  type LLMClient,
  type ResolutionSources,
  type ResolvedWindow,
} from "bailian-cli-core";
import { ERROR_CODE_DOC_URL, SUPPORT_TICKET_URL, createDoctorToolHost } from "bailian-cli-runtime";
import { doctorRuntimeSources } from "./runtime-sources.ts";
import { DOCTOR_TOOL_COMMANDS } from "./tools.ts";
import { createThinkingStream } from "./thinking-stream.ts";
import { createPlanBoard } from "./plan-board.ts";

/** Flag-agnostic context surface shared by every doctor command. */
export type DoctorContext = Pick<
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

/** Keep the selected control Profile while forwarding the effective model pair. */
export function buildToolSources(ctx: DoctorContext): ResolutionSources {
  const credential = ctx.client.exportApiCredential();
  const sources =
    doctorRuntimeSources(ctx).sources ??
    buildSources(
      { config: ctx.settings.recoveryConfigName ?? ctx.settings.configName },
      (warning) => ctx.output.warning(warning),
      ctx.settings.preControlPlane,
    );
  return {
    ...sources,
    // A missing model credential must stay missing even if the control Profile holds a Key.
    ...(!credential && {
      file: { ...sources.file, api_key: undefined, api_key_capabilities: undefined },
      env: { ...sources.env, DASHSCOPE_API_KEY: undefined },
    }),
    flags: {
      ...sources.flags,
      output: "json",
      quiet: true,
      verbose: false,
      // A forwarded key is a flag credential, so even a derived trial URL must travel with it.
      apiKey: credential?.token,
      baseUrl: credential?.baseUrl ?? sources.flags.baseUrl,
      ...(ctx.settings.workspaceId ? { workspaceId: ctx.settings.workspaceId } : {}),
      ...(ctx.settings.consoleRegion ? { consoleRegion: ctx.settings.consoleRegion } : {}),
      ...(ctx.settings.consoleSite ? { consoleSite: ctx.settings.consoleSite } : {}),
      ...(ctx.settings.consoleSwitchAgent !== undefined
        ? { consoleSwitchAgent: ctx.settings.consoleSwitchAgent }
        : {}),
      timeout: ctx.settings.timeout,
    },
  };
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

/** LLM is optional: only when a model credential exists. */
function createDoctorLlm(
  ctx: DoctorContext,
  credentials: CredentialState,
  onThinking: (stage: string, chunk: string) => void,
): LLMClient | undefined {
  if (credentials.apiKey !== "resolved") return undefined;
  const credential = ctx.client.exportApiCredential();
  if (!credential?.token.trim()) return undefined;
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

/** Fast non-thinking LLM for the ticket title summary; same credential gate as the diagnosis LLM. */
export function createTicketTitleLlm(ctx: DoctorContext): LLMClient | undefined {
  const credential = ctx.client.exportApiCredential();
  if (!credential?.token.trim()) return undefined;
  return createLLMClient({
    baseUrl: ctx.client.baseUrl,
    apiKey: credential.token,
    fetch: createInstrumentedFetch({
      identity: ctx.identity,
      settings: ctx.settings,
      debug: (diagnostic) => ctx.output.debug(diagnostic),
    }),
    maxTokens: 256,
    timeoutMs: 20_000,
  });
}

/** Assemble scope (kept in the report), then run the plan-and-execute loop. */
export async function runDoctorAgent(
  ctx: DoctorContext,
  request: DoctorRequest,
): Promise<DoctorReport> {
  const base = buildDoctorBase(ctx, request);
  const liveEnabled = ctx.settings.output === "text" && !ctx.settings.quiet;
  const liveTerminal = {
    enabled: liveEnabled,
    isTTY: process.stderr.isTTY === true,
    columns: process.stderr.columns ?? 80,
    write: (chunk: string) => process.stderr.write(chunk),
  };
  const thinkingStream = createThinkingStream({
    ...liveTerminal,
    locale: base.locale,
    rows: process.stderr.rows ?? 24,
  });
  const planBoard = createPlanBoard({ ...liveTerminal, locale: base.locale });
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
      : createDoctorLlm(ctx, base.credentials, (stage, chunk) => thinkingStream.push(stage, chunk)),
    handoff: base.handoff,
    onProgress: (event) => {
      // Live regions are transient: thinking is erased when its stage ends,
      // the plan board is erased once synthesis concludes — the console keeps
      // only the final conclusion and next steps (stdout).
      switch (event.kind) {
        case "plan":
          thinkingStream.finish("doctor-plan");
          planBoard.show(event.steps);
          break;
        case "step-start":
          planBoard.start(event.index);
          break;
        case "step-done":
          planBoard.done(event.index, event.status);
          break;
        case "synthesize-done":
          thinkingStream.finish("doctor-synthesize");
          planBoard.finish();
          break;
        default:
          break;
      }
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
