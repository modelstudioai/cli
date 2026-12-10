# `bl billing` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                 | Authentication | Description                                                             |
| ----------------------- | -------------- | ----------------------------------------------------------------------- |
| `bl billing breakdown`  | AK/SK          | Query fee composition for a single model (origin → discounts → payable) |
| `bl billing details`    | AK/SK          | Query paginated billing detail rows                                     |
| `bl billing dimensions` | AK/SK          | List billing filter dimension candidate values                          |
| `bl billing overview`   | AK/SK          | Query billing overview totals and grouped amounts                       |
| `bl billing trend`      | AK/SK          | Query billing amount trends over time                                   |

## Command details

### `bl billing breakdown`

| Field              | Value                                                                   |
| ------------------ | ----------------------------------------------------------------------- |
| **Name**           | `billing breakdown`                                                     |
| **Description**    | Query fee composition for a single model (origin → discounts → payable) |
| **Authentication** | AK/SK                                                                   |
| **Usage**          | `bl billing breakdown --model <code> [--currency <code>] [query flags]` |

#### Flags

| Flag                                                  | Type   | Required | Description                                                                                                         |
| ----------------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `--days <n>`                                          | string | no       | Look-back window in days (default: 7). Mutually exclusive with --start/--end                                        |
| `--start <time>`                                      | string | no       | Range start (format matches --granularity)                                                                          |
| `--end <time>`                                        | string | no       | Range end (format matches --granularity)                                                                            |
| `--granularity <minute\|hour\|day\|month>`            | string | no       | Time granularity (default: day)                                                                                     |
| `--api-key-id <id,...>`                               | string | no       | API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id                        |
| `--inference-type <online\|batch>`                    | string | no       | Inference type filter (default: online). Use online or batch                                                        |
| `--business-region <code,...>`                        | string | no       | Business region filter. Discover via: billing dimensions --dimension business-region                                |
| `--service-site <code,...>`                           | string | no       | Service site filter. Discover via: billing dimensions --dimension service-site                                      |
| `--call-source <code,...>`                            | string | no       | Call source filter. Discover via: billing dimensions --dimension call-source                                        |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>` | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Pre-release: set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                 | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                     |
| `--model <code>`                                      | string | yes      | Model code (MODEL_NAME). Discover via: billing dimensions --dimension model-name                                    |
| `--base-model <code,...>`                             | string | no       | Base model filter (alias of --model). Discover via: billing dimensions --dimension base-model                       |
| `--model-category <code,...>`                         | string | no       | Model category filter. Discover via: billing dimensions --dimension model-category                                  |
| `--fee-type <billing\|subscription>`                  | string | no       | Fee type filter (billing / subscription)                                                                            |
| `--charge-type <postpaid\|prepaid>`                   | string | no       | Charge type filter (postpaid / prepaid)                                                                             |
| `--maas-type <inference\|training>`                   | string | no       | MaaS type filter (inference / training)                                                                             |
| `--amount-type <code,...>`                            | string | no       | Amount type filter. Discover via: billing dimensions --dimension amount-type                                        |
| `--article-code <code,...>`                           | string | no       | Article code filter. Discover via: billing dimensions --dimension article-code                                      |
| `--res-code <code,...>`                               | string | no       | Billing item filter. Discover via: billing dimensions --dimension res-code                                          |
| `--currency <code>`                                   | string | no       | Optional currency code                                                                                              |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                      |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                              |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                |

#### Examples

```bash
bl billing breakdown --model '<model-code>' --days 7
```

```bash
bl billing breakdown --model '<model-code>' --days 7 --output json
```

### `bl billing details`

| Field              | Value                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| **Name**           | `billing details`                                                                                              |
| **Description**    | Query paginated billing detail rows                                                                            |
| **Authentication** | AK/SK                                                                                                          |
| **Usage**          | `bl billing details [--max-results <n>] [--next-token <token>] [--sort period:asc\|period:desc] [query flags]` |

#### Flags

| Flag                                                  | Type   | Required | Description                                                                                                         |
| ----------------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `--max-results <n>`                                   | string | no       | Page size (default: 20, max: 20)                                                                                    |
| `--next-token <token>`                                | string | no       | Continuation token from a previous page                                                                             |
| `--sort <period:asc\|period:desc>`                    | string | no       | Sort order (default: period:desc)                                                                                   |
| `--zero-filter <true\|false>`                         | string | no       | Filter zero-amount rows (default: true)                                                                             |
| `--days <n>`                                          | string | no       | Look-back window in days (default: 7). Mutually exclusive with --start/--end                                        |
| `--start <time>`                                      | string | no       | Range start (format matches --granularity)                                                                          |
| `--end <time>`                                        | string | no       | Range end (format matches --granularity)                                                                            |
| `--granularity <minute\|hour\|day\|month>`            | string | no       | Time granularity (default: day)                                                                                     |
| `--api-key-id <id,...>`                               | string | no       | API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id                        |
| `--inference-type <online\|batch>`                    | string | no       | Inference type filter (default: online). Use online or batch                                                        |
| `--business-region <code,...>`                        | string | no       | Business region filter. Discover via: billing dimensions --dimension business-region                                |
| `--service-site <code,...>`                           | string | no       | Service site filter. Discover via: billing dimensions --dimension service-site                                      |
| `--call-source <code,...>`                            | string | no       | Call source filter. Discover via: billing dimensions --dimension call-source                                        |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>` | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Pre-release: set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                 | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                     |
| `--model <code,...>`                                  | string | no       | Base model filter (BASE_MODEL). Discover via: billing dimensions --dimension model                                  |
| `--base-model <code,...>`                             | string | no       | Base model filter (alias of --model). Discover via: billing dimensions --dimension base-model                       |
| `--model-category <code,...>`                         | string | no       | Model category filter. Discover via: billing dimensions --dimension model-category                                  |
| `--fee-type <billing\|subscription>`                  | string | no       | Fee type filter (billing / subscription)                                                                            |
| `--charge-type <postpaid\|prepaid>`                   | string | no       | Charge type filter (postpaid / prepaid)                                                                             |
| `--maas-type <inference\|training>`                   | string | no       | MaaS type filter (inference / training)                                                                             |
| `--amount-type <code,...>`                            | string | no       | Amount type filter. Discover via: billing dimensions --dimension amount-type                                        |
| `--article-code <code,...>`                           | string | no       | Article code filter. Discover via: billing dimensions --dimension article-code                                      |
| `--res-code <code,...>`                               | string | no       | Billing item filter. Discover via: billing dimensions --dimension res-code                                          |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                      |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                              |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                |

#### Examples

```bash
bl billing details --days 7 --max-results 20 --output json
```

```bash
bl billing details --workspace-id '<workspace-id>' --days 7 --next-token '<token>'
```

### `bl billing dimensions`

| Field              | Value                                                    |
| ------------------ | -------------------------------------------------------- |
| **Name**           | `billing dimensions`                                     |
| **Description**    | List billing filter dimension candidate values           |
| **Authentication** | AK/SK                                                    |
| **Usage**          | `bl billing dimensions --dimension <code> [query flags]` |

#### Flags

| Flag                                                                                                                                                                                                                                                                           | Type   | Required | Description                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `--dimension <maas-type\|model\|base-model\|model-name\|api-key-id\|workspace\|business-region\|service-site\|amount-type\|inference-type\|model-category\|fee-type\|charge-type\|call-source\|article-code\|res-code\|line-item-category\|line-item-type\|subscription-type>` | string | yes      | Billing dimension to list candidate values for                                                                      |
| `--days <n>`                                                                                                                                                                                                                                                                   | string | no       | Look-back window in days (default: 7). Mutually exclusive with --start/--end                                        |
| `--start <time>`                                                                                                                                                                                                                                                               | string | no       | Range start (format matches --granularity)                                                                          |
| `--end <time>`                                                                                                                                                                                                                                                                 | string | no       | Range end (format matches --granularity)                                                                            |
| `--granularity <minute\|hour\|day\|month>`                                                                                                                                                                                                                                     | string | no       | Time granularity (default: day)                                                                                     |
| `--api-key-id <id,...>`                                                                                                                                                                                                                                                        | string | no       | API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id                        |
| `--inference-type <online\|batch>`                                                                                                                                                                                                                                             | string | no       | Inference type filter (default: online). Use online or batch                                                        |
| `--business-region <code,...>`                                                                                                                                                                                                                                                 | string | no       | Business region filter. Discover via: billing dimensions --dimension business-region                                |
| `--service-site <code,...>`                                                                                                                                                                                                                                                    | string | no       | Service site filter. Discover via: billing dimensions --dimension service-site                                      |
| `--call-source <code,...>`                                                                                                                                                                                                                                                     | string | no       | Call source filter. Discover via: billing dimensions --dimension call-source                                        |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`                                                                                                                                                                                                                          | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Pre-release: set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                                                                                                                                                                                                                                          | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                     |
| `--model <code,...>`                                                                                                                                                                                                                                                           | string | no       | Base model filter (BASE_MODEL). Discover via: billing dimensions --dimension model                                  |
| `--base-model <code,...>`                                                                                                                                                                                                                                                      | string | no       | Base model filter (alias of --model). Discover via: billing dimensions --dimension base-model                       |
| `--model-category <code,...>`                                                                                                                                                                                                                                                  | string | no       | Model category filter. Discover via: billing dimensions --dimension model-category                                  |
| `--fee-type <billing\|subscription>`                                                                                                                                                                                                                                           | string | no       | Fee type filter (billing / subscription)                                                                            |
| `--charge-type <postpaid\|prepaid>`                                                                                                                                                                                                                                            | string | no       | Charge type filter (postpaid / prepaid)                                                                             |
| `--maas-type <inference\|training>`                                                                                                                                                                                                                                            | string | no       | MaaS type filter (inference / training)                                                                             |
| `--amount-type <code,...>`                                                                                                                                                                                                                                                     | string | no       | Amount type filter. Discover via: billing dimensions --dimension amount-type                                        |
| `--article-code <code,...>`                                                                                                                                                                                                                                                    | string | no       | Article code filter. Discover via: billing dimensions --dimension article-code                                      |
| `--res-code <code,...>`                                                                                                                                                                                                                                                        | string | no       | Billing item filter. Discover via: billing dimensions --dimension res-code                                          |
| `--access-key-id <key>`                                                                                                                                                                                                                                                        | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                      |
| `--access-key-secret <key>`                                                                                                                                                                                                                                                    | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                              |
| `--security-token <token>`                                                                                                                                                                                                                                                     | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                |

#### Examples

```bash
bl billing dimensions --dimension api-key-id --days 7
```

```bash
bl billing dimensions --dimension model --days 7
```

```bash
bl billing dimensions --dimension fee-type --days 30
```

### `bl billing overview`

| Field              | Value                                                                                                 |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| **Name**           | `billing overview`                                                                                    |
| **Description**    | Query billing overview totals and grouped amounts                                                     |
| **Authentication** | AK/SK                                                                                                 |
| **Usage**          | `bl billing overview [--group-by <dimension>] [--top-num <n>] [--bill-month <YYYY-MM>] [query flags]` |

#### Flags

| Flag                                                                                                                                                                                                          | Type   | Required | Description                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `--group-by <fee-type\|base-model\|model-category\|api-key\|maas-type\|workspace\|service-site\|business-region\|article-code\|res-code\|line-item-category\|line-item-type\|subscription-type\|amount-type>` | string | no       | Single grouping dimension (default: fee-type)                                                                       |
| `--top-num <n>`                                                                                                                                                                                               | string | no       | Top N groups (default: 10, max: 10)                                                                                 |
| `--zero-filter`                                                                                                                                                                                               | switch | no       | Filter out zero-amount groups when set                                                                              |
| `--bill-month <YYYY-MM>`                                                                                                                                                                                      | string | no       | Billing month mode (YYYY-MM). Alternative to --start/--end/--days                                                   |
| `--days <n>`                                                                                                                                                                                                  | string | no       | Look-back window in days (default: 7). Mutually exclusive with --start/--end                                        |
| `--start <time>`                                                                                                                                                                                              | string | no       | Range start (format matches --granularity)                                                                          |
| `--end <time>`                                                                                                                                                                                                | string | no       | Range end (format matches --granularity)                                                                            |
| `--granularity <minute\|hour\|day\|month>`                                                                                                                                                                    | string | no       | Time granularity (default: day)                                                                                     |
| `--api-key-id <id,...>`                                                                                                                                                                                       | string | no       | API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id                        |
| `--inference-type <online\|batch>`                                                                                                                                                                            | string | no       | Inference type filter (default: online). Use online or batch                                                        |
| `--business-region <code,...>`                                                                                                                                                                                | string | no       | Business region filter. Discover via: billing dimensions --dimension business-region                                |
| `--service-site <code,...>`                                                                                                                                                                                   | string | no       | Service site filter. Discover via: billing dimensions --dimension service-site                                      |
| `--call-source <code,...>`                                                                                                                                                                                    | string | no       | Call source filter. Discover via: billing dimensions --dimension call-source                                        |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>`                                                                                                                                                         | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Pre-release: set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                                                                                                                                                                         | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                     |
| `--model <code,...>`                                                                                                                                                                                          | string | no       | Base model filter (BASE_MODEL). Discover via: billing dimensions --dimension model                                  |
| `--base-model <code,...>`                                                                                                                                                                                     | string | no       | Base model filter (alias of --model). Discover via: billing dimensions --dimension base-model                       |
| `--model-category <code,...>`                                                                                                                                                                                 | string | no       | Model category filter. Discover via: billing dimensions --dimension model-category                                  |
| `--fee-type <billing\|subscription>`                                                                                                                                                                          | string | no       | Fee type filter (billing / subscription)                                                                            |
| `--charge-type <postpaid\|prepaid>`                                                                                                                                                                           | string | no       | Charge type filter (postpaid / prepaid)                                                                             |
| `--maas-type <inference\|training>`                                                                                                                                                                           | string | no       | MaaS type filter (inference / training)                                                                             |
| `--amount-type <code,...>`                                                                                                                                                                                    | string | no       | Amount type filter. Discover via: billing dimensions --dimension amount-type                                        |
| `--article-code <code,...>`                                                                                                                                                                                   | string | no       | Article code filter. Discover via: billing dimensions --dimension article-code                                      |
| `--res-code <code,...>`                                                                                                                                                                                       | string | no       | Billing item filter. Discover via: billing dimensions --dimension res-code                                          |
| `--access-key-id <key>`                                                                                                                                                                                       | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                      |
| `--access-key-secret <key>`                                                                                                                                                                                   | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                              |
| `--security-token <token>`                                                                                                                                                                                    | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                |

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

| Field              | Value                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------- |
| **Name**           | `billing trend`                                                                          |
| **Description**    | Query billing amount trends over time                                                    |
| **Authentication** | AK/SK                                                                                    |
| **Usage**          | `bl billing trend [--group-by <dimension>] [--top-num <n>] [--no-history] [query flags]` |

#### Flags

| Flag                                                  | Type   | Required | Description                                                                                                         |
| ----------------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `--group-by <dimension>`                              | string | no       | Single grouping dimension (default: base-model)                                                                     |
| `--top-num <n>`                                       | string | no       | Top N groups (default: 10, max: 10)                                                                                 |
| `--zero-filter`                                       | switch | no       | Filter out zero-amount groups when set                                                                              |
| `--no-history`                                        | switch | no       | Disable previous equal-length history period                                                                        |
| `--days <n>`                                          | string | no       | Look-back window in days (default: 7). Mutually exclusive with --start/--end                                        |
| `--start <time>`                                      | string | no       | Range start (format matches --granularity)                                                                          |
| `--end <time>`                                        | string | no       | Range end (format matches --granularity)                                                                            |
| `--granularity <minute\|hour\|day\|month>`            | string | no       | Time granularity (default: day)                                                                                     |
| `--api-key-id <id,...>`                               | string | no       | API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id                        |
| `--inference-type <online\|batch>`                    | string | no       | Inference type filter (default: online). Use online or batch                                                        |
| `--business-region <code,...>`                        | string | no       | Business region filter. Discover via: billing dimensions --dimension business-region                                |
| `--service-site <code,...>`                           | string | no       | Service site filter. Discover via: billing dimensions --dimension service-site                                      |
| `--call-source <code,...>`                            | string | no       | Call source filter. Discover via: billing dimensions --dimension call-source                                        |
| `--region-id <cn-beijing\|ap-southeast-1\|us-east-1>` | string | no       | ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Pre-release: set BAILIAN_PRE=1 instead of cn-hangzhou |
| `--workspace-id <id>`                                 | string | no       | Explicit workspace filter. Omit to query all visible workspaces                                                     |
| `--model <code,...>`                                  | string | no       | Base model filter (BASE_MODEL). Discover via: billing dimensions --dimension model                                  |
| `--base-model <code,...>`                             | string | no       | Base model filter (alias of --model). Discover via: billing dimensions --dimension base-model                       |
| `--model-category <code,...>`                         | string | no       | Model category filter. Discover via: billing dimensions --dimension model-category                                  |
| `--fee-type <billing\|subscription>`                  | string | no       | Fee type filter (billing / subscription)                                                                            |
| `--charge-type <postpaid\|prepaid>`                   | string | no       | Charge type filter (postpaid / prepaid)                                                                             |
| `--maas-type <inference\|training>`                   | string | no       | MaaS type filter (inference / training)                                                                             |
| `--amount-type <code,...>`                            | string | no       | Amount type filter. Discover via: billing dimensions --dimension amount-type                                        |
| `--article-code <code,...>`                           | string | no       | Article code filter. Discover via: billing dimensions --dimension article-code                                      |
| `--res-code <code,...>`                               | string | no       | Billing item filter. Discover via: billing dimensions --dimension res-code                                          |
| `--access-key-id <key>`                               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                      |
| `--access-key-secret <key>`                           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                              |
| `--security-token <token>`                            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                |

#### Examples

```bash
bl billing trend --days 7 --group-by base-model --fee-type billing --charge-type postpaid
```

```bash
bl billing trend --days 30 --group-by fee-type --no-history
```
