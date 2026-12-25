# `bl text` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

[PDF input](../guides/pdf-parsing.md) · [Structured output](../guides/structured-output.md) · [Batch Chat](../guides/batch-inference.md) · [Intent detection](../guides/intent-detection.md)

Index: [index.md](index.md)

## Commands in this group

| Command             | Authentication | Description                                                        |
| ------------------- | -------------- | ------------------------------------------------------------------ |
| `bl text chat`      | API Key        | Send a text model request (OpenAI compatible, DashScope)           |
| `bl text translate` | API Key        | Translate text with Qwen-MT (Chat Completions translation_options) |

## Command details

### `bl text chat`

| Field              | Value                                                               |
| ------------------ | ------------------------------------------------------------------- |
| **Name**           | `text chat`                                                         |
| **Description**    | Send a text model request (OpenAI compatible, DashScope)            |
| **Authentication** | API Key                                                             |
| **Usage**          | `bl text chat (--message <text> \| --messages-file <path>) [flags]` |

#### Flags

| Flag                                                                                           | Type    | Required | Description                                                                                           |
| ---------------------------------------------------------------------------------------------- | ------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `--api <chat\|responses>`                                                                      | string  | no       | API to call (default: chat)                                                                           |
| `--model <model>`                                                                              | string  | no       | Model ID (default: qwen4-max)                                                                         |
| `--message <text>`                                                                             | array   | no       | Message text (repeatable, prefix role: to set role); or use --messages-file                           |
| `--messages-file <path>`                                                                       | string  | no       | Messages array for one request (use - for stdin)                                                      |
| `--system <text>`                                                                              | string  | no       | System prompt                                                                                         |
| `--max-tokens <n>`                                                                             | number  | no       | Maximum tokens to generate (default: 4096)                                                            |
| `--temperature <n>`                                                                            | number  | no       | Sampling temperature (0.0, 2.0]                                                                       |
| `--top-p <n>`                                                                                  | number  | no       | Nucleus sampling threshold                                                                            |
| `--enable-search <true\|false>`                                                                | boolean | no       | Enable built-in web search (Chat Completions API only; default: true for qwen4-max / qwen3.8-max)     |
| `--builtin-tool <web_search\|web_extractor\|code_interpreter\|web_search_image\|image_search>` | array   | no       | Built-in model tool (repeatable). Responses: tools[].type; Chat maps web_search/code_interpreter only |
| `--image <path-or-url>`                                                                        | array   | no       | Image for Responses input_image (repeatable; --api responses only; required for image_search)         |
| `--stream`                                                                                     | switch  | no       | Stream response tokens (default: on in TTY)                                                           |
| `--no-stream`                                                                                  | switch  | no       | Disable streaming (needed for structured tool JSON such as image_search)                              |
| `--tool <json-or-path>`                                                                        | array   | no       | Tool definition as JSON or file path (repeatable)                                                     |
| `--enable-thinking [true\|false]`                                                              | boolean | no       | Set thinking/reasoning mode; bare flag means true (model support is service-defined)                  |
| `--thinking-budget <n>`                                                                        | number  | no       | Max tokens for thinking (default: 4096)                                                               |
| `--batch`                                                                                      | switch  | no       | Single synchronous Batch Chat request (non-streaming)                                                 |
| `--prime`                                                                                      | switch  | no       | Use Prime mode with a workspace-scoped endpoint                                                       |
| `--workspace-id <id>`                                                                          | string  | no       | Workspace ID for the default Prime endpoint (or set BAILIAN_WORKSPACE_ID)                             |
| `--api-key <key>`                                                                              | string  | no       | API key                                                                                               |
| `--base-url <url>`                                                                             | string  | no       | API base URL                                                                                          |

#### Notes

- --batch sends one synchronous Batch Chat request, non-streaming even in TTY; cannot combine with --prime, --api responses or --stream. --message/--messages-file supply one request's conversation context, not independent file requests. File inference uses batch create/get/download: create returns a task ID without waiting for completion. --batch overrides DASHSCOPE_BASE_URL and the Profile URL. Use --base-url for a Batch endpoint or proxy. Realtime --base-url, international endpoints and Token Plan are unsupported. No automatic fallback or POST replay.
- Batch Chat total request timeout defaults to 300s; --timeout must be 60–3600s.
- Prime mode requires an explicit model and currently supports only the Chat Completions API.
- Prime endpoint: configured --base-url, DASHSCOPE_BASE_URL, or profile base_url takes precedence; otherwise workspace is resolved from --workspace-id, BAILIAN_WORKSPACE_ID, then config workspace_id.
- --enable-search maps to Chat Completions enable_search and requires a model with built-in web search; whitelisted models (qwen4-max, qwen3.8-max) enable it by default unless --enable-search false is passed. Responses: use --builtin-tool web_search or --tool '{"type":"web_search"}'.
- --builtin-tool enables Responses tools (web_search, web_extractor, code_interpreter, web_search_image, image_search). Chat only maps web_search→enable_search and code_interpreter→enable_code_interpreter (forced streaming; conflicts with --no-stream). --builtin-tool web_extractor auto-adds web_search; the --tool path does not auto-add companions—bare --tool {"type":"web_extractor"} requires an explicit web_search (or use --builtin-tool web_extractor). Responses code_interpreter does not require streaming. When --enable-thinking is omitted, Responses web_extractor/code_interpreter and Chat code_interpreter default enable_thinking=true (billable reasoning tokens); pass --enable-thinking false to opt out where the API allows. image_search requires --image (or messages-file input_image) and --api responses. Tool call details appear only in non-streaming --output json (streaming JSON returns { content } only): in a TTY use --no-stream --output json for structured results such as image_search_call. web_search_image / image_search can be slow—raise --timeout; keep streaming only when you want progressive text rather than the full tool payload. Image shortest side must be >10px (service-enforced). Token Plan connections are unverified for these tools.
- For dedicated Qwen-MT text translation, use `text translate` instead of this chat entry.

#### Examples

```bash
bl text chat --message "What is Qwen?"
```

```bash
bl text chat --api responses --model qwen4-max --tool '{"type":"web_search"}' --message "Search for recent Alibaba Cloud news"
```

```bash
bl text chat --api responses --builtin-tool web_extractor --message "Summarize the linked doc" --enable-thinking
```

```bash
bl text chat --api responses --builtin-tool web_search_image --message "Find a tech PPT cover image"
```

```bash
bl text chat --api responses --builtin-tool image_search --image https://example.com/a.png --message "Find similar scenic images" --no-stream --output json
```

```bash
bl text chat --builtin-tool code_interpreter --message "Compute 12 cubed"
```

```bash
bl text chat --model qwen-max --system "You are a coding assistant." --message "Write fizzbuzz in Python"
```

```bash
bl text chat --message "Hello" --message "assistant:Hi!" --message "How are you?"
```

```bash
bl text chat --batch --model qwen-plus --message "Hello" --timeout 3600
```

```bash
bl text chat --batch --model qwen-plus --messages-file messages.json --timeout 3600
```

```bash
bl text chat --messages-file - --stream
```

```bash
bl text chat --message "Hello" --output json
```

```bash
bl text chat --model qwq-plus --message "Solve 1+1" --enable-thinking
```

```bash
bl text chat --model qwen-plus --message "Answer directly" --enable-thinking false
```

```bash
bl text chat --enable-search true --message "Latest news about Alibaba Cloud"
```

```bash
bl text chat --prime --workspace-id <id> --model glm-5.3-prime --message "Explain this code"
```

### `bl text translate`

| Field              | Value                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------- |
| **Name**           | `text translate`                                                                              |
| **Description**    | Translate text with Qwen-MT (Chat Completions translation_options)                            |
| **Authentication** | API Key                                                                                       |
| **Usage**          | `bl text translate (--message <text> \| --messages-file <path>) --target-lang <name> [flags]` |

#### Flags

| Flag                     | Type   | Required | Description                                                                                 |
| ------------------------ | ------ | -------- | ------------------------------------------------------------------------------------------- |
| `--model <model>`        | string | no       | Qwen-MT model ID (default: qwen-mt-flash; qwen-mt-plus\|flash\|lite, optional dated suffix) |
| `--message <text>`       | array  | no       | Text to translate (repeatable; literal text, not role: prefixes; or use --messages-file)    |
| `--messages-file <path>` | string | no       | Messages array for one request (use - for stdin; user role only)                            |
| `--source-lang <name>`   | string | no       | Translation source language (English name; default: auto)                                   |
| `--target-lang <name>`   | string | yes      | Translation target language (English name)                                                  |
| `--term <source=target>` | array  | no       | Terminology pair source=target (repeatable)                                                 |
| `--domain-hint <text>`   | string | no       | Translation domain hint in English (maps to domains)                                        |
| `--max-tokens <n>`       | number | no       | Maximum tokens to generate (default: 4096)                                                  |
| `--temperature <n>`      | number | no       | Sampling temperature (0.0, 2.0]                                                             |
| `--top-p <n>`            | number | no       | Nucleus sampling threshold                                                                  |
| `--stream`               | switch | no       | Stream response tokens (default: on in TTY)                                                 |
| `--api-key <key>`        | string | no       | API key                                                                                     |
| `--base-url <url>`       | string | no       | API base URL                                                                                |

#### Notes

- Language names use English full names (Chinese/English), not zh/en codes. --message is literal text; role checks apply to --messages-file only. Does not support --api responses, --batch, --prime, --tool, --enable-search, or thinking flags. For general chat use `text chat`.

#### Examples

```bash
bl text translate --message "欢迎使用百炼。" --source-lang Chinese --target-lang English --term "百炼=Bailian" --dry-run --output json
```

```bash
bl text translate --model qwen-mt-plus --message "欢迎使用百炼。" --target-lang English --stream --output json
```
