# `bailian-usage-and-billing` command reference

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Command **details** are in sibling `<group>.md` files in this directory.
This index only covers groups owned by this skill. Other `bl` groups live in sibling bailian-* skills.
Use this index for the skill-scoped quick index and global flags.

## Quick index

| Command                                | Authentication                     | Description                                                                                             | Detail                   |
| -------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------ |
| `bl benefit free-tier`                 | Console                            | Query account-wide free-tier balances and auto-stop status by model                                     | [benefit.md](benefit.md) |
| `bl benefit free-tier free-quota-only` | Console                            | Stop model calls when free quota is exhausted (--on) or allow paid usage (--off)                        | [benefit.md](benefit.md) |
| `bl billing analyze`                   | API Key + OpenAPI for live queries | Analyze postpaid bills with online usage using one paid Chat request                                    | [billing.md](billing.md) |
| `bl billing breakdown`                 | AK/SK                              | Query fee composition for a single model (origin → discounts → payable)                                 | [billing.md](billing.md) |
| `bl billing details`                   | AK/SK                              | Query paginated billing detail rows                                                                     | [billing.md](billing.md) |
| `bl billing dimensions`                | AK/SK                              | List billing filter dimension candidate values                                                          | [billing.md](billing.md) |
| `bl billing export`                    | AK/SK                              | Export all matching billing details to a file, or submit with --async                                   | [billing.md](billing.md) |
| `bl billing export get`                | AK/SK                              | Check an existing billing export, or wait and download it with --output-file                            | [billing.md](billing.md) |
| `bl billing export list`               | AK/SK                              | List recent billing detail exports                                                                      | [billing.md](billing.md) |
| `bl billing overview`                  | AK/SK                              | Query billing overview totals and grouped amounts                                                       | [billing.md](billing.md) |
| `bl billing trend`                     | AK/SK                              | Query billing amount trends over time                                                                   | [billing.md](billing.md) |
| `bl usage analyze`                     | API Key + OpenAPI for live queries | Analyze online model usage using one paid Chat request                                                  | [usage.md](usage.md)     |
| `bl usage breakdown`                   | AK/SK                              | Query detailed usage breakdown for a single model                                                       | [usage.md](usage.md)     |
| `bl usage dimensions`                  | AK/SK                              | List model-usage filter dimension candidate values                                                      | [usage.md](usage.md)     |
| `bl usage free`                        | Console                            | [Deprecated] Query account-wide free-tier balances and auto-stop status by model                        | [usage.md](usage.md)     |
| `bl usage freetier`                    | Console                            | [Deprecated] Enable or disable auto-stop for free-tier models. Enables by default; use --off to disable | [usage.md](usage.md)     |
| `bl usage models`                      | AK/SK                              | List model usage by model with pagination                                                               | [usage.md](usage.md)     |
| `bl usage overview`                    | AK/SK                              | Show aggregate model usage for the selected filters                                                     | [usage.md](usage.md)     |
| `bl usage stats`                       | Console                            | [Deprecated] Query model usage statistics                                                               | [usage.md](usage.md)     |
| `bl usage summary`                     | Console                            | [Deprecated] Show a unified usage summary: free-tier quota and recent usage overview                    | [usage.md](usage.md)     |
| `bl usage trend`                       | AK/SK                              | Query a single model-usage metric trend over time                                                       | [usage.md](usage.md)     |

## By group

| Group     | Commands                                                                                                    | Reference                |
| --------- | ----------------------------------------------------------------------------------------------------------- | ------------------------ |
| `benefit` | `free-tier`, `free-tier free-quota-only`                                                                    | [benefit.md](benefit.md) |
| `billing` | `analyze`, `breakdown`, `details`, `dimensions`, `export`, `export get`, `export list`, `overview`, `trend` | [billing.md](billing.md) |
| `usage`   | `analyze`, `breakdown`, `dimensions`, `free`, `freetier`, `models`, `overview`, `stats`, `summary`, `trend` | [usage.md](usage.md)     |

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
