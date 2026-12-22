# `bl usage` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command               | Authentication                     | Description                                                                                             |
| --------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `bl usage analyze`    | API Key + OpenAPI for live queries | Analyze online model usage using one paid Chat request                                                  |
| `bl usage breakdown`  | AK/SK                              | Query detailed usage breakdown for a single model                                                       |
| `bl usage dimensions` | AK/SK                              | List model-usage filter dimension candidate values                                                      |
| `bl usage free`       | Console                            | [Deprecated] Query account-wide free-tier balances and auto-stop status by model                        |
| `bl usage freetier`   | Console                            | [Deprecated] Enable or disable auto-stop for free-tier models. Enables by default; use --off to disable |
| `bl usage models`     | AK/SK                              | List model usage by model with pagination                                                               |
| `bl usage overview`   | AK/SK                              | Show aggregate model usage for the selected filters                                                     |
| `bl usage stats`      | Console                            | [Deprecated] Query model usage statistics                                                               |
| `bl usage summary`    | Console                            | [Deprecated] Show a unified usage summary: free-tier quota and recent usage overview                    |
| `bl usage trend`      | AK/SK                              | Query a single model-usage metric trend over time                                                       |

## Command details

### `bl usage analyze`

| Field              | Value                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Name**           | `usage analyze`                                                                                                                                                                            |
| **Description**    | Analyze online model usage using one paid Chat request                                                                                                                                     |
| **Authentication** | API Key + OpenAPI for live queries                                                                                                                                                         |
| **Usage**          | `bl usage analyze [--days <n> \| --start <date> --end <date> \| --input <file\|->] [--question <text>] [--analysis-model <model>] [--report <file.html\|file.pdf> [--report-mode <mode>]]` |

#### Flags

| Flag                                                  | Type   | Required | Description                                                                                                                                                 |
| ----------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--report <file.html\|file.pdf>`                      | string | no       | Save a visual report to a new file. Local Chrome or Chromium is required for PDF.                                                                           |
| `--report-mode <direct\|template\|guided>`            | string | no       | With --report, use model layout with checked data references (guided, default), raw HTML (direct), or fixed layout (template)                               |
| `--days <n>`                                          | string | no       | Last 1–31 complete days (UTC+8, default 7), compared with the preceding period                                                                              |
| `--start <YYYY-MM-DD>`                                | string | no       | First day, inclusive                                                                                                                                        |
| `--end <YYYY-MM-DD>`                                  | string | no       | Last day, inclusive                                                                                                                                         |
| `--model <code,...>`                                  | string | no       | Filter queried models, comma-separated                                                                                                                      |
| `--workspace-id <id>`                                 | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                             |
| `--api-key-id <id,...>`                               | string | no       | API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id                                                                  |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>` | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--group-by <workspace\|api-key-id>`                  | string | no       | Break down the trend by anonymized workspace or API key                                                                                                     |
| `--analysis-model <model>`                            | string | no       | Chat model for analysis (default: qwen4-max, independent of the text model)                                                                                 |
| `--question <text>`                                   | string | no       | Question sent to Chat. Do not include secrets.                                                                                                              |
| `--input <file\|->`                                   | string | no       | Reuse query JSON (file or stdin) without OpenAPI reads                                                                                                      |
| `--api-key <key>`                                     | string | no       | API key                                                                                                                                                     |
| `--base-url <url>`                                    | string | no       | API base URL                                                                                                                                                |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Notes

- One Chat request will send aggregated statistics with masked labels and your question to the configured model endpoint. Inference charges may apply.
- With --report, qwen4-max uses thinking. Output is a file receipt and local model alias key. Review model claims against the query.
- The analysis default is independent of default_text_model. JSON findings cite evidence. Suggested checks are not executed.
- Live reads require OpenAPI. --input accepts daily usage overview/models/trend JSON or a bundle with usage, billing, previousUsage and previousBilling. Use complete model lists.

#### Examples

```bash
bl usage analyze --days 7 --dry-run
```

```bash
bl usage analyze --days 7 --question "What changed the most?"
```

```bash
bl usage analyze --input - --output json
```

```bash
bl usage analyze --days 7 --report analysis.html
```

```bash
bl usage analyze --days 7 --report analysis.html --report-mode direct
```

```bash
bl usage analyze --days 7 --report analysis.pdf --report-mode template
```

### `bl usage breakdown`

| Field              | Value                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `usage breakdown`                                                                                                                                                         |
| **Description**    | Query detailed usage breakdown for a single model                                                                                                                         |
| **Authentication** | AK/SK                                                                                                                                                                     |
| **Usage**          | `bl usage breakdown --model <code> [--section <section>] [--group-by <dimension>] [--metric <metric>] [--context-length <value>] [--quantity-unit <value>] [query flags]` |

#### Flags

| Flag                                                                                                                                          | Type   | Required | Description                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--model <code>`                                                                                                                              | string | yes      | Single model code. Discover via: usage dimensions --dimension model                                                                                                               |
| `--section <summary\|model-usage\|tool-usage\|call-count\|all>`                                                                               | string | no       | Output section (default: all)                                                                                                                                                     |
| `--context-length <value>`                                                                                                                    | string | no       | CONTEXT_LENGTH filter for model-usage section                                                                                                                                     |
| `--quantity-unit <value>`                                                                                                                     | string | no       | QUANTITY_UNIT filter for tool-usage section                                                                                                                                       |
| `--metric <call-count\|token\|image-count\|media-duration\|speech-synthesis-character\|voice-replica-count\|tool-call-count\|pdf-page-count>` | string | no       | Applies to the matching section. Model usage follows the first populated overview metric (fallback: token). Use call-count for calls, tool-call-count or pdf-page-count for tools |
| `--group-by <amount-type\|api-key-id\|workspace\|business-region\|service-site>`                                                              | string | no       | Group model, tool and call-count trends (default: amount-type)                                                                                                                    |
| `--days <n>`                                                                                                                                  | string | no       | Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity                                                                            |
| `--start <time>`                                                                                                                              | string | no       | Range start (format matches --granularity)                                                                                                                                        |
| `--end <time>`                                                                                                                                | string | no       | Range end (format matches --granularity)                                                                                                                                          |
| `--granularity <minute\|hour\|day\|month>`                                                                                                    | string | no       | Time granularity (default: day)                                                                                                                                                   |
| `--api-key-id <id,...>`                                                                                                                       | string | no       | API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id                                                                                        |
| `--inference-type <online\|batch>`                                                                                                            | string | no       | Inference type: online (default) or batch (offline file inference)                                                                                                                |
| `--business-region <code,...>`                                                                                                                | string | no       | Business region filter. Discover via: usage dimensions --dimension business-region                                                                                                |
| `--service-site <code,...>`                                                                                                                   | string | no       | Service site filter. Discover via: usage dimensions --dimension service-site                                                                                                      |
| `--call-source <code,...>`                                                                                                                    | string | no       | Call source filter. Discover via: usage dimensions --dimension call-source                                                                                                        |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`                                                                                         | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou                       |
| `--workspace-id <id>`                                                                                                                         | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                                                   |
| `--access-key-id <key>`                                                                                                                       | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                                                    |
| `--access-key-secret <key>`                                                                                                                   | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                                            |
| `--security-token <token>`                                                                                                                    | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                                              |

#### Examples

```bash
bl usage breakdown --model '<model-code>' --days 7
```

```bash
bl usage breakdown --model '<model-code>' --section call-count --group-by workspace
```

```bash
bl usage breakdown --model '<model-code>' --section model-usage --context-length '<value>' --metric token
```

```bash
bl usage breakdown --model '<model-code>' --section tool-usage --quantity-unit '<value>' --output json
```

### `bl usage dimensions`

| Field              | Value                                                                       |
| ------------------ | --------------------------------------------------------------------------- |
| **Name**           | `usage dimensions`                                                          |
| **Description**    | List model-usage filter dimension candidate values                          |
| **Authentication** | AK/SK                                                                       |
| **Usage**          | `bl usage dimensions --dimension <code> [--model <code,...>] [query flags]` |

#### Flags

| Flag                                                                                                                                                    | Type   | Required | Description                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--dimension <api-key-id\|model\|workspace\|business-region\|service-site\|call-source\|inference-type\|model-category\|context-length\|quantity-unit>` | string | yes      | Dimension to list candidate values for                                                                                                                      |
| `--model <code,...>`                                                                                                                                    | string | no       | Optional model filter (useful for context-length / quantity-unit)                                                                                           |
| `--days <n>`                                                                                                                                            | string | no       | Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity                                                      |
| `--start <time>`                                                                                                                                        | string | no       | Range start (format matches --granularity)                                                                                                                  |
| `--end <time>`                                                                                                                                          | string | no       | Range end (format matches --granularity)                                                                                                                    |
| `--granularity <minute\|hour\|day\|month>`                                                                                                              | string | no       | Time granularity (default: day)                                                                                                                             |
| `--api-key-id <id,...>`                                                                                                                                 | string | no       | API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id                                                                  |
| `--inference-type <online\|batch>`                                                                                                                      | string | no       | Inference type: online (default) or batch (offline file inference)                                                                                          |
| `--business-region <code,...>`                                                                                                                          | string | no       | Business region filter. Discover via: usage dimensions --dimension business-region                                                                          |
| `--service-site <code,...>`                                                                                                                             | string | no       | Service site filter. Discover via: usage dimensions --dimension service-site                                                                                |
| `--call-source <code,...>`                                                                                                                              | string | no       | Call source filter. Discover via: usage dimensions --dimension call-source                                                                                  |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`                                                                                                   | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                                                                                                                   | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                             |
| `--access-key-id <key>`                                                                                                                                 | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                                                                                                                             | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                                                                                                                              | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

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

| Field              | Value                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------- |
| **Name**           | `usage free`                                                                                |
| **Description**    | [Deprecated] Query account-wide free-tier balances and auto-stop status by model            |
| **Authentication** | Console                                                                                     |
| **Usage**          | `bl usage free [--model <model>[,model2,...]] [--expiring <days>] [--sort <field>] [--all]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--model <model>`              | string | no       | Model name(s) to query, comma-separated for multiple     |
| `--expiring <days>`            | string | no       | Only show quotas expiring within N days                  |
| `--sort <remaining\|expires>`  | string | no       | Sort by remaining percentage or expiry date, ascending   |
| `--all`                        | switch | no       | Show all matching rows in text output                    |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Deprecated. Use bl benefit free-tier.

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

| Field              | Value                                                                                                                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `usage freetier`                                                                                                                                                                                                        |
| **Description**    | [Deprecated] Enable or disable auto-stop for free-tier models. Enables by default; use --off to disable                                                                                                                 |
| **Authentication** | Console                                                                                                                                                                                                                 |
| **Usage**          | `bl usage freetier <--model <model>[,model2,...] \| --all> [--off] [flags]`                                                                                                                                             |
| **Risk**           | `high`                                                                                                                                                                                                                  |
| **Risk message**   | This changes free-tier auto-stop for the current Console account across workspaces. Enabling it makes calls fail once free quota is exhausted; disabling it allows pay-as-you-go charges after free quota is exhausted. |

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

- Deprecated. Use bl benefit free-tier free-quota-only with --on or --off.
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

### `bl usage models`

| Field              | Value                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `usage models`                                                                                                        |
| **Description**    | List model usage by model with pagination                                                                             |
| **Authentication** | AK/SK                                                                                                                 |
| **Usage**          | `bl usage models [--model <code,...>] [--model-category <category,...>] [--page <n>] [--page-size <n>] [query flags]` |

#### Flags

| Flag                                                  | Type   | Required | Description                                                                                                                                                 |
| ----------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--model <code,...>`                                  | string | no       | Model code(s), comma-separated                                                                                                                              |
| `--days <n>`                                          | string | no       | Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity                                                      |
| `--start <time>`                                      | string | no       | Range start (format matches --granularity)                                                                                                                  |
| `--end <time>`                                        | string | no       | Range end (format matches --granularity)                                                                                                                    |
| `--granularity <minute\|hour\|day\|month>`            | string | no       | Time granularity (default: day)                                                                                                                             |
| `--api-key-id <id,...>`                               | string | no       | API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id                                                                  |
| `--inference-type <online\|batch>`                    | string | no       | Inference type: online (default) or batch (offline file inference)                                                                                          |
| `--business-region <code,...>`                        | string | no       | Business region filter. Discover via: usage dimensions --dimension business-region                                                                          |
| `--service-site <code,...>`                           | string | no       | Service site filter. Discover via: usage dimensions --dimension service-site                                                                                |
| `--call-source <code,...>`                            | string | no       | Call source filter. Discover via: usage dimensions --dimension call-source                                                                                  |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>` | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                 | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                             |
| `--model-category <category,...>`                     | string | no       | Model category filter (maps to MODEL_CATEGORY)                                                                                                              |
| `--page <n>`                                          | number | no       | Page number, starting at 1 (default: 1)                                                                                                                     |
| `--page-size <n>`                                     | number | no       | Rows per page (default: 20, max: 50)                                                                                                                        |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Examples

```bash
bl usage models --model qwen-plus
```

```bash
bl usage models --days 7 --model-category Text --page-size 20
```

```bash
bl usage models --page 2 --page-size 10 --output json
```

### `bl usage overview`

| Field              | Value                                                  |
| ------------------ | ------------------------------------------------------ |
| **Name**           | `usage overview`                                       |
| **Description**    | Show aggregate model usage for the selected filters    |
| **Authentication** | AK/SK                                                  |
| **Usage**          | `bl usage overview [--model <code,...>] [query flags]` |

#### Flags

| Flag                                                  | Type   | Required | Description                                                                                                                                                 |
| ----------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--model <code,...>`                                  | string | no       | Model code(s), comma-separated                                                                                                                              |
| `--days <n>`                                          | string | no       | Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity                                                      |
| `--start <time>`                                      | string | no       | Range start (format matches --granularity)                                                                                                                  |
| `--end <time>`                                        | string | no       | Range end (format matches --granularity)                                                                                                                    |
| `--granularity <minute\|hour\|day\|month>`            | string | no       | Time granularity (default: day)                                                                                                                             |
| `--api-key-id <id,...>`                               | string | no       | API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id                                                                  |
| `--inference-type <online\|batch>`                    | string | no       | Inference type: online (default) or batch (offline file inference)                                                                                          |
| `--business-region <code,...>`                        | string | no       | Business region filter. Discover via: usage dimensions --dimension business-region                                                                          |
| `--service-site <code,...>`                           | string | no       | Service site filter. Discover via: usage dimensions --dimension service-site                                                                                |
| `--call-source <code,...>`                            | string | no       | Call source filter. Discover via: usage dimensions --dimension call-source                                                                                  |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>` | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                 | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                             |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Examples

```bash
bl usage overview
```

```bash
bl usage overview --days 7 --model qwen-plus
```

```bash
bl usage overview --workspace-id '<workspace-id>' --output json
```

### `bl usage stats`

| Field              | Value                                                      |
| ------------------ | ---------------------------------------------------------- |
| **Name**           | `usage stats`                                              |
| **Description**    | [Deprecated] Query model usage statistics                  |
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

#### Notes

- Deprecated. Use bl usage overview for totals or bl usage models for rows. Pass --workspace-id to retain scope.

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

| Field              | Value                                                                                |
| ------------------ | ------------------------------------------------------------------------------------ |
| **Name**           | `usage summary`                                                                      |
| **Description**    | [Deprecated] Show a unified usage summary: free-tier quota and recent usage overview |
| **Authentication** | Console                                                                              |
| **Usage**          | `bl usage summary [--days <days>] [flags]`                                           |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--days <days>`                | string | no       | Number of days for the usage overview (default: 7)       |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Deprecated. Use bl benefit free-tier for quota and bl usage overview --workspace-id <id> for usage.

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

### `bl usage trend`

| Field              | Value                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| **Name**           | `usage trend`                                                                                    |
| **Description**    | Query a single model-usage metric trend over time                                                |
| **Authentication** | AK/SK                                                                                            |
| **Usage**          | `bl usage trend [--model <code,...>] [--metric <metric>] [--group-by <dimension>] [query flags]` |

#### Flags

| Flag                                                                                                                                          | Type   | Required | Description                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--metric <call-count\|token\|image-count\|media-duration\|speech-synthesis-character\|voice-replica-count\|tool-call-count\|pdf-page-count>` | string | no       | Metric to trend. Defaults to call-count for online inference and the first available metric other than call count for batch. An empty selection returns an empty trend. |
| `--group-by <model\|api-key-id\|workspace\|business-region\|service-site>`                                                                    | string | no       | Group trends at any time granularity (default: model)                                                                                                                   |
| `--model <code,...>`                                                                                                                          | string | no       | Model code filter                                                                                                                                                       |
| `--days <n>`                                                                                                                                  | string | no       | Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity                                                                  |
| `--start <time>`                                                                                                                              | string | no       | Range start (format matches --granularity)                                                                                                                              |
| `--end <time>`                                                                                                                                | string | no       | Range end (format matches --granularity)                                                                                                                                |
| `--granularity <minute\|hour\|day\|month>`                                                                                                    | string | no       | Time granularity (default: day)                                                                                                                                         |
| `--api-key-id <id,...>`                                                                                                                       | string | no       | API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id                                                                              |
| `--inference-type <online\|batch>`                                                                                                            | string | no       | Inference type: online (default) or batch (offline file inference)                                                                                                      |
| `--business-region <code,...>`                                                                                                                | string | no       | Business region filter. Discover via: usage dimensions --dimension business-region                                                                                      |
| `--service-site <code,...>`                                                                                                                   | string | no       | Service site filter. Discover via: usage dimensions --dimension service-site                                                                                            |
| `--call-source <code,...>`                                                                                                                    | string | no       | Call source filter. Discover via: usage dimensions --dimension call-source                                                                                              |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`                                                                                         | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou             |
| `--workspace-id <id>`                                                                                                                         | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                                         |
| `--access-key-id <key>`                                                                                                                       | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                                          |
| `--access-key-secret <key>`                                                                                                                   | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                                  |
| `--security-token <token>`                                                                                                                    | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                                    |

#### Examples

```bash
bl usage trend --days 7 --metric token --group-by model
```

```bash
bl usage trend --granularity hour --days 1 --group-by workspace
```

```bash
bl usage trend --start 2026-09-01 --end 2026-09-07 --metric call-count
```

```bash
bl usage trend --output json
```
