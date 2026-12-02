import {
  BoxRenderable,
  type CliRenderer,
  MarkdownRenderable,
  ScrollBoxRenderable,
  type SyntaxStyle,
  TextRenderable,
} from "@opentui/core";
import { displayWidth } from "bailian-cli-runtime";
import { eventData, eventThread, type ManagedEvent } from "./tui-api.ts";
import { cleanTerminalText } from "./tui-tools.ts";
import {
  compactToolText,
  formatToolDetails,
  projectTranscriptEvent,
  readToolArgument,
  transcriptFiles,
  type TranscriptFile,
  type TranscriptPart,
} from "./tui-transcript.ts";

export const conversationInset = 2;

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

interface AssistantCard {
  node: BoxRenderable;
  widths: Map<string, number>;
  columns: number;
}

interface ToolRow {
  card: AssistantCard;
  container: BoxRenderable;
  summary: TextRenderable;
  part: ToolPart;
  details?: TextRenderable;
  expanded: boolean;
  phase?: ToolPhase;
}

interface DetailRow {
  card?: AssistantCard;
  key: string;
  summary: TextRenderable;
  body: TextRenderable;
  label: string;
  content: string;
  expanded: boolean;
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
  if (name === "local_bash" || name === "dsh_pc_bash") {
    const command = readToolArgument(part.arguments, "command");
    const status = /^Exit:\s*(\d+)[ \t]*(?:\r?\n|$)/.exec(part.output ?? "");
    const output = status && part.output?.slice(status[0].length).trim();
    const preview = output && !/[\r\n]/.test(output) ? " · " + compactToolText(output, 32) : "";
    return (
      (command ? "$ " + compactToolText(command) : "Bash") +
      (status ? " · " + t("exit ", "退出码 ") + status[1] + preview : "")
    );
  }
  const file = readToolArgument(part.arguments, "file_path");
  if (name === "dsh_pc_read") return t("Read", "读取") + (file ? " · " + file : "");
  if (name === "dsh_pc_write") return t("Write", "写入") + (file ? " · " + file : "");
  if (name === "dsh_pc_edit") return t("Edit", "编辑") + (file ? " · " + file : "");
  const pattern = readToolArgument(part.arguments, "pattern");
  if (name === "dsh_pc_glob")
    return t("Find files", "查找文件") + (pattern ? " · " + compactToolText(pattern) : "");
  if (name === "dsh_pc_grep")
    return t("Search contents", "搜索内容") + (pattern ? " · " + compactToolText(pattern) : "");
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
  const messages = new Map<
    string,
    { body: MarkdownRenderable | TextRenderable; bubble?: BoxRenderable; card?: AssistantCard }
  >();
  const assistantCards = new Map<string, AssistantCard>();
  const tools = new Map<string, ToolRow>();
  const details = new Map<string, DetailRow>();
  const files = new Map<string, TranscriptFile>();
  const threads = new Map<
    string,
    { name: string; status?: string; entries: Map<string, string> }
  >();
  let expandByDefault = false;
  let hasContent = false;
  let turn = "opening";
  const reasoningTurns = new Map<string, string>();
  const reasoning = new Map<string, Map<string, { text: string; streaming: boolean }>>();

  function textWidth(content: string) {
    return content.split("\n").reduce((width, line) => Math.max(width, displayWidth(line)), 1);
  }

  function bubbleWidth(content: string) {
    return Math.min(78, textWidth(content) + conversationInset * 2);
  }

  function assistantCard(id = turn) {
    const known = assistantCards.get(id);
    if (known) return known;
    const card: AssistantCard = {
      columns: 22,
      widths: new Map(),
      node: new BoxRenderable(renderer, {
        alignSelf: "flex-start",
        width: 22,
        maxWidth: "100%",
        flexDirection: "column",
        flexShrink: 0,
        marginTop: hasContent ? 1 : 0,
        border: true,
        borderStyle: "rounded",
        borderColor: tuiColors.border,
        paddingLeft: conversationInset - 1,
        paddingRight: conversationInset - 1,
      }),
    };
    card.node.add(new TextRenderable(renderer, { content: "Agent", fg: tuiColors.primary }));
    viewport.add(card.node);
    hasContent = true;
    assistantCards.set(id, card);
    return card;
  }

  function resizeCard(card: AssistantCard, key: string, width: number) {
    if (card.widths.get(key) === width) return;
    card.widths.set(key, width);
    let widest = 18;
    for (const partWidth of card.widths.values()) widest = Math.max(widest, partWidth);
    const columns = Math.min(94, widest + conversationInset * 2);
    if (columns === card.columns) return;
    card.columns = columns;
    card.node.width = columns;
  }

  function updateTool(row: ToolRow) {
    const { part } = row;
    const complete = part.output !== undefined;
    const denied = part.approval === "deny";
    const icon = denied ? "×" : complete ? (part.isError ? "×" : "✓") : "⋯";
    const disclosure = row.expanded ? "▾" : "▸";
    const status = denied
      ? t(" · Denied", " · 已拒绝")
      : complete
        ? part.isError
          ? t(" · Failed", " · 失败")
          : ""
        : row.phase === "approval" || part.approval === "requested"
          ? t(" · Needs approval", " · 待批准")
          : row.phase === "rejecting"
            ? t(" · Declining", " · 正在回绝")
            : t(" · Running", " · 执行中");
    const summary = cleanTerminalText(
      disclosure + " " + icon + "  " + toolSummary(part, t) + status,
    );
    row.summary.content = summary;
    row.summary.fg =
      part.isError || denied
        ? tuiColors.danger
        : row.phase === "approval" && !complete
          ? tuiColors.warning
          : tuiColors.muted;

    if (!row.expanded) {
      row.details?.destroy();
      row.details = undefined;
      resizeCard(row.card, "tool:" + part.id, textWidth(summary));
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
    resizeCard(row.card, "tool:" + part.id, Math.max(textWidth(summary), textWidth(details) + 3));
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
      });
      const summary = new TextRenderable(renderer, { wrapMode: "word", selectable: false });
      const card = assistantCard();
      const entry: ToolRow = { card, container, summary, part, expanded: expandByDefault };
      summary.onMouseUp = (event) => {
        if (event.button !== 0 || event.isDragging) return;
        entry.expanded = !entry.expanded;
        updateTool(entry);
      };
      container.add(summary);
      card.node.add(container);
      tools.set(part.id, entry);
      row = entry;
    }
    updateTool(row);
  }

  function updateDetail(row: DetailRow) {
    const summary = cleanTerminalText((row.expanded ? "▾ " : "▸ ") + row.label);
    row.summary.content = summary;
    row.body.visible = row.expanded;
    if (row.card) {
      resizeCard(
        row.card,
        "detail:" + row.key,
        Math.max(textWidth(summary), row.expanded ? textWidth(row.content) + 3 : 0),
      );
    }
  }

  function showDetail(id: string, label: string, content: string, owner = turn, group = true) {
    let row = details.get(id);
    if (!row) {
      const container = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "column",
        flexShrink: 0,
        paddingLeft: group ? 0 : conversationInset,
        paddingRight: group ? 0 : conversationInset,
      });
      const summary = new TextRenderable(renderer, {
        fg: tuiColors.muted,
        selectable: false,
        wrapMode: "word",
      });
      const body = new TextRenderable(renderer, {
        fg: tuiColors.body,
        marginLeft: 3,
        wrapMode: "char",
      });
      const card = group ? assistantCard(owner) : undefined;
      const entry: DetailRow = {
        card,
        key: id,
        summary,
        body,
        label,
        content,
        expanded: expandByDefault,
      };
      summary.onMouseUp = (event) => {
        if (event.button !== 0 || event.isDragging) return;
        entry.expanded = !entry.expanded;
        updateDetail(entry);
      };
      container.add(summary);
      container.add(body);
      if (card) card.node.add(container);
      else {
        viewport.add(container);
        hasContent = true;
      }
      details.set(id, entry);
      row = entry;
    }
    row.label = label;
    row.content = cleanTerminalText(content);
    row.body.content = row.content;
    updateDetail(row);
  }

  function renderThread(event: ManagedEvent, id: string) {
    const data = eventData(event);
    const thread = threads.get(id) ?? { name: id, entries: new Map<string, string>() };
    const name = data?.agent_name ?? data?.name ?? data?.title;
    if (event.type === "thread_created" && typeof name === "string") thread.name = name;
    const status = data?.thread_status ?? data?.status ?? data?.session_status;
    if (
      (event.type === "thread_status" || event.type === "session_status") &&
      typeof status === "string"
    ) {
      thread.status = status;
    }
    const part = projectTranscriptEvent(event);
    if (part?.type === "tool") {
      const previous = thread.entries.get(part.id);
      const label = part.name
        ? toolSummary(part, t)
        : (previous?.split("\n")[0] ?? t("Tool", "工具"));
      thread.entries.set(part.id, label + (part.output ? "\n" + part.output : ""));
    } else if (part) {
      const role = part.type === "message" && part.role === "user" ? t("You", "你") : "Agent";
      thread.entries.set(part.id, role + "\n" + part.text);
    }
    threads.set(id, thread);
    showDetail(
      "thread:" + id,
      t("Sub-agent", "子 Agent") +
        " · " +
        thread.name +
        (thread.status ? " · " + thread.status : ""),
      [id, ...thread.entries.values()].join("\n\n"),
    );
  }

  function renderEvent(event: ManagedEvent) {
    for (const file of transcriptFiles(event)) {
      const filename = file.filename ?? file.id;
      files.set(file.id, file);
      const size = file.size === undefined ? "" : " · " + Math.ceil(file.size / 1024) + " KiB";
      showDetail(
        "file:" + file.id,
        t("File", "文件") + " · " + filename + size,
        [file.contentType, "/download " + file.id].filter(Boolean).join("\n"),
        turn,
        event.role !== "user",
      );
    }
    const thread = eventThread(event);
    if (thread) {
      renderThread(event, thread);
      return;
    }
    const part = projectTranscriptEvent(event);
    if (!part) return;
    if (part.type === "tool") {
      renderTool(part);
      return;
    }
    if (part.type === "reasoning") {
      const root = reasoningTurns.get(part.id) ?? turn;
      reasoningTurns.set(part.id, root);
      const parts = reasoning.get(root) ?? new Map();
      parts.set(part.id, { text: part.text, streaming: part.streaming });
      reasoning.set(root, parts);
      const entries = [...parts.values()];
      showDetail(
        "reasoning:" + root,
        t("Reasoning", "思考过程") + (entries.some((entry) => entry.streaming) ? "…" : ""),
        entries.map((entry) => entry.text).join("\n\n"),
        root,
      );
      return;
    }
    if (part.type === "error") {
      showDetail(
        "error:" + part.id,
        t("Agent error", "Agent 错误") + " · " + compactToolText(part.text),
        part.text,
      );
      return;
    }
    if (part.type !== "message") return;
    const existing = messages.get(part.id);
    const content = cleanTerminalText(part.text);
    if (existing) {
      if (existing.body instanceof MarkdownRenderable) existing.body.streaming = part.streaming;
      if (existing.bubble) existing.bubble.width = bubbleWidth(content);
      if (existing.card) resizeCard(existing.card, "message:" + part.id, textWidth(content));
      existing.body.content = content;
      return;
    }
    const fromUser = part.role === "user";
    if (!fromUser) {
      const card = assistantCard();
      const markdown = new MarkdownRenderable(renderer, {
        content,
        syntaxStyle,
        streaming: part.streaming,
        width: "100%",
        flexShrink: 0,
        marginTop: card.node.getChildren().length > 1 ? 1 : 0,
        fg: tuiColors.body,
      });
      card.node.add(markdown);
      resizeCard(card, "message:" + part.id, textWidth(content));
      messages.set(part.id, { body: markdown, card });
      return;
    }
    turn = part.id;
    const message = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      flexShrink: 0,
      marginTop: hasContent ? 1 : 0,
      paddingLeft: conversationInset,
      paddingRight: conversationInset,
    });
    const bubble = new BoxRenderable(renderer, {
      alignSelf: "flex-end",
      width: bubbleWidth(content),
      maxWidth: "88%",
      flexDirection: "column",
      flexShrink: 0,
      border: true,
      borderStyle: "rounded",
      borderColor: tuiColors.user,
      backgroundColor: tuiColors.user,
      paddingLeft: conversationInset - 1,
      paddingRight: conversationInset - 1,
    });
    const text = new TextRenderable(renderer, { content, wrapMode: "word", fg: tuiColors.body });
    bubble.add(text);
    message.add(bubble);
    messages.set(part.id, { body: text, bubble });
    viewport.add(message);
    hasContent = true;
  }

  return {
    viewport,
    renderEvent,
    file: (id: string) => files.get(id),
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
      for (const row of details.values()) {
        row.expanded = expandByDefault;
        updateDetail(row);
      }
    },
  };
}
