import { buildChatMessages, parseTextMessages, runChatCompletions } from "./run-chat.ts";
import {
  BailianError,
  ExitCode,
  defineCommand,
  resolveBatchChatEndpoint,
  batchUsage,
  chatPath,
  responsesPath,
  parseSSE,
  type ChatRequest,
  type ResponsesRequest,
  type ResponsesResponse,
  type ResponsesStreamEvent,
  type FlagsDef,
} from "bailian-cli-core";
import { readFileSync } from "fs";
import {
  assertResponsesStreamCompleted,
  inspectResponsesStreamEvent,
  extractResponsesText,
} from "./responses.ts";
import { PRIME_FLAGS, resolvePrimeEndpoint, validatePrimeFlags } from "../shared/prime.ts";
import {
  BUILTIN_TOOL_NAMES,
  applyChatBuiltinTools,
  applyResponsesThinkingDefault,
  builtinRequiresImage,
  dedupeBuiltinTools,
  mergeResponsesTools,
  parseCustomTools,
  validateBuiltinToolFlags,
  validateWebExtractorCompanion,
} from "./builtin-tools.ts";
import {
  IMAGE_REQUIRES_RESPONSES,
  assertImageSearchHasImage,
  buildResponsesInput,
  redactResponsesInput,
  resolvePendingImageUploads,
  validateResponsesImageFlags,
} from "./responses-input.ts";

/** Models that enable built-in web search by default on the Chat Completions API. */
const SEARCH_BY_DEFAULT_MODELS = new Set(["qwen4-max", "qwen3.8-max"]);

const CHAT_FLAGS = {
  api: {
    type: "string",
    valueHint: "<chat|responses>",
    choices: ["chat", "responses"] as const,
    description: { "en-US": "API to call (default: chat)", "zh-CN": "调用的 API（默认：chat）" },
  },
  model: {
    type: "string",
    valueHint: "<model>",
    description: {
      "en-US": "Model ID (default: qwen4-max)",
      "zh-CN": "模型 ID（默认：qwen4-max）",
    },
  },
  message: {
    type: "array",
    valueHint: "<text>",
    description: {
      "en-US": "Message text (repeatable, prefix role: to set role); or use --messages-file",
      "zh-CN": "消息文本（可重复；可使用 role: 前缀指定角色），也可使用 --messages-file",
    },
  },
  messagesFile: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Messages array for one request (use - for stdin)",
      "zh-CN": "同一请求的 messages 数组（使用 - 从 stdin 读取）",
    },
  },
  system: {
    type: "string",
    valueHint: "<text>",
    description: { "en-US": "System prompt", "zh-CN": "系统提示词" },
  },
  maxTokens: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Maximum tokens to generate (default: 4096)",
      "zh-CN": "最大生成 Token 数（默认：4096）",
    },
  },
  temperature: {
    type: "number",
    valueHint: "<n>",
    description: { "en-US": "Sampling temperature (0.0, 2.0]", "zh-CN": "采样温度 (0.0, 2.0]" },
  },
  topP: {
    type: "number",
    valueHint: "<n>",
    description: { "en-US": "Nucleus sampling threshold", "zh-CN": "核采样阈值" },
  },
  enableSearch: {
    type: "boolean",
    valueHint: "<true|false>",
    description: {
      "en-US":
        "Enable built-in web search (Chat Completions API only; default: true for qwen4-max / qwen3.8-max)",
      "zh-CN": "启用模型内置联网搜索（仅 Chat Completions API；qwen4-max / qwen3.8-max 默认开启）",
    },
  },
  builtinTool: {
    type: "array",
    // valueHint is required by FlagsDef; help rendering prefers choices when present.
    valueHint: "<name>",
    choices: BUILTIN_TOOL_NAMES,
    description: {
      "en-US":
        "Built-in model tool (repeatable). Responses: tools[].type; Chat maps web_search/code_interpreter only",
      "zh-CN":
        "模型内置工具（可重复）。Responses 写入 tools[].type；Chat 仅映射 web_search / code_interpreter",
    },
  },
  image: {
    type: "array",
    valueHint: "<path-or-url>",
    description: {
      "en-US":
        "Image for Responses input_image (repeatable; --api responses only; required for image_search)",
      "zh-CN": "Responses input_image 图片（可重复；仅 --api responses；image_search 必填）",
    },
  },
  stream: {
    type: "switch",
    description: {
      "en-US": "Stream response tokens (default: on in TTY)",
      "zh-CN": "流式输出响应 Token（TTY 中默认开启）",
    },
  },
  noStream: {
    type: "switch",
    description: {
      "en-US": "Disable streaming (needed for structured tool JSON such as image_search)",
      "zh-CN": "关闭流式输出（获取 image_search 等工具结构化 JSON 时需要）",
    },
  },
  tool: {
    type: "array",
    valueHint: "<json-or-path>",
    description: {
      "en-US": "Tool definition as JSON or file path (repeatable)",
      "zh-CN": "JSON 格式的工具定义或文件路径（可重复）",
    },
  },
  enableThinking: {
    type: "boolean",
    valueHint: "[true|false]",
    implicitValue: true,
    description: {
      "en-US":
        "Set thinking/reasoning mode; bare flag means true (model support is service-defined)",
      "zh-CN": "设置思考/推理模式；裸参数表示 true（是否支持由服务端模型能力决定）",
    },
  },
  thinkingBudget: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Max tokens for thinking (default: 4096)",
      "zh-CN": "思考过程最大 Token 数（默认：4096）",
    },
  },
  batch: {
    type: "switch",
    description: {
      "en-US": "Single synchronous Batch Chat request (non-streaming)",
      "zh-CN": "单次同步 Batch Chat 请求（非流式）",
    },
  },
  ...PRIME_FLAGS,
} satisfies FlagsDef;

export default defineCommand({
  description: {
    "en-US": "Send a text model request (OpenAI compatible, DashScope)",
    "zh-CN": "发送文本模型请求（OpenAI 兼容，DashScope）",
  },
  auth: "apiKey",
  usesFixedModelEndpoint: (flags) => flags.batch,
  requiresModelWorkspace: ({ flags }) => flags.prime,
  usageArgs: "(--message <text> | --messages-file <path>) [flags]",
  flags: CHAT_FLAGS,
  exampleArgs: [
    { "en-US": '--message "What is Qwen?"', "zh-CN": '--message "通义千问是什么？"' },
    {
      "en-US": `--api responses --model qwen4-max --tool '{"type":"web_search"}' --message "Search for recent Alibaba Cloud news"`,
      "zh-CN": `--api responses --model qwen4-max --tool '{"type":"web_search"}' --message "搜索近期的阿里云新闻"`,
    },
    {
      "en-US":
        '--api responses --builtin-tool web_extractor --message "Summarize the linked doc" --enable-thinking',
      "zh-CN":
        '--api responses --builtin-tool web_extractor --message "总结链接文档要点" --enable-thinking',
    },
    {
      "en-US":
        '--api responses --builtin-tool web_search_image --message "Find a tech PPT cover image"',
      "zh-CN": '--api responses --builtin-tool web_search_image --message "找一张科技感 PPT 封面"',
    },
    {
      "en-US":
        '--api responses --builtin-tool image_search --image https://example.com/a.png --message "Find similar scenic images" --no-stream --output json',
      "zh-CN":
        '--api responses --builtin-tool image_search --image https://example.com/a.png --message "找相似风格风景图" --no-stream --output json',
    },
    {
      "en-US": '--builtin-tool code_interpreter --message "Compute 12 cubed"',
      "zh-CN": '--builtin-tool code_interpreter --message "计算 12 的 3 次方"',
    },
    {
      "en-US":
        '--model qwen-max --system "You are a coding assistant." --message "Write fizzbuzz in Python"',
      "zh-CN": '--model qwen-max --system "你是一名编程助手。" --message "用 Python 编写 FizzBuzz"',
    },
    {
      "en-US": '--message "Hello" --message "assistant:Hi!" --message "How are you?"',
      "zh-CN": '--message "你好" --message "assistant:你好！" --message "你好吗？"',
    },
    {
      "en-US": '--batch --model qwen-plus --message "Hello" --timeout 3600',
      "zh-CN": '--batch --model qwen-plus --message "你好" --timeout 3600',
    },
    "--batch --model qwen-plus --messages-file messages.json --timeout 3600",
    "--messages-file - --stream",
    { "en-US": '--message "Hello" --output json', "zh-CN": '--message "你好" --output json' },
    {
      "en-US": '--model qwq-plus --message "Solve 1+1" --enable-thinking',
      "zh-CN": '--model qwq-plus --message "计算 1+1" --enable-thinking',
    },
    {
      "en-US": '--model qwen-plus --message "Answer directly" --enable-thinking false',
      "zh-CN": '--model qwen-plus --message "直接回答" --enable-thinking false',
    },
    {
      "en-US": '--enable-search true --message "Latest news about Alibaba Cloud"',
      "zh-CN": '--enable-search true --message "阿里云最新新闻"',
    },
    {
      "en-US": '--prime --workspace-id <id> --model glm-5.3-prime --message "Explain this code"',
      "zh-CN": '--prime --workspace-id <id> --model glm-5.3-prime --message "解释这段代码"',
    },
  ],
  notes: [
    {
      "en-US":
        "--batch sends one synchronous Batch Chat request, non-streaming even in TTY; cannot combine with --prime, --api responses or --stream. --message/--messages-file supply one request's conversation context, not independent file requests. File inference uses batch create/get/download: create returns a task ID without waiting for completion. --batch overrides DASHSCOPE_BASE_URL and the Profile URL. Use --base-url for a Batch endpoint or proxy. Realtime --base-url, international endpoints and Token Plan are unsupported. No automatic fallback or POST replay.",
      "zh-CN":
        "--batch 发送单次同步 Batch Chat 请求，即使 TTY 也强制非流式；不能与 --prime、--api responses 或 --stream 同用。--message/--messages-file 提供同一请求的对话上下文，不表示文件中的独立请求。文件推理使用 batch create/get/download：create 返回任务 ID，不等待任务完成。--batch 优先于 DASHSCOPE_BASE_URL 和 Profile 中的地址。使用 Batch 地址或代理时可显式传入 --base-url。不支持显式指定实时地址、国际站或 Token Plan。不自动回退或重放 POST。",
    },
    {
      "en-US": "Batch Chat total request timeout defaults to 300s; --timeout must be 60–3600s.",
      "zh-CN": "Batch Chat 请求总超时默认为 300 秒；--timeout 必须为 60–3600 秒。",
    },
    {
      "en-US":
        "Prime mode requires an explicit model and currently supports only the Chat Completions API.",
      "zh-CN": "Prime 模式必须显式指定模型，且当前仅支持 Chat Completions API。",
    },
    {
      "en-US":
        "Prime endpoint: configured --base-url, DASHSCOPE_BASE_URL, or profile base_url takes precedence; otherwise workspace is resolved from --workspace-id, BAILIAN_WORKSPACE_ID, then config workspace_id.",
      "zh-CN":
        "Prime Endpoint：已配置的 --base-url、DASHSCOPE_BASE_URL 或 Profile base_url 优先；否则按 --workspace-id、BAILIAN_WORKSPACE_ID、配置项 workspace_id 解析工作空间。",
    },
    {
      "en-US":
        '--enable-search maps to Chat Completions enable_search and requires a model with built-in web search; whitelisted models (qwen4-max, qwen3.8-max) enable it by default unless --enable-search false is passed. Responses: use --builtin-tool web_search or --tool \'{"type":"web_search"}\'.',
      "zh-CN":
        '--enable-search 映射为 Chat Completions 的 enable_search，需要模型支持内置联网搜索；白名单模型（qwen4-max、qwen3.8-max）默认开启，可传 --enable-search false 显式关闭。Responses 请用 --builtin-tool web_search 或 --tool \'{"type":"web_search"}\'。',
    },
    {
      "en-US":
        '--builtin-tool enables Responses tools (web_search, web_extractor, code_interpreter, web_search_image, image_search). Chat only maps web_search→enable_search and code_interpreter→enable_code_interpreter (forced streaming; conflicts with --no-stream). --builtin-tool web_extractor auto-adds web_search; the --tool path does not auto-add companions—bare --tool {"type":"web_extractor"} requires an explicit web_search (or use --builtin-tool web_extractor). Responses code_interpreter does not require streaming. When --enable-thinking is omitted, Responses web_extractor/code_interpreter and Chat code_interpreter default enable_thinking=true (billable reasoning tokens); pass --enable-thinking false to opt out where the API allows. image_search requires --image (or messages-file input_image) and --api responses. Tool call details appear only in non-streaming --output json (streaming JSON returns { content } only): in a TTY use --no-stream --output json for structured results such as image_search_call. web_search_image / image_search can be slow—raise --timeout; keep streaming only when you want progressive text rather than the full tool payload. Image shortest side must be >10px (service-enforced). Token Plan connections are unverified for these tools.',
      "zh-CN":
        '--builtin-tool 启用 Responses 内置工具（web_search、web_extractor、code_interpreter、web_search_image、image_search）。Chat 仅映射 web_search→enable_search 与 code_interpreter→enable_code_interpreter（强制流式；与 --no-stream 互斥）。--builtin-tool web_extractor 会自动补 web_search；--tool 路径不会自动补齐依赖——单独传 --tool {"type":"web_extractor"} 时必须显式提供 web_search（或改用 --builtin-tool web_extractor）。Responses 的 code_interpreter 不要求流式。未传 --enable-thinking 时，Responses 的 web_extractor/code_interpreter 与 Chat 的 code_interpreter 默认 enable_thinking=true（会产生可计费思考 Token）；可在 API 允许时传 --enable-thinking false 关闭。image_search 需要 --image（或 messages-file 内 input_image）且 --api responses。工具调用明细仅在非流式 --output json 中可见（流式 JSON 只返回 { content }）：TTY 下若要结构化结果（如 image_search_call），请用 --no-stream --output json。文搜图/图搜图可能较慢，请增大 --timeout；仅在需要边看边出的文本、而不需要完整工具载荷时再保持流式。图片最短边须 >10px（由服务端校验）。Token Plan 连接下这些工具尚未验证。',
    },
    {
      "en-US":
        "For dedicated Qwen-MT text translation, use `text translate` instead of this chat entry.",
      "zh-CN": "如需 Qwen-MT 专用文本翻译，请使用 `text translate`，而不是本对话入口。",
    },
  ],
  validate: (flags) => {
    if (!flags.message && !flags.messagesFile) return "Provide --message or --messages-file.";
    if (flags.stream && flags.noStream) {
      return "--stream conflicts with --no-stream. / --stream 与 --no-stream 互斥。";
    }
    if (flags.batch && (flags.prime || flags.api === "responses" || flags.stream)) {
      return "--batch conflicts with --prime, --api responses and --stream. / --batch 与 --prime、--api responses、--stream 互斥。";
    }
    const primeValidation = validatePrimeFlags(flags);
    if (primeValidation) return primeValidation;
    if (flags.prime && flags.api === "responses") {
      return "--prime currently supports only --api chat.";
    }
    if (flags.api === "responses" && flags.thinkingBudget !== undefined) {
      return "--thinking-budget is not supported by the Responses API.";
    }
    if (flags.api === "responses" && flags.enableSearch !== undefined) {
      return '--enable-search is not supported by the Responses API; use --builtin-tool web_search or --tool \'{"type":"web_search"}\' instead. / --enable-search 不支持 Responses API，请改用 --builtin-tool web_search 或 --tool \'{"type":"web_search"}\'。';
    }

    const api = flags.api === "responses" ? "responses" : "chat";
    const builtinTools = dedupeBuiltinTools(flags.builtinTool);
    if (api === "chat" && builtinTools.includes("code_interpreter") && flags.noStream) {
      return "--builtin-tool code_interpreter requires streaming and cannot combine with --no-stream. / --builtin-tool code_interpreter 需要流式输出，不能与 --no-stream 同用。";
    }
    const builtinValidation = validateBuiltinToolFlags({
      api,
      builtinTools,
      enableSearch: flags.enableSearch,
      enableThinking: flags.enableThinking,
      batch: flags.batch,
      prime: flags.prime,
      hasImageFlag: (flags.image?.length ?? 0) > 0,
      hasMessagesFile: Boolean(flags.messagesFile),
    });
    if (builtinValidation) return builtinValidation;

    if ((flags.image?.length ?? 0) > 0 && api !== "responses") {
      return IMAGE_REQUIRES_RESPONSES;
    }

    try {
      const customTools = parseCustomTools(flags.tool, (path) => readFileSync(path, "utf-8"));
      const companionValidation = validateWebExtractorCompanion(builtinTools, customTools);
      if (companionValidation) return companionValidation;
    } catch {
      // Leave malformed --tool to run().
    }

    return undefined;
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    if (
      flags.batch &&
      (!Number.isFinite(settings.timeout) || settings.timeout < 60 || settings.timeout > 3600)
    )
      batchUsage(
        "Batch Chat --timeout must be 60–3600 seconds.",
        "Batch Chat --timeout 必须为 60–3600 秒。",
      );

    const allMessages = buildChatMessages(parseTextMessages(flags));
    const api = flags.api ?? "chat";
    const model = flags.model || settings.defaultTextModel || "qwen4-max";
    const builtinTools = dedupeBuiltinTools(flags.builtinTool);
    const customTools = parseCustomTools(flags.tool, (path) => readFileSync(path, "utf-8"));

    const companionValidation = validateWebExtractorCompanion(builtinTools, customTools);
    if (companionValidation) {
      throw new BailianError(ctx.localize(companionValidation), ExitCode.USAGE);
    }

    const imageFlagValidation = validateResponsesImageFlags({
      api: api === "responses" ? "responses" : "chat",
      images: flags.image,
      messages: allMessages,
    });
    if (imageFlagValidation) {
      throw new BailianError(ctx.localize(imageFlagValidation), ExitCode.USAGE);
    }

    assertImageSearchHasImage({
      requiresImage: builtinRequiresImage(builtinTools),
      images: flags.image,
      messages: allMessages,
      localize: ctx.localize,
    });

    let shouldStream = flags.batch || flags.noStream ? false : flags.stream || process.stdout.isTTY;
    const format = settings.output;

    let body: ChatRequest | ResponsesRequest;
    if (api === "responses") {
      body = {
        model,
        input: allMessages,
        max_output_tokens: flags.maxTokens ?? 4096,
        stream: shouldStream,
      };
    } else {
      body = {
        model,
        messages: allMessages,
        max_tokens: flags.maxTokens ?? 4096,
        stream: shouldStream,
      };
    }

    if (flags.temperature !== undefined) body.temperature = flags.temperature;
    if (flags.topP !== undefined) body.top_p = flags.topP;

    if (flags.enableThinking !== undefined) {
      body.enable_thinking = flags.enableThinking;
    }

    if (api === "chat" && "messages" in body) {
      if (flags.enableSearch !== undefined) {
        body.enable_search = flags.enableSearch;
      } else if (SEARCH_BY_DEFAULT_MODELS.has(model)) {
        body.enable_search = true;
      }

      const chatBuiltin = applyChatBuiltinTools(body, builtinTools, {
        enableSearch: flags.enableSearch,
        enableThinking: flags.enableThinking,
      });
      if (chatBuiltin.forceStream) {
        shouldStream = true;
        body.stream = true;
      }

      if (body.enable_thinking && flags.thinkingBudget !== undefined) {
        body.thinking_budget = flags.thinkingBudget;
      }

      if (customTools.length > 0) {
        body.tools = customTools as unknown as ChatRequest["tools"];
      }
    }

    const requestPath = flags.batch
      ? resolveBatchChatEndpoint(ctx.client)
      : flags.prime
        ? resolvePrimeEndpoint(ctx, chatPath())
        : api === "responses"
          ? responsesPath()
          : chatPath();

    if (api === "responses" && "input" in body) {
      applyResponsesThinkingDefault(body, builtinTools, flags.enableThinking);

      const mergedTools = mergeResponsesTools(builtinTools, customTools);
      if (mergedTools.length > 0) body.tools = mergedTools;

      const preview = await buildResponsesInput({
        messages: allMessages,
        images: flags.image,
        previewOnly: true,
        client: ctx.client,
        model,
        localize: ctx.localize,
      });
      body.input = preview.input;

      if (settings.dryRun) {
        const dryBody: ResponsesRequest = {
          ...body,
          input: redactResponsesInput(preview.input),
        };
        ctx.output.result(
          flags.batch
            ? { endpoint: requestPath, request: dryBody, timeout: settings.timeout }
            : flags.prime
              ? { endpoint: requestPath, request: dryBody }
              : { request: dryBody },
        );
        return;
      }

      if (preview.pendingLocalUploads.length > 0) {
        await resolvePendingImageUploads(
          preview.input,
          preview.pendingLocalUploads,
          ctx.client,
          model,
          ctx.localize,
        );
      }
      body.input = preview.input;

      if (shouldStream) {
        const responseStream = await ctx.client.request({
          path: requestPath,
          method: "POST",
          body,
          stream: true,
        });

        let textContent = "";
        let responsesCompleted = false;
        const writesStreamingStdout = format === "text";
        const resultOut = process.stdout;

        for await (const event of parseSSE(responseStream)) {
          if (event.data === "[DONE]") break;
          let parsedEvent: ResponsesStreamEvent;
          try {
            parsedEvent = JSON.parse(event.data) as ResponsesStreamEvent;
          } catch {
            continue;
          }

          const update = inspectResponsesStreamEvent(parsedEvent);
          if (update.delta) {
            textContent += update.delta;
            if (writesStreamingStdout) resultOut.write(update.delta);
          }
          if (update.completed) {
            responsesCompleted = true;
            break;
          }
        }
        assertResponsesStreamCompleted(responsesCompleted);
        ctx.output.result({ content: textContent }, format === "text" ? { text: "" } : undefined);
        return;
      }

      const response = await ctx.client.requestJson<ResponsesResponse>({
        path: requestPath,
        method: "POST",
        body,
      });
      const text = extractResponsesText(response);
      ctx.output.result(response, format === "text" ? { text } : undefined);
      return;
    }

    if (api === "chat" && "messages" in body) {
      const dryRunResult = flags.batch
        ? { endpoint: requestPath, request: body, timeout: settings.timeout }
        : flags.prime
          ? { endpoint: requestPath, request: body }
          : { request: body };

      await runChatCompletions({
        client: ctx.client,
        output: ctx.output,
        localize: ctx.localize,
        settings,
        path: requestPath,
        body,
        shouldStream,
        dryRunResult,
      });
    }
  },
});
