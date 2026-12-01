import {
  BoxRenderable,
  createCliRenderer,
  ScrollBoxRenderable,
  SelectRenderable,
  SelectRenderableEvents,
  SyntaxStyle,
  TextareaRenderable,
  TextRenderable,
} from "@opentui/core";
import type { LocalizedText } from "bailian-cli-core";
import { registerInterruptHandler } from "bailian-cli-runtime";
import { basename } from "node:path";
import {
  ManagedTuiApi,
  type AgentVersion,
  type ManagedPage,
  type ManagedSession,
} from "./tui-api.ts";
import { ManagedTuiSession } from "./tui-session.ts";
import {
  cleanTerminalText as plainDisplay,
  localTuiTools,
  type ToolApproval,
} from "./tui-tools.ts";
import { createTuiTranscript, tuiColors as color } from "./tui-transcript-view.ts";

interface TuiOptions {
  apiKey: string;
  baseUrl: string;
  workspace: string;
  project: string;
  agent?: string;
  session?: string;
  localize(text: LocalizedText): string;
}

interface Choice {
  name: string;
  description: string;
  select(): void;
}

const editorKeys = [
  { name: "return", action: "submit" },
  { name: "return", shift: true, action: "newline" },
  { name: "j", ctrl: true, action: "newline" },
] as const;

function errorText(error: unknown) {
  return plainDisplay(error instanceof Error ? error.message : String(error));
}

function sessionAgentId(session: ManagedSession) {
  return session.agent?.id ?? session.agent_id;
}

export async function runManagedAgentTui(options: TuiOptions) {
  const api = new ManagedTuiApi(options.baseUrl, options.apiKey);
  const lifetime = new AbortController();
  let pendingApproval: ((allow: boolean) => void) | undefined;
  let finish: (() => void) | undefined;
  const closed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    onDestroy: () => {
      lifetime.abort();
      pendingApproval?.(false);
      finish?.();
    },
  });
  const unsubscribe = registerInterruptHandler(() => renderer.destroy());
  const signal = lifetime.signal;
  const t = (en: string, zh: string) => options.localize({ "en-US": en, "zh-CN": zh });
  const style = SyntaxStyle.fromStyles(
    {
      default: { fg: color.body },
      comment: { fg: color.muted },
      keyword: { fg: "#C7ABF7" },
      string: { fg: "#A9D5A2" },
      "markup.heading": { fg: color.primary, bold: true },
      "markup.raw": { fg: color.warning },
    },
    renderer.nativeScene,
  );

  let scene: BoxRenderable | undefined;
  let active: ManagedTuiSession | undefined;
  let sessionLifetime: AbortController | undefined;
  let escape: () => void = () => showMenu();
  let pageKey: ((direction: number) => void) | undefined;
  let toolDetailsKey: (() => void) | undefined;
  let busy = false;
  let preferredAgent = options.agent;

  const root = new BoxRenderable(renderer, {
    id: "managed-agent-root",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    paddingLeft: 1,
    paddingRight: 1,
  });
  renderer.root.add(root);
  const addText = (parent: BoxRenderable, content: string, fg = color.body) => {
    const text = new TextRenderable(renderer, {
      content: plainDisplay(content),
      fg,
      wrapMode: "word",
    });
    parent.add(text);
    return text;
  };
  function reset(title: string, back: () => void = showMenu, showConnection = true) {
    pendingApproval?.(false);
    sessionLifetime?.abort();
    active = undefined;
    scene?.destroyRecursively();
    scene = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1, minHeight: 0 });
    root.add(scene);
    addText(scene, title, color.primary);
    if (showConnection) addText(scene, options.workspace + "  ·  " + options.project, color.muted);
    escape = back;
    pageKey = undefined;
    toolDetailsKey = undefined;
    return scene;
  }

  function perform(action: () => Promise<void>, failed: (error: unknown) => void) {
    if (busy || signal.aborted) return;
    busy = true;
    void action()
      .catch((error) => {
        if (!signal.aborted) failed(error);
      })
      .finally(() => {
        busy = false;
      });
  }

  function select(parent: BoxRenderable, choices: Choice[], maxHeight?: number) {
    const list = new SelectRenderable(renderer, {
      flexGrow: maxHeight ? 0 : 1,
      ...(maxHeight ? { height: maxHeight } : {}),
      options: choices.map(({ name, description }) => ({
        name: plainDisplay(name),
        description: plainDisplay(description),
      })),
      textColor: color.body,
      focusedTextColor: color.body,
      selectedBackgroundColor: color.selected,
      selectedTextColor: color.primary,
      descriptionColor: color.muted,
    });
    parent.add(list);
    list.on(SelectRenderableEvents.ITEM_SELECTED, (index: number) => choices[index]?.select());
    list.focus();
    return list;
  }

  function showMenu(notice?: string) {
    const parent = reset(t("Managed Agent", "托管 Agent"), () => renderer.destroy());
    if (notice) addText(parent, notice, color.warning);
    const choices: Choice[] = [
      {
        name: t("New conversation", "新建会话"),
        description: t("Choose an existing Agent", "选择已有 Agent"),
        select: () => chooseAgents(),
      },
      {
        name: t("Resume cloud conversation", "恢复云端会话"),
        description: t("Select a Session in this workspace", "选择当前工作空间的 Session"),
        select: () => chooseSessions(),
      },
      {
        name: t("Create cloud Agent", "创建云端 Agent"),
        description: t(
          "Register local Functions and start a conversation",
          "声明本机 Function 并开始对话",
        ),
        select: () => createAgent(),
      },
    ];
    if (preferredAgent) {
      const id = preferredAgent;
      choices.unshift({
        name: t("Start with " + id, "使用 " + id + " 开聊"),
        description: t("Create a Session for this Agent", "为指定 Agent 创建 Session"),
        select: () => openAgent(id),
      });
    }
    select(parent, choices);
    addText(
      parent,
      t("↑↓ select · Enter open · Esc exit", "↑↓ 选择 · Enter 打开 · Esc 退出"),
      color.muted,
    );
  }

  function showPaged<Item>(
    title: string,
    page: string | undefined,
    load: (page?: string) => Promise<ManagedPage<Item>>,
    option: (item: Item) => Choice,
    next: (page: string) => void,
  ) {
    perform(
      async () => {
        const parent = reset(title, () => {});
        const loading = addText(parent, t("Loading…", "正在加载…"), color.muted);
        const response = await load(page);
        if (signal.aborted) return;
        loading.destroy();
        const choices = response.data.map(option);
        const cursor = response.next_page;
        if (cursor && cursor !== page) {
          choices.push({
            name: t("Next page", "下一页"),
            description: "",
            select: () => next(cursor),
          });
        }
        choices.push({
          name: t("Back to menu", "返回菜单"),
          description: "",
          select: () => showMenu(),
        });
        select(parent, choices);
        escape = () => showMenu();
        addText(
          parent,
          t("↑↓ select · Enter open · Esc back", "↑↓ 选择 · Enter 打开 · Esc 返回"),
          color.muted,
        );
      },
      (error) => showMenu(errorText(error)),
    );
  }

  function chooseAgents(page?: string) {
    showPaged(
      t("Select Agent", "选择 Agent"),
      page,
      (cursor) => api.listAgents(signal, cursor),
      (agent) => ({
        name: agent.name || agent.id,
        description: agent.id,
        select: () => openAgent(agent.id),
      }),
      chooseAgents,
    );
  }

  function chooseSessions(page?: string) {
    showPaged(
      t("Resume Session", "恢复会话"),
      page,
      (cursor) => api.listSessions(signal, cursor, options.agent),
      (session) => ({
        name: session.title || session.id,
        description: [session.id, sessionAgentId(session), session.status]
          .filter(Boolean)
          .join("  ·  "),
        select: () => resume(session.id, options.agent),
      }),
      chooseSessions,
    );
  }

  function ask(title: string, label: string, value: string, next: (input: string) => void) {
    const parent = reset(title);
    addText(parent, label);
    const editor = new TextareaRenderable(renderer, {
      initialValue: value,
      height: 5,
      backgroundColor: color.input,
      focusedBackgroundColor: color.input,
      keyBindings: [...editorKeys],
      onSubmit: () => {
        const input = editor.plainText.trim();
        if (input) next(input);
      },
    });
    parent.add(editor);
    editor.focus();
    addText(
      parent,
      t("Enter continue · Ctrl+J newline · Esc back", "Enter 继续 · Ctrl+J 换行 · Esc 返回"),
      color.muted,
    );
  }

  function createAgent() {
    const title = t("Create cloud Agent", "创建云端 Agent");
    ask(title, t("Agent name", "Agent 名称"), "", (name) => {
      ask(title, t("Model ID", "模型 ID"), "qwen3.7-max", (model) => {
        ask(title, t("Agent instructions", "Agent 指令"), "", (system) => {
          const parent = reset(title);
          addText(parent, name + "  ·  " + model);
          select(parent, [
            {
              name: t("Create and start", "创建并开聊"),
              description: t(
                "Save the Agent in this workspace with local Functions",
                "在当前工作空间保存 Agent 并声明本机 Function",
              ),
              select: () =>
                perform(
                  async () => {
                    const agent = await api.createAgent(
                      { name, model, system },
                      localTuiTools,
                      signal,
                    );
                    preferredAgent = agent.id;
                    showChat(await newSession(agent));
                  },
                  (error) => showMenu(errorText(error)),
                ),
            },
            { name: t("Cancel", "取消"), description: "", select: () => showMenu() },
          ]);
        });
      });
    });
  }

  async function newSession(agent: AgentVersion) {
    if (!agent.id || !Number.isInteger(agent.version)) {
      throw new Error(
        t("MA did not return an Agent ID and version.", "MA 未返回 Agent ID 和版本。"),
      );
    }
    return api.createSession(agent, signal);
  }

  function openAgent(id: string) {
    perform(
      async () => {
        const parent = reset(t("Starting conversation", "正在创建会话"), () => {});
        addText(parent, id, color.muted);
        const agent = await api.getAgent(id, signal);
        preferredAgent = agent.id;
        showChat(await newSession(agent));
      },
      (error) => showMenu(errorText(error)),
    );
  }

  function resume(id: string, expectedAgent?: string) {
    perform(
      async () => {
        const parent = reset(t("Loading cloud conversation", "正在加载云端会话"), () => {});
        addText(parent, id, color.muted);
        const session = await api.getSession(id, signal);
        const associated = sessionAgentId(session);
        if (expectedAgent && expectedAgent !== associated) {
          throw new Error(
            t(
              "Session belongs to " +
                (associated ?? "an unknown Agent") +
                ", expected " +
                expectedAgent,
              "会话所属 Agent 为 " + (associated ?? "未知") + "，指定的是 " + expectedAgent,
            ),
          );
        }
        showChat(session);
      },
      (error) => showMenu(errorText(error)),
    );
  }

  function showChat(session: ManagedSession) {
    if (signal.aborted) return;
    const parent = reset(session.title || t("Managed Agent", "托管 Agent"), showMenu, false);
    parent.width = "100%";
    parent.maxWidth = 112;
    parent.alignSelf = "center";
    const controller = new AbortController();
    sessionLifetime = controller;
    const chatSignal = AbortSignal.any([signal, controller.signal]);
    addText(
      parent,
      (basename(options.project) || options.project) + "  ·  " + session.id,
      color.muted,
    );
    const transcript = createTuiTranscript(renderer, style, t);
    parent.add(transcript.viewport);
    const dock = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 0 });
    parent.add(dock);
    const composer = new BoxRenderable(renderer, {
      flexDirection: "column",
      border: ["left"],
      borderStyle: "single",
      borderColor: color.primary,
      backgroundColor: color.input,
      paddingLeft: 1,
      paddingRight: 1,
    });
    dock.add(composer);
    const editor = new TextareaRenderable(renderer, {
      height: 2,
      backgroundColor: color.input,
      focusedBackgroundColor: color.input,
      placeholder: t("Message…", "输入消息…"),
      keyBindings: [...editorKeys],
      onSubmit: () => {
        const text = editor.plainText.trim();
        if (!text || pendingApproval || !active?.canSend) return;
        setStatus(t("Sending…", "正在发送…"), color.warning);
        void active
          .send(text)
          .then((sent) => {
            if (sent && !chatSignal.aborted && editor.plainText.trim() === text) editor.setText("");
          })
          .catch((error) => {
            if (!chatSignal.aborted) setStatus(errorText(error), color.danger);
          });
      },
    });
    composer.add(editor);
    editor.focus();
    const footer = new BoxRenderable(renderer, {
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "space-between",
      columnGap: 2,
      paddingTop: 1,
      flexShrink: 0,
    });
    parent.add(footer);
    const status = addText(footer, t("Loading conversation…", "正在加载会话…"), color.warning);
    addText(
      footer,
      t(
        "Enter send   Ctrl+J newline   Ctrl+O tools   Ctrl+N menu",
        "Enter 发送   Ctrl+J 换行   Ctrl+O 工具   Ctrl+N 菜单",
      ),
      color.muted,
    );
    function setStatus(label: string, foreground = color.muted) {
      status.content = label;
      status.fg = foreground;
    }
    pageKey = (direction) =>
      transcript.viewport.scrollBy(direction * Math.max(1, transcript.viewport.height - 2));
    toolDetailsKey = () => transcript.toggleDetails();
    escape = () => {
      if (active?.canSend) showMenu();
    };

    function approve(request: ToolApproval, callId: string): Promise<boolean> {
      if (chatSignal.aborted) return Promise.resolve(false);
      transcript.setToolPhase(callId, "approval");
      setStatus(t("Waiting for approval", "等待批准"), color.warning);
      editor.blur();
      composer.visible = false;
      const dialog = new BoxRenderable(renderer, {
        flexDirection: "column",
        flexShrink: 0,
        maxHeight: 14,
        backgroundColor: color.input,
        border: ["left"],
        borderStyle: "single",
        borderColor: color.warning,
        paddingLeft: 1,
        paddingRight: 1,
      });
      dock.add(dialog);
      addText(
        dialog,
        t("Approve local tool", "批准本机工具") + " · " + request.tool,
        color.warning,
      );
      const details = new ScrollBoxRenderable(renderer, { maxHeight: 7, flexShrink: 1 });
      dialog.add(details);
      details.add(
        new TextRenderable(renderer, {
          content: plainDisplay(request.details),
          wrapMode: "word",
          fg: color.body,
        }),
      );
      return new Promise((resolve) => {
        function finish(allow: boolean) {
          pendingApproval = undefined;
          if (!chatSignal.aborted) {
            transcript.setToolPhase(callId, allow ? "running" : "rejecting");
            setStatus(t("Returning tool result…", "正在处理工具结果…"));
            dialog.destroyRecursively();
            composer.visible = true;
            editor.focus();
          }
          resolve(allow);
        }
        pendingApproval = finish;
        select(
          dialog,
          [
            { name: t("Reject", "拒绝"), description: "", select: () => finish(false) },
            { name: t("Approve once", "批准一次"), description: "", select: () => finish(true) },
          ],
          4,
        );
      });
    }

    const statusLabels: Record<string, string> = {
      idle: t("Ready", "就绪"),
      created: t("Ready", "就绪"),
      generating: t("Agent is working…", "Agent 正在运行…"),
      "waiting-tool": t("Waiting for local tools", "等待本机工具"),
      "waiting-other-client": t(
        "This turn is waiting for the original client's tool result.",
        "本轮等待原客户端回传工具结果。",
      ),
      failed: t("The last turn failed", "上一轮执行失败"),
      cancelled: t("The last turn was cancelled", "上一轮已取消"),
    };
    active = new ManagedTuiSession(api, session, options.project, chatSignal, {
      event: (event) => {
        if (!chatSignal.aborted) transcript.renderEvent(event);
      },
      status: (value) => {
        if (!chatSignal.aborted) {
          setStatus(
            statusLabels[value] ?? plainDisplay(value),
            value === "failed"
              ? color.danger
              : value === "idle" || value === "created"
                ? color.muted
                : color.warning,
          );
        }
      },
      error: (error) => {
        if (!chatSignal.aborted) setStatus(errorText(error), color.danger);
      },
      approve,
    });
    void active.follow();
  }

  renderer.keyInput.on("keypress", (key) => {
    if (key.ctrl && key.name === "c") {
      key.preventDefault();
      pendingApproval?.(false);
      renderer.destroy();
    } else if (key.name === "escape") {
      key.preventDefault();
      if (pendingApproval) pendingApproval(false);
      else escape();
    } else if (key.ctrl && key.name === "n" && active?.canSend && !pendingApproval) {
      key.preventDefault();
      showMenu();
    } else if (key.ctrl && key.name === "o" && toolDetailsKey && !pendingApproval) {
      key.preventDefault();
      toolDetailsKey();
    } else if (pageKey && !pendingApproval && (key.name === "pageup" || key.name === "pagedown")) {
      key.preventDefault();
      pageKey(key.name === "pageup" ? -1 : 1);
    }
  });

  if (options.session) resume(options.session, options.agent);
  else if (options.agent) openAgent(options.agent);
  else showMenu();
  try {
    await closed;
  } finally {
    unsubscribe();
    sessionLifetime?.abort();
  }
}
