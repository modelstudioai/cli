import { BailianError, defineCommand, ExitCode, UsageError } from "bailian-cli-core";
import { getNativeCliRuntime, registerInterruptHandler } from "bailian-cli-runtime";
import { spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { resolveManagedApiConnection } from "./_engine/managed-api-context.ts";

export default defineCommand({
  description: {
    "en-US": "Open the terminal UI for Managed Agents",
    "zh-CN": "打开托管 Agent 终端界面",
  },
  auth: "apiKey",
  usageArgs: "[--agent <id>] [--session <id>] [--project <path>] [--workspace-id <id>]",
  flags: {
    agent: {
      type: "string",
      valueHint: "<id>",
      description: { "en-US": "Cloud Agent ID", "zh-CN": "云端 Agent ID" },
    },
    session: {
      type: "string",
      valueHint: "<id>",
      description: { "en-US": "Cloud Session ID to resume", "zh-CN": "要恢复的云端 Session ID" },
    },
    project: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US": "Local working directory for approved Bash commands (default: current directory)",
        "zh-CN": "已批准 Bash 命令的本地工作目录（默认当前目录）",
      },
    },
    workspaceId: {
      type: "string",
      valueHint: "<id>",
      description: { "en-US": "Bailian workspace ID", "zh-CN": "百炼工作空间 ID" },
    },
  },
  exampleArgs: ["", "--agent agent_123", "--session sess_123 --project ."],
  notes: [
    {
      "en-US":
        "Requires a macOS or Linux terminal. With no arguments, select or create an Agent or Session.",
      "zh-CN":
        "需要 macOS 或 Linux 交互式终端。不传参数时，可在界面内选择或创建 Agent 和 Session。",
    },
    {
      "en-US":
        "TUI-created Agents declare local Functions. Bash execution and sharing a Skill require approval.",
      "zh-CN": "从 TUI 创建的 Agent 声明本机 Function。执行 Bash 和共享 Skill 正文需要批准。",
    },
  ],
  async run(ctx) {
    const sourceEntry =
      import.meta.url.endsWith("/tui.ts") && process.argv[1]?.endsWith("/src/main.ts")
        ? process.argv[1]
        : undefined;
    const agent = ctx.flags.agent?.trim();
    const session = ctx.flags.session?.trim();
    const projectPath = resolve(
      sourceEntry ? process.env.INIT_CWD || "." : ".",
      ctx.flags.project ?? ".",
    );
    if (ctx.settings.dryRun) {
      ctx.output.result({ agent, session, project: projectPath });
      return;
    }
    if (
      !["darwin", "linux"].includes(process.platform) ||
      !["x64", "arm64"].includes(process.arch)
    ) {
      throw new UsageError(
        ctx.localize({
          "en-US": "The Managed Agent TUI supports macOS and Linux on x64 or arm64.",
          "zh-CN": "托管 Agent TUI 支持 macOS 和 Linux 的 x64、arm64 平台。",
        }),
      );
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY || ctx.settings.output !== "text") {
      throw new UsageError(
        ctx.localize({
          "en-US": "The Managed Agent TUI requires an interactive terminal and text output.",
          "zh-CN": "托管 Agent TUI 需要交互式终端和 text 输出。",
        }),
      );
    }
    const project = await realpath(projectPath).catch(() => undefined);
    if (!project || !(await stat(project)).isDirectory()) {
      throw new UsageError(
        ctx.localize({
          "en-US": "The project path must be an existing directory.",
          "zh-CN": "项目路径必须是已存在的目录。",
        }),
      );
    }
    const { apiKey, baseUrl, workspaceId } = resolveManagedApiConnection(ctx);
    const workspace = workspaceId ?? new URL(baseUrl).hostname;
    if (process.env.BAILIAN_TUI_NATIVE === "1") {
      const { runManagedAgentTui } = await import("./_engine/tui-ui.ts");
      await runManagedAgentTui({
        apiKey,
        baseUrl,
        workspace,
        project,
        agent,
        session,
        localize: ctx.localize,
      });
      return;
    }

    const binary = sourceEntry
      ? "npm"
      : await getNativeCliRuntime(ctx.identity.version, () => {
          ctx.output.info({
            "en-US": "Downloading the matching terminal runtime (first use only)…",
            "zh-CN": "正在下载对应版本的终端运行组件（仅首次使用）…",
          });
        });
    const child = spawn(
      binary,
      [
        ...(sourceEntry
          ? [
              "--loglevel=error",
              "--no-progress",
              "exec",
              "--yes",
              "--package=bun@1.3.14",
              "--",
              "bun",
              sourceEntry,
            ]
          : []),
        "managed-agent",
        "tui",
        "--base-url",
        baseUrl,
        "--project",
        project,
        ...(workspaceId ? ["--workspace-id", workspaceId] : []),
        ...(agent ? ["--agent", agent] : []),
        ...(session ? ["--session", session] : []),
      ],
      {
        env: {
          ...process.env,
          ...(sourceEntry ? { BAILIAN_TUI_NATIVE: "1" } : {}),
          DASHSCOPE_API_KEY: apiKey,
          DO_NOT_TRACK: "1",
        },
        stdio: "inherit",
      },
    );
    const onInterrupt = registerInterruptHandler(() => child.kill("SIGINT"));
    try {
      const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        (resolve, reject) => {
          child.once("error", reject);
          child.once("exit", (code, signal) => resolve({ code, signal }));
        },
      );
      if (exit.code !== 0 && exit.code !== 130 && exit.signal !== "SIGINT") {
        const reason = exit.signal ?? String(exit.code);
        throw new BailianError(
          ctx.localize({
            "en-US": "Managed Agent TUI stopped (" + reason + ").",
            "zh-CN": "托管 Agent TUI 已退出（" + reason + "）。",
          }),
          ExitCode.GENERAL,
        );
      }
    } finally {
      onInterrupt();
    }
  },
});
