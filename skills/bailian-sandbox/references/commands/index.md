# `bailian-sandbox` command reference

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Command **details** are in sibling `<group>.md` files in this directory.
This index only covers groups owned by this skill. Other `bl` groups live in sibling bailian-* skills.
Use this index for the skill-scoped quick index and global flags.

## Quick index

| Command                            | Authentication | Description                                                     | Detail                   |
| ---------------------------------- | -------------- | --------------------------------------------------------------- | ------------------------ |
| `bl sandbox connect`               | API Key        | Connect to a Sandbox instance and return connection information | [sandbox.md](sandbox.md) |
| `bl sandbox create`                | API Key        | Create a Sandbox instance                                       | [sandbox.md](sandbox.md) |
| `bl sandbox delete`                | API Key        | Release a Sandbox instance                                      | [sandbox.md](sandbox.md) |
| `bl sandbox file upload`           | API Key        | Upload a workspace file for Sandbox template mounts             | [sandbox.md](sandbox.md) |
| `bl sandbox get`                   | API Key        | Get Sandbox instance details                                    | [sandbox.md](sandbox.md) |
| `bl sandbox list`                  | API Key        | List Sandbox instances                                          | [sandbox.md](sandbox.md) |
| `bl sandbox official-images`       | No Auth        | List the built-in Sandbox base images (offline)                 | [sandbox.md](sandbox.md) |
| `bl sandbox pause`                 | API Key        | Pause a Sandbox instance                                        | [sandbox.md](sandbox.md) |
| `bl sandbox resume`                | API Key        | Resume a Sandbox instance and return connection information     | [sandbox.md](sandbox.md) |
| `bl sandbox template build-status` | API Key        | Get Sandbox template build status                               | [sandbox.md](sandbox.md) |
| `bl sandbox template create`       | API Key        | Create a Sandbox template                                       | [sandbox.md](sandbox.md) |
| `bl sandbox template delete`       | API Key        | Delete a Sandbox template                                       | [sandbox.md](sandbox.md) |
| `bl sandbox template get`          | API Key        | Get Sandbox template details                                    | [sandbox.md](sandbox.md) |
| `bl sandbox template list`         | API Key        | List Sandbox templates                                          | [sandbox.md](sandbox.md) |
| `bl sandbox template update`       | API Key        | Update a Sandbox template                                       | [sandbox.md](sandbox.md) |

## By group

| Group     | Commands                                                                                                                                                                                                             | Reference                |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `sandbox` | `connect`, `create`, `delete`, `file upload`, `get`, `list`, `official-images`, `pause`, `resume`, `template build-status`, `template create`, `template delete`, `template get`, `template list`, `template update` | [sandbox.md](sandbox.md) |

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
