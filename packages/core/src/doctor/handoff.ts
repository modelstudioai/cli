/**
 * Handoff block: where the user goes next (support ticket, error-code doc,
 * export command, related skills). URLs and product command paths are injected
 * by the caller — core never hardcodes console URLs or binary prefixes.
 */
import type { DoctorCommandPath, DoctorLocale, Finding, HandoffInfo } from "./types.ts";

export interface HandoffOptions {
  locale: DoctorLocale;
  ticketUrl?: string;
  errorDocUrl?: string;
  /** Command path without binary prefix, e.g. "doctor export". */
  exportCommand?: string;
  /** Command path without binary prefix for model selection advice. */
  advisorCommand?: string;
}

const RELATED_SKILLS: Record<DoctorCommandPath, string[]> = {
  doctor: ["bailian-api-health", "bailian-cost-check", "bailian-eol-check"],
  "doctor.error": ["bailian-api-health", "bailian-docs-llm-wiki"],
  "doctor.model": ["bailian-api-health", "bailian-eol-check", "bailian-model-recommend"],
  "doctor.endpoint": ["bailian-finetune", "bailian-api-health"],
  "doctor.export": ["bailian-api-health"],
  "doctor.auth": ["bailian-api-health"],
  "doctor.agent": ["bailian-api-health"],
  "doctor.account": ["bailian-cost-check", "bailian-api-health"],
};

export function buildHandoff(
  command: DoctorCommandPath,
  findings: readonly Finding[],
  options: HandoffOptions,
): HandoffInfo {
  const hasDeprecation = findings.some((finding) => finding.label === "deprecation");
  const advisorHint =
    hasDeprecation && options.advisorCommand
      ? options.locale === "zh-CN"
        ? `如需替换模型推荐，可运行：${options.advisorCommand}`
        : `For replacement-model recommendations, run: ${options.advisorCommand}`
      : undefined;
  return {
    ...(options.exportCommand ? { exportCommand: options.exportCommand } : {}),
    ...(options.ticketUrl ? { ticketUrl: options.ticketUrl } : {}),
    relatedSkills: RELATED_SKILLS[command],
    ...(advisorHint ? { modelAdvisorHint: advisorHint } : {}),
  };
}
