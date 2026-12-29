import { formatCommand } from "bailian-cli-core";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { BailianError, defineCommand, ExitCode, type FlagsDef } from "bailian-cli-core";

const GITIGNORE_ADDITIONS = `
# agents
agents.state.json
.openagentpack/versions/
.env
`;

function buildTemplate(options: { agentName: string; invocation: string }): string {
  return `version: "1"

providers:
  bailian:
    # ${formatCommand(options.invocation, "auth login --api-key <key> --base-url <url>")}
    api_key: \${DASHSCOPE_API_KEY}
    base_url: \${BAILIAN_BASE_URL}

defaults:
  provider: bailian

environments:
  dev:
    config:
      type: cloud
      networking:
        type: unrestricted

agents:
  ${options.agentName}:
    description: "General-purpose assistant"
    model: qwen4-max
    instructions: |
      You are a helpful assistant.
    environment: dev
    tools:
      builtin: [bash, read, glob, grep]
`;
}

const INIT_FLAGS = {
  agentName: {
    type: "string",
    valueHint: "<name>",
    description: {
      "en-US": "Name of the first agent (default: assistant)",
      "zh-CN": "第一个 Agent 的名称（默认：assistant）",
    },
  },
  file: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Output config path (default: agents.yaml)",
      "zh-CN": "输出配置路径（默认：agents.yaml）",
    },
  },
  force: {
    type: "switch",
    description: { "en-US": "Overwrite an existing config file", "zh-CN": "覆盖已有配置文件" },
  },
} satisfies FlagsDef;

export default defineCommand({
  description: {
    "en-US": "Create an agents.yaml template",
    "zh-CN": "创建 agents.yaml 模板",
  },
  auth: "none",
  usageArgs: "[--agent-name <name>] [--file <path>] [--force]",
  flags: INIT_FLAGS,
  exampleArgs: ["", "--agent-name assistant"],
  async run(ctx) {
    const { settings, flags } = ctx;

    const agentName = flags.agentName ?? "assistant";
    const file = flags.file ?? "agents.yaml";

    if (existsSync(file) && !flags.force) {
      throw new BailianError(
        `${resolve(file)} already exists.`,
        ExitCode.USAGE,
        "Pass --force to overwrite.",
      );
    }

    const gitignorePath = ".gitignore";

    if (settings.dryRun) {
      let wouldUpdateGitignore = true;
      if (existsSync(gitignorePath)) {
        const content = await readFile(gitignorePath, "utf8");
        wouldUpdateGitignore = !content.includes("agents.state.json");
      }
      ctx.output.result({
        would_create: file,
        provider: "bailian",
        agent: agentName,
        would_update_gitignore: wouldUpdateGitignore,
      });
      return;
    }

    const template = buildTemplate({ agentName, invocation: formatCommand(ctx.identity) });
    await writeFile(file, template, "utf8");

    if (existsSync(gitignorePath)) {
      const content = await readFile(gitignorePath, "utf8");
      if (!content.includes("agents.state.json")) {
        await writeFile(gitignorePath, content + GITIGNORE_ADDITIONS, "utf8");
      }
    } else {
      await writeFile(gitignorePath, `${GITIGNORE_ADDITIONS.trim()}\n`, "utf8");
    }

    ctx.output.result(
      { created: file, provider: "bailian", agent: agentName },
      {
        text:
          ctx.settings.output === "text"
            ? (() => {
                const lines: string[] = [];
                {
                  lines.push(`Created ${resolve(file)}`);
                  const login = formatCommand(
                    ctx.identity,
                    "auth login --api-key <key> --base-url <url>",
                  );
                  lines.push(
                    ctx.localize({
                      "en-US": `Run ${login} or set DASHSCOPE_API_KEY and DASHSCOPE_BASE_URL.`,
                      "zh-CN": `请执行 ${login}，或同时设置 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。`,
                    }),
                  );
                  lines.push(
                    `Next: edit agents.yaml, then run \`${formatCommand(ctx.identity, "managed-agent plan")}\`.`,
                  );
                }
                return lines.join("\n");
              })()
            : undefined,
      },
    );
  },
});
