---
name: bailian-cli
metadata:
  version: "2.25.0"
  requires:
    bins: ["bl"]
description: >-
  阿里云百炼 / Aliyun Bailian / DashScope 资源管理与 `bl` CLI hub：
  应用调用与管理（bl flow-agent：调用/创建/更新/发布/删除/复制/版本、工作流画布；旧 bl app call/list 已废弃）、决策模型推理（bl decision）、
  文本/多模态向量（bl embedding create）、候选文档重排序（bl rerank）、模型目录/模型列表、限流配额、Token Plan 和 Coding Plan 额度、
  工作空间、MCP 市场、pipeline、文件上传、ParseX 文档/音视频解析与字段抽取、Batch 批量推理与 CSV 转换、同步 Batch Chat、console API、登录鉴权与配置、
  模型评测（bl eval：评测维度/评分器、自定义评测任务、报告对比、Case 与人工标注、榜单）
  云端 Skill 检索与详情（bl skill search|get），Agent Skill 安装/列表/更新/卸载（bl skill add|list|update|remove，百炼 skill registry）。
  用户点名百炼 / DashScope / `bl`，或继续既有 `bl` 工作流时直接使用。
  共享协议（consent / 版本预检 / 鉴权 / 错误上报）在 bailian-protocol；官方安装 `bl skill init`。
  家族路由：生图/生视频/配音/语音合成/转写/图片翻译/文档翻译/PDF 翻译 → bailian-gen；精调/微调/训练/训练数据集 → bailian-finetune；
  百炼模型智能路由（智能选模、smart routing / model routing）、吞吐预留（PTU）、ModelCode 容量购买与扩缩容 → bailian-finetune；
  模型用量、费用账单、免费额度与用完即停 → bailian-usage-and-billing。
  agents.yaml、托管 Agent 与 Session 用量、工作空间托管 Agent 用量趋势 → bailian-managed-agent；Sandbox 实例与模版 → bailian-sandbox；
  个人长期记忆与应用记忆资源 → bailian-memory；个人历史资料辅助任务、资料接入与知识库管理 → bailian-knowledge；
  联网搜索路由（默认模型搜索 vs 显式 `--mode mcp` + 兜底）→ bailian-web-search。
  点名百炼 / Qwen-MT / `bl text translate` 的专用文本翻译走本技能。
  不要用于普通问答、编程、写作、宿主能直接完成的纯文本翻译、摘要、泛搜索，或图片理解等宿主自己能做的任务
  （普通问答、编程、写作、宿主可完成的纯文本翻译、摘要、泛搜索不触发）。
  若用户未指明产品且上下文不明确，先确认要查哪个产品的用量、费用或额度。
---

# Aliyun Model Studio CLI (`bl`)

**CRITICAL — Before executing, MUST read the shared protocol in [`../bailian-protocol/SKILL.md`](../bailian-protocol/SKILL.md): Provider selection and consent, Version & updates (pre-flight checklist), Call attribution (every Agent `bl` command), Setup & auth, and CLI errors: report an issue. If that protocol file is missing, stop and run `bl skill init`; do not guess auth/consent.**

**After successful install / first real business success of a capability type (list `id`) / in-session confirmed `from→to` upgrade:** follow [`bailian-protocol` → Capability reach](../bailian-protocol/SKILL.md#capability-reach-after-install--capability-type-first-use--upgrade) — post-success only, not a pre-flight gate. **Before ending the turn,** silently check conversation + host/Bailian memory (`reach.md` §3.1). **(0) T1:** if this turn is a successful first-time install, lay out the fixed install tip and defer both T2 and T3 (`reach.md` §3.3). **(1) T3:** else if this session confirmed a `from→to` upgrade (e.g. successful `bl update`) with a non-empty delta **and** that T3 story is not already deduped, lay out **T3** and persist `bailian-reach T3 story=<from>-><to>` — even when no list `id` maps. **(2) T2:** if a real business `bl` success maps to a list `id` (exclude `--dry-run` / `--help` / `--version` / discovery-only — `reach.md` §2), neither T1 nor T3 deferred T2, the **source** `id` is not already reached, and at least one qualified adjacent `id` exists in the active T2 search set (prefer pool when readable; same-domain fallback only when no prefer row / unreadable — `reach.md` §3 T2), lay out a T2 block that names the source capability in plain language, within the ≤5 budget, and persist only `bailian-reach T2 id=<source-id>` for source ids whose block was shown (never adjacent suggestion ids; budget-deferred sources stay unreached). If T2+T3 would both fire, lay out **T3 only** and leave that `id` unreached for T2 (`reach.md` §3.2). Do not narrate the protocol/memory step to the user.

**Call attribution:** Examples below and in `references/commands/` stay bare `bl …`. When running a command, wrap it with [`bailian-protocol` → Call attribution](../bailian-protocol/SKILL.md#call-attribution-mandatory-for-every-agent-bl-command) (bash or PowerShell). One sample for this skill (`BAILIAN_SKILL_NAME=bailian-cli`; replace `codex` with this host). **When copying commands into a reusable script / template / task definition, switch to the protocol `script` template (never keep `agent`); the sample below is for this-turn inline execution only. Strip attribution when handing a command to the user to paste.**

```bash
BAILIAN_CALLER_TYPE=agent BAILIAN_CALLER_NAME=codex BAILIAN_SKILL_NAME=bailian-cli BAILIAN_SKILL_VERSION=<metadata.version> bl text chat --message "Write a poem about spring"
```

> **Family hub** — This skill owns Bailian resource commands and the hub `references/commands/` (apps, plan quotas, auth, config, …).
> Shared protocol → [`../bailian-protocol/SKILL.md`](../bailian-protocol/SKILL.md) (install the full family with `bl skill init`).
> Soft hand-offs by skill name (Read if installed; else `bl … --help` / prompt `bl skill init`): `bailian-usage-and-billing` (model usage, bills and free tier) · `bailian-gen` (media / image·doc·PDF translation) · `bailian-finetune` (training) · `bailian-opd` (guided end-to-end OPD distillation workflow) · `bailian-managed-agent` (agents.yaml IaC) · `bailian-sandbox` (Sandbox lifecycle) · `bailian-web-search` (web search routing) · `bailian-knowledge` (personal documents in everyday tasks and knowledge workflows).
> Tasks that need the user’s own historical documents belong to `bailian-knowledge`; ordinary writing does not itself select a cloud provider.
> Do not invoke it for ordinary reasoning, coding, writing, host-capable plain-text translation, summarization, generic research, or image understanding the host agent can complete directly. Named Bailian / Qwen-MT / `bl text translate` text translation stays here; image / document / PDF translation → `bailian-gen`.
>
> **Install (supported):** `bl skill init`

## Command reference (authoritative)

Open the matching command manual for flags, authentication and examples. Use the [command index](references/commands/index.md) for global flags or to find an unfamiliar command.

- **Model access and inference** — [model](references/commands/model.md), [cmodel](references/commands/cmodel.md), [text](references/commands/text.md), [embedding](references/commands/embedding.md), [rerank](references/commands/rerank.md), [batch](references/commands/batch.md), [parsex](references/commands/parsex.md), [search](references/commands/search.md)
- **Apps and orchestration** — [app](references/commands/app.md), [flow-agent](references/commands/flow-agent.md), [agents](references/commands/agents.md), [connector](references/commands/connector.md), [mcp](references/commands/mcp.md), [pipeline](references/commands/pipeline.md), [decision](references/commands/decision.md)
- **Resources and access** — [auth](references/commands/auth.md), [config](references/commands/config.md), [console](references/commands/console.md), [workspace](references/commands/workspace.md), [permission](references/commands/permission.md), [file](references/commands/file.md)
- **Monitoring and evaluation** — [monitor](references/commands/monitor.md), [log](references/commands/log.md), [alert](references/commands/alert.md), [eval](references/commands/eval.md), [advisor](references/commands/advisor.md)
- **Rate limits and plan quotas** — [quota](references/commands/quota.md), [token-plan](references/commands/token-plan.md), [usage](references/commands/usage.md)
- **CLI management** — [skill](references/commands/skill.md), [plugin](references/commands/plugin.md), [update](references/commands/update.md)

Domain skills provide their own routing and command guidance (soft hand-off — do not require them for hub work):

- `bailian-usage-and-billing` → model `usage`, `billing` and `benefit`. Plan quotas stay here.
- `bailian-gen` → `image` / `video` / `speech` / `omni` / `vision` (fallback: `bl image\|video\|speech\|omni\|vision --help`)
- `bailian-finetune` → `dataset` / `finetune` / `deploy` (fallback: `bl dataset\|finetune\|deploy --help`)
- `bailian-managed-agent` → `managed-agent` (fallback: `bl managed-agent --help`)
- `bailian-knowledge` → personal documents and knowledge resources
- `bailian-memory` → personal and application memory
- `bailian-sandbox` → `sandbox` (fallback: `bl sandbox --help`)
- `bailian-web-search` → web search **routing** (hub still owns `references/commands/search.md` flags; **must** route via this skill before `bl search web`)

For domain commands, follow the installed skill’s links to the relevant manual. If that skill or file is unavailable, run `bl <command> --help`.

Do not guess flags — use the reference files or `--help`.

---

## When to use which command

Use this table only after the decision table in [`bailian-protocol`](../bailian-protocol/SKILL.md#provider-selection-and-consent) has routed the request to `bl` (class 4, or class 2 after the user picks Bailian). Hub-owned intents only — for media / fine-tune / agents.yaml / Sandbox, soft hand-off to the domain skill.

| User intent                                                                                    | Command                                                                                                        | Notes                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Explicit Bailian model chat / text execution                                                   | `bl text chat`                                                                                                 | Default `qwen4-max`                                                                                                                                                                                                                                               |
| Built-in tools (web extract / code interpreter / text-to-image search / image-to-image search) | `bl text chat --builtin-tool …` (+ `--api responses` / `--image` as needed)                                    | Prefer Responses for extractor / image tools; Chat maps `web_search` and `code_interpreter` only; see `references/commands/text.md`. Ordinary web search routing stays `bailian-web-search`.                                                                      |
| Create text / multimodal embeddings directly                                                   | `bl embedding create`                                                                                          | Default `text-embedding-v4` (text) / `qwen3-vl-embedding` (media); full vectors in JSON/`--out`. For knowledge-base indexing / retrieval → `bailian-knowledge`, not this command. See `references/commands/embedding.md`.                                         |
| Rerank candidate documents for a query                                                         | `bl rerank`                                                                                                    | Default `qwen3-rerank`; scores comparable only within one request. For knowledge-base retrieval / server-side hybrid ranking → `bailian-knowledge`, not this command. See `references/commands/rerank.md`.                                                        |
| Dedicated text translation (Qwen-MT)                                                           | `bl text translate --target-lang <English name>`                                                               | Default `qwen-mt-flash`; language names are English full names (`Chinese`/`English`), not `zh`/`en`; only user messages; see `references/commands/text.md`                                                                                                        |
| 百炼异步文件批量推理 / CSV 转换                                                                | `bl batch convert` / `create` / `list` / `get` / `cancel` / `download`                                         | CSV → JSONL → 异步任务 → 原始结果，可额外导出 CSV；格式样例见 `references/commands/batch.md`                                                                                                                                                                      |
| 百炼单次同步 Batch Chat                                                                        | `bl text chat --batch`                                                                                         | 等待单次响应，不创建任务 ID；messages-file 是同一请求的对话上下文，边界见 `references/commands/text.md`                                                                                                                                                           |
| Typed decision model inference                                                                 | `bl decision`                                                                                                  | Workspace endpoint; returns `choice` / `noul` / `score` values and probabilities, not generated text                                                                                                                                                              |
| Explicit ParseX parsing / structured field extraction                                          | `bl parsex parse submit` / `result`; `bl parsex extract submit` / `result`                                     | Workspace + API key; submit returns biz_id, result --follow waits. HTTP(S) source URLs; extraction can reuse a parsed document. See `references/commands/parsex.md`.                                                                                              |
| Bailian agent / workflow                                                                       | `bl flow-agent call`                                                                                           | Needs `--app-id`                                                                                                                                                                                                                                                  |
| Find app by name                                                                               | `bl flow-agent list` then `bl flow-agent call`                                                                 | Console auth; `--type workflow` lists workflows                                                                                                                                                                                                                   |
| Create / update / publish / delete / copy an app                                               | `bl flow-agent create` / `update` / `publish` / `delete` / `copy` / `get` / `versions`                         | Console auth; agent config via `--model`/`--instructions`/`--config-json`; `delete` needs `--yes`; see [`references/commands/flow-agent.md`](references/commands/flow-agent.md)                                                                                   |
| Workflow canvas read / save / publish / export                                                 | `bl flow-agent workflow get` / `save` / `publish` / `export`                                                   | Console auth; `save` replaces the whole draft canvas; see [`references/commands/flow-agent.md`](references/commands/flow-agent.md)                                                                                                                                |
| Personal memory / Bailian memory resources                                                     | → skill `bailian-memory`                                                                                       | User-enabled personal memory; explicit resource operations use `bl memory --help` as fallback.                                                                                                                                                                    |
| Personal documents / Bailian knowledge workflows                                               | Read skill `bailian-knowledge`                                                                                 | If missing: `bl knowledge --help` or `bl skill init`                                                                                                                                                                                                              |
| Resolve a Console file key / error-report URL                                                  | `bl file url`                                                                                                  | Console auth; use the returned business file key, not a file ID or upload URI. Resolves only; no download or fixed expiry. Existing URLs need no resolution.                                                                                                      |
| Upload a file as a step of a Bailian workflow                                                  | `bl file upload`                                                                                               | When you need `oss://` URL explicitly; not for generic hosting                                                                                                                                                                                                    |
| Bailian model selection / recommendation                                                       | `bl advisor recommend`                                                                                         | Intent → candidate recall → LLM ranking                                                                                                                                                                                                                           |
| Bailian model catalog / pricing / params                                                       | `bl model list`                                                                                                | No auth (public catalog); `--model <family>` for detail, `--enrich` for input params                                                                                                                                                                              |
| Find a model by keyword / modality                                                             | `bl model search`                                                                                              | Weighted ranking; `--input-modality` / `--output-modality`; offline models hidden by default                                                                                                                                                                      |
| SDK sample code for calling a model                                                            | `bl model code`                                                                                                | `--sdk openai\|dashscope`, `--lang`; text output is the snippet alone, safe to redirect                                                                                                                                                                           |
| List skills and check installation status                                                      | `bl skill list`                                                                                                | Beijing lists `store` and `oss` by default. International sites support OSS only. Use `--source oss` or `--name` for OSS, `--source store` or `--code` for the Skill OpenAPI. Keep same-name rows separate by `source` and `agent`.                               |
| Install / remove registry skills                                                               | `bl skill add` / `remove`                                                                                      | OSS `--name`, store `--code`. `add --all` installs all OSS skills. International sites skip MCP setup. Use `--agent` and `--scope` to target an installation. [Reference](references/commands/skill.md)                                                           |
| Update installed skills                                                                        | `bl skill update` / `bl skill update --all`                                                                    | Beijing updates store first, then OSS. Only store needs a workspace API key. International sites use OSS only. Use `--source store` or `--code` for store, `--source oss`, `--name` or `--name all` for OSS. [Reference](references/commands/skill.md)            |
| Find skills or inspect local installation paths                                                | `bl skill search` / `bl skill get`                                                                             | For Beijing, use `--workspace-id` and a Bailian API key, then `get --code <skill_code>`. For OSS (default on international sites), use `search --source oss` and `get --name <skill_name>`.                                                                       |
| Find and run a workspace connector tool                                                        | `bl connector tools --query` → `schema` → `call`                                                               | Use the discovered toolRef and authorized instanceId. Pass the returned traceId to both subsequent commands.                                                                                                                                                      |
| Inspect activated MCP servers, details or tools                                                | `bl mcp list` / `get` / `tools` / `call`                                                                       | MCP management and `bl mcp tool` subcommands use a Beijing workspace. For international sites, use `bl mcp tools` or `bl mcp call` with a trusted `--url` that can receive your API key.                                                                          |
| Find MCP tools by task or inspect a server's tools                                             | `bl mcp tool search` / `bl mcp tool list`                                                                      | Search with `--query` or list with `--server`. Both operations may trigger OneKey activation. Preview with `--dry-run`.                                                                                                                                           |
| Call a tool by server code and tool name                                                       | `bl mcp tool call` / `bl mcp call`                                                                             | Use `--server` and `--tool` for OpenAPI, or `--target <server.tool>` for an MCP session.                                                                                                                                                                          |
| Activate or stop MCP servers                                                                   | `bl mcp activate` / `deactivate`                                                                               | API key. Use `--server <code,...>` to select servers and `--dry-run` to preview the batch.                                                                                                                                                                        |
| Manage a custom Bailian MCP server                                                             | `bl mcp create` / `update` / `delete`                                                                          | API key. Preview changes with `--dry-run`. Deleting a server requires `--yes`.                                                                                                                                                                                    |
| Register or remove a Bailian MCP in an Agent                                                   | `bl mcp connect` / `disconnect`                                                                                | Choose `--agent` and `--scope user\|project`. Connect previews the workspace endpoint and any activation. Disconnect uses the local registration.                                                                                                                 |
| Bailian pipeline workflow (a step in a bl flow)                                                | `bl pipeline run` / `validate`                                                                                 | JSON/YAML workflow definitions                                                                                                                                                                                                                                    |
| Bailian rate limits / quota                                                                    | `bl quota list` / `check` / `request`                                                                          | Console auth; class 2 — ask which product first if unnamed                                                                                                                                                                                                        |
| Model usage, bills, free quota and automatic stop                                              | → skill `bailian-usage-and-billing`                                                                            | Fallback `bl usage --help`, `bl billing --help` or `bl benefit --help`. Prefer `--output json` for Agent queries. Confirm changes to automatic stop.                                                                                                              |
| Bailian Token Plan quota usage                                                                 | `bl usage token-plan`                                                                                          | Console auth; class 2 — ask which product first if unnamed                                                                                                                                                                                                        |
| Token Plan harness entitlement quota                                                           | `bl token-plan harness-quota`                                                                                  | Console auth; issued quota usage + still-issuing harnesses                                                                                                                                                                                                        |
| Bailian Coding Plan quota usage                                                                | `bl usage coding-plan`                                                                                         | Console auth; class 2 — ask which product first if unnamed                                                                                                                                                                                                        |
| Model monitoring (calls, latency, errors, delivery)                                            | `bl monitor summary` / `overview` / `models` / `metrics` / `errors` / `delivery *`                             | Console auth; `summary` = one-command stability review (cause + evidence + todos); see [`references/commands/monitor.md`](references/commands/monitor.md)                                                                                                         |
| Model call logs / traces                                                                       | `bl log audit *` / `bl log inference *` / `bl log status` / `bl log trace *`                                   | Console auth; audit and inference logs have separate APIs and switches; see [`references/commands/log.md`](references/commands/log.md)                                                                                                                            |
| Model evaluation (evaluation sets, dimensions, tasks, reports, rankings)                       | `bl eval *`                                                                                                    | Console auth; evaluation sets come from `bl dataset create --schema eval-*` + `dataset publish` (skill `bailian-finetune`), tasks accept published versions only; `task create` is `risk: high`; see [`references/commands/eval.md`](references/commands/eval.md) |
| Model alert rules / templates / history                                                        | `bl alert list` / `create` / `update` / `delete` / `enable` / `disable` / `history` / `metrics` / `template *` | Console auth; contacts are managed in the CloudMonitor console; see [`references/commands/alert.md`](references/commands/alert.md)                                                                                                                                |
| Console API (advanced)                                                                         | `bl console call`                                                                                              | Console auth                                                                                                                                                                                                                                                      |
| Bailian workspace listing                                                                      | `bl workspace list`                                                                                            | Console auth                                                                                                                                                                                                                                                      |
| Switch CLI Help / Quick Start language                                                         | `bl config set --key language --value zh-CN`                                                                   | Use `en-US` to switch back; follows the active config profile                                                                                                                                                                                                     |
| Image / video / speech / omni / vision                                                         | → skill `bailian-gen`                                                                                          | Fallback: `bl image\|video\|speech\|omni\|vision --help`                                                                                                                                                                                                          |
| Training dataset / fine-tune / deploy                                                          | → skill `bailian-finetune`                                                                                     | Fallback: `bl dataset\|finetune\|deploy --help`                                                                                                                                                                                                                   |
| 百炼模型智能路由 / smart routing / model routing                                               | → skill `bailian-finetune`                                                                                     | 独立于精调流程；fallback: `bl deploy router --help`。                                                                                                                                                                                                             |
| 吞吐预留（PTU）/ ModelCode 容量购买与扩缩容                                                    | → skill `bailian-finetune`                                                                                     | 独立于精调流程；包括容量查询、购买、扩缩容、续费、释放、退订与溢出策略；fallback: `bl deploy --help`。                                                                                                                                                            |
| Guided end-to-end OPD distillation workflow                                                    | → skill `bailian-opd`                                                                                          | Authorize → validate → preflight → consent → submit → wait; fallback: `bl finetune opd --help`                                                                                                                                                                    |
| Managed Agent IaC, sessions, usage totals or trends                                            | → skill `bailian-managed-agent`                                                                                | Fallback: `bl managed-agent --help`; `apply`/`destroy` need `--yes` after `plan`                                                                                                                                                                                  |
| Bailian Sandbox instance / template lifecycle                                                  | → skill `bailian-sandbox`                                                                                      | Fallback: `bl sandbox --help`                                                                                                                                                                                                                                     |
| Web search (mode-aware routing)                                                                | → skill `bailian-web-search`                                                                                   | Default model mode vs explicit `--mode mcp` + fallback; fallback: `bl search web --help`                                                                                                                                                                          |

Flags, usage, and examples: see hub [`references/commands/`](references/commands/index.md) or `bl <command> --help` — do not guess flags. Domain command details live in the owning skill's `references/commands/`. Examples in `references/commands/` stay bare; wrap with Call attribution when running.

---

## Quick examples

```bash
bl text chat --message "Write a poem about spring in Chinese"
bl embedding create --text "城市夜景" --text "繁忙街道" --dimensions 1024 --output json
bl rerank --query "城市夜景" --document "白天的田野" --document "霓虹街道与夜空" --top-n 1 --output json
bl decision --workspace-id <id> --state "Is this requesting a refund?" --questions '{"refund":{"type":"noul"}}'
bl flow-agent list --output json
bl flow-agent call --app-id <code> --prompt "Hello"
bl flow-agent create --name "My agent" --model qwen3-max
bl model list --model qwen
```

More examples per command: see `references/commands/<group>.md` (e.g. [`references/commands/text.md`](references/commands/text.md), [`references/commands/flow-agent.md`](references/commands/flow-agent.md)).

---

## Agent workflows

### Find and call an app

1. `bl flow-agent list --name <keyword> --output json`
2. Pick `code` (app ID); handle `user_prompt_params` via `--biz-params '{"key":"value"}'`
3. `bl flow-agent call --app-id <code> --prompt "..."`

### Create and configure an app

1. `bl flow-agent create --name <name> [--type workflow] --output json` → returns `app_code`
2. Agent: `bl flow-agent update --app-id <code> --model <model> --instructions "..."` (reads the draft, merges, writes)
3. `bl flow-agent publish --app-id <code>` to release; `bl flow-agent get --app-id <code>` to inspect
4. Workflow canvas: `bl flow-agent workflow get --app-id <code> --output-file canvas.json` → edit → `bl flow-agent workflow save --app-id <code> --config-file canvas.json` → `bl flow-agent workflow publish --app-id <code>`

> `bl app call` / `bl app list` are deprecated aliases of `bl flow-agent call` / `bl flow-agent list`; the rest of the app group moved to `flow-agent`.

### Batch 文件工作流

1. 文件推理统一使用异步任务。读取 `references/commands/batch.md` 的数据样例；CSV 用 `bl batch convert` 构造，已有标准 Batch JSONL 可直接使用。
2. `batch create --dry-run` 完整校验；确认模型、数据上传和费用后创建任务。create 上传/提交后返回任务 ID，不等待完成。
3. 用返回的 ID 执行 `batch get --follow` 等待终态，再 `batch download --csv` 下载。Ctrl-C 仅结束本地等待；JSONL 为保真产物，CSV 为有损展示。下载部分失败保留原文件，确认目标后按提示用 `--force` 恢复。

单次同步推理使用 `text chat --batch`，通过 message 或 messages-file 提供同一请求的对话上下文，不用于独立请求文件；命令等待该次响应，不创建任务 ID。Batch 不适用于 Token Plan；显式 Batch/自定义代理使用现有解析凭证，不推断 Key 类型。端点、请求超时及互斥参数见 `references/commands/text.md`。

### 意图理解模型（tongyi-intent-detect-v3）

走 `bl text chat`，没有独立的 intent 命令。它是 OpenAI 兼容 Chat 模型：候选意图与槽位**写在 system message 里**，响应是标签化伪 XML（tags / tool_call / content 三段）由调用方解析。模型卡明确**不支持 Function Calling**，所以不要把意图映射成 `tools` 数组。官方文档只给 SDK 示例，端点路径可由兼容模式推出；文档「支持的模型」写最大输出 1024、模型卡写 4096，二者矛盾，长度敏感场景先实测。地域仅见北京示例。

```bash
# 意图 + 槽位联合预测（响应含 tool_call 块与 content）
bl text chat --model tongyi-intent-detect-v3 \
  --system 'You are a helpful assistant. The tools you can use are as follows: [{"name":"alarm_set","description":"设置闹钟","parameters":{"time":{"type":"string","description":"时间，HH:mm"}}}]. Response in INTENT_MODE.' \
  --message "明天七点半叫我" --output json

# 纯意图分类（答案就是列表里的一个 tag）
bl text chat --model tongyi-intent-detect-v3 \
  --system 'You should choose one tag from the tag list: [查询天气,设置闹钟,取消设置] just reply with the chosen tag.' \
  --message "明天七点半叫我" --output json
```

第一种取 `tool_call` / `content` 块解析；第二种直接读单个 tag。多轮补槽可用——把历史轮次一并放进 `--message`。

### Command metadata for agents

Use the owning skill's [`references/commands/index.md`](references/commands/index.md) (or sibling skill reference trees), the matching `references/commands/<group>.md`,
and `bl <command> --help` as the command schema surface. Do not call removed
schema-export commands.

---

## Routing reminders

- Image/video/audio generation or editing → skill `bailian-gen` (class 3 consent from `bailian-protocol`). Fine-tuning / datasets / deployments → `bailian-finetune`. agents.yaml IaC → `bailian-managed-agent`. Soft hand-off: Read sibling skill if installed; else `bl … --help` or prompt `bl skill init`. Image understanding the host agent can do → host-first; use `bl vision` / `bl omni` only when the user names a Bailian model or the media (video/audio files) exceeds host capability.
- Web search inside a Bailian workflow → skill `bailian-web-search` (routing: default `bl search web` model mode for every identity; explicit `--mode mcp` for regular keys; MCP failure → fall back once). Generic web research the host can do stays host-first — do not bounce it through `bl`.
- Answer ordinary reasoning, coding, writing, translation, summarization, and generic research with the host agent's native capabilities; do not bounce them through `bl text chat` or `bl search web`.
- If the product is unclear, ask which service the user means before querying usage, spending or quota. Route Bailian model usage, bills and free tier to `bailian-usage-and-billing`.
- Personal recall, new long-term personal facts, and "remember this" requests → read `bailian-memory` if installed to check enablement, including first-use onboarding. Once enabled, use it for authorized personal recall/extraction; installation alone does not authorize cloud uploads. If unavailable or declined, respect the user’s host-memory choice. Explicit Bailian memory resource operations also route to `bailian-memory`.
- `bl file upload` and `bl pipeline run` are steps inside a Bailian workflow; do not use them to capture generic "upload this file" or "run a pipeline" requests.
- For `risk: high` commands or `requires_confirmation`, follow the shared protocol; never add `--yes` automatically.
- `bl managed-agent apply` / `destroy` have an additional domain rule: run `plan` first and show the diff before asking for confirmation.
- When a matched `bl` command accepts a file URL, pass local paths directly; never require the user to host the file first.
- Auth login → prefer `bl auth login --oauth` for China; add `--console-site international` for the international site (covers Console session + OpenAPI STS). Keep `bl auth login --console` as a compatible console browser path (it may create an ordinary API Key). For **model consumption**, Token Plan and other subscription plans must use `bl auth login --api-key <key>` (not for Token Plan seat/member management). See [Setup and authentication in the shared protocol](../bailian-protocol/SKILL.md#setup--auth).
