/**
 * Live streaming of the diagnosis model's reasoning (reasoning_content).
 *
 * TTY: reasoning is shown as a fixed-height rolling window under a stage
 * header and redrawn in place as chunks arrive; when the stage finishes the
 * whole window is erased, so the console keeps only the plan checklist, the
 * step ticks and the final conclusion — never the thinking itself. Erasing
 * the last K written lines is scroll-safe as long as K fits the screen.
 *
 * Non-TTY (pipes/redirects): the full reasoning is streamed verbatim for
 * logs, without any ANSI control sequences.
 */
import type { DoctorLocale } from "bailian-cli-core";
import { eraseLines, truncateToWidth } from "./terminal-lines.ts";

const STAGE_LABEL: Record<string, { "en-US": string; "zh-CN": string }> = {
  "doctor-plan": { "en-US": "Thinking (planning)", "zh-CN": "思考过程（规划）" },
  "doctor-synthesize": { "en-US": "Thinking (synthesis)", "zh-CN": "思考过程（结论合成）" },
};

export interface ThinkingStreamOptions {
  locale: DoctorLocale;
  /** Mirror the progress gate: only text output, not quiet. */
  enabled: boolean;
  isTTY: boolean;
  columns: number;
  rows: number;
  write: (chunk: string) => void;
}

export interface ThinkingStream {
  /** Stream one reasoning chunk of a stage as it arrives. */
  push(stage: string, chunk: string): void;
  /** Stage complete: erase the thinking window (TTY) so only results remain. */
  finish(stage: string): void;
}

interface StageState {
  headerWritten: boolean;
  /** Completed reasoning lines. */
  lines: string[];
  /** Current incomplete line. */
  pending: string;
  /** Visual lines currently on screen (TTY only). */
  rendered: number;
}

export function createThinkingStream(options: ThinkingStreamOptions): ThinkingStream {
  const { locale, enabled, isTTY, columns, rows, write } = options;
  const zh = locale === "zh-CN";
  const windowSize = Math.max(3, Math.min(8, rows - 4));
  const lineWidth = Math.max(8, columns - 1);
  const states = new Map<string, StageState>();

  const labelFor = (stage: string): string => {
    const label = STAGE_LABEL[stage] ?? { "en-US": "Thinking", "zh-CN": "思考过程" };
    return zh ? `${label["zh-CN"]}：` : `${label["en-US"]}:`;
  };

  const erase = (state: StageState): void => {
    if (state.rendered > 0) write(eraseLines(state.rendered));
    state.rendered = 0;
  };

  return {
    push(stage, chunk) {
      if (!enabled || !chunk) return;
      let state = states.get(stage);
      if (!state) {
        state = { headerWritten: false, lines: [], pending: "", rendered: 0 };
        states.set(stage, state);
      }
      if (!isTTY) {
        if (!state.headerWritten) {
          write(`${labelFor(stage)}\n`);
          state.headerWritten = true;
        }
        write(chunk);
        state.pending = chunk.endsWith("\n") ? "" : chunk;
        return;
      }
      for (const char of chunk) {
        if (char === "\n" || char === "\r") {
          state.lines.push(state.pending);
          state.pending = "";
        } else {
          state.pending += char;
        }
      }
      const visible = [...state.lines, ...(state.pending ? [state.pending] : [])];
      const window = visible.slice(-windowSize).map((line) => truncateToWidth(line, lineWidth));
      const content = [labelFor(stage), ...window];
      erase(state);
      write(`${content.join("\n")}\n`);
      state.rendered = content.length;
      state.headerWritten = true;
    },
    finish(stage) {
      const state = states.get(stage);
      states.delete(stage);
      if (!enabled || !state || !state.headerWritten) return;
      if (isTTY) {
        erase(state);
      } else if (state.pending) {
        write("\n");
      }
    },
  };
}
