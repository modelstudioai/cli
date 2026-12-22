# `bl billing` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                  | Authentication                     | Description                                                                  |
| ------------------------ | ---------------------------------- | ---------------------------------------------------------------------------- |
| `bl billing analyze`     | API Key + OpenAPI for live queries | Analyze postpaid bills with online usage using one paid Chat request         |
| `bl billing breakdown`   | AK/SK                              | Query fee composition for a single model (origin → discounts → payable)      |
| `bl billing details`     | AK/SK                              | Query paginated billing detail rows                                          |
| `bl billing dimensions`  | AK/SK                              | List billing filter dimension candidate values                               |
| `bl billing export`      | AK/SK                              | Export all matching billing details to a file, or submit with --async        |
| `bl billing export get`  | AK/SK                              | Check an existing billing export, or wait and download it with --output-file |
| `bl billing export list` | AK/SK                              | List recent billing detail exports                                           |
| `bl billing overview`    | AK/SK                              | Query billing overview totals and grouped amounts                            |
| `bl billing trend`       | AK/SK                              | Query billing amount trends over time                                        |

## Command details

### `bl billing analyze`

| Field              | Value                                                                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `billing analyze`                                                                                                                                                                            |
| **Description**    | Analyze postpaid bills with online usage using one paid Chat request                                                                                                                         |
| **Authentication** | API Key + OpenAPI for live queries                                                                                                                                                           |
| **Usage**          | `bl billing analyze [--days <n> \| --start <date> --end <date> \| --input <file\|->] [--question <text>] [--analysis-model <model>] [--report <file.html\|file.pdf> [--report-mode <mode>]]` |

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
| `--budget <amount>`                                   | number | no       | Budget in the bill currency for this period                                                                                                                 |
| `--api-key <key>`                                     | string | no       | API key                                                                                                                                                     |
| `--base-url <url>`                                    | string | no       | API base URL                                                                                                                                                |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Notes

- One Chat request will send aggregated statistics with masked labels and your question to the configured model endpoint. Inference charges may apply.
- With --report, qwen4-max uses thinking. Output is a file receipt and local model alias key. Review model claims against the query.
- The analysis default is independent of default_text_model. JSON findings cite evidence. Suggested checks are not executed.
- Live reads require OpenAPI. --input accepts daily billing overview/trend JSON or a bundle with usage, billing, previousUsage and previousBilling. Use complete model lists.

#### Examples

```bash
bl billing analyze --days 7 --dry-run
```

```bash
bl billing analyze --days 7 --question "What changed the most?"
```

```bash
bl billing analyze --input - --output json
```

```bash
bl billing analyze --days 7 --report analysis.html
```

```bash
bl billing analyze --days 7 --report analysis.html --report-mode direct
```

```bash
bl billing analyze --days 7 --report analysis.pdf --report-mode template
```

### `bl billing breakdown`

| Field              | Value                                                                   |
| ------------------ | ----------------------------------------------------------------------- |
| **Name**           | `billing breakdown`                                                     |
| **Description**    | Query fee composition for a single model (origin → discounts → payable) |
| **Authentication** | AK/SK                                                                   |
| **Usage**          | `bl billing breakdown --model <code> [--currency <code>] [query flags]` |

#### Flags

| Flag                                                  | Type   | Required | Description                                                                                                                                                 |
| ----------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--days <n>`                                          | string | no       | Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity                                                      |
| `--start <time>`                                      | string | no       | Range start (format matches --granularity)                                                                                                                  |
| `--end <time>`                                        | string | no       | Range end (format matches --granularity)                                                                                                                    |
| `--granularity <minute\|hour\|day\|month>`            | string | no       | Time granularity (default: day)                                                                                                                             |
| `--api-key-id <id,...>`                               | string | no       | API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id                                                                |
| `--inference-type <online\|batch>`                    | string | no       | Filter by online or batch (offline file inference). The default includes all types.                                                                         |
| `--business-region <code,...>`                        | string | no       | Business region filter. Discover via: billing dimensions --dimension business-region                                                                        |
| `--service-site <code,...>`                           | string | no       | Service site filter. Discover via: billing dimensions --dimension service-site                                                                              |
| `--call-source <code,...>`                            | string | no       | Call source filter. Discover via: billing dimensions --dimension call-source                                                                                |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>` | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                 | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                             |
| `--maas-type <inference\|training>`                   | string | no       | MaaS type filter (inference / training)                                                                                                                     |
| `--res-code <code,...>`                               | string | no       | Billing item filter. Discover via: billing dimensions --dimension res-code                                                                                  |
| `--amount-type <code,...>`                            | string | no       | Amount type filter. Discover via: billing dimensions --dimension amount-type                                                                                |
| `--model <code>`                                      | string | yes      | Model code (MODEL_NAME). Discover via: billing dimensions --dimension model-name                                                                            |
| `--currency <code>`                                   | string | no       | Optional currency code                                                                                                                                      |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Examples

```bash
bl billing breakdown --model '<model-code>' --days 7
```

```bash
bl billing breakdown --model '<model-code>' --days 7 --output json
```

### `bl billing details`

| Field              | Value                                                                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `billing details`                                                                                                                                                          |
| **Description**    | Query paginated billing detail rows                                                                                                                                        |
| **Authentication** | AK/SK                                                                                                                                                                      |
| **Usage**          | `bl billing details [--maas-type <type>] [--model <code,...>] [--page <n>] [--page-size <n>] [--sort period:asc\|period:desc] [--zero-filter <true\|false>] [query flags]` |

#### Flags

| Flag                                                                | Type   | Required | Description                                                                                                                                                 |
| ------------------------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--page <n>`                                                        | number | no       | Page number, starting at 1 (default: 1)                                                                                                                     |
| `--page-size <n>`                                                   | number | no       | Rows per page (default: 20, max: 20)                                                                                                                        |
| `--sort <period:asc\|period:desc>`                                  | string | no       | Sort order (default: period:desc)                                                                                                                           |
| `--zero-filter <true\|false>`                                       | string | no       | Filter zero-amount rows (default: false)                                                                                                                    |
| `--days <n>`                                                        | string | no       | Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity                                                      |
| `--start <time>`                                                    | string | no       | Range start (format matches --granularity)                                                                                                                  |
| `--end <time>`                                                      | string | no       | Range end (format matches --granularity)                                                                                                                    |
| `--granularity <minute\|hour\|day\|month>`                          | string | no       | Time granularity (default: day)                                                                                                                             |
| `--api-key-id <id,...>`                                             | string | no       | API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id                                                                |
| `--inference-type <online\|batch>`                                  | string | no       | Filter by online or batch (offline file inference). The default includes all types.                                                                         |
| `--business-region <code,...>`                                      | string | no       | Business region filter. Discover via: billing dimensions --dimension business-region                                                                        |
| `--service-site <code,...>`                                         | string | no       | Service site filter. Discover via: billing dimensions --dimension service-site                                                                              |
| `--call-source <code,...>`                                          | string | no       | Call source filter. Discover via: billing dimensions --dimension call-source                                                                                |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`               | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                               | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                             |
| `--maas-type <inference\|training\|model_units\|capacity_reserved>` | string | no       | Product type: inference, training, model_units (DTU) or capacity_reserved (PTU)                                                                             |
| `--base-model <code,...>`                                           | string | no       | Base model filter. Discover via: billing dimensions --dimension base-model                                                                                  |
| `--fee-type <billing\|subscription>`                                | string | no       | Fee type filter (billing / subscription)                                                                                                                    |
| `--charge-type <postpaid\|prepaid>`                                 | string | no       | Charge type filter (postpaid / prepaid)                                                                                                                     |
| `--article-code <code,...>`                                         | string | no       | Article code filter. Discover via: billing dimensions --dimension article-code                                                                              |
| `--model <code,...>`                                                | string | no       | Exact model codes for inference or DTU. Discover via billing dimensions --dimension model-name. Use --base-model for training or PTU.                       |
| `--res-code <code,...>`                                             | string | no       | Billing item filter. Discover via: billing dimensions --dimension res-code                                                                                  |
| `--access-key-id <key>`                                             | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                                         | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                                          | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Examples

```bash
bl billing details --days 7 --page-size 20 --output json
```

```bash
bl billing details --maas-type inference --model qwen-plus --days 7
```

```bash
bl billing details --workspace-id '<workspace-id>' --days 7 --page 2 --page-size 10
```

### `bl billing dimensions`

| Field              | Value                                                    |
| ------------------ | -------------------------------------------------------- |
| **Name**           | `billing dimensions`                                     |
| **Description**    | List billing filter dimension candidate values           |
| **Authentication** | AK/SK                                                    |
| **Usage**          | `bl billing dimensions --dimension <code> [query flags]` |

#### Flags

| Flag                                                                                                                                                                                                                                                                    | Type   | Required | Description                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--dimension <maas-type\|base-model\|model-name\|api-key-id\|workspace\|business-region\|service-site\|amount-type\|inference-type\|model-category\|fee-type\|charge-type\|call-source\|article-code\|res-code\|line-item-category\|line-item-type\|subscription-type>` | string | yes      | Billing dimension to list candidate values for                                                                                                              |
| `--days <n>`                                                                                                                                                                                                                                                            | string | no       | Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity                                                      |
| `--start <time>`                                                                                                                                                                                                                                                        | string | no       | Range start (format matches --granularity)                                                                                                                  |
| `--end <time>`                                                                                                                                                                                                                                                          | string | no       | Range end (format matches --granularity)                                                                                                                    |
| `--granularity <minute\|hour\|day\|month>`                                                                                                                                                                                                                              | string | no       | Time granularity (default: day)                                                                                                                             |
| `--api-key-id <id,...>`                                                                                                                                                                                                                                                 | string | no       | API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id                                                                |
| `--inference-type <online\|batch>`                                                                                                                                                                                                                                      | string | no       | Filter by online or batch (offline file inference). The default includes all types.                                                                         |
| `--business-region <code,...>`                                                                                                                                                                                                                                          | string | no       | Business region filter. Discover via: billing dimensions --dimension business-region                                                                        |
| `--service-site <code,...>`                                                                                                                                                                                                                                             | string | no       | Service site filter. Discover via: billing dimensions --dimension service-site                                                                              |
| `--call-source <code,...>`                                                                                                                                                                                                                                              | string | no       | Call source filter. Discover via: billing dimensions --dimension call-source                                                                                |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`                                                                                                                                                                                                                   | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                                                                                                                                                                                                                                   | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                             |
| `--maas-type <inference\|training\|model_units\|capacity_reserved>`                                                                                                                                                                                                     | string | no       | Product type: inference, training, model_units (DTU) or capacity_reserved (PTU)                                                                             |
| `--base-model <code,...>`                                                                                                                                                                                                                                               | string | no       | Base model filter. Discover via: billing dimensions --dimension base-model                                                                                  |
| `--fee-type <billing\|subscription>`                                                                                                                                                                                                                                    | string | no       | Fee type filter (billing / subscription)                                                                                                                    |
| `--charge-type <postpaid\|prepaid>`                                                                                                                                                                                                                                     | string | no       | Charge type filter (postpaid / prepaid)                                                                                                                     |
| `--article-code <code,...>`                                                                                                                                                                                                                                             | string | no       | Article code filter. Discover via: billing dimensions --dimension article-code                                                                              |
| `--access-key-id <key>`                                                                                                                                                                                                                                                 | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                                                                                                                                                                                                                                             | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                                                                                                                                                                                                                                              | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Examples

```bash
bl billing dimensions --dimension api-key-id --days 7
```

```bash
bl billing dimensions --dimension base-model --days 7
```

```bash
bl billing dimensions --dimension fee-type --days 30
```

### `bl billing export`

| Field              | Value                                                                 |
| ------------------ | --------------------------------------------------------------------- |
| **Name**           | `billing export`                                                      |
| **Description**    | Export all matching billing details to a file, or submit with --async |
| **Authentication** | AK/SK                                                                 |
| **Usage**          | `bl billing export [--output-file <path> \| --async] [query flags]`   |

#### Flags

| Flag                                                                | Type   | Required | Description                                                                                                                                                 |
| ------------------------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--sort <period:asc\|period:desc>`                                  | string | no       | Sort order (default: period:desc)                                                                                                                           |
| `--zero-filter <true\|false>`                                       | string | no       | Filter zero-amount rows (default: false)                                                                                                                    |
| `--days <n>`                                                        | string | no       | Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity                                                      |
| `--start <time>`                                                    | string | no       | Range start (format matches --granularity)                                                                                                                  |
| `--end <time>`                                                      | string | no       | Range end (format matches --granularity)                                                                                                                    |
| `--granularity <minute\|hour\|day\|month>`                          | string | no       | Time granularity (default: day)                                                                                                                             |
| `--api-key-id <id,...>`                                             | string | no       | API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id                                                                |
| `--inference-type <online\|batch>`                                  | string | no       | Filter by online or batch (offline file inference). The default includes all types.                                                                         |
| `--business-region <code,...>`                                      | string | no       | Business region filter. Discover via: billing dimensions --dimension business-region                                                                        |
| `--service-site <code,...>`                                         | string | no       | Service site filter. Discover via: billing dimensions --dimension service-site                                                                              |
| `--call-source <code,...>`                                          | string | no       | Call source filter. Discover via: billing dimensions --dimension call-source                                                                                |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`               | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                               | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                             |
| `--maas-type <inference\|training\|model_units\|capacity_reserved>` | string | no       | Product type: inference, training, model_units (DTU) or capacity_reserved (PTU)                                                                             |
| `--base-model <code,...>`                                           | string | no       | Base model filter. Discover via: billing dimensions --dimension base-model                                                                                  |
| `--fee-type <billing\|subscription>`                                | string | no       | Fee type filter (billing / subscription)                                                                                                                    |
| `--charge-type <postpaid\|prepaid>`                                 | string | no       | Charge type filter (postpaid / prepaid)                                                                                                                     |
| `--article-code <code,...>`                                         | string | no       | Article code filter. Discover via: billing dimensions --dimension article-code                                                                              |
| `--model <code,...>`                                                | string | no       | Exact model codes for inference or DTU. Discover via billing dimensions --dimension model-name. Use --base-model for training or PTU.                       |
| `--res-code <code,...>`                                             | string | no       | Billing item filter. Discover via: billing dimensions --dimension res-code                                                                                  |
| `--async`                                                           | switch | no       | Return async task id without waiting                                                                                                                        |
| `--output-file <path>`                                              | string | no       | Save the completed export to a new file. Existing files are not overwritten.                                                                                |
| `--access-key-id <key>`                                             | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                                         | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                                          | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Notes

- By default save to billing-<task-id> in the current directory with the file format extension. After two minutes of waiting, resume with export get.

#### Examples

```bash
bl billing export --days 7 --output-file ./billing.xlsx
```

```bash
bl billing export --model qwen-plus --days 30 --async --output json
```

### `bl billing export get`

| Field              | Value                                                                        |
| ------------------ | ---------------------------------------------------------------------------- |
| **Name**           | `billing export get`                                                         |
| **Description**    | Check an existing billing export, or wait and download it with --output-file |
| **Authentication** | AK/SK                                                                        |
| **Usage**          | `bl billing export get --task-id <id> [--output-file <path>]`                |

#### Flags

| Flag                                                  | Type   | Required | Description                                                                                                                                                 |
| ----------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>` | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--task-id <id>`                                      | string | yes      | Billing export task ID                                                                                                                                      |
| `--output-file <path>`                                | string | no       | Save the completed export to a new file. Existing files are not overwritten.                                                                                |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Examples

```bash
bl billing export get --task-id <id>
```

```bash
bl billing export get --task-id <id> --output-file ./billing.xlsx
```

### `bl billing export list`

| Field              | Value                                        |
| ------------------ | -------------------------------------------- |
| **Name**           | `billing export list`                        |
| **Description**    | List recent billing detail exports           |
| **Authentication** | AK/SK                                        |
| **Usage**          | `bl billing export list [--max-results <n>]` |

#### Flags

| Flag                                                  | Type   | Required | Description                                                                                                                                                 |
| ----------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>` | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--max-results <n>`                                   | number | no       | Recent tasks to return (1–50, default 20)                                                                                                                   |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Examples

```bash
bl billing export list
```

```bash
bl billing export list --max-results 10 --output json
```

### `bl billing overview`

| Field              | Value                                                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `billing overview`                                                                                                                  |
| **Description**    | Query billing overview totals and grouped amounts                                                                                   |
| **Authentication** | AK/SK                                                                                                                               |
| **Usage**          | `bl billing overview [--group-by <dimension>] [--top-num <n>] [--bill-month <YYYY-MM>] [--zero-filter <true\|false>] [query flags]` |

#### Flags

| Flag                                                                                                               | Type   | Required | Description                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------ | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--group-by <fee-type\|base-model\|api-key-id\|maas-type\|workspace\|service-site\|business-region\|article-code>` | string | no       | Single grouping dimension (default: fee-type)                                                                                                               |
| `--top-num <n>`                                                                                                    | string | no       | Top N groups (default: 10, max: 10)                                                                                                                         |
| `--zero-filter <true\|false>`                                                                                      | string | no       | Exclude zero-amount groups (default: false)                                                                                                                 |
| `--bill-month <YYYY-MM>`                                                                                           | string | no       | Billing month mode (YYYY-MM). Excludes --start, --end, --days and --granularity                                                                             |
| `--days <n>`                                                                                                       | string | no       | Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity                                                      |
| `--start <time>`                                                                                                   | string | no       | Range start (format matches --granularity)                                                                                                                  |
| `--end <time>`                                                                                                     | string | no       | Range end (format matches --granularity)                                                                                                                    |
| `--granularity <minute\|hour\|day\|month>`                                                                         | string | no       | Time granularity (default: day)                                                                                                                             |
| `--api-key-id <id,...>`                                                                                            | string | no       | API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id                                                                |
| `--inference-type <online\|batch>`                                                                                 | string | no       | Filter by online or batch (offline file inference). The default includes all types.                                                                         |
| `--business-region <code,...>`                                                                                     | string | no       | Business region filter. Discover via: billing dimensions --dimension business-region                                                                        |
| `--service-site <code,...>`                                                                                        | string | no       | Service site filter. Discover via: billing dimensions --dimension service-site                                                                              |
| `--call-source <code,...>`                                                                                         | string | no       | Call source filter. Discover via: billing dimensions --dimension call-source                                                                                |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`                                                              | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                                                                              | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                             |
| `--maas-type <inference\|training>`                                                                                | string | no       | MaaS type filter (inference / training)                                                                                                                     |
| `--base-model <code,...>`                                                                                          | string | no       | Base model filter. Discover via: billing dimensions --dimension base-model                                                                                  |
| `--fee-type <billing\|subscription>`                                                                               | string | no       | Fee type filter (billing / subscription)                                                                                                                    |
| `--charge-type <postpaid\|prepaid>`                                                                                | string | no       | Charge type filter (postpaid / prepaid)                                                                                                                     |
| `--article-code <code,...>`                                                                                        | string | no       | Article code filter. Discover via: billing dimensions --dimension article-code                                                                              |
| `--access-key-id <key>`                                                                                            | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                                                                                        | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                                                                                         | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Examples

```bash
bl billing overview --days 7 --group-by fee-type
```

```bash
bl billing overview --days 7 --group-by base-model --top-num 10
```

```bash
bl billing overview --bill-month 2026-09 --group-by maas-type
```

### `bl billing trend`

| Field              | Value                                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `billing trend`                                                                                                        |
| **Description**    | Query billing amount trends over time                                                                                  |
| **Authentication** | AK/SK                                                                                                                  |
| **Usage**          | `bl billing trend [--group-by <dimension>] [--top-num <n>] [--no-history] [--zero-filter <true\|false>] [query flags]` |

#### Flags

| Flag                                                                                                               | Type   | Required | Description                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------ | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--group-by <fee-type\|base-model\|api-key-id\|maas-type\|workspace\|service-site\|business-region\|article-code>` | string | no       | Single grouping dimension (default: base-model)                                                                                                             |
| `--top-num <n>`                                                                                                    | string | no       | Top N groups (default: 10, max: 10)                                                                                                                         |
| `--zero-filter <true\|false>`                                                                                      | string | no       | Exclude zero-amount groups (default: true)                                                                                                                  |
| `--no-history`                                                                                                     | switch | no       | Disable previous equal-length history period                                                                                                                |
| `--days <n>`                                                                                                       | string | no       | Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity                                                      |
| `--start <time>`                                                                                                   | string | no       | Range start (format matches --granularity)                                                                                                                  |
| `--end <time>`                                                                                                     | string | no       | Range end (format matches --granularity)                                                                                                                    |
| `--granularity <minute\|hour\|day\|month>`                                                                         | string | no       | Time granularity (default: day)                                                                                                                             |
| `--api-key-id <id,...>`                                                                                            | string | no       | API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id                                                                |
| `--inference-type <online\|batch>`                                                                                 | string | no       | Filter by online or batch (offline file inference). The default includes all types.                                                                         |
| `--business-region <code,...>`                                                                                     | string | no       | Business region filter. Discover via: billing dimensions --dimension business-region                                                                        |
| `--service-site <code,...>`                                                                                        | string | no       | Service site filter. Discover via: billing dimensions --dimension service-site                                                                              |
| `--call-source <code,...>`                                                                                         | string | no       | Call source filter. Discover via: billing dimensions --dimension call-source                                                                                |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`                                                              | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                                                                              | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                                                             |
| `--maas-type <inference\|training>`                                                                                | string | no       | MaaS type filter (inference / training)                                                                                                                     |
| `--base-model <code,...>`                                                                                          | string | no       | Base model filter. Discover via: billing dimensions --dimension base-model                                                                                  |
| `--fee-type <billing\|subscription>`                                                                               | string | no       | Fee type filter (billing / subscription)                                                                                                                    |
| `--charge-type <postpaid\|prepaid>`                                                                                | string | no       | Charge type filter (postpaid / prepaid)                                                                                                                     |
| `--article-code <code,...>`                                                                                        | string | no       | Article code filter. Discover via: billing dimensions --dimension article-code                                                                              |
| `--access-key-id <key>`                                                                                            | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                              |
| `--access-key-secret <key>`                                                                                        | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                                      |
| `--security-token <token>`                                                                                         | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                                        |

#### Examples

```bash
bl billing trend --days 7 --group-by base-model --fee-type billing --charge-type postpaid
```

```bash
bl billing trend --days 30 --group-by fee-type --no-history
```
