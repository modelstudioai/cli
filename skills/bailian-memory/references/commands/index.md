# `bailian-memory` command reference

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Command **details** are in sibling `<group>.md` files in this directory.
This index only covers groups owned by this skill. Other `bl` groups live in sibling bailian-* skills.
Use this index for the skill-scoped quick index and global flags.

## Quick index

| Command                    | Authentication | Description                                                   | Detail                 |
| -------------------------- | -------------- | ------------------------------------------------------------- | ---------------------- |
| `bl memory add`            | API Key        | Add memory from messages or custom content (async extraction) | [memory.md](memory.md) |
| `bl memory delete`         | API Key        | Delete a memory node                                          | [memory.md](memory.md) |
| `bl memory entity get`     | API Key        | Get a memory entity                                           | [memory.md](memory.md) |
| `bl memory entity list`    | API Key        | List memory entities                                          | [memory.md](memory.md) |
| `bl memory library create` | API Key        | Create a memory library                                       | [memory.md](memory.md) |
| `bl memory library get`    | API Key        | Get a memory library                                          | [memory.md](memory.md) |
| `bl memory library list`   | API Key        | List memory libraries                                         | [memory.md](memory.md) |
| `bl memory library update` | API Key        | Update a memory library                                       | [memory.md](memory.md) |
| `bl memory list`           | API Key        | List memory nodes for a user                                  | [memory.md](memory.md) |
| `bl memory node show`      | API Key        | Show a single memory node with full detail                    | [memory.md](memory.md) |
| `bl memory profile create` | API Key        | Create a user profile schema for memory profiling             | [memory.md](memory.md) |
| `bl memory profile delete` | API Key        | Delete a profile schema                                       | [memory.md](memory.md) |
| `bl memory profile get`    | API Key        | Get the extracted user profile for a schema                   | [memory.md](memory.md) |
| `bl memory profile list`   | API Key        | List profile schemas                                          | [memory.md](memory.md) |
| `bl memory profile show`   | API Key        | Show a profile schema definition with attribute IDs           | [memory.md](memory.md) |
| `bl memory profile update` | API Key        | Update a profile schema, extraction scene, or billing tier    | [memory.md](memory.md) |
| `bl memory rule create`    | API Key        | Create an extraction rule                                     | [memory.md](memory.md) |
| `bl memory rule delete`    | API Key        | Delete an extraction rule                                     | [memory.md](memory.md) |
| `bl memory rule get`       | API Key        | Get an extraction rule                                        | [memory.md](memory.md) |
| `bl memory rule list`      | API Key        | List extraction rules                                         | [memory.md](memory.md) |
| `bl memory rule update`    | API Key        | Update an extraction rule                                     | [memory.md](memory.md) |
| `bl memory search`         | API Key        | Search memory nodes by query or messages                      | [memory.md](memory.md) |
| `bl memory skill export`   | API Key        | Export a skill memory node                                    | [memory.md](memory.md) |
| `bl memory sync`           | API Key        | Sync local memory files to a memory library                   | [memory.md](memory.md) |
| `bl memory update`         | API Key        | Update a memory node content                                  | [memory.md](memory.md) |

## By group

| Group    | Commands                                                                                                                                                                                                                                                                                                                                                    | Reference              |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `memory` | `add`, `delete`, `entity get`, `entity list`, `library create`, `library get`, `library list`, `library update`, `list`, `node show`, `profile create`, `profile delete`, `profile get`, `profile list`, `profile show`, `profile update`, `rule create`, `rule delete`, `rule get`, `rule list`, `rule update`, `search`, `skill export`, `sync`, `update` | [memory.md](memory.md) |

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
