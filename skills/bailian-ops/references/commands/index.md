# `bailian-ops` command reference

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Command **details** are in sibling `<group>.md` files in this directory.
This index only covers groups owned by this skill. Other `bl` groups live in sibling bailian-* skills.
Use this index for the skill-scoped quick index and global flags.

## Quick index

| Command                            | Authentication                  | Description                                                                                                                | Detail                   |
| ---------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `bl doctor`                        | No Auth                         | Run an offline local checkup of the Bailian CLI                                                                            | [doctor.md](doctor.md)   |
| `bl doctor account`                | API Key when required by source | Report account-side fields with read-only queries                                                                          | [doctor.md](doctor.md)   |
| `bl doctor agent`                  | No Auth                         | Check skill installation links and managed MCP registrations (offline)                                                     | [doctor.md](doctor.md)   |
| `bl doctor ask`                    | API Key when required by source | Run a Bailian diagnosis from one message: questions, error codes and server messages                                       | [doctor.md](doctor.md)   |
| `bl doctor auth`                   | API Key when required by source | Verify Bailian credentials against the platform (online)                                                                   | [doctor.md](doctor.md)   |
| `bl doctor export`                 | No Auth                         | Export a redacted support package from the last (or a given) diagnosis report                                              | [doctor.md](doctor.md)   |
| `bl monitor alert create`          | Console                         | Create a model alert rule from an alert template                                                                           | [monitor.md](monitor.md) |
| `bl monitor alert delete`          | Console                         | Delete model alert rules                                                                                                   | [monitor.md](monitor.md) |
| `bl monitor alert disable`         | Console                         | Disable a model alert rule (keeps the rule, stops notifications)                                                           | [monitor.md](monitor.md) |
| `bl monitor alert enable`          | Console                         | Enable a model alert rule                                                                                                  | [monitor.md](monitor.md) |
| `bl monitor alert history`         | Console                         | List model alert history (firing and recovered events)                                                                     | [monitor.md](monitor.md) |
| `bl monitor alert list`            | Console                         | List model alert rules                                                                                                     | [monitor.md](monitor.md) |
| `bl monitor alert metrics`         | Console                         | List metrics that alert rules can be created on, with supported aggregations                                               | [monitor.md](monitor.md) |
| `bl monitor alert template create` | Console                         | Create a custom alert template (or copy an official one with --from)                                                       | [monitor.md](monitor.md) |
| `bl monitor alert template delete` | Console                         | Delete custom alert templates (official templates cannot be deleted)                                                       | [monitor.md](monitor.md) |
| `bl monitor alert template list`   | Console                         | List alert templates (official and custom); pass --template-id for details                                                 | [monitor.md](monitor.md) |
| `bl monitor alert template update` | Console                         | Update a custom alert template (full replacement of conditions)                                                            | [monitor.md](monitor.md) |
| `bl monitor alert update`          | Console                         | Update a model alert rule (full replacement; same fields as create)                                                        | [monitor.md](monitor.md) |
| `bl monitor delivery disable`      | Console                         | Disable monitor delivery for all models in the workspace                                                                   | [monitor.md](monitor.md) |
| `bl monitor delivery enable`       | Console                         | Activate monitoring delivery: CMS SLR check, CMS service, and the dedicated Prometheus instance                            | [monitor.md](monitor.md) |
| `bl monitor delivery status`       | Console                         | Show monitoring delivery (Prometheus instance) status                                                                      | [monitor.md](monitor.md) |
| `bl monitor errors`                | Console                         | Show failure breakdown by HTTP status code and error code                                                                  | [monitor.md](monitor.md) |
| `bl monitor log audit count`       | Console                         | Count model audit logs in a time range (useful before exporting)                                                           | [monitor.md](monitor.md) |
| `bl monitor log audit disable`     | Console                         | Disable audit log delivery for all models in the workspace                                                                 | [monitor.md](monitor.md) |
| `bl monitor log audit enable`      | Console                         | Enable audit log delivery to SLS (SLR check → SLS instance → log switch)                                                   | [monitor.md](monitor.md) |
| `bl monitor log audit get`         | Console                         | Show a single audit log entry with its raw origin record                                                                   | [monitor.md](monitor.md) |
| `bl monitor log audit list`        | Console                         | Query model audit logs (call metadata; request/response content is not recorded)                                           | [monitor.md](monitor.md) |
| `bl monitor log inference count`   | Console                         | Count model inference logs in a time range (useful before exporting)                                                       | [monitor.md](monitor.md) |
| `bl monitor log inference disable` | Console                         | Disable inference log delivery for all models in the workspace                                                             | [monitor.md](monitor.md) |
| `bl monitor log inference enable`  | Console                         | Enable inference log delivery to SLS (SLR check → SLS instance → log switch)                                               | [monitor.md](monitor.md) |
| `bl monitor log inference get`     | Console                         | Show a single inference log entry with full request/response content                                                       | [monitor.md](monitor.md) |
| `bl monitor log inference list`    | Console                         | Query model inference logs (requires inference log delivery; use `monitor log inference get` for request/response content) | [monitor.md](monitor.md) |
| `bl monitor log status`            | Console                         | Show model log delivery status (SLS authorization, audit / inference service and switches)                                 | [monitor.md](monitor.md) |
| `bl monitor log trace get`         | Console                         | Show a single call trace with its span tree                                                                                | [monitor.md](monitor.md) |
| `bl monitor log trace list`        | Console                         | List call traces for a model or app                                                                                        | [monitor.md](monitor.md) |
| `bl monitor log trace stats`       | Console                         | Show per-resource trace statistics (calls, tokens, latency)                                                                | [monitor.md](monitor.md) |
| `bl monitor metrics`               | Console                         | Query time-series monitor metrics (RPM/TPM, latency percentiles, token usage)                                              | [monitor.md](monitor.md) |
| `bl monitor models`                | Console                         | List per-model / per-API-key call statistics with server-side sort and paging                                              | [monitor.md](monitor.md) |
| `bl monitor overview`              | Console                         | Show aggregated model call statistics (calls, failures, latency, token usage)                                              | [monitor.md](monitor.md) |
| `bl monitor quota check`           | Console                         | Check current usage against rate limits                                                                                    | [monitor.md](monitor.md) |
| `bl monitor quota delete`          | API Key                         | Clear all custom rate limits (QPM/TPM) for a model                                                                         | [monitor.md](monitor.md) |
| `bl monitor quota history`         | Console                         | View quota change history                                                                                                  | [monitor.md](monitor.md) |
| `bl monitor quota list`            | API Key                         | View model rate limits (QPM/TPM, account and workspace level)                                                              | [monitor.md](monitor.md) |
| `bl monitor quota update`          | API Key                         | Update model rate limits (QPM/TPM)                                                                                         | [monitor.md](monitor.md) |
| `bl monitor summary`               | Console                         | Summarize recent model calls: totals, failing models, cause classification, evidence and prioritized todos                 | [monitor.md](monitor.md) |
| `bl ticket category`               | AK/SK                           | List the problem categories of an Alibaba Cloud product; a category is required to create a ticket                         | [ticket.md](ticket.md)   |
| `bl ticket close`                  | AK/SK                           | Close an Alibaba Cloud ticket                                                                                              | [ticket.md](ticket.md)   |
| `bl ticket create`                 | AK/SK                           | Create an Alibaba Cloud ticket                                                                                             | [ticket.md](ticket.md)   |
| `bl ticket evaluate`               | AK/SK                           | Evaluate a finished Alibaba Cloud ticket                                                                                   | [ticket.md](ticket.md)   |
| `bl ticket get`                    | AK/SK                           | Show an Alibaba Cloud ticket                                                                                               | [ticket.md](ticket.md)   |
| `bl ticket list`                   | AK/SK                           | List Alibaba Cloud tickets                                                                                                 | [ticket.md](ticket.md)   |
| `bl ticket notes`                  | AK/SK                           | List the communication records of an Alibaba Cloud ticket                                                                  | [ticket.md](ticket.md)   |
| `bl ticket product`                | AK/SK                           | List Alibaba Cloud products that accept tickets, grouped by product directory                                              | [ticket.md](ticket.md)   |
| `bl ticket reopen`                 | AK/SK                           | Reopen a closed Alibaba Cloud ticket with a reason                                                                         | [ticket.md](ticket.md)   |
| `bl ticket reply`                  | AK/SK                           | Reply to an Alibaba Cloud ticket                                                                                           | [ticket.md](ticket.md)   |

## By group

| Group     | Commands                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Reference                |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `doctor`  | `(root)`, `account`, `agent`, `ask`, `auth`, `export`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | [doctor.md](doctor.md)   |
| `monitor` | `alert create`, `alert delete`, `alert disable`, `alert enable`, `alert history`, `alert list`, `alert metrics`, `alert template create`, `alert template delete`, `alert template list`, `alert template update`, `alert update`, `delivery disable`, `delivery enable`, `delivery status`, `errors`, `log audit count`, `log audit disable`, `log audit enable`, `log audit get`, `log audit list`, `log inference count`, `log inference disable`, `log inference enable`, `log inference get`, `log inference list`, `log status`, `log trace get`, `log trace list`, `log trace stats`, `metrics`, `models`, `overview`, `quota check`, `quota delete`, `quota history`, `quota list`, `quota update`, `summary` | [monitor.md](monitor.md) |
| `ticket`  | `category`, `close`, `create`, `evaluate`, `get`, `list`, `notes`, `product`, `reopen`, `reply`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | [ticket.md](ticket.md)   |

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
