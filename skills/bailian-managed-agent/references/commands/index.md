# `bailian-managed-agent` command reference

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Command **details** are in sibling `<group>.md` files in this directory.
This index only covers groups owned by this skill. Other `bl` groups live in sibling bailian-* skills.
Use this index for the skill-scoped quick index and global flags.

## Quick index

| Command                                         | Authentication                  | Description                                                                  | Detail                               |
| ----------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------ |
| `bl managed-agent agent create`                 | API Key                         | Declare and create one Managed Agent through an isolated YAML apply          | [managed-agent.md](managed-agent.md) |
| `bl managed-agent agent get`                    | API Key                         | Get a Managed Agent                                                          | [managed-agent.md](managed-agent.md) |
| `bl managed-agent agent list`                   | API Key                         | List Managed Agents                                                          | [managed-agent.md](managed-agent.md) |
| `bl managed-agent agent search`                 | API Key                         | Search Managed Agents                                                        | [managed-agent.md](managed-agent.md) |
| `bl managed-agent agent versions`               | API Key                         | List Managed Agent versions                                                  | [managed-agent.md](managed-agent.md) |
| `bl managed-agent apply`                        | API Key                         | Apply planned changes to create/update/delete agent resources                | [managed-agent.md](managed-agent.md) |
| `bl managed-agent deployment create`            | API Key                         | Declare and create one Managed Agent Deployment through a scoped YAML apply  | [managed-agent.md](managed-agent.md) |
| `bl managed-agent deployment get`               | API Key                         | Get a Managed Agent deployment                                               | [managed-agent.md](managed-agent.md) |
| `bl managed-agent deployment list`              | API Key                         | List Managed Agent deployments                                               | [managed-agent.md](managed-agent.md) |
| `bl managed-agent deployment pause`             | API Key                         | Pause a Managed Agent deployment                                             | [managed-agent.md](managed-agent.md) |
| `bl managed-agent deployment run`               | API Key                         | Run a Managed Agent deployment now                                           | [managed-agent.md](managed-agent.md) |
| `bl managed-agent deployment runs get`          | API Key                         | Get a Managed Agent deployment run                                           | [managed-agent.md](managed-agent.md) |
| `bl managed-agent deployment runs list`         | API Key                         | List runs for a Managed Agent deployment                                     | [managed-agent.md](managed-agent.md) |
| `bl managed-agent deployment search`            | API Key                         | Search Managed Agent deployments                                             | [managed-agent.md](managed-agent.md) |
| `bl managed-agent deployment unpause`           | API Key                         | Unpause a Managed Agent deployment                                           | [managed-agent.md](managed-agent.md) |
| `bl managed-agent destroy`                      | API Key                         | Destroy all managed agent resources tracked in state                         | [managed-agent.md](managed-agent.md) |
| `bl managed-agent environment create`           | API Key                         | Declare and create one Managed Agent Environment through a scoped YAML apply | [managed-agent.md](managed-agent.md) |
| `bl managed-agent environment get`              | API Key                         | Get a Managed Agent environment                                              | [managed-agent.md](managed-agent.md) |
| `bl managed-agent environment list`             | API Key                         | List Managed Agent environments                                              | [managed-agent.md](managed-agent.md) |
| `bl managed-agent environment search`           | API Key                         | Search Managed Agent environments                                            | [managed-agent.md](managed-agent.md) |
| `bl managed-agent file delete`                  | API Key                         | Delete a Managed Agent file                                                  | [managed-agent.md](managed-agent.md) |
| `bl managed-agent file download`                | API Key                         | Download Managed Agent file content                                          | [managed-agent.md](managed-agent.md) |
| `bl managed-agent file get`                     | API Key                         | Get Managed Agent file metadata                                              | [managed-agent.md](managed-agent.md) |
| `bl managed-agent file list`                    | API Key                         | List Managed Agent files                                                     | [managed-agent.md](managed-agent.md) |
| `bl managed-agent file search`                  | API Key                         | Search Managed Agent files                                                   | [managed-agent.md](managed-agent.md) |
| `bl managed-agent file upload`                  | API Key                         | Upload a Managed Agent file                                                  | [managed-agent.md](managed-agent.md) |
| `bl managed-agent init`                         | No Auth                         | Create an agents.yaml template                                               | [managed-agent.md](managed-agent.md) |
| `bl managed-agent memory-store create`          | API Key                         | Declare and create a Memory Store through scoped YAML apply                  | [managed-agent.md](managed-agent.md) |
| `bl managed-agent memory-store get`             | API Key                         | Get a Memory Store                                                           | [managed-agent.md](managed-agent.md) |
| `bl managed-agent memory-store list`            | API Key                         | List Memory Stores                                                           | [managed-agent.md](managed-agent.md) |
| `bl managed-agent memory-store memories create` | API Key                         | Create a memory file                                                         | [managed-agent.md](managed-agent.md) |
| `bl managed-agent memory-store memories delete` | API Key                         | Delete a memory file                                                         | [managed-agent.md](managed-agent.md) |
| `bl managed-agent memory-store memories get`    | API Key                         | Get a memory file                                                            | [managed-agent.md](managed-agent.md) |
| `bl managed-agent memory-store memories list`   | API Key                         | List memory files and prefixes                                               | [managed-agent.md](managed-agent.md) |
| `bl managed-agent memory-store memories update` | API Key                         | Update memory content with an optional SHA-256 precondition                  | [managed-agent.md](managed-agent.md) |
| `bl managed-agent memory-store versions get`    | API Key                         | Get a memory version                                                         | [managed-agent.md](managed-agent.md) |
| `bl managed-agent memory-store versions list`   | API Key                         | List Memory Store versions                                                   | [managed-agent.md](managed-agent.md) |
| `bl managed-agent memory-store versions redact` | API Key                         | Permanently redact a memory version's content                                | [managed-agent.md](managed-agent.md) |
| `bl managed-agent plan`                         | API Key when required by source | Show what changes would be applied to agent infrastructure                   | [managed-agent.md](managed-agent.md) |
| `bl managed-agent playground`                   | API Key                         | Launch a Session Preview for an agents.yaml Agent                            | [managed-agent.md](managed-agent.md) |
| `bl managed-agent project build`                | No Auth                         | Organize directory source and generate the immutable Publish Build           | [managed-agent.md](managed-agent.md) |
| `bl managed-agent project init`                 | No Auth                         | Create a directory project or convert the local agents.yaml                  | [managed-agent.md](managed-agent.md) |
| `bl managed-agent project publish`              | API Key                         | Publish the current directory-project Build and record a version             | [managed-agent.md](managed-agent.md) |
| `bl managed-agent project validate`             | No Auth                         | Validate a directory Agent project                                           | [managed-agent.md](managed-agent.md) |
| `bl managed-agent project version disable`      | No Auth                         | Disable directory project versions                                           | [managed-agent.md](managed-agent.md) |
| `bl managed-agent project version enable`       | No Auth                         | Enable directory project versions                                            | [managed-agent.md](managed-agent.md) |
| `bl managed-agent project version list`         | No Auth                         | List directory project versions                                              | [managed-agent.md](managed-agent.md) |
| `bl managed-agent project version preview`      | No Auth                         | Preview a directory project version                                          | [managed-agent.md](managed-agent.md) |
| `bl managed-agent project version restore`      | No Auth                         | Restore a version to the project working directory                           | [managed-agent.md](managed-agent.md) |
| `bl managed-agent project version status`       | No Auth                         | Show directory project version status                                        | [managed-agent.md](managed-agent.md) |
| `bl managed-agent project workbench`            | API Key                         | Launch the directory project Workbench                                       | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session archive`              | API Key                         | Archive a Managed Agent session                                              | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session create`               | API Key                         | Create a new session for an agent                                            | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session debug`                | API Key                         | Aggregate session diagnostics                                                | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session delete`               | API Key                         | Delete a session                                                             | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session event list`           | API Key                         | List events for a Managed Agent session                                      | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session event send`           | API Key                         | Send raw events to a Managed Agent session                                   | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session event stream`         | API Key                         | Stream events from a Managed Agent session                                   | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session events`               | API Key                         | List events for a Managed Agent session                                      | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session export`               | API Key                         | Export session diagnostics as a ZIP                                          | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session get`                  | API Key                         | Get details of a session                                                     | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session list`                 | API Key                         | List sessions from the provider                                              | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session run`                  | API Key                         | Create a session, send a message, and stream the response                    | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session search`               | API Key                         | Search Managed Agent sessions                                                | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session send`                 | API Key                         | Send a message to an existing session and stream the response                | [managed-agent.md](managed-agent.md) |
| `bl managed-agent session update`               | API Key                         | Update a Managed Agent session                                               | [managed-agent.md](managed-agent.md) |
| `bl managed-agent skill create`                 | API Key                         | Declare and create one custom Managed Agent Skill from a local source        | [managed-agent.md](managed-agent.md) |
| `bl managed-agent skill download`               | API Key                         | Download a Managed Agent skill version                                       | [managed-agent.md](managed-agent.md) |
| `bl managed-agent skill get`                    | API Key                         | Get a Managed Agent skill                                                    | [managed-agent.md](managed-agent.md) |
| `bl managed-agent skill list`                   | API Key                         | List Managed Agent skills                                                    | [managed-agent.md](managed-agent.md) |
| `bl managed-agent skill search`                 | API Key                         | Search Managed Agent skills                                                  | [managed-agent.md](managed-agent.md) |
| `bl managed-agent skill versions`               | API Key                         | List Managed Agent skill versions                                            | [managed-agent.md](managed-agent.md) |
| `bl managed-agent skill-list`                   | API Key                         | List Managed Agent skills                                                    | [managed-agent.md](managed-agent.md) |
| `bl managed-agent state import`                 | API Key                         | Import an existing remote resource into agents state                         | [managed-agent.md](managed-agent.md) |
| `bl managed-agent state list`                   | No Auth                         | List resources tracked in agents state                                       | [managed-agent.md](managed-agent.md) |
| `bl managed-agent state rm`                     | No Auth                         | Remove a resource from state without destroying it remotely                  | [managed-agent.md](managed-agent.md) |
| `bl managed-agent state show`                   | No Auth                         | Show details of a resource in agents state                                   | [managed-agent.md](managed-agent.md) |
| `bl managed-agent usage summary`                | API Key                         | Query workspace, Agent, or Session usage totals and model/tool breakdowns    | [managed-agent.md](managed-agent.md) |
| `bl managed-agent usage trend`                  | API Key                         | Query one page of workspace or Agent usage by time bucket                    | [managed-agent.md](managed-agent.md) |
| `bl managed-agent validate`                     | No Auth                         | Validate an agents.yaml configuration (offline)                              | [managed-agent.md](managed-agent.md) |
| `bl managed-agent vault create`                 | API Key                         | Declare and create one empty Managed Agent Vault through a scoped YAML apply | [managed-agent.md](managed-agent.md) |
| `bl managed-agent vault credential create`      | API Key                         | Append and create one environment-variable Credential in a tracked Vault     | [managed-agent.md](managed-agent.md) |
| `bl managed-agent vault get`                    | API Key                         | Get a Managed Agent vault                                                    | [managed-agent.md](managed-agent.md) |
| `bl managed-agent vault list`                   | API Key                         | List Managed Agent vaults                                                    | [managed-agent.md](managed-agent.md) |
| `bl managed-agent vault search`                 | API Key                         | Search Managed Agent vaults                                                  | [managed-agent.md](managed-agent.md) |
| `bl managed-agent webhook create`               | API Key                         | Create a Webhook endpoint                                                    | [managed-agent.md](managed-agent.md) |
| `bl managed-agent webhook delete`               | API Key                         | Delete a Webhook endpoint                                                    | [managed-agent.md](managed-agent.md) |
| `bl managed-agent webhook disable`              | API Key                         | Disable a Webhook endpoint                                                   | [managed-agent.md](managed-agent.md) |
| `bl managed-agent webhook enable`               | API Key                         | Enable a Webhook endpoint                                                    | [managed-agent.md](managed-agent.md) |
| `bl managed-agent webhook events`               | API Key                         | List recent Webhook delivery events                                          | [managed-agent.md](managed-agent.md) |
| `bl managed-agent webhook get`                  | API Key                         | Get a Webhook endpoint                                                       | [managed-agent.md](managed-agent.md) |
| `bl managed-agent webhook list`                 | API Key                         | List all Webhook endpoints                                                   | [managed-agent.md](managed-agent.md) |
| `bl managed-agent webhook reset-secret`         | API Key                         | Reset a Webhook signing secret                                               | [managed-agent.md](managed-agent.md) |
| `bl managed-agent webhook test`                 | API Key                         | Send a real Webhook test event                                               | [managed-agent.md](managed-agent.md) |
| `bl managed-agent webhook update`               | API Key                         | Update a Webhook endpoint                                                    | [managed-agent.md](managed-agent.md) |

## By group

| Group           | Commands                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Reference                            |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `managed-agent` | `agent create`, `agent get`, `agent list`, `agent search`, `agent versions`, `apply`, `deployment create`, `deployment get`, `deployment list`, `deployment pause`, `deployment run`, `deployment runs get`, `deployment runs list`, `deployment search`, `deployment unpause`, `destroy`, `environment create`, `environment get`, `environment list`, `environment search`, `file delete`, `file download`, `file get`, `file list`, `file search`, `file upload`, `init`, `memory-store create`, `memory-store get`, `memory-store list`, `memory-store memories create`, `memory-store memories delete`, `memory-store memories get`, `memory-store memories list`, `memory-store memories update`, `memory-store versions get`, `memory-store versions list`, `memory-store versions redact`, `plan`, `playground`, `project build`, `project init`, `project publish`, `project validate`, `project version disable`, `project version enable`, `project version list`, `project version preview`, `project version restore`, `project version status`, `project workbench`, `session archive`, `session create`, `session debug`, `session delete`, `session event list`, `session event send`, `session event stream`, `session events`, `session export`, `session get`, `session list`, `session run`, `session search`, `session send`, `session update`, `skill create`, `skill download`, `skill get`, `skill list`, `skill search`, `skill versions`, `skill-list`, `state import`, `state list`, `state rm`, `state show`, `usage summary`, `usage trend`, `validate`, `vault create`, `vault credential create`, `vault get`, `vault list`, `vault search`, `webhook create`, `webhook delete`, `webhook disable`, `webhook enable`, `webhook events`, `webhook get`, `webhook list`, `webhook reset-secret`, `webhook test`, `webhook update` | [managed-agent.md](managed-agent.md) |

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
- For an ordinary model API key, set `DASHSCOPE_API_KEY` and `DASHSCOPE_BASE_URL` together or run `bl auth login --api-key <key> --base-url <url>`.
- Token Plan keys (`sk-sp-`) default to the subscription endpoint. Use them for model calls. Manage subscriptions through OpenAPI or OAuth.
- For OpenAPI commands, prefer `bl auth login --oauth` (STS). Alternatives include `bl auth login --open-api` / `BAILIAN_ACCESS_KEY_*` / `ALIBABA_CLOUD_ACCESS_KEY_*` (include Security Token for STS).
- Output defaults vary by command and may depend on whether stdout is a terminal. For scripts, set `--output json` explicitly where supported. Check `DASHSCOPE_OUTPUT` and config for overrides.
