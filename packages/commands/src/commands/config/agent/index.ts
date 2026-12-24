import { platform } from "os";
import { defineCommand, maskToken, type FlagsDef } from "bailian-cli-core";
import { AGENTS, VALID_AGENT_NAMES, type WriteParams } from "./writers.ts";
import { decodeTokenPlanKey } from "./decode-key.ts";
import { resolveRegionBaseUrl } from "./writers/utils.ts";

const FLAGS = {
  agent: {
    type: "string",
    valueHint: "<name>",
    description: {
      "en-US": `Target agent: ${VALID_AGENT_NAMES.join(", ")}`,
      "zh-CN": `目标 Agent：${VALID_AGENT_NAMES.join(", ")}`,
    },
    required: true,
    choices: VALID_AGENT_NAMES,
  },
  baseUrl: {
    type: "string",
    valueHint: "<url>",
    description: { "en-US": "API base URL", "zh-CN": "API Base URL" },
  },
  region: {
    type: "string",
    valueHint: "<region>",
    description: {
      "en-US":
        "Model Studio region (e.g. cn-beijing, ap-southeast-1); converted into --base-url. Token Plan only",
      "zh-CN":
        "模型服务地域（例如 cn-beijing、ap-southeast-1）；将转换为 --base-url。仅用于 Token Plan",
    },
  },
  apiKey: {
    type: "string",
    valueHint: "<key>",
    description: { "en-US": "API key", "zh-CN": "API Key" },
  },
  key: {
    type: "string",
    valueHint: "<encoded>",
    description: {
      "en-US":
        'Obfuscated API key from the web console (starts with "o1_"); decoded into --api-key',
      "zh-CN": '来自 Web 控制台的混淆 API Key（以 "o1_" 开头）；将解码为 --api-key',
    },
  },
  model: {
    type: "string",
    valueHint: "<model>",
    description: { "en-US": "Default model name", "zh-CN": "默认模型名称" },
    required: true,
  },
  contextWindow: {
    type: "number",
    valueHint: "<tokens>",
    description: {
      "en-US": "OpenClaw only: model context window in tokens (default: 256000)",
      "zh-CN": "仅 OpenClaw：模型上下文窗口 Token 数（默认：256000）",
    },
  },
  wireApi: {
    type: "string",
    valueHint: "<api>",
    description: {
      "en-US":
        'Codex only: wire protocol (default: responses). "chat" only works with legacy Codex <= 0.80.0',
      "zh-CN": '仅 Codex：通信协议（默认：responses）。"chat" 仅适用于旧版 Codex <= 0.80.0',
    },
    choices: ["chat", "responses"],
  },
} satisfies FlagsDef;

export default defineCommand({
  description: {
    "en-US": "Configure a coding agent to use DashScope API",
    "zh-CN": "配置编程 Agent 使用 DashScope API",
  },
  auth: "none",
  usageArgs:
    "--agent <name> (--base-url <url> | --region <region>) (--api-key <key> | --key <encoded>) --model <model>",
  flags: FLAGS,
  exampleArgs: [
    "--agent claude-code --base-url https://ws-example.cn-beijing.maas.aliyuncs.com/apps/anthropic --api-key sk-xxxxx --model qwen3-max",
    "--agent qwen-code --base-url https://ws-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1 --api-key sk-xxxxx --model qwen3-coder-plus",
    "--agent codex --base-url https://ws-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1 --api-key sk-xxxxx --model qwen3-coder-plus",
  ],
  validate(flags) {
    if (!flags.baseUrl && !flags.region) return "one of --base-url or --region is required";
    if (flags.baseUrl && flags.region) return "--base-url and --region are mutually exclusive";
    if (!flags.apiKey && !flags.key) return "one of --api-key or --key is required";
    if (flags.apiKey && flags.key) return "--api-key and --key are mutually exclusive";
    return undefined;
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    const agentName = flags.agent;
    const { model, contextWindow, wireApi } = flags;
    // --region is a Token Plan convenience: convert it into a base URL and use
    // it exactly as --base-url would be.
    const baseUrl = flags.region ? resolveRegionBaseUrl(flags.region) : flags.baseUrl!;
    // --key carries the web console's obfuscated form; decode it up front so
    // even --dry-run validates the token.
    const apiKey = flags.key ? decodeTokenPlanKey(flags.key) : flags.apiKey!;
    const agentDef = AGENTS[agentName];

    // Hermes has no native Windows support.
    if (agentName === "hermes" && platform() === "win32") {
      ctx.output.warning({
        message: {
          "en-US": "Hermes Agent does not support native Windows. Please use WSL2.",
          "zh-CN": "Hermes Agent 不支持原生 Windows，请使用 WSL2。",
        },
        code: "AGENT_PLATFORM_UNSUPPORTED",
      });
    }

    if (settings.dryRun) {
      ctx.output.result({
        agent: agentName,
        label: agentDef.label,
        base_url: baseUrl,
        api_key: maskToken(apiKey),
        model,
      });
      return;
    }

    const params: WriteParams = {
      baseUrl,
      apiKey,
      model,
      contextWindow,
      wireApi,
      localize: ctx.localize,
    };
    const summary = agentDef.write(params);

    for (const warning of summary.warnings ?? [])
      ctx.output.warning({ message: warning, code: "AGENT_CONFIG_WARNING" });
    ctx.output.result(
      { agent: agentName, label: agentDef.label, ...summary },
      {
        text: [
          ctx.localize({
            "en-US": `${agentDef.label} configured successfully.`,
            "zh-CN": `${agentDef.label} 配置成功。`,
          }),
          ...summary.paths.map((path) =>
            ctx.localize({ "en-US": `  Written: ${path}`, "zh-CN": `  已写入：${path}` }),
          ),
          `  ${summary.nextStep}`,
        ].join("\n"),
      },
    );
  },
});
