# `bailian-cli` command reference

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Command **details** are in sibling `<group>.md` files in this directory.
This index only covers groups owned by this skill. Other `bl` groups live in sibling bailian-* skills.
Use this index for the skill-scoped quick index and global flags.

## Quick index

| Command                          | Authentication                  | Description                                                                                                                           | Detail                         |
| -------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `bl advisor recommend`           | API Key                         | Recommend the best models for your use case (intent → routing → recall → score → rank, with agent clarification)                      | [advisor.md](advisor.md)       |
| `bl agents security alerts`      | API Key                         | List Agent security alerts                                                                                                            | [agents.md](agents.md)         |
| `bl agents security overview`    | API Key                         | Show the Agent security protection overview (last 24 hours)                                                                           | [agents.md](agents.md)         |
| `bl app call`                    | API Key                         | [Deprecated] Call a Bailian application (agent or workflow)                                                                           | [app.md](app.md)               |
| `bl app list`                    | Console                         | [Deprecated] List Bailian applications                                                                                                | [app.md](app.md)               |
| `bl auth generate-access-token`  | AK/SK                           | Generate a CLI access token using OpenAPI credentials                                                                                 | [auth.md](auth.md)             |
| `bl auth login`                  | No Auth                         | Authenticate with Aliyun OAuth (recommended), API key, console browser login (compatible), or OpenAPI AK/SK (credentials can coexist) | [auth.md](auth.md)             |
| `bl auth logout`                 | No Auth                         | Clear stored credentials; full logout also clears the model Base URL                                                                  | [auth.md](auth.md)             |
| `bl auth status`                 | No Auth                         | Show current authentication state                                                                                                     | [auth.md](auth.md)             |
| `bl batch cancel`                | API Key                         | Request cancellation of a Batch task                                                                                                  | [batch.md](batch.md)           |
| `bl batch convert`               | No Auth                         | Build Batch JSONL from CSV locally                                                                                                    | [batch.md](batch.md)           |
| `bl batch create`                | API Key                         | Upload or reference input and create an asynchronous Batch task                                                                       | [batch.md](batch.md)           |
| `bl batch download`              | API Key                         | Download original Batch results/errors, optionally export CSV                                                                         | [batch.md](batch.md)           |
| `bl batch get`                   | API Key                         | Get Batch task details, optionally following progress                                                                                 | [batch.md](batch.md)           |
| `bl batch list`                  | API Key                         | List one page of Batch tasks                                                                                                          | [batch.md](batch.md)           |
| `bl config agent`                | No Auth                         | Configure a coding agent to use DashScope API                                                                                         | [config.md](config.md)         |
| `bl config list`                 | No Auth                         | List config profiles and show the active profile                                                                                      | [config.md](config.md)         |
| `bl config set`                  | No Auth                         | Set a config value                                                                                                                    | [config.md](config.md)         |
| `bl config show`                 | No Auth                         | Display current configuration                                                                                                         | [config.md](config.md)         |
| `bl config ui`                   | No Auth                         | Open a local web UI to manage config profiles                                                                                         | [config.md](config.md)         |
| `bl config use`                  | No Auth                         | Set the active config profile                                                                                                         | [config.md](config.md)         |
| `bl connector call`              | API Key                         | Validate arguments and execute one or more independent connector calls                                                                | [connector.md](connector.md)   |
| `bl connector connection`        | API Key                         | Start connector authorization or check its status                                                                                     | [connector.md](connector.md)   |
| `bl connector feedback`          | API Key                         | Submit connector feedback once with permission to share                                                                               | [connector.md](connector.md)   |
| `bl connector schema`            | API Key                         | Inspect connector input schemas for the selected account                                                                              | [connector.md](connector.md)   |
| `bl connector tools`             | API Key                         | Discover connector tools and authorized accounts by intent                                                                            | [connector.md](connector.md)   |
| `bl console call`                | Console                         | Call a Bailian console API via the CLI gateway                                                                                        | [console.md](console.md)       |
| `bl decision`                    | API Key                         | Run the decision model: typed choice / noul / score answers with probabilities                                                        | [decision.md](decision.md)     |
| `bl embedding create`            | API Key                         | Create text or multimodal embeddings                                                                                                  | [embedding.md](embedding.md)   |
| `bl file upload`                 | API Key                         | Upload a local file to DashScope temporary storage (48h)                                                                              | [file.md](file.md)             |
| `bl file url`                    | Console                         | Resolve a Console business file key to a file URL                                                                                     | [file.md](file.md)             |
| `bl flow-agent call`             | API Key                         | Call a Bailian application (agent or workflow)                                                                                        | [flow-agent.md](flow-agent.md) |
| `bl flow-agent copy`             | Console                         | Copy a Bailian application (agent or workflow)                                                                                        | [flow-agent.md](flow-agent.md) |
| `bl flow-agent create`           | Console                         | Create a Bailian application (agent or workflow)                                                                                      | [flow-agent.md](flow-agent.md) |
| `bl flow-agent delete`           | Console                         | Delete a Bailian application (agent or workflow)                                                                                      | [flow-agent.md](flow-agent.md) |
| `bl flow-agent get`              | Console                         | Get Bailian application details (agent or workflow)                                                                                   | [flow-agent.md](flow-agent.md) |
| `bl flow-agent list`             | Console                         | List Bailian applications                                                                                                             | [flow-agent.md](flow-agent.md) |
| `bl flow-agent publish`          | Console                         | Publish a Bailian agent application                                                                                                   | [flow-agent.md](flow-agent.md) |
| `bl flow-agent update`           | Console                         | Update a Bailian application (agent config or workflow metadata)                                                                      | [flow-agent.md](flow-agent.md) |
| `bl flow-agent versions`         | Console                         | List published versions of a Bailian application                                                                                      | [flow-agent.md](flow-agent.md) |
| `bl flow-agent workflow export`  | Console                         | Export a workflow as a DSL schema (download URL)                                                                                      | [flow-agent.md](flow-agent.md) |
| `bl flow-agent workflow get`     | Console                         | Get a workflow canvas (draft or a published version)                                                                                  | [flow-agent.md](flow-agent.md) |
| `bl flow-agent workflow publish` | Console                         | Publish a workflow (publishes the current draft canvas)                                                                               | [flow-agent.md](flow-agent.md) |
| `bl flow-agent workflow save`    | Console                         | Save a workflow canvas (replaces the current draft)                                                                                   | [flow-agent.md](flow-agent.md) |
| `bl mcp activate`                | API Key                         | Activate official MCP servers or enable custom servers using their saved configuration                                                | [mcp.md](mcp.md)               |
| `bl mcp call`                    | API Key                         | Open an MCP session and call a tool (tools/call)                                                                                      | [mcp.md](mcp.md)               |
| `bl mcp connect`                 | API Key                         | Connect a Bailian MCP service to native Agent configurations                                                                          | [mcp.md](mcp.md)               |
| `bl mcp create`                  | API Key                         | Create and deploy a custom MCP server                                                                                                 | [mcp.md](mcp.md)               |
| `bl mcp deactivate`              | API Key                         | Deactivate official MCP servers or stop custom server deployments                                                                     | [mcp.md](mcp.md)               |
| `bl mcp delete`                  | API Key                         | Permanently delete a custom MCP server                                                                                                | [mcp.md](mcp.md)               |
| `bl mcp disconnect`              | No Auth                         | Remove a managed MCP registration from local Agent configurations                                                                     | [mcp.md](mcp.md)               |
| `bl mcp get`                     | API Key                         | Get an MCP server's details and tool definitions                                                                                      | [mcp.md](mcp.md)               |
| `bl mcp list`                    | API Key                         | List activated MCP servers and their local Agent registrations                                                                        | [mcp.md](mcp.md)               |
| `bl mcp tool call`               | API Key                         | Call a Bailian MCP tool via OpenAPI                                                                                                   | [mcp.md](mcp.md)               |
| `bl mcp tool list`               | API Key                         | List a Bailian MCP server's tools and input schemas via OpenAPI                                                                       | [mcp.md](mcp.md)               |
| `bl mcp tool search`             | API Key                         | Find recommended MCP tools for a natural-language query                                                                               | [mcp.md](mcp.md)               |
| `bl mcp tools`                   | API Key                         | Open an MCP session and list the server's tools (tools/list)                                                                          | [mcp.md](mcp.md)               |
| `bl mcp update`                  | API Key                         | Update a custom MCP server's metadata or replace its configuration                                                                    | [mcp.md](mcp.md)               |
| `bl model code`                  | No Auth                         | Print a ready-to-run SDK sample for calling a model                                                                                   | [model.md](model.md)           |
| `bl model list`                  | No Auth                         | Browse model families or show detailed model info in the Bailian model marketplace                                                    | [model.md](model.md)           |
| `bl model search`                | No Auth                         | Search the model catalog by keyword, ranked by relevance                                                                              | [model.md](model.md)           |
| `bl parsex extract result`       | API Key                         | Query ParseX extraction status, fields and citations                                                                                  | [parsex.md](parsex.md)         |
| `bl parsex extract submit`       | API Key                         | Submit ParseX structured field extraction                                                                                             | [parsex.md](parsex.md)         |
| `bl parsex parse result`         | API Key                         | Query ParseX parsing status, results or a result slice                                                                                | [parsex.md](parsex.md)         |
| `bl parsex parse submit`         | API Key                         | Submit a ParseX document or media parsing task                                                                                        | [parsex.md](parsex.md)         |
| `bl permission grant`            | API Key                         | Grant model permissions (inference / finetune / deploy)                                                                               | [permission.md](permission.md) |
| `bl permission list`             | API Key                         | List model permissions (inference / fine-tune / deploy) in the workspace                                                              | [permission.md](permission.md) |
| `bl permission revoke`           | API Key                         | Revoke model permissions (inference / finetune / deploy)                                                                              | [permission.md](permission.md) |
| `bl pipeline run`                | No Auth                         | Run a pipeline workflow definition                                                                                                    | [pipeline.md](pipeline.md)     |
| `bl pipeline validate`           | No Auth                         | Validate a pipeline definition without executing                                                                                      | [pipeline.md](pipeline.md)     |
| `bl plugin install`              | No Auth                         | Install or upgrade an allowlisted Command Pack                                                                                        | [plugin.md](plugin.md)         |
| `bl plugin link`                 | No Auth                         | Link an allowlisted local Command Pack for development                                                                                | [plugin.md](plugin.md)         |
| `bl plugin list`                 | No Auth                         | List installed Command Packs and their load status                                                                                    | [plugin.md](plugin.md)         |
| `bl plugin remove`               | No Auth                         | Remove an installed Command Pack                                                                                                      | [plugin.md](plugin.md)         |
| `bl rerank`                      | API Key                         | Rerank candidate documents for a query                                                                                                | [rerank.md](rerank.md)         |
| `bl search web`                  | API Key                         | Search the web via a chat model with built-in web search (default) or the DashScope MCP WebSearch service                             | [search.md](search.md)         |
| `bl skill add`                   | API Key when required by source | Install skills from the Bailian skill registry into local agents                                                                      | [skill.md](skill.md)           |
| `bl skill get`                   | API Key when required by source | Get skill details, installed versions and paths from the public registry or OpenAPI                                                   | [skill.md](skill.md)           |
| `bl skill init`                  | No Auth                         | Install all bailian-* skills (one-shot bootstrap for new environments)                                                                | [skill.md](skill.md)           |
| `bl skill list`                  | API Key when required by source | List registry skills and local installations by agent, scope and status                                                               | [skill.md](skill.md)           |
| `bl skill remove`                | No Auth                         | Remove locally installed skills (registry is untouched)                                                                               | [skill.md](skill.md)           |
| `bl skill search`                | API Key when required by source | Search the workspace or public OSS registry and show local skill installations                                                        | [skill.md](skill.md)           |
| `bl skill update`                | API Key when required by source | Update installed skills from their original sources                                                                                   | [skill.md](skill.md)           |
| `bl text chat`                   | API Key                         | Send a text model request (OpenAI compatible, DashScope)                                                                              | [text.md](text.md)             |
| `bl text translate`              | API Key                         | Translate text with Qwen-MT (Chat Completions translation_options)                                                                    | [text.md](text.md)             |
| `bl token-plan add-member`       | AK/SK                           | Add a member to a Token Plan organization                                                                                             | [token-plan.md](token-plan.md) |
| `bl token-plan assign-seats`     | AK/SK                           | Batch assign Token Plan seats to members                                                                                              | [token-plan.md](token-plan.md) |
| `bl token-plan create-key`       | AK/SK                           | Create a Token Plan API key for a seat                                                                                                | [token-plan.md](token-plan.md) |
| `bl token-plan harness-quota`    | Console                         | Show Token Plan harness entitlement quota usage                                                                                       | [token-plan.md](token-plan.md) |
| `bl token-plan list-seats`       | AK/SK                           | List Token Plan subscription seat details                                                                                             | [token-plan.md](token-plan.md) |
| `bl update`                      | No Auth                         | Update the CLI to the latest or a specified version                                                                                   | [update.md](update.md)         |
| `bl usage coding-plan`           | Console                         | Show Coding Plan quota usage                                                                                                          | [usage.md](usage.md)           |
| `bl usage token-plan`            | Console                         | Show Token Plan quota usage                                                                                                           | [usage.md](usage.md)           |
| `bl workspace init`              | AK/SK                           | Initialize Bailian workspace and activate postpaid services                                                                           | [workspace.md](workspace.md)   |
| `bl workspace list`              | Console                         | List all workspaces                                                                                                                   | [workspace.md](workspace.md)   |

## By group

| Group        | Commands                                                                                                                                                   | Reference                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `advisor`    | `recommend`                                                                                                                                                | [advisor.md](advisor.md)       |
| `agents`     | `security alerts`, `security overview`                                                                                                                     | [agents.md](agents.md)         |
| `app`        | `call`, `list`                                                                                                                                             | [app.md](app.md)               |
| `auth`       | `generate-access-token`, `login`, `logout`, `status`                                                                                                       | [auth.md](auth.md)             |
| `batch`      | `cancel`, `convert`, `create`, `download`, `get`, `list`                                                                                                   | [batch.md](batch.md)           |
| `config`     | `agent`, `list`, `set`, `show`, `ui`, `use`                                                                                                                | [config.md](config.md)         |
| `connector`  | `call`, `connection`, `feedback`, `schema`, `tools`                                                                                                        | [connector.md](connector.md)   |
| `console`    | `call`                                                                                                                                                     | [console.md](console.md)       |
| `decision`   | `(root)`                                                                                                                                                   | [decision.md](decision.md)     |
| `embedding`  | `create`                                                                                                                                                   | [embedding.md](embedding.md)   |
| `file`       | `upload`, `url`                                                                                                                                            | [file.md](file.md)             |
| `flow-agent` | `call`, `copy`, `create`, `delete`, `get`, `list`, `publish`, `update`, `versions`, `workflow export`, `workflow get`, `workflow publish`, `workflow save` | [flow-agent.md](flow-agent.md) |
| `mcp`        | `activate`, `call`, `connect`, `create`, `deactivate`, `delete`, `disconnect`, `get`, `list`, `tool call`, `tool list`, `tool search`, `tools`, `update`   | [mcp.md](mcp.md)               |
| `model`      | `code`, `list`, `search`                                                                                                                                   | [model.md](model.md)           |
| `parsex`     | `extract result`, `extract submit`, `parse result`, `parse submit`                                                                                         | [parsex.md](parsex.md)         |
| `permission` | `grant`, `list`, `revoke`                                                                                                                                  | [permission.md](permission.md) |
| `pipeline`   | `run`, `validate`                                                                                                                                          | [pipeline.md](pipeline.md)     |
| `plugin`     | `install`, `link`, `list`, `remove`                                                                                                                        | [plugin.md](plugin.md)         |
| `rerank`     | `(root)`                                                                                                                                                   | [rerank.md](rerank.md)         |
| `search`     | `web`                                                                                                                                                      | [search.md](search.md)         |
| `skill`      | `add`, `get`, `init`, `list`, `remove`, `search`, `update`                                                                                                 | [skill.md](skill.md)           |
| `text`       | `chat`, `translate`                                                                                                                                        | [text.md](text.md)             |
| `token-plan` | `add-member`, `assign-seats`, `create-key`, `harness-quota`, `list-seats`                                                                                  | [token-plan.md](token-plan.md) |
| `update`     | `(root)`                                                                                                                                                   | [update.md](update.md)         |
| `usage`      | `coding-plan`, `token-plan`                                                                                                                                | [usage.md](usage.md)           |
| `workspace`  | `init`, `list`                                                                                                                                             | [workspace.md](workspace.md)   |

## Global flags

Available on every command (in addition to command-specific flags):

| Flag                    | Type   | Required | Description                                                                                                                             |
| ----------------------- | ------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `--introspect`          | switch | no       | Print the machine-readable command schema (JSON) and exit                                                                               |
| `--output <text\|json>` | string | no       | Output format: text, json                                                                                                               |
| `--timeout <seconds>`   | number | no       | Request timeout                                                                                                                         |
| `--quiet`               | switch | no       | Suppress non-essential output                                                                                                           |
| `--verbose`             | switch | no       | Print HTTP request/response details                                                                                                     |
| `--dry-run`             | switch | no       | Dry run mode                                                                                                                            |
| `--config <name>`       | string | no       | Use a config profile for this command                                                                                                   |
| `--biz-from <source>`   | string | no       | Business source for usage analytics; callers/skills should pass their name so command calls are attributed to the calling skill/product |
| `--help`                | switch | no       | Show help                                                                                                                               |
| `--version`             | switch | no       | Print version                                                                                                                           |

A few commands opt out of specific global flags; the command's own reference lists them under its flags table.

## Model auth flags

Available on model-domain commands (API-key auth); also listed per command below:

| Flag               | Type   | Required | Description  |
| ------------------ | ------ | -------- | ------------ |
| `--api-key <key>`  | string | no       | API key      |
| `--base-url <url>` | string | no       | API base URL |

## Console auth flags

Available on console-domain commands (console login auth); also listed per command below:

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

## OpenAPI auth flags

Available on OpenAPI-domain commands (AK/SK auth); also listed per command below:

| Flag                        | Type   | Required | Description                                                            |
| --------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

## Notes

- Use this index to locate commands. Before giving command-specific steps, read the linked command-group reference for its authentication requirements, flags, notes, and examples; the index is not a substitute for that reference.
- For first interactive Console or OpenAPI use, prefer `bl auth login --oauth` (Console session + OpenAPI STS). Credentials do not imply full business permissions.
- Console commands (`flow-agent list`, `benefit free-tier`, `console call`) need console credentials: preferred `bl auth login --oauth`; compatible `bl auth login --console`.
- Most API commands use `DASHSCOPE_API_KEY` or `bl auth login --api-key`. Token Plan subscription API Keys are for model consumption, not Token Plan management.
- For OpenAPI commands, prefer `bl auth login --oauth` (STS). Alternatives include `bl auth login --open-api` / `BAILIAN_ACCESS_KEY_*` / `ALIBABA_CLOUD_ACCESS_KEY_*` (include Security Token for STS).
- Output defaults vary by command and may depend on whether stdout is a terminal. For scripts, set `--output json` explicitly where supported. Check `DASHSCOPE_OUTPUT` and config for overrides.
