# `bl usage` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                | Authentication | Description                                                                                |
| ---------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| `bl usage coding-plan` | Console        | Show Coding Plan quota usage                                                               |
| `bl usage detail`      | AK/SK          | Query detailed usage breakdown for a single model                                          |
| `bl usage dimensions`  | AK/SK          | List model-usage filter dimension candidate values                                         |
| `bl usage free`        | Console        | Query free-tier quota for models (all models if --model is omitted)                        |
| `bl usage freetier`    | Console        | Enable or disable auto-stop for free-tier models. Enables by default; use --off to disable |
| `bl usage stats`       | AK/SK          | Query model usage overview and optional per-model details                                  |
| `bl usage summary`     | AK/SK          | Show free-tier quota and recent model usage overview                                       |
| `bl usage token-plan`  | Console        | Show Token Plan quota usage                                                                |
| `bl usage trend`       | AK/SK          | Query a single model-usage metric trend over time                                          |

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

### `bl usage detail`

| Field              | Value                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `usage detail`                                                                                                            |
| **Description**    | Query detailed usage breakdown for a single model                                                                         |
| **Authentication** | AK/SK                                                                                                                     |
| **Usage**          | `bl usage detail --model <code> [--section <section>] [--context-length <value>] [--quantity-unit <value>] [query flags]` |

#### Flags

| Flag                                                                          | Type   | Required | Description                                                                                                         |
| ----------------------------------------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `--model <code>`                                                              | string | yes      | Single model code. Discover via: usage dimensions --dimension model                                                 |
| `--section <summary\|model-usage\|tool-usage\|call-count\|all>`               | string | no       | Output section (default: all)                                                                                       |
| `--context-length <value>`                                                    | string | no       | CONTEXT_LENGTH filter for model-usage section                                                                       |
| `--quantity-unit <value>`                                                     | string | no       | QUANTITY_UNIT filter for tool-usage section                                                                         |
| `--metric <metric>`                                                           | string | no       | Trend metric override for model-usage / tool-usage                                                                  |
| `--group-by <amount-type\|api-key\|workspace\|business-region\|service-site>` | string | no       | Detail grouping (default: amount-type)                                                                              |
| `--days <n>`                                                                  | string | no       | Look-back window in days (default: 7). Mutually exclusive with --start/--end                                        |
| `--start <time>`                                                              | string | no       | Range start (format matches --granularity)                                                                          |
| `--end <time>`                                                                | string | no       | Range end (format matches --granularity)                                                                            |
| `--granularity <minute\|hour\|day\|month>`                                    | string | no       | Time granularity (default: day)                                                                                     |
| `--api-key-id <id,...>`                                                       | string | no       | API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id                          |
| `--inference-type <online\|batch>`                                            | string | no       | Inference type filter (default: online). Use online or batch                                                        |
| `--business-region <code,...>`                                                | string | no       | Business region filter. Discover via: usage dimensions --dimension business-region                                  |
| `--service-site <code,...>`                                                   | string | no       | Service site filter. Discover via: usage dimensions --dimension service-site                                        |
| `--call-source <code,...>`                                                    | string | no       | Call source filter. Discover via: usage dimensions --dimension call-source                                          |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`                         | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Pre-release: set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                                         | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                     |
| `--access-key-id <key>`                                                       | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                      |
| `--access-key-secret <key>`                                                   | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                              |
| `--security-token <token>`                                                    | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                |

#### Examples

```bash
bl usage detail --model '<model-code>' --days 7
```

```bash
bl usage detail --model '<model-code>' --section model-usage --context-length '<value>' --metric token
```

```bash
bl usage detail --model '<model-code>' --section tool-usage --quantity-unit '<value>' --output json
```

### `bl usage dimensions`

| Field              | Value                                                  |
| ------------------ | ------------------------------------------------------ |
| **Name**           | `usage dimensions`                                     |
| **Description**    | List model-usage filter dimension candidate values     |
| **Authentication** | AK/SK                                                  |
| **Usage**          | `bl usage dimensions --dimension <code> [query flags]` |

#### Flags

| Flag                                                                                                                                                    | Type   | Required | Description                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `--dimension <api-key-id\|model\|workspace\|business-region\|service-site\|call-source\|inference-type\|model-category\|context-length\|quantity-unit>` | string | yes      | Dimension to list candidate values for                                                                              |
| `--model <code,...>`                                                                                                                                    | string | no       | Optional model filter (useful for context-length / quantity-unit)                                                   |
| `--days <n>`                                                                                                                                            | string | no       | Look-back window in days (default: 7). Mutually exclusive with --start/--end                                        |
| `--start <time>`                                                                                                                                        | string | no       | Range start (format matches --granularity)                                                                          |
| `--end <time>`                                                                                                                                          | string | no       | Range end (format matches --granularity)                                                                            |
| `--granularity <minute\|hour\|day\|month>`                                                                                                              | string | no       | Time granularity (default: day)                                                                                     |
| `--api-key-id <id,...>`                                                                                                                                 | string | no       | API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id                          |
| `--inference-type <online\|batch>`                                                                                                                      | string | no       | Inference type filter (default: online). Use online or batch                                                        |
| `--business-region <code,...>`                                                                                                                          | string | no       | Business region filter. Discover via: usage dimensions --dimension business-region                                  |
| `--service-site <code,...>`                                                                                                                             | string | no       | Service site filter. Discover via: usage dimensions --dimension service-site                                        |
| `--call-source <code,...>`                                                                                                                              | string | no       | Call source filter. Discover via: usage dimensions --dimension call-source                                          |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`                                                                                                   | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Pre-release: set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                                                                                                                   | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                     |
| `--access-key-id <key>`                                                                                                                                 | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                      |
| `--access-key-secret <key>`                                                                                                                             | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                              |
| `--security-token <token>`                                                                                                                              | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                |

#### Examples

```bash
bl usage dimensions --dimension api-key-id --days 7
```

```bash
bl usage dimensions --dimension model --days 7
```

```bash
bl usage dimensions --dimension context-length --model '<model-code>' --days 7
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

| Field              | Value                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| **Name**           | `usage stats`                                                                                              |
| **Description**    | Query model usage overview and optional per-model details                                                  |
| **Authentication** | AK/SK                                                                                                      |
| **Usage**          | `bl usage stats [--model <code,...>] [--details] [--max-results <n>] [--next-token <token>] [query flags]` |

#### Flags

| Flag                                                  | Type   | Required | Description                                                                                                         |
| ----------------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `--model <code,...>`                                  | string | no       | Model code(s), comma-separated. When set, returns per-model details                                                 |
| `--type <type>`                                       | string | no       | Model category filter (maps to MODEL_CATEGORY)                                                                      |
| `--details`                                           | switch | no       | Show per-model detail rows for the current filters                                                                  |
| `--max-results <n>`                                   | string | no       | Page size for detail list (default: 20)                                                                             |
| `--next-token <token>`                                | string | no       | Continuation token from a previous detail page                                                                      |
| `--days <n>`                                          | string | no       | Look-back window in days (default: 7). Mutually exclusive with --start/--end                                        |
| `--start <time>`                                      | string | no       | Range start (format matches --granularity)                                                                          |
| `--end <time>`                                        | string | no       | Range end (format matches --granularity)                                                                            |
| `--granularity <minute\|hour\|day\|month>`            | string | no       | Time granularity (default: day)                                                                                     |
| `--api-key-id <id,...>`                               | string | no       | API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id                          |
| `--inference-type <online\|batch>`                    | string | no       | Inference type filter (default: online). Use online or batch                                                        |
| `--business-region <code,...>`                        | string | no       | Business region filter. Discover via: usage dimensions --dimension business-region                                  |
| `--service-site <code,...>`                           | string | no       | Service site filter. Discover via: usage dimensions --dimension service-site                                        |
| `--call-source <code,...>`                            | string | no       | Call source filter. Discover via: usage dimensions --dimension call-source                                          |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>` | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Pre-release: set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                 | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                     |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                      |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                              |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                |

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
bl usage stats --details --max-results 20
```

```bash
bl usage stats --details --next-token '<token>'
```

```bash
bl usage stats --workspace-id '<workspace-id>' --api-key-id '<id>' --details --output json
```

### `bl usage summary`

| Field              | Value                                                |
| ------------------ | ---------------------------------------------------- |
| **Name**           | `usage summary`                                      |
| **Description**    | Show free-tier quota and recent model usage overview |
| **Authentication** | AK/SK                                                |
| **Usage**          | `bl usage summary [query flags]`                     |

#### Flags

| Flag                                                  | Type   | Required | Description                                                                                                         |
| ----------------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `--days <n>`                                          | string | no       | Look-back window in days (default: 7). Mutually exclusive with --start/--end                                        |
| `--start <time>`                                      | string | no       | Range start (format matches --granularity)                                                                          |
| `--end <time>`                                        | string | no       | Range end (format matches --granularity)                                                                            |
| `--granularity <minute\|hour\|day\|month>`            | string | no       | Time granularity (default: day)                                                                                     |
| `--api-key-id <id,...>`                               | string | no       | API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id                          |
| `--inference-type <online\|batch>`                    | string | no       | Inference type filter (default: online). Use online or batch                                                        |
| `--business-region <code,...>`                        | string | no       | Business region filter. Discover via: usage dimensions --dimension business-region                                  |
| `--service-site <code,...>`                           | string | no       | Service site filter. Discover via: usage dimensions --dimension service-site                                        |
| `--call-source <code,...>`                            | string | no       | Call source filter. Discover via: usage dimensions --dimension call-source                                          |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>` | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Pre-release: set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                      |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                              |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                |
| `--console-region <region>`                           | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                            |
| `--console-site <site>`                               | string | no       | Console site: domestic, international                                                                               |
| `--console-switch-agent <uid>`                        | number | no       | Switch agent UID for delegated access                                                                               |
| `--workspace-id <id>`                                 | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                            |

#### Examples

```bash
bl usage summary
```

```bash
bl usage summary --days 30
```

```bash
bl usage summary --workspace-id '<workspace-id>'
```

```bash
bl usage summary --output json
```

### `bl usage token-plan`

| Field              | Value                         |
| ------------------ | ----------------------------- |
| **Name**           | `usage token-plan`            |
| **Description**    | Show Token Plan quota usage   |
| **Authentication** | Console                       |
| **Usage**          | `bl usage token-plan [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Examples

```bash
bl usage token-plan
```

```bash
bl usage token-plan --output json
```

### `bl usage trend`

| Field              | Value                                                                       |
| ------------------ | --------------------------------------------------------------------------- |
| **Name**           | `usage trend`                                                               |
| **Description**    | Query a single model-usage metric trend over time                           |
| **Authentication** | AK/SK                                                                       |
| **Usage**          | `bl usage trend [--metric <metric>] [--group-by <dimension>] [query flags]` |

#### Flags

| Flag                                                                                                                                          | Type   | Required | Description                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `--metric <call-count\|token\|image-count\|media-duration\|speech-synthesis-character\|voice-replica-count\|tool-call-count\|pdf-page-count>` | string | no       | Metric to trend (default: call-count)                                                                               |
| `--group-by <model\|api-key\|workspace\|business-region\|service-site>`                                                                       | string | no       | Group dimension for day/month trends (default: model)                                                               |
| `--model <code,...>`                                                                                                                          | string | no       | Model code filter                                                                                                   |
| `--days <n>`                                                                                                                                  | string | no       | Look-back window in days (default: 7). Mutually exclusive with --start/--end                                        |
| `--start <time>`                                                                                                                              | string | no       | Range start (format matches --granularity)                                                                          |
| `--end <time>`                                                                                                                                | string | no       | Range end (format matches --granularity)                                                                            |
| `--granularity <minute\|hour\|day\|month>`                                                                                                    | string | no       | Time granularity (default: day)                                                                                     |
| `--api-key-id <id,...>`                                                                                                                       | string | no       | API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id                          |
| `--inference-type <online\|batch>`                                                                                                            | string | no       | Inference type filter (default: online). Use online or batch                                                        |
| `--business-region <code,...>`                                                                                                                | string | no       | Business region filter. Discover via: usage dimensions --dimension business-region                                  |
| `--service-site <code,...>`                                                                                                                   | string | no       | Service site filter. Discover via: usage dimensions --dimension service-site                                        |
| `--call-source <code,...>`                                                                                                                    | string | no       | Call source filter. Discover via: usage dimensions --dimension call-source                                          |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`                                                                                         | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Pre-release: set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                                                                                                         | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                     |
| `--access-key-id <key>`                                                                                                                       | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                      |
| `--access-key-secret <key>`                                                                                                                   | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                              |
| `--security-token <token>`                                                                                                                    | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                |

#### Examples

```bash
bl usage trend --days 7 --metric token --group-by model
```

```bash
bl usage trend --start 2026-09-01 --end 2026-09-07 --metric call-count
```

```bash
bl usage trend --output json
```
