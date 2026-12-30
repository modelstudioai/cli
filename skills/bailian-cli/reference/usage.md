# `bl usage` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                | Authentication | Description                                                                                |
| ---------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| `bl usage coding-plan` | Console        | Show Coding Plan quota usage                                                               |
| `bl usage free`        | Console        | Query free-tier quota for models (all models if --model is omitted)                        |
| `bl usage freetier`    | Console        | Enable or disable auto-stop for free-tier models. Enables by default; use --off to disable |
| `bl usage stats`       | Console        | Query model usage statistics                                                               |
| `bl usage summary`     | Console        | Show a unified usage summary: free-tier quota and recent usage overview                    |
| `bl usage token-plan`  | Console        | Show personal Token Plan quota usage and promotional Credits                               |

## Command details

### `bl usage coding-plan`

| Field              | Value                          |
| ------------------ | ------------------------------ |
| **Name**           | `usage coding-plan`            |
| **Description**    | Show Coding Plan quota usage   |
| **Authentication** | Console                        |
| **Usage**          | `bl usage coding-plan [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Examples

```bash
bl usage coding-plan
```

```bash
bl usage coding-plan --output json
```

### `bl usage free`

| Field              | Value                                                               |
| ------------------ | ------------------------------------------------------------------- |
| **Name**           | `usage free`                                                        |
| **Description**    | Query free-tier quota for models (all models if --model is omitted) |
| **Authentication** | Console                                                             |
| **Usage**          | `bl usage free [--model <model>[,model2,...]] [flags]`              |

#### Flags

| Flag                           | Type   | Required | Description                                                               |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------------- |
| `--model <model>`              | string | no       | Model name(s) to query, comma-separated for multiple; omit for all models |
| `--expiring <days>`            | string | no       | Only show quotas expiring within N days                                   |
| `--sort <remaining\|expires>`  | string | no       | Sort by: remaining (ascending), expires (ascending)                       |
| `--all`                        | switch | no       | Show all models instead of the top rows                                   |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                  |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                     |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                     |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                  |

#### Examples

```bash
bl usage free
```

```bash
bl usage free --model qwen3-max
```

```bash
bl usage free --model qwen3-max,qwen-turbo
```

```bash
bl usage free --expiring 30
```

```bash
bl usage free --sort remaining
```

```bash
bl usage free --all
```

```bash
bl usage free --model qwen-turbo --output json
```

```bash
bl usage free --model qwen3-max --console-region cn-beijing
```

### `bl usage freetier`

| Field              | Value                                                                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `usage freetier`                                                                                                                                                      |
| **Description**    | Enable or disable auto-stop for free-tier models. Enables by default; use --off to disable                                                                            |
| **Authentication** | Console                                                                                                                                                               |
| **Usage**          | `bl usage freetier <--model <model>[,model2,...] \| --all> [--off] [flags]`                                                                                           |
| **Risk**           | `high`                                                                                                                                                                |
| **Risk message**   | This changes free-tier auto-stop. Enabling it makes calls fail once free quota is exhausted; disabling it allows pay-as-you-go charges after free quota is exhausted. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--model <model>`              | string | no       | Model name(s), comma-separated for multiple              |
| `--all`                        | switch | no       | Apply to all free-tier models                            |
| `--on`                         | switch | no       | Enable auto-stop (default behavior)                      |
| `--off`                        | switch | no       | Disable auto-stop                                        |
| `--yes`                        | switch | no       | Confirm this high-risk operation                         |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Requires `--yes` (exit code 7 / requires_confirmation without it). Applies to both enabling and disabling auto-stop.

#### Examples

```bash
# Only after explicit user confirmation:
bl usage freetier --model qwen3-max --yes
```

```bash
# Only after explicit user confirmation:
bl usage freetier --model qwen3-max,qwen-turbo --yes
```

```bash
# Only after explicit user confirmation:
bl usage freetier --all --yes
```

```bash
# Only after explicit user confirmation:
bl usage freetier --on --model qwen3-max --yes
```

```bash
# Only after explicit user confirmation:
bl usage freetier --off --model qwen3-max --yes
```

```bash
# Only after explicit user confirmation:
bl usage freetier --off --all --yes
```

### `bl usage stats`

| Field              | Value                                                      |
| ------------------ | ---------------------------------------------------------- |
| **Name**           | `usage stats`                                              |
| **Description**    | Query model usage statistics                               |
| **Authentication** | Console                                                    |
| **Usage**          | `bl usage stats [--model <model>] [--days <days>] [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--model <model>`              | string | no       | Model name(s), comma-separated; omit for overview        |
| `--days <days>`                | string | no       | Number of days (default: 7)                              |
| `--type <type>`                | string | no       | Model type: Text, Vision, Multimodal, Audio, Embedding   |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Examples

```bash
bl usage stats
```

```bash
bl usage stats --days 30
```

```bash
bl usage stats --model qwen-turbo
```

```bash
bl usage stats --model qwen-turbo --days 7
```

```bash
bl usage stats --model qwen3.6-plus,deepseek-v4-pro
```

```bash
bl usage stats --type Text --days 14
```

```bash
bl usage stats --output json
```

### `bl usage summary`

| Field              | Value                                                                   |
| ------------------ | ----------------------------------------------------------------------- |
| **Name**           | `usage summary`                                                         |
| **Description**    | Show a unified usage summary: free-tier quota and recent usage overview |
| **Authentication** | Console                                                                 |
| **Usage**          | `bl usage summary [--days <days>] [flags]`                              |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--days <days>`                | string | no       | Number of days for the usage overview (default: 7)       |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Examples

```bash
bl usage summary
```

```bash
bl usage summary --days 30
```

```bash
bl usage summary --output json
```

### `bl usage token-plan`

| Field              | Value                                                        |
| ------------------ | ------------------------------------------------------------ |
| **Name**           | `usage token-plan`                                           |
| **Description**    | Show personal Token Plan quota usage and promotional Credits |
| **Authentication** | Console                                                      |
| **Usage**          | `bl usage token-plan [flags]`                                |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Quota windows use ratios. Promotional balances use Credits. When promoStatus is reported, promoRemainingCredits is the balance. Missing data does not mean zero.

#### Examples

```bash
bl usage token-plan
```

```bash
bl usage token-plan --output json
```
