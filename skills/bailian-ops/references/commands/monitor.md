# `bl monitor` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

[Errors](../guides/error-diagnosis.md) · [Latency](../guides/latency-analysis.md) · [Rate limits](../guides/rate-limit-troubleshooting.md) · [Trace a request](../guides/trace-analysis.md) · [Alert management](../guides/alert-management.md)

Index: [index.md](index.md)

## Commands in this group

| Command                            | Authentication | Description                                                                                                                |
| ---------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `bl monitor alert create`          | Console        | Create a model alert rule from an alert template                                                                           |
| `bl monitor alert delete`          | Console        | Delete model alert rules                                                                                                   |
| `bl monitor alert disable`         | Console        | Disable a model alert rule (keeps the rule, stops notifications)                                                           |
| `bl monitor alert enable`          | Console        | Enable a model alert rule                                                                                                  |
| `bl monitor alert history`         | Console        | List model alert history (firing and recovered events)                                                                     |
| `bl monitor alert list`            | Console        | List model alert rules                                                                                                     |
| `bl monitor alert metrics`         | Console        | List metrics that alert rules can be created on, with supported aggregations                                               |
| `bl monitor alert template create` | Console        | Create a custom alert template (or copy an official one with --from)                                                       |
| `bl monitor alert template delete` | Console        | Delete custom alert templates (official templates cannot be deleted)                                                       |
| `bl monitor alert template list`   | Console        | List alert templates (official and custom); pass --template-id for details                                                 |
| `bl monitor alert template update` | Console        | Update a custom alert template (full replacement of conditions)                                                            |
| `bl monitor alert update`          | Console        | Update a model alert rule (full replacement; same fields as create)                                                        |
| `bl monitor delivery disable`      | Console        | Disable monitor delivery for all models in the workspace                                                                   |
| `bl monitor delivery enable`       | Console        | Activate monitoring delivery: CMS SLR check, CMS service, and the dedicated Prometheus instance                            |
| `bl monitor delivery status`       | Console        | Show monitoring delivery (Prometheus instance) status                                                                      |
| `bl monitor errors`                | Console        | Show failure breakdown by HTTP status code and error code                                                                  |
| `bl monitor log audit count`       | Console        | Count model audit logs in a time range (useful before exporting)                                                           |
| `bl monitor log audit disable`     | Console        | Disable audit log delivery for all models in the workspace                                                                 |
| `bl monitor log audit enable`      | Console        | Enable audit log delivery to SLS (SLR check → SLS instance → log switch)                                                   |
| `bl monitor log audit get`         | Console        | Show a single audit log entry with its raw origin record                                                                   |
| `bl monitor log audit list`        | Console        | Query model audit logs (call metadata; request/response content is not recorded)                                           |
| `bl monitor log inference count`   | Console        | Count model inference logs in a time range (useful before exporting)                                                       |
| `bl monitor log inference disable` | Console        | Disable inference log delivery for all models in the workspace                                                             |
| `bl monitor log inference enable`  | Console        | Enable inference log delivery to SLS (SLR check → SLS instance → log switch)                                               |
| `bl monitor log inference get`     | Console        | Show a single inference log entry with full request/response content                                                       |
| `bl monitor log inference list`    | Console        | Query model inference logs (requires inference log delivery; use `monitor log inference get` for request/response content) |
| `bl monitor log status`            | Console        | Show model log delivery status (SLS authorization, audit / inference service and switches)                                 |
| `bl monitor log trace get`         | Console        | Show a single call trace with its span tree                                                                                |
| `bl monitor log trace list`        | Console        | List call traces for a model or app                                                                                        |
| `bl monitor log trace stats`       | Console        | Show per-resource trace statistics (calls, tokens, latency)                                                                |
| `bl monitor metrics`               | Console        | Query time-series monitor metrics (RPM/TPM, latency percentiles, token usage)                                              |
| `bl monitor models`                | Console        | List per-model / per-API-key call statistics with server-side sort and paging                                              |
| `bl monitor overview`              | Console        | Show aggregated model call statistics (calls, failures, latency, token usage)                                              |
| `bl monitor quota check`           | Console        | Check current usage against rate limits                                                                                    |
| `bl monitor quota delete`          | API Key        | Clear all custom rate limits (QPM/TPM) for a model                                                                         |
| `bl monitor quota history`         | Console        | View quota change history                                                                                                  |
| `bl monitor quota list`            | API Key        | View model rate limits (QPM/TPM, account and workspace level)                                                              |
| `bl monitor quota update`          | API Key        | Update model rate limits (QPM/TPM)                                                                                         |
| `bl monitor summary`               | Console        | Summarize recent model calls: totals, failing models, cause classification, evidence and prioritized todos                 |

## Command details

### `bl monitor alert create`

| Field              | Value                                                                              |
| ------------------ | ---------------------------------------------------------------------------------- |
| **Name**           | `monitor alert create`                                                             |
| **Description**    | Create a model alert rule from an alert template                                   |
| **Authentication** | Console                                                                            |
| **Usage**          | `bl monitor alert create --name <name> --template-id <id> --model <model> [flags]` |

#### Flags

| Flag                             | Type   | Required | Description                                                                       |
| -------------------------------- | ------ | -------- | --------------------------------------------------------------------------------- |
| `--name <name>`                  | string | yes      | Alert rule name (max 64 chars)                                                    |
| `--template-id <id>`             | string | yes      | Alert template ID (from `monitor alert template list`)                            |
| `--model <model>`                | string | yes      | Model name(s) to alert on, comma-separated                                        |
| `--message <text>`               | string | no       | Alert notification content (Go template); defaults to the console template        |
| `--level <INFO\|WARNING\|ERROR>` | string | no       | Alert level (default: INFO)                                                       |
| `--interval <seconds>`           | number | no       | Check interval in seconds (default: 60)                                           |
| `--duration <seconds>`           | number | no       | How long the condition must hold before alerting; 0 = immediately (default: 60)   |
| `--contact <id>`                 | string | no       | CMS alert contact ID(s), comma-separated; create them in the CloudMonitor console |
| `--contact-group <id>`           | string | no       | CMS alert contact group ID(s), comma-separated                                    |
| `--notify-window <HH:mm-HH:mm>`  | string | no       | Daily notification window (default: 00:00-23:59)                                  |
| `--notify-days <days>`           | string | no       | Days of week to notify, 1-7 comma-separated (default: every day)                  |
| `--silence <seconds>`            | number | no       | Silence period between repeat notifications (default: never repeat)               |
| `--gmt-offset <offset>`          | string | no       | Timezone offset for the notify window (default: +0800)                            |
| `--console-region <region>`      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                          |
| `--console-site <site>`          | string | no       | Console site: domestic, international                                             |
| `--console-switch-agent <uid>`   | number | no       | Switch agent UID for delegated access                                             |
| `--workspace-id <id>`            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                          |

#### Notes

- Alert conditions come from the template; browse `monitor alert template list` first. Notification contacts/contact groups are created in the CloudMonitor console — pass their IDs via --contact/--contact-group.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert create --name high-failure-rate --template-id 123 --model qwen3.6-plus
```

```bash
bl monitor alert create --name latency --template-id 456 --model qwen3.6-plus,qwen-turbo --level ERROR --contact-group 4004200
```

```bash
bl monitor alert create --name nightly --template-id 123 --model qwen3.6-plus --notify-window 09:00-18:00 --notify-days 1,2,3,4,5 --silence 3600
```

```bash
bl monitor alert create --name test --template-id 123 --model qwen3.6-plus --dry-run
```

### `bl monitor alert delete`

| Field              | Value                                                                    |
| ------------------ | ------------------------------------------------------------------------ |
| **Name**           | `monitor alert delete`                                                   |
| **Description**    | Delete model alert rules                                                 |
| **Authentication** | Console                                                                  |
| **Usage**          | `bl monitor alert delete --rule-id <id>[,<id>...] [--yes]`               |
| **Risk**           | `high`                                                                   |
| **Risk message**   | This permanently deletes the specified alert rules and cannot be undone. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--rule-id <id>[,<id>...]`     | string | yes      | Rule ID(s) to delete, comma-separated                    |
| `--yes`                        | switch | no       | Confirm this high-risk operation                         |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Irreversible — the alert rules are permanently removed.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert delete --rule-id 789
```

```bash
bl monitor alert delete --rule-id 789,790 --dry-run
```

```bash
# Only after explicit user confirmation:
bl monitor alert delete --rule-id 789 --yes
```

### `bl monitor alert disable`

| Field              | Value                                                            |
| ------------------ | ---------------------------------------------------------------- |
| **Name**           | `monitor alert disable`                                          |
| **Description**    | Disable a model alert rule (keeps the rule, stops notifications) |
| **Authentication** | Console                                                          |
| **Usage**          | `bl monitor alert disable --rule-id <id> [flags]`                |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--rule-id <id>`               | string | yes      | Alert rule ID                                            |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert disable --rule-id 789
```

```bash
bl monitor alert disable --rule-id 789 --dry-run
```

### `bl monitor alert enable`

| Field              | Value                                            |
| ------------------ | ------------------------------------------------ |
| **Name**           | `monitor alert enable`                           |
| **Description**    | Enable a model alert rule                        |
| **Authentication** | Console                                          |
| **Usage**          | `bl monitor alert enable --rule-id <id> [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--rule-id <id>`               | string | yes      | Alert rule ID                                            |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert enable --rule-id 789
```

```bash
bl monitor alert enable --rule-id 789 --dry-run
```

### `bl monitor alert history`

| Field              | Value                                                                   |
| ------------------ | ----------------------------------------------------------------------- |
| **Name**           | `monitor alert history`                                                 |
| **Description**    | List model alert history (firing and recovered events)                  |
| **Authentication** | Console                                                                 |
| **Usage**          | `bl monitor alert history [--rule-id <id>] [--status <status>] [flags]` |

#### Flags

| Flag                             | Type   | Required | Description                                              |
| -------------------------------- | ------ | -------- | -------------------------------------------------------- |
| `--days <days>`                  | number | no       | Number of days to look back (default: 7)                 |
| `--start-time <time>`            | string | no       | Range start (ISO date or ms epoch); overrides --days     |
| `--end-time <time>`              | string | no       | Range end (ISO date or ms epoch); default: now           |
| `--rule-id <id>`                 | string | no       | Filter by alert rule ID                                  |
| `--status <ALARM\|OK>`           | string | no       | Alert state: ALARM (firing), OK (recovered)              |
| `--level <INFO\|WARNING\|ERROR>` | string | no       | Filter by highest alert level                            |
| `--max-results <n>`              | number | no       | Rows per page, 1-50 (default: 10)                        |
| `--skip <n>`                     | number | no       | Rows to skip (default: 0)                                |
| `--next-token <token>`           | string | no       | Pagination token from a previous response                |
| `--console-region <region>`      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`          | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>`   | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert history
```

```bash
bl monitor alert history --status ALARM --days 1
```

```bash
bl monitor alert history --rule-id 789 --days 30
```

```bash
bl monitor alert history --level ERROR --output json
```

### `bl monitor alert list`

| Field              | Value                                                                   |
| ------------------ | ----------------------------------------------------------------------- |
| **Name**           | `monitor alert list`                                                    |
| **Description**    | List model alert rules                                                  |
| **Authentication** | Console                                                                 |
| **Usage**          | `bl monitor alert list [--name <name>] [--enabled true\|false] [flags]` |

#### Flags

| Flag                             | Type    | Required | Description                                              |
| -------------------------------- | ------- | -------- | -------------------------------------------------------- |
| `--rule-id <id>`                 | string  | no       | Exact rule ID filter                                     |
| `--name <name>`                  | string  | no       | Fuzzy filter by rule name                                |
| `--enabled <true\|false>`        | boolean | no       | Filter by enabled state                                  |
| `--level <INFO\|WARNING\|ERROR>` | string  | no       | Filter by alert level                                    |
| `--max-results <n>`              | number  | no       | Rows per page (default: 20)                              |
| `--skip <n>`                     | number  | no       | Rows to skip (default: 0)                                |
| `--next-token <token>`           | string  | no       | Pagination token from a previous response                |
| `--console-region <region>`      | string  | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`          | string  | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>`   | number  | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`            | string  | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert list
```

```bash
bl monitor alert list --enabled true
```

```bash
bl monitor alert list --name 失败率 --level ERROR
```

```bash
bl monitor alert list --output json
```

### `bl monitor alert metrics`

| Field              | Value                                                                        |
| ------------------ | ---------------------------------------------------------------------------- |
| **Name**           | `monitor alert metrics`                                                      |
| **Description**    | List metrics that alert rules can be created on, with supported aggregations |
| **Authentication** | Console                                                                      |
| **Usage**          | `bl monitor alert metrics [flags]`                                           |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert metrics
```

```bash
bl monitor alert metrics --output json
```

### `bl monitor alert template create`

| Field              | Value                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| **Name**           | `monitor alert template create`                                                                                                |
| **Description**    | Create a custom alert template (or copy an official one with --from)                                                           |
| **Authentication** | Console                                                                                                                        |
| **Usage**          | `bl monitor alert template create --name <name> [--condition <metric:agg:cmp:value:period>...] [--from <template-id>] [flags]` |

#### Flags

| Flag                                        | Type   | Required | Description                                                                                                                                                             |
| ------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--name <name>`                             | string | yes      | Template name (max 64 chars)                                                                                                                                            |
| `--condition <metric:agg:cmp:value:period>` | array  | no       | Alert condition, repeatable (1-10). Example: 'model_call_failed_count:sum:>:10:60' (quote it: > is a shell metacharacter). See `monitor alert metrics` for metric names |
| `--from <template-id>`                      | string | no       | Copy conditions from an existing (e.g. official) template                                                                                                               |
| `--logical-operator <or\|and>`              | string | no       | How multiple conditions combine (default: or)                                                                                                                           |
| `--console-region <region>`                 | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                                                                                |
| `--console-site <site>`                     | string | no       | Console site: domestic, international                                                                                                                                   |
| `--console-switch-agent <uid>`              | number | no       | Switch agent UID for delegated access                                                                                                                                   |
| `--workspace-id <id>`                       | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                                                                                |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert template create --name 失败率告警 --condition 'model_call_failed_count:sum:>:10:60'
```

```bash
bl monitor alert template create --name 高延迟 --condition 'model_call_duration:avg:>:3000:300' --condition 'model_call_5xx_count:sum:>:5:60' --logical-operator and
```

```bash
bl monitor alert template create --name 我的模板 --from <template-id>
```

```bash
bl monitor alert template create --name test --condition 'model_call_count:sum:>:100:60' --dry-run
```

### `bl monitor alert template delete`

| Field              | Value                                                                        |
| ------------------ | ---------------------------------------------------------------------------- |
| **Name**           | `monitor alert template delete`                                              |
| **Description**    | Delete custom alert templates (official templates cannot be deleted)         |
| **Authentication** | Console                                                                      |
| **Usage**          | `bl monitor alert template delete --template-id <id>[,<id>...] [--yes]`      |
| **Risk**           | `high`                                                                       |
| **Risk message**   | This permanently deletes the specified alert templates and cannot be undone. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--template-id <id>[,<id>...]` | string | yes      | Template ID(s) to delete, comma-separated                |
| `--yes`                        | switch | no       | Confirm this high-risk operation                         |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Irreversible — the alert templates are permanently removed.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert template delete --template-id 123
```

```bash
bl monitor alert template delete --template-id 123,124 --dry-run
```

```bash
# Only after explicit user confirmation:
bl monitor alert template delete --template-id 123 --yes
```

### `bl monitor alert template list`

| Field              | Value                                                                        |
| ------------------ | ---------------------------------------------------------------------------- |
| **Name**           | `monitor alert template list`                                                |
| **Description**    | List alert templates (official and custom); pass --template-id for details   |
| **Authentication** | Console                                                                      |
| **Usage**          | `bl monitor alert template list [--name <name>] [--source <source>] [flags]` |

#### Flags

| Flag                             | Type   | Required | Description                                              |
| -------------------------------- | ------ | -------- | -------------------------------------------------------- |
| `--template-id <id>`             | string | no       | Exact template ID (view a single template)               |
| `--name <name>`                  | string | no       | Fuzzy filter by template name                            |
| `--source <Official\|Customize>` | string | no       | Template source: Official, Customize; omit for all       |
| `--max-results <n>`              | number | no       | Rows per page (default: 50)                              |
| `--skip <n>`                     | number | no       | Rows to skip (default: 0)                                |
| `--console-region <region>`      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`          | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>`   | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert template list
```

```bash
bl monitor alert template list --source Official
```

```bash
bl monitor alert template list --name 失败率
```

```bash
bl monitor alert template list --template-id 123 --output json
```

### `bl monitor alert template update`

| Field              | Value                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| **Name**           | `monitor alert template update`                                                                                          |
| **Description**    | Update a custom alert template (full replacement of conditions)                                                          |
| **Authentication** | Console                                                                                                                  |
| **Usage**          | `bl monitor alert template update --template-id <id> --name <name> --condition <metric:agg:cmp:value:period>... [flags]` |

#### Flags

| Flag                                        | Type   | Required | Description                                                                                                               |
| ------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| `--template-id <id>`                        | string | yes      | Template ID (from `monitor alert template list`)                                                                          |
| `--name <name>`                             | string | yes      | Template name (max 64 chars)                                                                                              |
| `--condition <metric:agg:cmp:value:period>` | array  | no       | Alert condition, repeatable (1-10). Example: 'model_call_failed_count:sum:>:10:60' (quote it: > is a shell metacharacter) |
| `--logical-operator <or\|and>`              | string | no       | How multiple conditions combine (default: or)                                                                             |
| `--console-region <region>`                 | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                                  |
| `--console-site <site>`                     | string | no       | Console site: domestic, international                                                                                     |
| `--console-switch-agent <uid>`              | number | no       | Switch agent UID for delegated access                                                                                     |
| `--workspace-id <id>`                       | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                                  |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert template update --template-id 123 --name 失败率告警 --condition 'model_call_failed_count:sum:>:20:60'
```

```bash
bl monitor alert template update --template-id 123 --name test --condition 'model_call_count:sum:>:100:60' --dry-run
```

### `bl monitor alert update`

| Field              | Value                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| **Name**           | `monitor alert update`                                                                            |
| **Description**    | Update a model alert rule (full replacement; same fields as create)                               |
| **Authentication** | Console                                                                                           |
| **Usage**          | `bl monitor alert update --rule-id <id> --name <name> --template-id <id> --model <model> [flags]` |

#### Flags

| Flag                             | Type   | Required | Description                                                                       |
| -------------------------------- | ------ | -------- | --------------------------------------------------------------------------------- |
| `--rule-id <id>`                 | string | yes      | Alert rule ID (from `monitor alert list`)                                         |
| `--name <name>`                  | string | yes      | Alert rule name (max 64 chars)                                                    |
| `--template-id <id>`             | string | yes      | Alert template ID (from `monitor alert template list`)                            |
| `--model <model>`                | string | yes      | Model name(s) to alert on, comma-separated                                        |
| `--message <text>`               | string | no       | Alert notification content (Go template); defaults to the console template        |
| `--level <INFO\|WARNING\|ERROR>` | string | no       | Alert level (default: INFO)                                                       |
| `--interval <seconds>`           | number | no       | Check interval in seconds (default: 60)                                           |
| `--duration <seconds>`           | number | no       | How long the condition must hold before alerting; 0 = immediately (default: 60)   |
| `--contact <id>`                 | string | no       | CMS alert contact ID(s), comma-separated; create them in the CloudMonitor console |
| `--contact-group <id>`           | string | no       | CMS alert contact group ID(s), comma-separated                                    |
| `--notify-window <HH:mm-HH:mm>`  | string | no       | Daily notification window (default: 00:00-23:59)                                  |
| `--notify-days <days>`           | string | no       | Days of week to notify, 1-7 comma-separated (default: every day)                  |
| `--silence <seconds>`            | number | no       | Silence period between repeat notifications (default: never repeat)               |
| `--gmt-offset <offset>`          | string | no       | Timezone offset for the notify window (default: +0800)                            |
| `--console-region <region>`      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                          |
| `--console-site <site>`          | string | no       | Console site: domestic, international                                             |
| `--console-switch-agent <uid>`   | number | no       | Switch agent UID for delegated access                                             |
| `--workspace-id <id>`            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                          |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor alert update --rule-id 789 --name high-failure-rate --template-id 123 --model qwen3.6-plus --level WARNING
```

```bash
bl monitor alert update --rule-id 789 --name nightly --template-id 123 --model qwen3.6-plus --silence 1800
```

```bash
bl monitor alert update --rule-id 789 --name test --template-id 123 --model qwen3.6-plus --dry-run
```

### `bl monitor delivery disable`

| Field              | Value                                                    |
| ------------------ | -------------------------------------------------------- |
| **Name**           | `monitor delivery disable`                               |
| **Description**    | Disable monitor delivery for all models in the workspace |
| **Authentication** | Console                                                  |
| **Usage**          | `bl monitor delivery disable [flags]`                    |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Only the delivery switch is turned off; the CMS service and the Prometheus instance (with stored data) are kept. Re-enable with `monitor delivery enable`.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor delivery disable
```

```bash
bl monitor delivery disable --dry-run
```

```bash
bl monitor delivery disable --output json
```

### `bl monitor delivery enable`

| Field              | Value                                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| **Name**           | `monitor delivery enable`                                                                       |
| **Description**    | Activate monitoring delivery: CMS SLR check, CMS service, and the dedicated Prometheus instance |
| **Authentication** | Console                                                                                         |
| **Usage**          | `bl monitor delivery enable [--no-wait] [flags]`                                                |

#### Flags

| Flag                           | Type   | Required | Description                                                         |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------- |
| `--no-wait`                    | switch | no       | Submit the activation requests and return without waiting for Ready |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)            |
| `--console-site <site>`        | string | no       | Console site: domestic, international                               |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                               |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                            |

#### Notes

- Steps: 1) verify the CMS service-linked role is authorized (stops with manual-authorization guidance when missing), 2) open the CMS service (async, polled via openStatus), 3) create the dedicated Prometheus instance (async, polled until Ready), 4) turn on the monitor delivery switch for all models. Server-side throttles duplicate submissions within 30s.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor delivery enable
```

```bash
bl monitor delivery enable --no-wait
```

```bash
bl monitor delivery enable --output json
```

### `bl monitor delivery status`

| Field              | Value                                                 |
| ------------------ | ----------------------------------------------------- |
| **Name**           | `monitor delivery status`                             |
| **Description**    | Show monitoring delivery (Prometheus instance) status |
| **Authentication** | Console                                               |
| **Usage**          | `bl monitor delivery status [flags]`                  |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor delivery status
```

```bash
bl monitor delivery status --output json
```

### `bl monitor errors`

| Field              | Value                                                         |
| ------------------ | ------------------------------------------------------------- |
| **Name**           | `monitor errors`                                              |
| **Description**    | Show failure breakdown by HTTP status code and error code     |
| **Authentication** | Console                                                       |
| **Usage**          | `bl monitor errors [--model <model>] [--days <days>] [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--days <days>`                | number | no       | Number of days to look back (default: 7)                 |
| `--start-time <time>`          | string | no       | Range start (ISO date or ms epoch); overrides --days     |
| `--end-time <time>`            | string | no       | Range end (ISO date or ms epoch); default: now           |
| `--model <model>`              | string | no       | Model name(s), comma-separated                           |
| `--api-key-id <id>`            | string | no       | API key ID(s), comma-separated                           |
| `--channel <channel>`          | string | no       | Call channel(s), comma-separated                         |
| `--source <source>`            | string | no       | Call source(s), comma-separated                          |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Only real-time (online) inference calls are counted in monitor statistics.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor errors
```

```bash
bl monitor errors --model qwen3.6-plus --days 1
```

```bash
bl monitor errors --model qwen3.6-plus --api-key-id 12345
```

```bash
bl monitor errors --output json
```

### `bl monitor log audit count`

| Field              | Value                                                                |
| ------------------ | -------------------------------------------------------------------- |
| **Name**           | `monitor log audit count`                                            |
| **Description**    | Count model audit logs in a time range (useful before exporting)     |
| **Authentication** | Console                                                              |
| **Usage**          | `bl monitor log audit count [--model <model>] [--hours <n>] [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--hours <hours>`              | number | no       | Hours to look back (default: 1)                          |
| `--start-time <time>`          | string | no       | Range start (ISO date or ms epoch). Overrides --hours.   |
| `--end-time <time>`            | string | no       | Range end (ISO date or ms epoch); default: now           |
| `--model <model>`              | string | no       | Model name(s), comma-separated                           |
| `--api-key-id <id>`            | string | no       | API key ID(s), comma-separated                           |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Uses the audit list API's totalCount for the selected time range and filters. Fetches at most one metadata row per response, without full request/response content or pagination.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log audit count
```

```bash
bl monitor log audit count --model qwen3.6-plus --hours 24
```

```bash
bl monitor log audit count --workspace-id ws-example --hours 144
```

```bash
bl monitor log audit count --output json
```

### `bl monitor log audit disable`

| Field              | Value                                                      |
| ------------------ | ---------------------------------------------------------- |
| **Name**           | `monitor log audit disable`                                |
| **Description**    | Disable audit log delivery for all models in the workspace |
| **Authentication** | Console                                                    |
| **Usage**          | `bl monitor log audit disable [flags]`                     |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Refused while the inference log is still enabled — disable the inference log first (the console enforces the same rule).
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log audit disable
```

```bash
bl monitor log audit disable --dry-run
```

```bash
bl monitor log audit disable --output json
```

### `bl monitor log audit enable`

| Field              | Value                                                                    |
| ------------------ | ------------------------------------------------------------------------ |
| **Name**           | `monitor log audit enable`                                               |
| **Description**    | Enable audit log delivery to SLS (SLR check → SLS instance → log switch) |
| **Authentication** | Console                                                                  |
| **Usage**          | `bl monitor log audit enable [--no-wait] [flags]`                        |

#### Flags

| Flag                           | Type   | Required | Description                                                         |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------- |
| `--no-wait`                    | switch | no       | Return right after submitting, without waiting for the SLS instance |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)            |
| `--console-site <site>`        | string | no       | Console site: domestic, international                               |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                               |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                            |

#### Notes

- Steps: 1) verify the SLS service-linked role is authorized (stops with manual-authorization guidance when missing), 2) initialize the SLS store instance (async), 3) turn on audit log delivery for all models in the workspace.
- The audit log records call metadata only and is required before enabling the inference log.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log audit enable
```

```bash
bl monitor log audit enable --no-wait
```

```bash
bl monitor log audit enable --output json
```

### `bl monitor log audit get`

| Field              | Value                                                    |
| ------------------ | -------------------------------------------------------- |
| **Name**           | `monitor log audit get`                                  |
| **Description**    | Show a single audit log entry with its raw origin record |
| **Authentication** | Console                                                  |
| **Usage**          | `bl monitor log audit get --request-id <id> [flags]`     |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--hours <hours>`              | number | no       | Hours to look back (default window: 15 days)             |
| `--start-time <time>`          | string | no       | Range start (ISO date or ms epoch). Overrides --hours.   |
| `--end-time <time>`            | string | no       | Range end (ISO date or ms epoch); default: now           |
| `--request-id <id>`            | string | yes      | Model request ID (from `monitor log audit list`)         |
| `--model <model>`              | string | no       | Model name (narrows the search)                          |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Audit entries carry call metadata plus the raw audit record; request/response content lives in the inference log (`monitor log inference get`).
- When no audit log exists for the request in the time range, the command exits 0 with a null result instead of failing; requests rejected before reaching the model (throttling, invalid credentials) have no audit log.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log audit get --request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

```bash
bl monitor log audit get --request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx --hours 24
```

```bash
bl monitor log audit get --request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx --workspace-id ws-example
```

```bash
bl monitor log audit get --request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx --output json
```

### `bl monitor log audit list`

| Field              | Value                                                                            |
| ------------------ | -------------------------------------------------------------------------------- |
| **Name**           | `monitor log audit list`                                                         |
| **Description**    | Query model audit logs (call metadata; request/response content is not recorded) |
| **Authentication** | Console                                                                          |
| **Usage**          | `bl monitor log audit list [--model <model>] [--hours <n>] [flags]`              |

#### Flags

| Flag                              | Type   | Required | Description                                                                    |
| --------------------------------- | ------ | -------- | ------------------------------------------------------------------------------ |
| `--hours <hours>`                 | number | no       | Hours to look back (default: 1)                                                |
| `--start-time <time>`             | string | no       | Range start (ISO date or ms epoch). Overrides --hours.                         |
| `--end-time <time>`               | string | no       | Range end (ISO date or ms epoch); default: now                                 |
| `--model <model>`                 | string | no       | Model name(s), comma-separated                                                 |
| `--api-key-id <id>`               | string | no       | API key ID(s), comma-separated                                                 |
| `--channel <channel>`             | string | no       | Call channel(s), comma-separated                                               |
| `--source <source>`               | string | no       | Call source(s), comma-separated                                                |
| `--call-source <Online\|Offline>` | string | no       | Inference type: Online, Offline                                                |
| `--request-id <id>`               | string | no       | Exact model request ID                                                         |
| `--status-code <type>`            | string | no       | Status filter(s), comma-separated: SUCCESS, CLIENT_ERROR, SERVER_ERROR, CANCEL |
| `--max-results <n>`               | number | no       | Rows per page (default: 20)                                                    |
| `--skip <n>`                      | number | no       | Rows to skip (default: 0)                                                      |
| `--next-token <token>`            | string | no       | Pagination token from a previous response                                      |
| `--console-region <region>`       | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                       |
| `--console-site <site>`           | string | no       | Console site: domestic, international                                          |
| `--console-switch-agent <uid>`    | number | no       | Switch agent UID for delegated access                                          |
| `--workspace-id <id>`             | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                       |

#### Notes

- Audit logs carry call metadata only. For full request/response content, enable and query the inference log (`monitor log inference list` / `monitor log inference get`).
- Use --call-source Online to match the console's online inference filter.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log audit list
```

```bash
bl monitor log audit list --model qwen3.6-plus --hours 3
```

```bash
bl monitor log audit list --workspace-id ws-example --hours 144
```

```bash
bl monitor log audit list --status-code SERVER_ERROR,CLIENT_ERROR
```

```bash
bl monitor log audit list --request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

```bash
bl monitor log audit list --output json
```

### `bl monitor log inference count`

| Field              | Value                                                                    |
| ------------------ | ------------------------------------------------------------------------ |
| **Name**           | `monitor log inference count`                                            |
| **Description**    | Count model inference logs in a time range (useful before exporting)     |
| **Authentication** | Console                                                                  |
| **Usage**          | `bl monitor log inference count [--model <model>] [--hours <n>] [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--hours <hours>`              | number | no       | Hours to look back (default: 1)                          |
| `--start-time <time>`          | string | no       | Range start (ISO date or ms epoch). Overrides --hours.   |
| `--end-time <time>`            | string | no       | Range end (ISO date or ms epoch); default: now           |
| `--model <model>`              | string | no       | Model name(s), comma-separated                           |
| `--api-key-id <id>`            | string | no       | API key ID(s), comma-separated                           |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Uses the inference list API's totalCount for the selected time range and filters. Fetches at most one metadata row per response, without full request/response content or pagination.
- Comma-separated models and API key IDs are deduplicated, then queried sequentially as single-model/single-key combinations. The counts are summed only after every query succeeds.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log inference count
```

```bash
bl monitor log inference count --model qwen3.6-plus --hours 24
```

```bash
bl monitor log inference count --model qwen3.6-plus,qwen3.6-flash --hours 144
```

```bash
bl monitor log inference count --output json
```

### `bl monitor log inference disable`

| Field              | Value                                                          |
| ------------------ | -------------------------------------------------------------- |
| **Name**           | `monitor log inference disable`                                |
| **Description**    | Disable inference log delivery for all models in the workspace |
| **Authentication** | Console                                                        |
| **Usage**          | `bl monitor log inference disable [flags]`                     |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Only the inference log (request/response content) is disabled; the audit log keeps its own switch (`monitor log audit disable`).
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log inference disable
```

```bash
bl monitor log inference disable --dry-run
```

```bash
bl monitor log inference disable --output json
```

### `bl monitor log inference enable`

| Field              | Value                                                                        |
| ------------------ | ---------------------------------------------------------------------------- |
| **Name**           | `monitor log inference enable`                                               |
| **Description**    | Enable inference log delivery to SLS (SLR check → SLS instance → log switch) |
| **Authentication** | Console                                                                      |
| **Usage**          | `bl monitor log inference enable [--no-wait] [flags]`                        |

#### Flags

| Flag                           | Type   | Required | Description                                                         |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------- |
| `--no-wait`                    | switch | no       | Return right after submitting, without waiting for the SLS instance |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)            |
| `--console-site <site>`        | string | no       | Console site: domestic, international                               |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                               |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                            |

#### Notes

- Steps: 1) verify the SLS service-linked role is authorized (stops with manual-authorization guidance when missing), 2) initialize the SLS store instance (async), 3) turn on inference log delivery for all models in the workspace.
- Requires the audit log to be enabled first (`monitor log audit enable`) — the console enforces the same rule.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log inference enable
```

```bash
bl monitor log inference enable --no-wait
```

```bash
bl monitor log inference enable --output json
```

### `bl monitor log inference get`

| Field              | Value                                                                |
| ------------------ | -------------------------------------------------------------------- |
| **Name**           | `monitor log inference get`                                          |
| **Description**    | Show a single inference log entry with full request/response content |
| **Authentication** | Console                                                              |
| **Usage**          | `bl monitor log inference get --request-id <id> [flags]`             |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--hours <hours>`              | number | no       | Hours to look back (default window: 15 days)             |
| `--start-time <time>`          | string | no       | Range start (ISO date or ms epoch). Overrides --hours.   |
| `--end-time <time>`            | string | no       | Range end (ISO date or ms epoch); default: now           |
| `--request-id <id>`            | string | yes      | Model request ID (from `monitor log inference list`)     |
| `--model <model>`              | string | no       | Model name (narrows the search)                          |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- The origin content is fetched back by request ID from the inference log store, so inference log delivery must have been enabled when the call happened.
- When no inference log exists for the request in the time range, the command exits 0 with a null result instead of failing; requests rejected before reaching the model, or made while inference log delivery was off, have no inference log.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log inference get --request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

```bash
bl monitor log inference get --request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx --hours 24
```

```bash
bl monitor log inference get --request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx --output json
```

### `bl monitor log inference list`

| Field              | Value                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `monitor log inference list`                                                                                               |
| **Description**    | Query model inference logs (requires inference log delivery; use `monitor log inference get` for request/response content) |
| **Authentication** | Console                                                                                                                    |
| **Usage**          | `bl monitor log inference list [--model <model>] [--hours <n>] [flags]`                                                    |

#### Flags

| Flag                              | Type   | Required | Description                                                                    |
| --------------------------------- | ------ | -------- | ------------------------------------------------------------------------------ |
| `--hours <hours>`                 | number | no       | Hours to look back (default: 1)                                                |
| `--start-time <time>`             | string | no       | Range start (ISO date or ms epoch). Overrides --hours.                         |
| `--end-time <time>`               | string | no       | Range end (ISO date or ms epoch); default: now                                 |
| `--model <model>`                 | string | no       | Model name (the inference log API accepts a single model)                      |
| `--api-key-id <id>`               | string | no       | API key ID (the inference log API accepts a single ID)                         |
| `--call-source <Online\|Offline>` | string | no       | Inference type: Online, Offline                                                |
| `--request-id <id>`               | string | no       | Exact model request ID                                                         |
| `--status-code <type>`            | string | no       | Status filter(s), comma-separated: SUCCESS, CLIENT_ERROR, SERVER_ERROR, CANCEL |
| `--max-results <n>`               | number | no       | Rows per page (default: 20)                                                    |
| `--skip <n>`                      | number | no       | Rows to skip (default: 0)                                                      |
| `--console-region <region>`       | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                       |
| `--console-site <site>`           | string | no       | Console site: domestic, international                                          |
| `--console-switch-agent <uid>`    | number | no       | Switch agent UID for delegated access                                          |
| `--workspace-id <id>`             | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                       |

#### Notes

- Requires inference log delivery (`monitor log inference enable`), which itself requires the audit log. Entries here mirror the audit trail; full request/response content is fetched per request via `monitor log inference get`.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log inference list
```

```bash
bl monitor log inference list --model qwen3.6-plus --hours 3
```

```bash
bl monitor log inference list --status-code SERVER_ERROR,CLIENT_ERROR
```

```bash
bl monitor log inference list --request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

```bash
bl monitor log inference list --output json
```

### `bl monitor log status`

| Field              | Value                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------ |
| **Name**           | `monitor log status`                                                                       |
| **Description**    | Show model log delivery status (SLS authorization, audit / inference service and switches) |
| **Authentication** | Console                                                                                    |
| **Usage**          | `bl monitor log status [flags]`                                                            |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Both log kinds have independent switches; the inference log additionally requires the audit log to stay on.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log status
```

```bash
bl monitor log status --output json
```

### `bl monitor log trace get`

| Field              | Value                                              |
| ------------------ | -------------------------------------------------- |
| **Name**           | `monitor log trace get`                            |
| **Description**    | Show a single call trace with its span tree        |
| **Authentication** | Console                                            |
| **Usage**          | `bl monitor log trace get --trace-id <id> [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--hours <hours>`              | number | no       | Hours to look back (default: 24)                         |
| `--start-time <time>`          | string | no       | Range start (ISO date or ms epoch). Overrides --hours.   |
| `--end-time <time>`            | string | no       | Range end (ISO date or ms epoch); default: now           |
| `--trace-id <id>`              | string | yes      | Trace ID (from `monitor log trace list`)                 |
| `--resource-id <id>`           | string | no       | Model name or app ID (narrows the search)                |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- When no trace exists for the trace ID in the time range, the command exits 0 with a null result instead of failing; widen the window with --hours/--start-time if the call may be older than 24 hours.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log trace get --trace-id 0a1b2c3d4e5f --hours 24
```

```bash
bl monitor log trace get --trace-id 0a1b2c3d4e5f --resource-id qwen3.6-plus
```

```bash
bl monitor log trace get --trace-id 0a1b2c3d4e5f --output json
```

### `bl monitor log trace list`

| Field              | Value                                                  |
| ------------------ | ------------------------------------------------------ |
| **Name**           | `monitor log trace list`                               |
| **Description**    | List call traces for a model or app                    |
| **Authentication** | Console                                                |
| **Usage**          | `bl monitor log trace list --resource-id <id> [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--hours <hours>`              | number | no       | Hours to look back (default: 1)                          |
| `--start-time <time>`          | string | no       | Range start (ISO date or ms epoch). Overrides --hours.   |
| `--end-time <time>`            | string | no       | Range end (ISO date or ms epoch); default: now           |
| `--resource-id <id>`           | string | yes      | Model name or app ID to query traces for                 |
| `--resource-type <model\|app>` | string | no       | Resource type: model, app (default: model)               |
| `--max-results <n>`            | number | no       | Rows per page (default: 20)                              |
| `--skip <n>`                   | number | no       | Rows to skip (default: 0)                                |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log trace list --resource-id qwen3.6-plus
```

```bash
bl monitor log trace list --resource-id qwen3.6-plus --hours 24 --max-results 50
```

```bash
bl monitor log trace list --resource-id 123456 --resource-type app --output json
```

### `bl monitor log trace stats`

| Field              | Value                                                       |
| ------------------ | ----------------------------------------------------------- |
| **Name**           | `monitor log trace stats`                                   |
| **Description**    | Show per-resource trace statistics (calls, tokens, latency) |
| **Authentication** | Console                                                     |
| **Usage**          | `bl monitor log trace stats [--resource-id <id>] [flags]`   |

#### Flags

| Flag                           | Type   | Required | Description                                               |
| ------------------------------ | ------ | -------- | --------------------------------------------------------- |
| `--hours <hours>`              | number | no       | Hours to look back (default: 1)                           |
| `--start-time <time>`          | string | no       | Range start (ISO date or ms epoch). Overrides --hours.    |
| `--end-time <time>`            | string | no       | Range end (ISO date or ms epoch); default: now            |
| `--resource-id <id>`           | string | no       | Model name(s) or app ID(s), comma-separated; omit for all |
| `--resource-type <model\|app>` | string | no       | Resource type: model, app (default: model)                |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)  |
| `--console-site <site>`        | string | no       | Console site: domestic, international                     |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                     |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                  |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor log trace stats
```

```bash
bl monitor log trace stats --resource-id qwen3.6-plus --hours 24
```

```bash
bl monitor log trace stats --resource-type app --output json
```

### `bl monitor metrics`

| Field              | Value                                                                         |
| ------------------ | ----------------------------------------------------------------------------- |
| **Name**           | `monitor metrics`                                                             |
| **Description**    | Query time-series monitor metrics (RPM/TPM, latency percentiles, token usage) |
| **Authentication** | Console                                                                       |
| **Usage**          | `bl monitor metrics --metric <name>[,<name>...] [flags]`                      |

#### Flags

| Flag                                                                | Type   | Required | Description                                                                     |
| ------------------------------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------- |
| `--days <days>`                                                     | number | no       | Number of days to look back (default: 7)                                        |
| `--start-time <time>`                                               | string | no       | Range start (ISO date or ms epoch); overrides --days                            |
| `--end-time <time>`                                                 | string | no       | Range end (ISO date or ms epoch); default: now                                  |
| `--model <model>`                                                   | string | no       | Model name(s), comma-separated                                                  |
| `--api-key-id <id>`                                                 | string | no       | API key ID(s), comma-separated                                                  |
| `--channel <channel>`                                               | string | no       | Call channel(s), comma-separated                                                |
| `--source <source>`                                                 | string | no       | Call source(s), comma-separated                                                 |
| `--metric <name>[,<name>...]`                                       | string | yes      | Metric name(s), comma-separated; see notes for the full list                    |
| `--agg <sum\|avg\|max\|min\|p50\|p95\|p99\|cumsum\|cumavg\|sum_pm>` | string | no       | Aggregation method applied to every metric (default: sum)                       |
| `--step <seconds>`                                                  | number | no       | Data point interval in seconds: 60, 3600 or 86400 (default: auto by time range) |
| `--console-region <region>`                                         | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                        |
| `--console-site <site>`                                             | string | no       | Console site: domestic, international                                           |
| `--console-switch-agent <uid>`                                      | number | no       | Switch agent UID for delegated access                                           |
| `--workspace-id <id>`                                               | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                        |

#### Notes

- Metrics: model_call_count, model_call_duration, model_first_token_duration, model_generation_duration_per_token, model_call_failed_count, model_call_4xx_count, model_call_5xx_count, model_call_429_count, model_call_data_inspection_failed_count, model_total_amount, model_input_amount, model_output_amount, model_usage, model_tps_per_request, model_cache_hit_percent, model_ptu_token_quota, model_ptu_usage_quota, model_ptu_total_tokens, model_ptu_quota, model_ptu_utilization
- Only real-time (online) inference calls are counted in monitor statistics.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor metrics --metric model_call_count --days 1
```

```bash
bl monitor metrics --metric model_call_duration --agg p99 --model qwen3.6-plus --days 1
```

```bash
bl monitor metrics --metric model_call_count,model_call_failed_count --step 3600 --days 1
```

```bash
bl monitor metrics --metric model_total_amount --output json
```

### `bl monitor models`

| Field              | Value                                                                         |
| ------------------ | ----------------------------------------------------------------------------- |
| **Name**           | `monitor models`                                                              |
| **Description**    | List per-model / per-API-key call statistics with server-side sort and paging |
| **Authentication** | Console                                                                       |
| **Usage**          | `bl monitor models [--model <model>] [--sort-by <field>] [flags]`             |

#### Flags

| Flag                                                                                                                                       | Type   | Required | Description                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--days <days>`                                                                                                                            | number | no       | Number of days to look back (default: 7)                 |
| `--start-time <time>`                                                                                                                      | string | no       | Range start (ISO date or ms epoch); overrides --days     |
| `--end-time <time>`                                                                                                                        | string | no       | Range end (ISO date or ms epoch); default: now           |
| `--model <model>`                                                                                                                          | string | no       | Model name(s), comma-separated                           |
| `--api-key-id <id>`                                                                                                                        | string | no       | API key ID(s), comma-separated                           |
| `--channel <channel>`                                                                                                                      | string | no       | Call channel(s), comma-separated                         |
| `--source <source>`                                                                                                                        | string | no       | Call source(s), comma-separated                          |
| `--sort-by <modelAndWorkspaceId\|callCount\|callSuccessCount\|callFailedCount\|callFailedPercent\|avgCallDuration\|avgFirstTokenDuration>` | string | no       | Sort field (default: callCount)                          |
| `--order <ASC\|DESC>`                                                                                                                      | string | no       | Sort order (default: DESC)                               |
| `--max-results <n>`                                                                                                                        | number | no       | Rows per page, 1-50 (default: 10)                        |
| `--skip <n>`                                                                                                                               | number | no       | Rows to skip (default: 0)                                |
| `--next-token <token>`                                                                                                                     | string | no       | Pagination token from a previous response                |
| `--console-region <region>`                                                                                                                | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`                                                                                                                    | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>`                                                                                                             | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`                                                                                                                      | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Only real-time (online) inference calls are counted in monitor statistics.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor models
```

```bash
bl monitor models --model qwen3.6-plus --days 1
```

```bash
bl monitor models --sort-by callFailedPercent --order DESC
```

```bash
bl monitor models --max-results 50 --output json
```

### `bl monitor overview`

| Field              | Value                                                                         |
| ------------------ | ----------------------------------------------------------------------------- |
| **Name**           | `monitor overview`                                                            |
| **Description**    | Show aggregated model call statistics (calls, failures, latency, token usage) |
| **Authentication** | Console                                                                       |
| **Usage**          | `bl monitor overview [--model <model>] [--days <days>] [flags]`               |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--days <days>`                | number | no       | Number of days to look back (default: 7)                 |
| `--start-time <time>`          | string | no       | Range start (ISO date or ms epoch); overrides --days     |
| `--end-time <time>`            | string | no       | Range end (ISO date or ms epoch); default: now           |
| `--model <model>`              | string | no       | Model name(s), comma-separated                           |
| `--api-key-id <id>`            | string | no       | API key ID(s), comma-separated                           |
| `--channel <channel>`          | string | no       | Call channel(s), comma-separated                         |
| `--source <source>`            | string | no       | Call source(s), comma-separated                          |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Only real-time (online) inference calls are counted in the overview.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor overview
```

```bash
bl monitor overview --days 30
```

```bash
bl monitor overview --model qwen3.6-plus
```

```bash
bl monitor overview --model qwen3.6-plus --api-key-id 12345 --days 7
```

```bash
bl monitor overview --output json
```

### `bl monitor quota check`

| Field              | Value                                              |
| ------------------ | -------------------------------------------------- |
| **Name**           | `monitor quota check`                              |
| **Description**    | Check current usage against rate limits            |
| **Authentication** | Console                                            |
| **Usage**          | `bl monitor quota check [--model <model>] [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--model <model>`              | string | no       | Model name(s), comma-separated                           |
| `--period <minutes>`           | string | no       | Query usage for the last N minutes (default: 2)          |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Examples

```bash
bl monitor quota check
```

```bash
bl monitor quota check --model qwen3.6-plus
```

```bash
bl monitor quota check --period 5
```

```bash
bl monitor quota check --model qwen3.6-plus,qwen-turbo
```

```bash
bl monitor quota check --output json
```

### `bl monitor quota delete`

| Field              | Value                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------- |
| **Name**           | `monitor quota delete`                                                                               |
| **Description**    | Clear all custom rate limits (QPM/TPM) for a model                                                   |
| **Authentication** | API Key                                                                                              |
| **Usage**          | `bl monitor quota delete --model <model>`                                                            |
| **Risk**           | `high`                                                                                               |
| **Risk message**   | This permanently clears all custom QPM/TPM rate limits for the specified model and cannot be undone. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag               | Type   | Required | Description                      |
| ------------------ | ------ | -------- | -------------------------------- |
| `--model <model>`  | string | yes      | Model name (required)            |
| `--yes`            | switch | no       | Confirm this high-risk operation |
| `--api-key <key>`  | string | no       | API key                          |
| `--base-url <url>` | string | no       | API base URL                     |

#### Examples

```bash
bl monitor quota delete --model qwen-plus
```

```bash
bl monitor quota delete --model qwen-plus --dry-run --output json
```

```bash
# Only after explicit user confirmation:
bl monitor quota delete --model qwen-plus --yes
```

### `bl monitor quota history`

| Field              | Value                              |
| ------------------ | ---------------------------------- |
| **Name**           | `monitor quota history`            |
| **Description**    | View quota change history          |
| **Authentication** | Console                            |
| **Usage**          | `bl monitor quota history [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--page <n>`                   | string | no       | Page number (default: 1)                                 |
| `--page-size <n>`              | string | no       | Page size (default: 10)                                  |
| `--model <model>`              | string | no       | Filter by model name                                     |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Examples

```bash
bl monitor quota history
```

```bash
bl monitor quota history --page 2
```

```bash
bl monitor quota history --page-size 20
```

```bash
bl monitor quota history --model qwen-turbo
```

```bash
bl monitor quota history --output json
```

### `bl monitor quota list`

| Field              | Value                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------- |
| **Name**           | `monitor quota list`                                                                     |
| **Description**    | View model rate limits (QPM/TPM, account and workspace level)                            |
| **Authentication** | API Key                                                                                  |
| **Usage**          | `bl monitor quota list [--model <model>] [--name <name>] [--page <n>] [--page-size <n>]` |

#### Flags

| Flag               | Type   | Required | Description                                  |
| ------------------ | ------ | -------- | -------------------------------------------- |
| `--model <model>`  | string | no       | Model name(s), comma-separated (exact match) |
| `--name <name>`    | string | no       | Fuzzy search by model name                   |
| `--page <n>`       | number | no       | Page number (default: 1)                     |
| `--page-size <n>`  | number | no       | Results per page (default: 20)               |
| `--api-key <key>`  | string | no       | API key                                      |
| `--base-url <url>` | string | no       | API base URL                                 |

#### Notes

- Usage-vs-limit pressure checks live in `monitor quota check` (console auth).

#### Examples

```bash
bl monitor quota list
```

```bash
bl monitor quota list --model qwen3-max
```

```bash
bl monitor quota list --model qwen3-max,qwen-plus
```

```bash
bl monitor quota list --name qwen --page-size 50
```

```bash
bl monitor quota list --output json
```

### `bl monitor quota update`

| Field              | Value                                                             |
| ------------------ | ----------------------------------------------------------------- |
| **Name**           | `monitor quota update`                                            |
| **Description**    | Update model rate limits (QPM/TPM)                                |
| **Authentication** | API Key                                                           |
| **Usage**          | `bl monitor quota update --model <model> [--rpm <n>] [--tpm <n>]` |

#### Flags

| Flag               | Type   | Required | Description                   |
| ------------------ | ------ | -------- | ----------------------------- |
| `--model <model>`  | string | yes      | Model name (required)         |
| `--rpm <n>`        | number | no       | Max requests per minute (QPM) |
| `--tpm <n>`        | number | no       | Max tokens per minute (TPM)   |
| `--api-key <key>`  | string | no       | API key                       |
| `--base-url <url>` | string | no       | API base URL                  |

#### Notes

- Fields you omit keep their current values (server-side OVERLAY merge). Clear all custom limits with the "monitor quota delete" command instead.
- Setting TPM without an existing QPM limit is rejected server-side — pass --rpm first or together.

#### Examples

```bash
bl monitor quota update --model qwen-plus --rpm 60 --tpm 100000
```

```bash
bl monitor quota update --model qwen3-max --tpm 500000
```

```bash
bl monitor quota update --model qwen-plus --rpm 60 --output json
```

### `bl monitor summary`

| Field              | Value                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| **Name**           | `monitor summary`                                                                                          |
| **Description**    | Summarize recent model calls: totals, failing models, cause classification, evidence and prioritized todos |
| **Authentication** | Console                                                                                                    |
| **Usage**          | `bl monitor summary [--days <days>] [--depth <quick\|standard\|deep>] [flags]`                             |

#### Flags

| Flag                               | Type   | Required | Description                                                                                                                              |
| ---------------------------------- | ------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--days <days>`                    | number | no       | Number of days to look back (default: 30, max: 31)                                                                                       |
| `--start-time <time>`              | string | no       | Range start (ISO date or ms epoch); overrides --days                                                                                     |
| `--end-time <time>`                | string | no       | Range end (ISO date or ms epoch); default: now                                                                                           |
| `--model <model>`                  | string | no       | Model name(s), comma-separated                                                                                                           |
| `--api-key-id <id>`                | string | no       | API key ID(s), comma-separated                                                                                                           |
| `--channel <channel>`              | string | no       | Call channel(s), comma-separated                                                                                                         |
| `--source <source>`                | string | no       | Call source(s), comma-separated                                                                                                          |
| `--depth <quick\|standard\|deep>`  | string | no       | quick: first layer only; standard: + per-model cause, peaks and cross checks; deep: + log samples and request bodies (default: standard) |
| `--top <n>`                        | number | no       | Failing models to drill into, 1-20 (default: 5)                                                                                          |
| `--sample <n>`                     | number | no       | Failure log samples per model, 0-10 (default: 3). Without --depth this promotes the run to deep; an explicit quick/standard is rejected. |
| `--concurrent <n>`                 | number | no       | Parallel read requests, 1-8 (default: 4)                                                                                                 |
| `--fail-on <none\|warning\|alert>` | string | no       | Exit non-zero after printing the report when a model reaches this level (default: none)                                                  |
| `--out <path>`                     | string | no       | Archive the JSON report to this file; existing files are never overwritten                                                               |
| `--console-region <region>`        | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                                                 |
| `--console-site <site>`            | string | no       | Console site: domestic, international                                                                                                    |
| `--console-switch-agent <uid>`     | number | no       | Switch agent UID for delegated access                                                                                                    |
| `--workspace-id <id>`              | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                                                 |

Not accepted by this command (global flags it opts out of): `--timeout`.

#### Notes

- Read-only: quota increases, alert rules and log/delivery switches are only written into recommendations, never executed.
- Only real-time (online) inference calls are counted. Audit logs reach back at most 168 hours; missing data is reported as unknown, never as zero.
- Classification uses each model's most frequent error code only. Hourly 429 peaks locate the relative peak and may be undersampled; quota pressure is an instantaneous 5-minute value.
- --out archives the same JSON document (also in text mode). Request/response bodies are included only when the platform retained them; review the file before sharing.
- Long read-only flow: with --output text each step is announced on stderr as it runs. The flow is not time-capped and does not accept --timeout; control cost with --depth / --top / --sample / --concurrent.
- --workspace-id binds the whole run: the workspace identity is resolved once and passed to every monitor, log, alert and rate-limit read that accepts it.
- Platform buckets are stamped with the interval end; peak day/hour are reported as the interval start, and the daily peak probe queries whole calendar days.
- Times use the machine's local timezone, like the other monitor/log commands: naive --start-time/--end-time values are local, and periods and peak day/hour carry the same local offset so they line up with the call times shown in logs. Pass an explicit offset (or Z) to pin an absolute window.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When a workspace is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Preflight, polling and follow-up requests share this identity; saved configuration is unchanged.

#### Examples

```bash
bl monitor summary
```

```bash
bl monitor summary --days 7
```

```bash
bl monitor summary --days 30 --depth deep --top 8
```

```bash
bl monitor summary --model qwen3.6-plus --depth quick
```

```bash
bl monitor summary --days 7 --fail-on alert --output json
```
