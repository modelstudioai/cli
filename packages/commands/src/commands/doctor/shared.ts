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

function stepName(label: string | undefined, command: string, locale: DoctorLocale): string {
  if (label && isDoctorLabel(label)) return labelName(label, locale);
  return label ?? command;
}

/**
 * Render live progress as business text: the plan, which check is running and
 * what it returned. Protocol ids stay in the JSON report, not on the terminal.
 */
function doctorProgressText(event: DoctorProgressEvent, locale: DoctorLocale): string | undefined {
  const zh = locale === "zh-CN";
  switch (event.kind) {
    case "plan": {
      const source =
        event.source === "llm"
          ? zh
            ? "LLM 规划"
            : "LLM-planned"
          : zh
            ? "内置计划"
            : "built-in plan";
      const header = zh
        ? `检查计划（${source}，共 ${event.steps.length} 项）：`
        : `Plan (${source}, ${event.steps.length} checks):`;
      const steps = event.steps
        .map(
          (step) =>
            `  ${step.index}. ${stepName(step.label, step.command, locale)} — ${step.command}`,
        )
        .join("\n");
      const windowLine = ((): string => {
        if (event.window?.source !== "agent") return "";
        const days = Math.round((event.window.end - event.window.start) / 86_400_000);
        const range = `${new Date(event.window.start).toISOString()} .. ${new Date(event.window.end).toISOString()}`;
        return zh
          ? `\n时间窗：agent 选定 ${days} 天（${range}）`
          : `\nWindow: agent-selected ${days} day(s) (${range})`;
      })();
      return `${header}\n${steps}${windowLine}`;
    }
    case "step-start": {
      const name = stepName(event.label, event.command, locale);
      return zh
        ? `[${event.index}/${event.total}] 正在检查${name}（${event.command}）…`
        : `[${event.index}/${event.total}] Checking ${name} (${event.command})…`;
    }
    case "step-done": {
      const name = stepName(event.label, event.command, locale);
      const outcome = ((): string => {
        switch (event.status) {
          case "ok":
            return event.records !== undefined
              ? zh
                ? `${event.records} 条记录`
                : `${event.records} record(s)`
              : zh
                ? "完成"
                : "done";
          case "no_data":
            return zh ? "时间窗内无数据" : "no data in window";
          case "not_run":
            return zh ? "跳过——缺少凭证" : "skipped — missing credential";
          case "no_permission":
            return zh ? "跳过——无权限" : "skipped — permission denied";
          case "timeout":
            return zh ? "超时" : "timed out";
          default:
            return zh
              ? `失败——${event.message ?? "error"}`
              : `failed — ${event.message ?? "error"}`;
        }
      })();
      return `[${event.index}/${event.total}] ${name}: ${outcome}`;
    }
    case "synthesize-done":
      return zh
        ? `结论合成完成：${event.findings} 条结论${event.degraded ? "（仅事实兜底）" : ""}`
        : `Synthesis complete: ${event.findings} finding(s)${event.degraded ? " (facts-only fallback)" : ""}`;
    case "grounding-done":
      if (event.violations === 0) return undefined;
      return zh
        ? `证据校验修正了 ${event.violations} 条结论`
        : `Grounding corrected ${event.violations} finding(s)`;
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

/** LLM is optional: only when a model credential exists; token cost is declared. */
function createDoctorLlm(ctx: DoctorContext, credentials: CredentialState): LLMClient | undefined {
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
    thinkingStages: [],
  });
}

/** Declare scope before any network call, then run the plan-and-execute loop. */
export async function runDoctorAgent(
  ctx: DoctorContext,
  request: DoctorRequest,
): Promise<DoctorReport> {
  const base = buildDoctorBase(ctx, request);
  ctx.output.info({
    "en-US": `Diagnosing ${base.declarations.resources.join(", ")}; workspace ${base.declarations.workspaceId ?? "(default)"}; default window ${new Date(base.window.start).toISOString()} .. ${new Date(base.window.end).toISOString()} (the agent may adjust it).`,
    "zh-CN": `诊断对象：${base.declarations.resources.join("、")}；业务空间：${base.declarations.workspaceId ?? "（默认）"}；默认时间窗：${new Date(base.window.start).toISOString()} .. ${new Date(base.window.end).toISOString()}（agent 可自行调整）。`,
  });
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
    llm: request.dryRun ? undefined : createDoctorLlm(ctx, base.credentials),
    handoff: base.handoff,
    onProgress: (event) => {
      const text = doctorProgressText(event, base.locale);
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
  ctx.output.result(report, { text: renderReport(report, doctorLocale(ctx)) });
}
