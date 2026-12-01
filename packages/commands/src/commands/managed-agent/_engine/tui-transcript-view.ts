import {
  BoxRenderable,
  type CliRenderer,
  MarkdownRenderable,
  ScrollBoxRenderable,
  type SyntaxStyle,
  TextRenderable,
} from "@opentui/core";
import type { ManagedEvent } from "./tui-api.ts";
import { cleanTerminalText } from "./tui-tools.ts";
import {
  compactToolText,
  formatToolDetails,
  projectTranscriptEvent,
  readToolArgument,
  type TranscriptPart,
} from "./tui-transcript.ts";

export const tuiColors = {
  primary: "#73D9CD",
  body: "#DFE7EE",
  muted: "#99AABA",
  warning: "#FFD28A",
  danger: "#F4948F",
  selected: "#203C48",
  input: "#162530",
  user: "#202E38",
  border: "#395361",
};

type Translate = (en: string, zh: string) => string;
type ToolPart = Extract<TranscriptPart, { type: "tool" }>;
type ToolPhase = "approval" | "running" | "rejecting";

interface ToolRow {
  container: BoxRenderable;
  summary: TextRenderable;
  part: ToolPart;
  details?: TextRenderable;
  expanded: boolean;
  phase?: ToolPhase;
}

function skillNames(output: string | undefined) {
  if (output === undefined) return [];
  try {
    const entries: unknown = JSON.parse(output);
    if (!Array.isArray(entries)) return [];
    return (entries as unknown[]).flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const name = (entry as Record<string, unknown>).name;
      return typeof name === "string" ? [name] : [];
    });
  } catch {
    return [];
  }
}

function toolSummary(part: ToolPart, t: Translate) {
  const name = part.name ?? t("Tool result", "工具结果");
  if (name === "list_local_skills") {
    const skills = skillNames(part.output);
    if (part.output !== undefined && !part.isError) {
      const summary = t(
        "Local skills (" + skills.length + ")",
        "本机 Skill（" + skills.length + "）",
      );
      return skills.length
        ? summary + " · " + skills.slice(0, 3).join(", ") + (skills.length > 3 ? ", …" : "")
        : summary;
    }
    return t("Discover local skills", "发现本机 Skill");
  }
  if (name === "load_local_skill") {
    const skill = readToolArgument(part.arguments, "name");
    return t("Read skill", "读取 Skill") + (skill ? " · " + skill : "");
  }
  if (name === "local_bash") {
    const command = readToolArgument(part.arguments, "command");
    const status = /^Exit:\s*(\d+)[ \t]*(?:\r?\n|$)/.exec(part.output ?? "");
    const output = status && part.output?.slice(status[0].length).trim();
    const preview = output && !/[\r\n]/.test(output) ? " · " + compactToolText(output, 32) : "";
    return (
      (command ? "$ " + compactToolText(command) : "Bash") +
      (status ? " · " + t("exit ", "退出码 ") + status[1] + preview : "")
    );
  }
  return name;
}

export function createTuiTranscript(renderer: CliRenderer, syntaxStyle: SyntaxStyle, t: Translate) {
  const viewport = new ScrollBoxRenderable(renderer, {
    flexGrow: 1,
    minHeight: 1,
    stickyScroll: true,
    stickyStart: "bottom",
    viewportCulling: true,
  });
  const messages = new Map<string, MarkdownRenderable>();
  const tools = new Map<string, ToolRow>();
  let expandByDefault = false;

  function updateTool(row: ToolRow) {
    const { part } = row;
    const complete = part.output !== undefined;
    const icon = complete ? (part.isError ? "×" : "✓") : "⋯";
    const disclosure = row.expanded ? "▾" : "▸";
    const status = complete
      ? part.isError
        ? t(" · Failed", " · 失败")
        : ""
      : row.phase === "approval"
        ? t(" · Needs approval", " · 待批准")
        : row.phase === "rejecting"
          ? t(" · Declining", " · 正在回绝")
          : t(" · Running", " · 执行中");
    row.summary.content = cleanTerminalText(
      disclosure + " " + icon + "  " + toolSummary(part, t) + status,
    );
    row.summary.fg = part.isError
      ? tuiColors.danger
      : row.phase === "approval" && !complete
        ? tuiColors.warning
        : tuiColors.muted;

    if (!row.expanded) {
      row.details?.destroy();
      row.details = undefined;
      return;
    }
    const lines: string[] = [];
    if (part.arguments && part.arguments !== "{}") {
      lines.push(t("Input", "输入") + "\n" + formatToolDetails(part.arguments));
    }
    if (complete) {
      lines.push(t("Output", "输出") + "\n" + (part.output ? formatToolDetails(part.output) : "—"));
    }
    const details = cleanTerminalText(lines.join("\n\n"));
    if (!row.details) {
      row.details = new TextRenderable(renderer, {
        fg: tuiColors.body,
        wrapMode: "char",
        marginLeft: 3,
      });
      row.container.add(row.details);
    }
    row.details.content = details;
  }

  function renderTool(part: ToolPart) {
    let row = tools.get(part.id);
    if (row) {
      row.part = { ...row.part, ...part };
    } else {
      const container = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "column",
        flexShrink: 0,
        paddingLeft: 2,
        paddingRight: 1,
      });
      const summary = new TextRenderable(renderer, { wrapMode: "word", selectable: false });
      const entry: ToolRow = { container, summary, part, expanded: expandByDefault };
      summary.onMouseUp = (event) => {
        if (event.button !== 0 || event.isDragging) return;
        entry.expanded = !entry.expanded;
        updateTool(entry);
      };
      container.add(summary);
      viewport.add(container);
      tools.set(part.id, entry);
      row = entry;
    }
    updateTool(row);
  }

  function renderEvent(event: ManagedEvent) {
    const part = projectTranscriptEvent(event);
    if (!part) return;
    if (part.type === "tool") {
      renderTool(part);
      return;
    }
    const existing = messages.get(part.id);
    const content = cleanTerminalText(part.text);
    if (existing) {
      existing.streaming = part.streaming;
      existing.content = content;
      return;
    }
    const fromUser = part.role === "user";
    const message = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      flexShrink: 0,
      marginTop: 1,
      marginBottom: 1,
      paddingLeft: fromUser ? 1 : 2,
      paddingRight: 2,
      paddingBottom: fromUser ? 1 : 0,
      ...(fromUser && {
        paddingTop: 1,
        backgroundColor: tuiColors.user,
        border: ["left"],
        borderStyle: "single",
        borderColor: tuiColors.primary,
      }),
    });
    message.add(
      new TextRenderable(renderer, {
        content: fromUser ? t("You", "你") : "Agent",
        fg: fromUser ? tuiColors.muted : tuiColors.primary,
      }),
    );
    const markdown = new MarkdownRenderable(renderer, {
      content,
      syntaxStyle,
      streaming: part.streaming,
      width: "100%",
      flexShrink: 0,
      fg: tuiColors.body,
    });
    message.add(markdown);
    viewport.add(message);
    messages.set(part.id, markdown);
  }

  return {
    viewport,
    renderEvent,
    setToolPhase(callId: string, phase: ToolPhase) {
      const row = tools.get(callId);
      if (!row) return;
      row.phase = phase;
      updateTool(row);
    },
    toggleDetails() {
      expandByDefault = !expandByDefault;
      for (const row of tools.values()) {
        row.expanded = expandByDefault;
        updateTool(row);
      }
    },
  };
}
