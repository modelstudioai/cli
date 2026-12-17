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

/** Terminal display width: CJK/fullwidth glyphs occupy two columns. */
function charWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  const wide =
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x20000 && code <= 0x3fffd);
  return wide ? 2 : 1;
}

/** Clamp one reasoning line to a single visual terminal line. */
function truncateToWidth(text: string, maxWidth: number): string {
  let width = 0;
  let end = 0;
  for (const char of text) {
    const next = width + charWidth(char);
    if (next > maxWidth) break;
    width = next;
    end += char.length;
  }
  return end < text.length ? `${text.slice(0, end)}…` : text;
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
    if (state.rendered > 0) write(`\x1b[${state.rendered}A\x1b[0J`);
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
