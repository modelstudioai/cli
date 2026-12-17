/**
 * The diagnosis plan board: a numbered checklist whose items are ticked
 * inline as steps complete — no separate per-step narration lines.
 *
 * TTY: the checklist is redrawn in place (pending / ▸ running / ✓ done /
 * ✗ abnormal) and erased entirely once synthesis concludes, so the console
 * ends with only the final conclusion and next steps.
 *
 * Non-TTY (pipes/redirects): the checklist is printed once and each completed
 * step appends one log line; nothing is erased.
 */
import { isDoctorLabel, labelName, type DoctorLocale } from "bailian-cli-core";
import { eraseLines, truncateToWidth } from "./terminal-lines.ts";

export interface PlanBoardStep {
  index: number;
  label?: string;
  command: string;
}

export interface PlanBoardOptions {
  locale: DoctorLocale;
  /** Mirror the progress gate: only text output, not quiet. */
  enabled: boolean;
  isTTY: boolean;
  columns: number;
  write: (chunk: string) => void;
}

export interface PlanBoard {
  show(steps: PlanBoardStep[]): void;
  start(index: number): void;
  done(index: number, status: string): void;
  /** Synthesis concluded: erase the board (TTY) so only the result remains. */
  finish(): void;
}

/** Short bilingual suffix for a step that finished abnormally. */
const STATUS_NOTE: Record<string, { "en-US": string; "zh-CN": string }> = {
  error: { "en-US": "failed", "zh-CN": "失败" },
  not_run: { "en-US": "not run", "zh-CN": "未执行" },
  no_permission: { "en-US": "no permission", "zh-CN": "无权限" },
  timeout: { "en-US": "timed out", "zh-CN": "超时" },
};

type StepState = "pending" | "running" | "done";

interface BoardStep extends PlanBoardStep {
  state: StepState;
  note?: { "en-US": string; "zh-CN": string };
}

function stepName(step: PlanBoardStep, locale: DoctorLocale): string {
  if (step.label && isDoctorLabel(step.label)) return labelName(step.label, locale);
  return step.command;
}

export function createPlanBoard(options: PlanBoardOptions): PlanBoard {
  const { locale, enabled, isTTY, columns, write } = options;
  const zh = locale === "zh-CN";
  const lineWidth = Math.max(8, columns - 1);
  let steps: BoardStep[] = [];
  let rendered = 0;

  const header = (): string =>
    zh ? `诊断计划（${steps.length} 步）：` : `Diagnosis plan (${steps.length} steps):`;

  const stepLine = (step: BoardStep): string => {
    const name = stepName(step, locale);
    const suffix = step.note ? (zh ? `（${step.note[locale]}）` : ` (${step.note[locale]})`) : "";
    if (step.state === "done") return `${step.note ? "✗" : "✓"} ${step.index}. ${name}${suffix}`;
    if (step.state === "running") return `▸ ${step.index}. ${name} …`;
    return `  ${step.index}. ${name}`;
  };

  const redraw = (): void => {
    const content = [header(), ...steps.map(stepLine)].map((line) =>
      truncateToWidth(line, lineWidth),
    );
    if (rendered > 0) write(eraseLines(rendered));
    write(`${content.join("\n")}\n`);
    rendered = content.length;
  };

  const find = (index: number): BoardStep | undefined => steps.find((step) => step.index === index);

  return {
    show(planSteps) {
      if (!enabled) return;
      steps = planSteps.map((step) => ({ ...step, state: "pending" }));
      if (isTTY) {
        redraw();
      } else {
        const checklist = steps.map((step) => `  ${step.index}. ${stepName(step, locale)}`);
        write(`${header()}\n${checklist.join("\n")}\n`);
      }
    },
    start(index) {
      if (!enabled || !isTTY) return;
      const step = find(index);
      if (!step || step.state !== "pending") return;
      step.state = "running";
      redraw();
    },
    done(index, status) {
      if (!enabled) return;
      const step = find(index);
      if (!step) return;
      step.state = "done";
      step.note = STATUS_NOTE[status];
      if (isTTY) {
        redraw();
      } else {
        const mark = step.note ? "✗" : "✓";
        const suffix = step.note
          ? zh
            ? `（${step.note[locale]}）`
            : ` (${step.note[locale]})`
          : "";
        write(`${mark} [${index}/${steps.length}] ${stepName(step, locale)}${suffix}\n`);
      }
    },
    finish() {
      if (!enabled) return;
      if (isTTY) {
        if (rendered > 0) write(eraseLines(rendered));
        rendered = 0;
        steps = [];
      } else {
        write(zh ? "✓ 结论合成完成\n" : "✓ Synthesis complete\n");
      }
    },
  };
}
