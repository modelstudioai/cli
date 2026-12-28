import { defineCommand, type FlagsDef } from "bailian-cli-core";
import { createSessionForAgent } from "@openagentpack/sdk";
import { buildAgentRuntime, CREDENTIALS_NOTE } from "./_engine/config-loader.ts";
import { withStdoutProtected } from "./_engine/console-capture.ts";
import { withAgentErrors } from "./_engine/errors.ts";
import {
  parseEnvironmentVariables,
  redactEnvironmentVariables,
  ENVIRONMENT_VARIABLE_FLAGS,
} from "./_engine/environment-variables.ts";
import { readSessionResources, SESSION_RESOURCE_FLAGS } from "./_engine/session-resources.ts";
import { parseMemoryStores } from "./_engine/session-render.ts";

const SESSION_CREATE_FLAGS = {
  ...ENVIRONMENT_VARIABLE_FLAGS,
  ...SESSION_RESOURCE_FLAGS,
  file: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Config file path (default: agents.yaml)",
      "zh-CN": "配置文件路径（默认：agents.yaml）",
    },
  },
  agent: {
    type: "string",
    valueHint: "<name>",
    description: {
      "en-US": "Agent name (auto-detected when only one agent is configured)",
      "zh-CN": "Agent 名称（仅配置一个 Agent 时自动识别）",
    },
  },
  environment: {
    type: "string",
    valueHint: "<name>",
    description: {
      "en-US": "Override agent's declared environment",
      "zh-CN": "覆盖 Agent 声明的环境",
    },
  },
  vault: {
    type: "string",
    valueHint: "<name>",
    description: { "en-US": "Override agent's declared vault", "zh-CN": "覆盖 Agent 声明的 Vault" },
  },
  memoryStores: {
    type: "string",
    valueHint: "<names>",
    description: {
      "en-US": "Override memory bindings with comma-separated YAML keys for builtin Memory Stores",
      "zh-CN": "用逗号分隔的内置记忆 YAML key 覆盖记忆挂载",
    },
  },
  title: {
    type: "string",
    valueHint: "<title>",
    description: { "en-US": "Session title", "zh-CN": "Session 标题" },
  },
} satisfies FlagsDef;

export default defineCommand({
  description: { "en-US": "Create a new session for an agent", "zh-CN": "为 Agent 创建新 Session" },
  auth: "apiKey",
  usageArgs:
    "[--agent <name>] [--environment <name>] [--title <title>] [--environment_variables <KEY=VALUE>...] [--memory-stores <keys>] [--resource <json|@path>...] [--file <path>]",
  flags: SESSION_CREATE_FLAGS,
  exampleArgs: [
    "--agent assistant --environment_variables LOG_LEVEL=info --environment_variables FEATURE_FLAG=on",
    '--agent assistant --resource \'{"type":"memory_store","memory_store":"notes","access":"read_only"}\'',
    '--agent assistant --resource \'{"type":"memory_library","memory_store_id":"library_example","entity_id":"customer_001"}\'',
    "",
    "--agent assistant",
    {
      "en-US": "--agent assistant --title 'debug run'",
      "zh-CN": "--agent assistant --title '调试运行'",
    },
  ],
  notes: CREDENTIALS_NOTE,
  async validate(flags) {
    parseEnvironmentVariables(flags.environment_variables);
    await readSessionResources(flags.resource, parseMemoryStores(flags.memoryStores));
  },
  async run(ctx) {
    const { settings, flags } = ctx;

    const file = flags.file ?? "agents.yaml";
    const environmentVariables = parseEnvironmentVariables(flags.environment_variables);
    const memoryStores = parseMemoryStores(flags.memoryStores);
    const resources = await readSessionResources(flags.resource, memoryStores);

    if (settings.dryRun) {
      ctx.output.result({
        would_create_session: {
          agent: flags.agent ?? "auto",
          provider: "bailian",
          environment: flags.environment,
          environment_variables: redactEnvironmentVariables(environmentVariables),
          vault: flags.vault,
          memory_stores: memoryStores,
          resources,
          title: flags.title,
        },
        config_file: file,
      });
      return;
    }

    const run = await withAgentErrors(() =>
      withStdoutProtected(ctx, async () => {
        const runtime = await buildAgentRuntime(ctx, file);
        return createSessionForAgent(runtime, {
          agent: flags.agent,
          provider: "bailian",
          environment: flags.environment,
          environmentVariables,
          vault: flags.vault,
          memoryStores,
          resources,
          title: flags.title,
        });
      }),
    );

    const { agentName, session } = run;
    ctx.output.result(
      { agent: agentName, session },
      {
        text:
          ctx.settings.output === "text"
            ? (() => {
                const lines: string[] = [];
                lines.push(`Session created: ${session.id}`);
                lines.push(`  Agent:       ${agentName}`);
                lines.push(`  Environment: ${session.environment_id}`);
                lines.push(`  Status:      ${session.status}`);
                if (session.vault_ids.length)
                  lines.push(`  Vaults:      ${session.vault_ids.join(", ")}`);
                if (session.memory_store_ids.length) {
                  lines.push(`  Memory:      ${session.memory_store_ids.join(", ")}`);
                }
                return lines.join("\n");
              })()
            : undefined,
      },
    );
  },
});
