<div align="center">

<img src="https://raw.githubusercontent.com/modelstudioai/cli/main/assets/banner.jpg" alt="Aliyun Model Studio CLI" />

**The official command-line interface for Aliyun Model Studio (DashScope) AI Platform**

[![npm version](https://img.shields.io/npm/v/bailian-cli?color=0969da&label=npm)](https://www.npmjs.com/package/bailian-cli)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18.17-brightgreen)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)](https://www.typescriptlang.org)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

[Aliyun Model Studio CLI Site](https://bailian.console.aliyun.com/cli?spm=a2ty07.github) · [中文文档](https://github.com/modelstudioai/cli/blob/main/README.zh.md) · [API Documentation](https://help.aliyun.com/zh/model-studio/) · [Get API Key](https://bailian.console.aliyun.com/cn-beijing/?spm=a2ty07.github&tab=app#/api-key)

---

_Chat with Qwen, generate and edit images and videos, understand images, synthesize_
_and recognize speech, call apps, manage memory, retrieve knowledge, search the web —_
_every AI capability, one command away._

_Built for AI Agents. Every command works as a structured tool call._

</div>

## Features

- **Model generation** — Full-modality generation across text, image, video, music, and speech, with editing and reference-based generation
- **Embeddings & rerank** — Create text / multimodal vectors (`bl embedding create`) and score candidate documents (`bl rerank`)
- **Asset understanding** — Parse and ask questions about images, documents, audio, and long videos
- **App orchestration** — Call Managed Agents, agents, and workflows published on Aliyun Model Studio, wired to knowledge bases, memory, web search, and MCP tools; create, update, publish, copy, and delete agents/workflows, and edit workflow canvases from the CLI
- **Workspace connectors** — Discover tools with `bl connector tools --query`, inspect a selected account's schema with `bl connector schema`, and execute a tool with `bl connector call`.
- **Native MCP setup** — Register Bailian MCP servers in Codex, Claude Code, Cursor, Qoder, Qoder Work, QwenWork (千问办公), Qwen Code, Gemini CLI, or Pi
- **Training & deployment** — Prepare decision training data (local split, teacher-model generation, or fully async offline Batch), validate and upload datasets, fine-tune models (SFT/DPO/CPT), run reinforcement-learning jobs in an isolated sandbox (macOS/Linux), submit OPD distillation jobs via OpenAPI, deploy dedicated models as endpoints
- **Batch inference** — Prepare CSV/JSONL, create and follow asynchronous Chat/Embedding tasks, download original results/errors with optional CSV, or send one synchronous Batch Chat request
- **Account operations** — Login, UI-based configuration, model marketplace, usage and quota, rate-limit increases, team seat management
- **Plan onboarding** — Connect subscription plans such as Token Plan to the CLI and common coding agents in one step

> **Note:** App orchestration, native MCP setup, training & deployment, account operations, and plan onboarding are currently available only to China site (aliyun.com) account holders and are not yet supported for international / global site accounts.

## Showcase 1: A Cinematic Short Film from One Sentence

<p align="center">
  <a href="https://cloud.video.taobao.com/vod/dS2F4huqbw5Nfe5L3wwb3grz2q2DNYD3retq8dU-iHo.mp4">
    <img src="https://raw.githubusercontent.com/modelstudioai/cli/main/assets/showcase-short-film.jpg" alt="Click to play the demo video" width="720" />
  </a>
</p>

<p align="center"><i>👆 Click the cover to play the full 2-minute demo</i></p>

A complete **2-minute, 16:9 cinematic short film** — produced end-to-end from a single natural-language sentence, with **zero manual editing**. This showcase demonstrates how an AI Agent can compose a multi-step creative pipeline by orchestrating three primitives:

- **[Qwen Code](https://github.com/QwenLM/qwen-code)** — the agentic coding model that interprets the user's intent and drives the workflow
- **[Aliyun Model Studio CLI](https://github.com/modelstudioai/cli/)** — invokes **HappyWan**, Aliyun Model Studio's text-/image-/reference-to-video generation model
- **[spark-video Skill](https://github.com/JohnKeating1997/spark-video)** — handles scene decomposition, storyboarding, shot continuity, and final stitching

### The single prompt

> _"Generate a roughly 2-minute video in Japanese cinematic style — a sweet, innocent first-love story about a high-school girl. The plot should be heart-fluttering enough to make viewers want to fall in love. Aspect ratio: 16:9."_

## Showcase 2: A Short-Film Director Managed Agent from One Sentence

<p align="center">
  <a href="https://cloud.video.taobao.com/vod/2v0GYLbJSQb2saj4iopTJDW3iRIHsintYlK-wTKbhqE.mp4">
    <img src="https://raw.githubusercontent.com/modelstudioai/cli/main/assets/showcase-managed-agent.jpg" alt="Click to play the demo video" width="720" />
  </a>
</p>

<p align="center"><i>👆 Click the cover to play the full demo</i></p>

One sentence builds a reusable cloud-side short-film director for storyboarding, storyboard image generation, and video creation:

- **[Qwen Code](https://github.com/QwenLM/qwen-code)** — understands the requirement and generates the agent configuration
- **[Aliyun Model Studio CLI](https://github.com/modelstudioai/cli/)** — validates the configuration, previews the changes, and completes the deployment
- **[Managed Agent](https://bailian.console.aliyun.com/cn-beijing/?spm=a2ty07.github&tab=managed-agents#/managed-agents/quick-start)** — runs the director role along with its skills and tools in the cloud

### The single prompt

> _"Build me a Managed Agent app that can produce short films — a director expert that generates videos and can also design the matching storyboards."_

## Installation

**Agent install (recommended)**

Send the following to your Agent — it will detect your environment, then install and verify the CLI for you:

```text
Please read https://bailian.aliyun.com/cli/install.md and install the Aliyun Model Studio CLI for me
```

**Install with NPM**

```bash
npm install -g bailian-cli
bl skill init
```

> Requires Node.js >= 18.17.

**Install on macOS/Linux**

```bash
curl -fsSL https://bailian.aliyun.com/cli/install.sh | bash
```

> No Node.js required. The installer automatically installs Bailian Skills.

**Install on Windows**

```powershell
irm https://bailian.aliyun.com/cli/install.ps1 | iex
```

> No Node.js required. The installer automatically installs Bailian Skills.

## Quick Start

Once installed, just describe your task to your AI Agent — no need to assemble commands by hand.

| Scenario                 | What to say to your Agent                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Managed Agent            | "Create a Managed Agent that can generate short-film storyboards and videos."                                                               |
| Image & video generation | "Generate an image of a cat in a spacesuit on Mars, then turn it into a video."                                                             |
| Speech recognition       | "Transcribe this audio; if proper nouns are wrong, add hot words and try again."                                                            |
| Usage & quota            | "Show my recent model usage, free-tier quota, and rate limits."                                                                             |
| Monitoring & alerts      | "Show my model call stats, failures and logs, and create an alert rule."                                                                    |
| Throughput reservations  | "List my throughput reservations and capacity instances, then scale, renew or release capacity and wait for the operation to finish."       |
| Model selection          | "Recommend a model for image understanding and customer support."                                                                           |
| Model evaluation         | "Create an evaluation set from this JSONL file, publish it, then evaluate qwen-plus on it with an LLM-judge dimension and show the report." |
| Decision model           | "Use the Bailian decision model to route this ticket and assess whether it needs escalation."                                               |
| About Bailian CLI        | "Tell me what Bailian CLI can do for me, and suggest how to use it for my needs."                                                           |

> More examples and scenarios: [Aliyun Model Studio CLI Site](https://bailian.console.aliyun.com/cli?spm=a2ty07.github)

### Generate music

Activate [HappyShrimp 2.0](https://help.aliyun.com/zh/model-studio/happyshrimp-music-generation-api-reference) in [Model Service Management](https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage) and use a Beijing workspace API key and dedicated endpoint. You can specify the endpoint with `--base-url`. By default the CLI waits and saves an MP3. Use `--lyrics` for custom lyrics. Reference and editing commands require audio. Repeat `--audio` for up to three authorized MP3/WAV files in order.

```bash
export DASHSCOPE_BASE_URL="https://<workspace-id>.cn-beijing.maas.aliyuncs.com"
bl music generate --prompt "Quiet instrumental music" --async
bl task get --task-id "<task-id>" --output json
bl task download --task-id "<task-id>" --index 1 --out song.wav
bl music ref --audio ./demo.wav --prompt "Create a new piece with the rhythm of audio 1"
bl music edit --audio ./demo.wav --prompt "Rearrange audio 1 for piano and strings"
```

Query the same task in the same workspace until it finishes. Resubmitting creates another billable task. Download links expire after 24 hours.

### Try a knowledge base

With a valid API key and workspace, preview initialization first:

```bash
bl knowledge init --workspace-id <workspace-id> --dry-run
```

Knowledge bases accrue running-time charges from creation, even without queries. The one-time Standard Edition 720-hour allowance is shared across knowledge bases and expires 30 days after activation for new users. Model calls cost extra; your remaining allowance is unknown. Review the plan and [billing rules](https://help.aliyun.com/zh/model-studio/billing-for-knowledge-base), then add `--yes` to the same command **after confirming the operation**, removing `--dry-run` to execute.

Keep the returned IDs and recovery record. Closing the CLI or a later failure does not stop billing; follow the reported cleanup actions to delete unused knowledge bases. See the [Knowledge Studio quick start](packages/kscli/README.md#quick-start) for retrieval and cleanup. The `bailian-knowledge` Skill is available through `bl skill init`.

### Console dataset and deployment queries

```bash
bl dataset groups --page 1 --page-size 10 --output json
bl dataset version --dataset-group-id <group-id> --output json
bl dataset version --dataset-id <version-id> --include-status --output json
bl file url --file-key <console-file-key> --output json
bl deploy instances --page 1 --page-size 10 --output json
```

Use `dataset groups` (`--name` optionally filters on the server) to obtain `records[].datasetGroupId`, then `dataset version --dataset-group-id <group-id>` to get `{result:[...]}` with `result[].datasetId` and its optional `fileId`. Use `dataset version --dataset-id <version-id>` for details; `--include-status` is available only in detail mode. Exactly one of `--dataset-group-id` and `--dataset-id` is required; they cannot be combined. `fileId` is not `datasetId` and must not be passed as a version ID. Groups fetch one page with one embedded version preview per group; `version --dataset-group-id` does not promise exhaustive results or expose pagination. The API Key / `file_id` semantics of `dataset list` are unchanged.

These read-only commands use Console authentication. An optional `--workspace-id` resolves the workspace's Console identity before querying; resolution failure stops the request. `dataset version --dataset-id` keeps metadata and version/task state separate and does not infer validation success or training readiness. `file url` only resolves a download address. `deploy instances` returns one page of independent services (`records` is the list, `items` the total), not capacity instances. The API-key `dataset get --file-id` and `deploy list` commands are unchanged. Add `--dry-run` to preview without business requests; framework update checks/telemetry follow their settings.

### Model evaluation

```bash
bl dataset create --name qa-evaluation --schema eval-chatml --file ./evaluation.jsonl --publish --output json
bl dataset version --dataset-id <version-id> --follow --output json
bl eval target list --output json
bl eval task create --name qa-eval --target-id <model-id> --scenario text-generation --dataset-id <version-id> --dimension-ids <id,id> --dry-run
bl eval task get --task-id <task-id> --follow --output json
bl eval report get --task-id <task-id> --output json
bl eval ranking list --dimension-ids <id,id> --output json
```

Evaluation sets are created with `dataset create --schema eval-<format>` (Console authentication); the file is validated locally, uploaded, and the service creates the group, the first version and the import in one call. `--publish` releases the version after the import; without it the version stays a draft until `dataset publish --dataset-id`. Evaluation tasks only accept published versions. `dataset groups --type evaluation` / `--scenario <scenario>` / `--non-empty` narrow the Console group list to evaluation sets.

`bl eval` covers evaluation targets, dimensions (graders, versions and trial runs), custom tasks, reports and comparisons, baselines, cases, manual annotations, buckets and rankings. Creating a task starts model inference and bills the evaluated model and any LLM judge dimensions; `task create` and the other `risk: high` commands ask for confirmation. Run any command with `--dry-run` to preview the request, and see `bl eval --help` for the full list.

### RAG audio and video

`bl knowledge doc import --index-id <id> --doc-id <fileId>` imports an existing file into a knowledge base; `doc list --details` shows per-file processing settings. Media support includes parser options, streaming uploads, and media references in search/chunk output. Chat JSON separates the final answer from phases, tools, docs, usage, and raw events; quiet mode hides progress and informational messages while preserving the final result, including every JSON field. See the [command guide](https://github.com/modelstudioai/cli/blob/main/docs/knowledge/knowledge-cli-guide.md).

## Model usage, billing and free quota

Sign in with `bl auth login --oauth`. Usage and billing use OpenAPI. Free quota uses the Console session. Pass `--workspace-id` to narrow usage and billing to one workspace. By default they cover all visible workspaces.

```sh
bl usage overview --days 7
bl usage models --days 7 --page 1 --page-size 20
bl billing details --days 7 --zero-filter true --page 2 --page-size 10
bl billing export --days 7 --zero-filter true --output-file ./billing.xlsx
bl benefit free-tier --quota-status all --page 1 --page-size 20
bl benefit free-tier free-quota-only --model qwen-plus --on --dry-run
```

The three list commands default to page 1 with 20 rows per page. Model usage supports up to 50 rows per page and billing details up to 20. Later pages may require multiple requests. Keep dates, filters, sort order and page size unchanged when paging. Free quota is filtered and sorted before pagination. Use `--all` instead of pagination flags to return all matching quotas. JSON includes the current page in `items` and indicates whether another page exists in `pagination.hasMore`.

Billing exports use the same filters and sort order as `billing details` and include every matching row. Omit pagination flags. The command waits and saves the file in the current directory by default. Use `--output-file` to pick a new path. Existing files are never overwritten. To submit only, use `--async` in place of `--output-file`. List recent tasks with `bl billing export list`. Check status with `bl billing export get --task-id <id>` or add `--output-file ./billing.xlsx` to resume the download.

Choose one scope (`--model` or `--all`) and one direction (`--on` or `--off`). Replace `--dry-run` with `--yes` after confirmation. Turning the setting off allows paid usage.

`usage stats` and `usage summary` now print migration guidance and exit with code 2. Use `usage overview` for totals and `usage models` for model rows. Both require OpenAPI credentials. Pass `--workspace-id` explicitly to retain the original scope. Query free quota separately with `benefit free-tier`. The deprecated `usage free` and `usage freetier` still work.

## Stability review

Console login is required (`bl auth login --oauth` or `bl auth login --console`). `monitor summary` runs the whole read-only stability review in one command: totals, failing models, per-model cause classification, evidence and prioritized todos.

```sh
bl monitor summary --days 30
bl monitor summary --days 7 --depth quick
bl monitor summary --days 30 --depth deep --top 8
bl monitor summary --days 7 --fail-on alert --output json
bl monitor summary --days 30 --out ./stability-report.json
```

`--depth quick` stops after the first layer; `standard` (default) adds the per-model error mix, peak day/hour and cross checks (alert coverage, log/delivery switches, instantaneous rate limits); `deep` adds failure-log samples and request bodies where the platform kept them. `--model`, `--api-key-id`, `--channel` and `--source` narrow every read. Defaults: 30 days (max 31), top 5 failing models, `+08:00` peak alignment, 4 parallel reads.

Giving `--sample` without `--depth` promotes the run to `deep` (a warning says so, and `analysis.depthPromoted` records it); combining `--sample` with an explicit `quick`/`standard` is a usage error. `--sample 0` keeps the extra deep evidence but skips log sampling.

Times use the machine's local timezone, the same convention as the other `monitor`/`log` commands: naive `--start-time`/`--end-time` values are local, and the period plus peak day/hour carry that same local offset, so they line up with the call times printed in logs. Pass an explicit offset (or `Z`) to pin an absolute window. `--start-time` overrides `--days` and says so with a warning. `--api-key-id` narrows monitor reads and both log samplers; `--channel`/`--source` narrow monitor and audit reads (the inference-log API has no such fields, which the report lists as an evidence gap). `--concurrent` bounds every parallel stage; log sampling stays serialized to avoid gateway flow control.

The command never writes: quota increases, alert rules and log/delivery switches only appear as recommendations. Missing data is reported as `unknown` with a reason code, never as zero. Audit logs reach back at most 168 hours; hourly 429 series locate the relative peak and may be undersampled; rate-limit pressure is an instantaneous 5-minute value. Use `--fail-on warning|alert` to exit non-zero after the report is printed, for scheduled checks.

`--out` archives the same JSON document (also in text mode) and never overwrites an existing file. Request/response bodies are included only when the platform retained them; review the file before sharing.

## ParseX

Parse documents or audio/video and extract structured fields through the workspace-scoped ParseX API:

```bash
bl parsex parse submit --workspace-id <workspace-id> --file-url "https://example.com/document.pdf" --file-name document.pdf --output-file-format markdown --output json
bl parsex parse result --workspace-id <workspace-id> --biz-id <parse-biz-id> --follow --output json
bl parsex extract submit --workspace-id <workspace-id> --parsed-file-biz-id <parse-biz-id> --schema-file schema.json --output json
bl parsex extract result --workspace-id <workspace-id> --biz-id <extract-biz-id> --follow --output json
```

Use an ordinary API key and a workspace with ParseX access. Submission returns `data.biz_id` immediately; `result --follow` waits for completion. `schema.json` contains a JSON Schema object, for example `{"type":"object","properties":{"title":{"type":"string"}}}`. `--file-url` accepts HTTP(S) URLs and local paths. Local uploads use Console OSS and require Console access (`bl auth login --oauth`). Extraction also accepts a retained document parsing task. See the [ParseX command guide](docs/parsex.md) for processing options, result slices, OSS credentials, dry-run and polling behavior.

## Batch Inference

```bash
bl batch convert --help
bl batch convert --file input.csv --output-file input.jsonl --model qwen-plus
bl batch create --file input.jsonl --dry-run
bl batch create --file input.jsonl
bl batch get --batch-id <id> --follow
bl batch download --batch-id <id> --csv
bl text chat --batch --model qwen-plus --message "Hello" --timeout 3600
```

`--help` includes CSV, JSONL and result data examples. `convert` is local and needs no key; inference/task commands use a model API key. File inference uses asynchronous tasks via `create → get → download`: `create` uploads/submits and returns a task ID without waiting for completion. Query with `get` and download results after completion. Conversion/download files are atomically published per file and never silently overwritten. Use `--force` to recover partial downloads. JSONL is the authoritative result, while CSV is a lossy display; import IDs as text to preserve leading zeros. Ctrl-C stops local polling, not the remote task.

`text chat --batch` sends one synchronous request and waits for its response; it does not create an asynchronous task ID. Use `--message` or `--messages-file`, which contains one request's conversation context, not independent file requests. The total request timeout defaults to 300 seconds (`--timeout`: 60–3600 seconds). Timeout/Ctrl-C/disconnection do not guarantee server cancellation.

Synchronous Batch Chat is non-streaming. `--batch` overrides `DASHSCOPE_BASE_URL` and the Profile URL. Use `--base-url` for a Batch endpoint or proxy. Realtime `--base-url`, international endpoints and Token Plan are unsupported. Batch availability and limits depend on the service/model. Dry-run avoids business requests and output/directory writes; framework update checks/telemetry follow their settings.

## Authentication

### Aliyun OAuth (Recommended)

`bl auth login --oauth` uses authorization code + PKCE, exchanges OAuth credentials for STS, and uses STS to obtain the Bailian Console token and sign OpenAPI requests. `--console-site <domestic|international>` selects the site (default `domestic`). The official IAM application ID and the authorization/token endpoints are built in for both sites, so a first online login needs no endpoint flags:

```bash
bl auth login --oauth --config aliyun
```

Register `http://127.0.0.1:12345/oauth/callback` as the IAM redirect URI. NativeApp loopback callbacks allow a random port, but the scheme, host and path must match. The CLI accepts only `/oauth/callback`, not the root path or an extra trailing `/`.

Online endpoints resolve in the order explicit flags > selected Profile > defaults. Later logins can reuse the saved application ID and endpoints. `--dry-run` previews the plan without opening a browser, reading credential files or exchanging credentials. `--console-region <cn-beijing|ap-southeast-1>` only sets the `console_region` saved to config.json and the Console routing; the OAuth authorization/token/exchange endpoints follow the site alone. It defaults to `cn-beijing` for domestic and `ap-southeast-1` for international.

International site: `bl auth login --oauth --console-site international`. The international IAM application is approved for both pre-release and production with its client ID built in; online login automatically uses the international signin/oauth domains, and pre-release login works like the domestic one.

For SSH, containers or other environments without a browser, add `--no-browser`. Open the generated link on a computer or phone, authorize, then paste the entire redirected URL (including `code` and `state`) back into the same CLI session. The callback is `http://127.0.0.1:12345/oauth/callback`; no port is opened and the browser's connection error is expected. Input is hidden only when the CLI can disable echo on a terminal; otherwise it warns that the callback URL may be visible. For interactive SSH, use `ssh -t user@host 'bl auth login --oauth --no-browser'`; in Docker, allocate a TTY with `docker exec -it`. The CLI does not save the URL in input history. This is interactive cross-device authorization, not device-code login or unattended CI authentication.

```bash
bl auth login --oauth --config aliyun --no-browser
```

The example works for a first login too; `--client-id` and `--authorization-url` are optional overrides of the built-in defaults.

#### Domestic pre-release control plane

Set `BAILIAN_PRE=1` (or `true`) to select the pre-release control plane: domestic `cn-beijing`, or international `ap-southeast-1` with `--console-site international`. Unset, empty, `0` or `false` selects the online environment. Pre-release Profiles live under a separate `pre/` config directory and do not inherit online Console credentials or general AK/SK environment variables. Under pre-release the CLI rewrites known hosts (`dashscope` / `dashscope-intl` / `dashscope-us` → `pre-dashscope`, `batch.dashscope` → `pre-batch.dashscope`, `{workspace}.{region}.maas` → `{workspace}.{region}.pre-maas`) and does not block commands at the entry; missing pre-release backends surface as normal request errors. Exception: `finetune rl` / `opd` pass only the API key into a sandbox SDK that uses its own default online management gateway, so those flows still hit online under `BAILIAN_PRE`.

```bash
BAILIAN_PRE=1 bl auth login --oauth --dry-run
BAILIAN_PRE=1 bl auth status
```

Supported OAuth and OpenAPI routes are selected automatically. Confirm the pre-release CLI gateway protocol before supplying `BAILIAN_PRE_CONSOLE_GATEWAY`. Native Console browser login also requires a confirmed login and callback origin via `BAILIAN_PRE_CONSOLE_ORIGIN`. The CLI does not change hosts or proxy configuration. Unsupported regions do not fall back to online OpenAPI endpoints.

Aliyun OAuth credentials are stored as **plaintext** in a separate `oauth/<session_ref>.json` file under the CLI config directory, not in the main config. Writes are atomic; the cache directory and files use `0700` and `0600` on Unix, and Windows requires private ACLs. No Keychain or system credential service is used. Keep this directory private and out of shared backups. Sign in again if you used the previous encrypted format; it is not migrated. OAuth refresh and STS renewal are shared across Console and OpenAPI calls. `auth status` only describes configured credentials; it does not validate or refresh them. Full `auth logout` or `auth logout --aliyun` revokes the RT; partial `--console`/`--open-api` logout disables only that domain. OAuth login preserves existing API keys and does not provision inference keys, initialize workspaces, modify hosts/proxies, or activate paid services.

### Console Browser Login (Compatible)

A Profile can hold an API key, a Console login and OAuth together. Signing in with OAuth preserves a usable Console token. Console requests reuse that token first. If it is missing or known to be invalid, the CLI tries OAuth and then a saved AccessKey pair.

Console capability commands (model list, flow-agent list, workspace, account usage and quota, rate-limit increases, direct console calls) can use this browser login or Aliyun OAuth above. Outside pre-release, the first built-in command that requires an ordinary API key creates and saves an ordinary API key through the Console gateway when the selected Profile lacks a key and has a saved OAuth session, Console login, or long-term AccessKey pair. An existing key or explicit connection override takes precedence. Token Plan and other subscription plans cannot use `--console` for inference; use the API Key login below.

```bash
bl auth login --console
```

Use `--console-site international` for the international console.

The CLI always prints the login URL. To choose a browser yourself, keep the command running and open the URL on the **same machine**:

```bash
bl auth login --console --no-browser --console-site international
```

If the browser blocks the local callback, check the console site's local-network permission or try Firefox. The PNA compatibility header does not bypass Chrome's local-network permission or Safari's mixed-content restrictions. No callback within 15 minutes is a failure (exit code 5), not a successful login.

If you already have a valid console access token, import it via stdin without a browser or local callback server. Specify the token's actual region and site; for example, in a POSIX shell:

```bash
bl auth login --console --token-stdin --console-site international --console-region ap-southeast-1 < /path/to/console-token.txt
```

Input must be one raw token (up to 64 KiB), not JSON or `Bearer ...`; interactive terminal input is rejected to avoid echoing secrets. Use a protected file or trusted pipe, never put the token in command arguments or shell history, and remove temporary secret files after use. The CLI validates the token before saving; failure leaves existing credentials and the active Profile unchanged. Add `--config <name>` to save and activate a specific Profile on success. This imports only the console session, not a model API key.

### API Key

Built-in commands use an existing API key first. If a required ordinary API key is missing, they can use the current Profile’s Console session, OAuth, or static AK/SK to create a regular API key. The CLI saves the key to that Profile and reports the change. Switching workspaces keeps the existing key, so check that it can access the target workspace.

For automatic creation, the CLI checks `--workspace-id` (where supported), then `BAILIAN_WORKSPACE_ID`, then the Profile’s `workspace_id`. It creates the key in the selected workspace. For real-time inference, an explicitly configured `base_url` takes precedence over the workspace endpoint, including on the first request. Creation stops if the workspace cannot be resolved. Without a workspace ID, the CLI uses the current Console workspace unless the command requires a dedicated endpoint, in which case it prompts for a workspace first. A dry run never creates a key.

**China (Beijing).** Cloud Skill commands, MCP server management (including `bl mcp connect`) and all `bl mcp tool` subcommands use a Beijing workspace endpoint. The CLI checks `--workspace-id`, then `BAILIAN_WORKSPACE_ID`, then the effective Profile’s `workspace_id`. Set it once with `bl config set workspace_id <id>`. The selected ID takes precedence over official China model URLs. Without an ID, configure a dedicated Beijing workspace URL. A public DashScope URL alone is insufficient. Custom proxy URLs are preserved.

Search the cloud Skill catalog with a Bailian API key, for example `bl skill search --keyword pdf --type official`. Pass a returned `skill_code` to `bl skill get --code <skill_code>` to see the latest version and local installation paths. Omit `--type` to include private skills in your workspace. `skill get` also reads MCP server codes from the latest package’s `mcp-config.json` by default. Use `--with-mcp false` to skip the package download.

Install a search result with `bl skill add --code <skill_code> --agent cursor --scope project`. Add `--skill-version 1.0` to pin a version. `bl skill list --scope project` shows installation paths and states. Preview updates with `bl skill update --code <skill_code> --scope project --diff --dry-run` and omit `--dry-run` to apply. `bl skill remove --code <skill_code> --agent cursor --scope project` removes that local installation offline.

In China, `bl skill list` combines results from the Skill OpenAPI (`store`) and the public OSS registry (`oss`) by default. `bl skill search` defaults to the cloud.

`bl skill update` and `bl skill update --all` both update installed skills in the selected scope, first from the cloud and then from OSS. Cloud updates require an API key for the Beijing workspace. If only OSS skills are installed in that scope, no key is needed.

To limit `list` or `update` to one source, use `--source store` or `--code <skill_code>` for the cloud, and `--source oss` or `--name <name>` for OSS. `bl skill update --name all` updates only installed OSS skills.

**International sites.** The Skill OpenAPI is currently unavailable. By default, `bl skill list`, `bl skill search`, `bl skill update` and `bl skill update --all` use only the public OSS registry without an API key. Requests for `--source store`, `--type private` or a cloud `--code` fail with guidance on using OSS. You can still run `bl skill remove --code <skill_code>` offline.

`bl skill list` shows separate rows for same-name skills from different sources and tracks installation status by agent. The default JSON output identifies each catalog row by `source` (`store` or `oss`). The combined list reports each untracked directory once as `local`. It keeps `registry` for the cloud URL and adds `registries.store` and `registries.oss` for both URLs. When present, `updatedAt` is the OSS index timestamp. Use `bl skill list --status installed,outdated --output text` for a table with a `SOURCE` column.

On any site, browse OSS with `bl skill list --source oss` or `bl skill search --source oss --keyword video`. Pass the OSS name to `get`, `add`, `update` or `remove` with `--name`. For example, `bl skill add --name spark-video` installs one OSS skill. `bl skill add --all` installs the entire public OSS registry.

Skill commands check unpinned installations from the selected sources and report available updates on stderr. The check reuses catalog reads and caches revisions for 24 hours. Removal uses the cache offline. By default, `bl skill update` prints a text table with each agent’s status, reason and installation path. Check `REASON` and `INSTALLED_PATH` to locate link conflicts. For structured results in scripts, pass `--output json`.

In China, Skill installation activates inactive MCP dependencies by default, which may incur charges. Use `--dry-run` to preview the activation plan. On international sites, `bl skill add --name <name>` and `bl skill add --all` install OSS skills but skip MCP setup with a warning. Pass `--with-mcp false` to skip setup without this warning.

By default, `bl skill init`, `bl skill add` and `bl skill update` install each skill under `~/.bailian/skills` and link it into every coding agent they detect. To keep skills in `~/.bailian/skills` only, run `bl config set --key skill_fanout --value false`; an explicit `--agent <id>` still installs into that agent.

QwenWork uses `~/.qwenworkcn/skills`. Run `bl skill add --name bailian-protocol,bailian-gen --agent qwenwork` to install only in QwenWork. Automatic distribution preserves independently installed QwenWork skills with the same name and prints a warning.

**MCP routing.** With an official international model URL, or an international Profile and no configured model URL, the CLI rejects MCP management and `bl mcp tool` commands before sending a request. In these cases, direct MCP sessions (`bl mcp tools` and `bl mcp call`) require `--url <endpoint>`. Use only a trusted endpoint because it receives your API key. In Beijing, both commands default to the model base URL.

Use an ordinary Bailian API key to list activated MCP servers (`bl mcp list`), inspect server details and tools (`bl mcp get --server <code>`), and manage custom servers (`bl mcp create`, `update`, `delete`). Use `--dry-run` to preview changes. Deleting a custom server requires `bl mcp delete --server <code> --yes`.

Search for tools with a natural-language query, for example `bl mcp tool search --query "look up an order" --limit 5`. Recommendations can trigger OneKey activation. For a known server, use `bl mcp tool list --server <code>` to read its tools and input schemas through OpenAPI. Listing tools can also trigger OneKey activation. Both commands support a local `--dry-run` preview. To inspect tools through an MCP session, use `bl mcp tools --server <code>`.

To call a tool through OpenAPI, run `bl mcp tool call --server <code> --tool getOrder --arg orderId=A123`. Use `--dry-run` to preview the arguments. Calling a tool may activate a OneKey service. To call through an MCP session, use `bl mcp call --target <code>.getOrder --arg orderId=A123`. Both commands apply `--json` first, then repeated `--arg` values, and finally `--query` as text.

Use `bl mcp activate --server <code,...>` or `bl mcp deactivate --server <code,...>` for up to 30 distinct official or custom servers. Preview changes with `--dry-run`. OneKey activation may place an order. Stopping a custom server keeps its saved configuration.

Use `bl mcp connect --server <code> --transport streamable-http --agent cursor` to register the workspace endpoint. Connecting activates an inactive service by default. Use `--and-activate=false` to connect only to active services. Add `--scope project` from the project root for project-level registration. Agent config files and backups can contain your API key. `bl mcp disconnect --server <code> --agent cursor` removes the matching local registration offline. Use the same scope for both commands.

Use `bl token-plan status --include-prices` to add public quotes. Run `--dry-run` to review seat, renewal, payment and agent plans. Planning can read live state. Supply `--yes` only after explicit approval. Recheck pending operations before retrying.

For personal keys, `--dry-run` checks the local file only. Run `bl token-plan key reset --secret-file <new-file>` to review the Console account, site, key ID and destination. The old key stops working immediately after reset. Once you have confirmed the impact, repeat the command with `--confirm-target <displayed-code> --yes`. The CLI stops if the target has changed.

| Task                | Commands under `bl token-plan`                                                                                                                                                                                                                                                                                                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API keys            | `key get --include-derived` lists personal IDs. `key create` and `key reset` target the main key by default. For a child, pass `--parent-key-id` and add `--child-key-id` for reset. Reset invalidates the old key. Personal and team (`create-key`) writes require a new `--secret-file`. Creation accepts `--name` (default `CLI`) and `--description`. |
| Team seats          | `list-seats` reads all pages by default. `add-member` takes a known `--account-name` and returns the ID. Repeat `--account-id` for `assign-seats` and `revoke-seats`. Revocation preserves membership.                                                                                                                                                    |
| Invitations         | `invite link get/create/revoke` require `--org-id`. Creation also needs `--sso-source`, `--expire-type` and `--secret-file`. Keys and links are delivered only to new private files (0600, use WSL on Windows).                                                                                                                                           |
| Renewal and payment | Check `autorenew periods` before `autorenew set --edition team --mode on --period 1M --dry-run`. Use `payment get` and `payment unbind` with an explicit edition.                                                                                                                                                                                         |
| Promotional Credits | `bl usage token-plan --output json` reports the personal plan’s promotional balance in Credits.                                                                                                                                                                                                                                                           |
| Agents              | Preview `connect --agent codex --edition personal --model <model> --preview`. To apply, remove `--preview` and supply `--key-file <private-path>`. Repeat `--with-tools <plan-code>` for guidance. No automatic inference or tool installation.                                                                                                           |

Use `bl token-plan catalog --anonymous --region cn-beijing` for public data only. Signed-in users can view benefits and add `--include-models` for provider and specification matches. Public quotes do not establish eligibility or account prices. Follow `buy` and stop if the amount changes.

Sign in and run `bl token-plan catalog --edition personal` for purchase status and reasons per tier. Add `--output json` to read `editions[].offers[].eligibility`. The CLI estimates eligibility from the active tier, inventory and quotes. A `purchasable` value of `true` includes upgrades, while `null` means unknown. Confirm the billing cycle and final eligibility on the purchase page.

Run `bl token-plan catalog` without signing in to compare model counts, personal prices and availability. Domestic quotes cover full months, quarters and years for personal plans, and months and years per team seat. International team quotes cover one seat for a month or a full year in USD. Tier specifications use verified product configuration. Monetary amounts are queried live and exclude tax; check account taxes on Buy. JSON identifies the tier configuration source and its verification date. Personal monthly Credits are plan card references. Check `status` for actual grants. JSON keeps the monthly `price` and lists quotes by period in `prices`. Add `--include-models` to list models. Check the final price in the console.

Run `bl token-plan autorenew get` to check renewal settings and periods for both editions. Use `--edition personal` or `--edition team` to narrow the query. Personal lookup also requires Console access. `bl token-plan status --edition all` includes these results in `autoRenew` and shows team expiry per seat. Reads never change settings or initiate payments.

With OpenAPI credentials, use `bl token-plan account get` to inspect your organization and workspace roles. Use `bl token-plan org get` for the current organization, owner account ID and SSO options. Organization details remain available if the SSO lookup fails.

Run `bl token-plan status --edition all` with one OpenAPI identity (OAuth recommended) to view your account, organization, workspace roles and SSO options alongside separate personal, seat and shared package balances. In JSON, a failed edition is `null`. Inspect `partial` and `errors` for missing results. By default `status` checks both editions. Inspect `checks` for evidence and recovery guidance and `warnings` for missing data. Personal activity covers the last 24 hours by model, tool and unit. Filter team seats with `--tier standard --assignment assigned`. A null `mine` indicates unverified ownership.

After Console sign-in, run `bl token-plan status --edition personal` to check your subscription, usage and reset times, promotional Credits, tool benefits and add-ons. Use `--output json` and check `partial` and `errors` before relying on individual results.

For usage alone, run `bl usage token-plan --output json`. When `promoStatus` is `reported`, read `promoRemainingCredits` alongside `promoTotalCredits` and `promoUsedCredits` if present. Missing values are unknown. Personal status places these fields under `usage`. Promotional Credits expire with the subscription and apply after the base quota and before add-ons.

Run `bl token-plan status --edition team` to summarize visible active seats, assignments, remaining Credits, cycle ends and subscription expiry. Use `--seat-id <id>` for one seat. Team mode requires OpenAPI credentials (`bl auth login --oauth` is supported) and reports active shared packages separately under `sharedPackages` unless `--seat-id` is set. Check `partial` and `errors` for incomplete results. Missing quota values appear as `—`.

To use an existing ordinary API key or a Token Plan subscription key, run the same command:

```bash
bl auth login --api-key <API_KEY>
```

Managed Agent usage queries use a workspace API key and an AgentStudio endpoint. Run `bl managed-agent usage summary --workspace-id <workspace-id> --dimension session --session-id <id>` to see a Session's lifetime totals. You can also set `BAILIAN_WORKSPACE_ID` or the Profile's `workspace_id`. Use `--base-url` to select an AgentStudio endpoint in another region or a custom gateway. A workspace hostname and the selected workspace ID must match. Use `bl managed-agent usage trend --help` for workspace and Agent trends.

Get an ordinary key from the [DashScope Console](https://bailian.console.aliyun.com/cn-beijing/?spm=a2ty07.github&tab=app#/api-key), or a Token Plan key from the [subscription overview](https://bailian.console.aliyun.com/cn-beijing?spm=a2ty07.github&tab=plan#/efm/subscription/overview).

### Alibaba Cloud OpenAPI AK/SK

Token Plan seat and member management and Console token refresh require OpenAPI credentials: Alibaba Cloud AccessKey/STS credentials or an Aliyun OAuth session. Online, run the AccessKey setup guide (`bl auth login --open-api`), open the console guide pages ([China](https://bailian.console.aliyun.com/aksk-guide) / [International](https://modelstudio.console.alibabacloud.com/aksk-guide)), or get keys from the [RAM Console](https://ram.console.aliyun.com/manage/ak). The browser guide is not available in pre-release; use explicit pre-release AccessKey credentials or Aliyun OAuth instead. For unattended control-plane use without a browser, inject `BAILIAN_ACCESS_KEY_ID` / `BAILIAN_ACCESS_KEY_SECRET` (or `ALIBABA_CLOUD_*`); for interactive OAuth on a headless host, use `bl auth login --oauth --no-browser` and paste the full callback URL from another device.

> Recommended: create a RAM sub-account with minimum privileges instead of using the root account's AK/SK.

```bash
# Open the setup guide (prints the guide URL and a paste-ready follow-up command)
bl auth login --open-api

# Print the guide URL and follow-up command without opening a browser
bl auth login --open-api --no-browser

# International guide page
bl auth login --open-api --console-site international --no-browser

# If you already have an AccessKey, configure it directly
bl auth login --open-api --access-key-id LTAI5t... --access-key-secret ...
```

## Configuration

```bash
# View current config
bl config show

# List all config profiles
bl config list

# Switch config profile
bl config use --name token-plan

# Switch the CLI interface to Chinese
bl config set --key language --value zh-CN
```

Config file location: `~/.bailian/config.json`

## Update

```bash
bl update
```

`bl update` upgrades the CLI to the latest version and refreshes only installed OSS skills. In China, run `bl skill update` to include cloud skills. Release notes for every version live in [CHANGELOG.md](https://github.com/modelstudioai/cli/blob/main/CHANGELOG.md).

## Contributing

Bug reports, feature requests, and PRs are welcome. See [CONTRIBUTING.md](https://github.com/modelstudioai/cli/blob/main/CONTRIBUTING.md) for developer setup, repo layout, and the workflow for adding or changing commands.

Scan the QR code to join the Aliyun Model Studio CLI DingTalk user group for usage help, troubleshooting, bug reports, and tips from other users.

<img src="https://raw.githubusercontent.com/modelstudioai/cli/main/assets/dingtalk-group.png" alt="Aliyun Model Studio CLI DingTalk user group" width="240" />

## Links

Use `bl memory library` and `bl memory rule` to manage application memory, and `bl memory entity` to look up users. Memory documentation (Chinese): [capability matrix](https://github.com/modelstudioai/cli/blob/main/docs/memory/cli-matrix.md) · [command guide](https://github.com/modelstudioai/cli/blob/main/docs/memory/memory-cli-guide.md).

| Resource                     | URL                                                                                                 |
| :--------------------------- | :-------------------------------------------------------------------------------------------------- |
| Aliyun Model Studio CLI Site | https://bailian.console.aliyun.com/cli?spm=a2ty07.github                                            |
| DashScope API Docs           | https://help.aliyun.com/zh/model-studio/                                                            |
| Qwen Model List              | https://help.aliyun.com/zh/model-studio/getting-started/models                                      |
| Aliyun Model Studio Console  | https://bailian.console.aliyun.com/?spm=a2ty07.github                                               |
| Get API Key                  | https://bailian.console.aliyun.com/cn-beijing/?spm=a2ty07.github&tab=app#/api-key                   |
| Get Token Plan API Key       | https://bailian.console.aliyun.com/cn-beijing?spm=a2ty07.github&tab=plan#/efm/subscription/overview |
| Get AccessKey (setup guide)  | https://bailian.console.aliyun.com/aksk-guide                                                       |
| Get AccessKey (RAM)          | https://ram.console.aliyun.com/manage/ak                                                            |
