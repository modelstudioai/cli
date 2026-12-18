# `bl token-plan` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                       | Authentication             | Description                                                                                            |
| ----------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------ |
| `bl token-plan account get`   | AK/SK                      | Show your Token Plan account, organization roles and workspace memberships                             |
| `bl token-plan add-member`    | AK/SK                      | Add a member to a Token Plan organization                                                              |
| `bl token-plan assign-seats`  | AK/SK                      | Batch assign Token Plan seats to members                                                               |
| `bl token-plan autorenew get` | AK/SK                      | Check Token Plan auto-renewal status and renewal periods                                               |
| `bl token-plan catalog`       | No Auth                    | Compare Token Plan billing cycles, quotes, monthly credits, availability and models without signing in |
| `bl token-plan create-key`    | AK/SK                      | Create a Token Plan API key for a seat                                                                 |
| `bl token-plan harness-quota` | Console                    | Show Token Plan harness entitlement quota usage                                                        |
| `bl token-plan list-seats`    | AK/SK                      | List Token Plan subscription seat details                                                              |
| `bl token-plan org get`       | AK/SK                      | Show the current Token Plan organization and its SSO options                                           |
| `bl token-plan status`        | Console or OpenAPI by mode | Check remaining Credits, seat ownership, recovery steps and 24-hour model and tool activity            |

## Command details

### `bl token-plan account get`

| Field              | Value                                                                      |
| ------------------ | -------------------------------------------------------------------------- |
| **Name**           | `token-plan account get`                                                   |
| **Description**    | Show your Token Plan account, organization roles and workspace memberships |
| **Authentication** | AK/SK                                                                      |
| **Usage**          | `bl token-plan account get`                                                |

#### Flags

| Flag                        | Type   | Required | Description                                                            |
| --------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Interactive use: prefer `auth login --oauth`. The AK/SK auth label means OpenAPI credentials are needed; OAuth STS counts — you do not have to create a permanent AccessKey. See `auth login --help`.
- CI with STS: set AccessKey ID, Secret, and Security Token together — BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or the ALIBABA_CLOUD_* equivalents. Keep them valid for the whole job.

#### Examples

```bash
bl token-plan account get
```

```bash
bl token-plan account get --output json
```

```bash
bl token-plan account get --dry-run
```

### `bl token-plan add-member`

| Field              | Value                                                                  |
| ------------------ | ---------------------------------------------------------------------- |
| **Name**           | `token-plan add-member`                                                |
| **Description**    | Add a member to a Token Plan organization                              |
| **Authentication** | AK/SK                                                                  |
| **Usage**          | `bl token-plan add-member --account-name <name> --org-id <id> [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                                            |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------- |
| `--account-name <name>`        | string | yes      | Member display name                                                    |
| `--org-id <id>`                | string | yes      | Organization ID                                                        |
| `--org-role-code <code>`       | string | no       | Organization role: ORG_ADMIN or ORG_MEMBER (default: ORG_MEMBER)       |
| `--spec-type <type>`           | string | no       | Seat tier to assign on creation: standard, pro, or max                 |
| `--caller-uac-account-id <id>` | string | no       | Caller UAC account ID                                                  |
| `--namespace-id <id>`          | string | no       | Product namespace ID (Token Plan default: namespace-1)                 |
| `--access-key-id <key>`        | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`    | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`     | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Interactive use: prefer `auth login --oauth`. The AK/SK auth label means OpenAPI credentials are needed; OAuth STS counts — you do not have to create a permanent AccessKey. See `auth login --help`.
- CI with STS: set AccessKey ID, Secret, and Security Token together — BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or the ALIBABA_CLOUD_* equivalents. Keep them valid for the whole job.

#### Examples

```bash
bl token-plan add-member --account-name dev_user --org-id org_123
```

```bash
bl token-plan add-member --account-name admin_user --org-id org_123 --org-role-code ORG_ADMIN
```

```bash
bl token-plan add-member --account-name member1 --org-id org_123 --spec-type standard
```

### `bl token-plan assign-seats`

| Field              | Value                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------- |
| **Name**           | `token-plan assign-seats`                                                                     |
| **Description**    | Batch assign Token Plan seats to members                                                      |
| **Authentication** | AK/SK                                                                                         |
| **Usage**          | `bl token-plan assign-seats --workspace-id <id> --seat-type <type> --account-id <id> [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                                            |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------- |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID, config: workspace_id)         |
| `--seat-type <type>`           | string | yes      | Seat tier: standard, pro, or max                                       |
| `--account-id <id>`            | array  | no       | Target member account ID (repeatable)                                  |
| `--caller-uac-account-id <id>` | string | no       | Caller UAC account ID                                                  |
| `--namespace-id <id>`          | string | no       | Product namespace ID (Token Plan default: namespace-1)                 |
| `--locale <locale>`            | string | no       | Language: zh-CN or en-US                                               |
| `--access-key-id <key>`        | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`    | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`     | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Interactive use: prefer `auth login --oauth`. The AK/SK auth label means OpenAPI credentials are needed; OAuth STS counts — you do not have to create a permanent AccessKey. See `auth login --help`.
- CI with STS: set AccessKey ID, Secret, and Security Token together — BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or the ALIBABA_CLOUD_* equivalents. Keep them valid for the whole job.

#### Examples

```bash
bl token-plan assign-seats --workspace-id ws_456 --seat-type standard --account-id acc_123
```

```bash
bl token-plan assign-seats --workspace-id ws_456 --seat-type pro --account-id acc_1 --account-id acc_2
```

### `bl token-plan autorenew get`

| Field              | Value                                                           |
| ------------------ | --------------------------------------------------------------- |
| **Name**           | `token-plan autorenew get`                                      |
| **Description**    | Check Token Plan auto-renewal status and renewal periods        |
| **Authentication** | AK/SK                                                           |
| **Usage**          | `bl token-plan autorenew get [--edition <personal\|team\|all>]` |

#### Flags

| Flag                              | Type   | Required | Description                                                            |
| --------------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--edition <personal\|team\|all>` | string | no       | Choose personal, team or all (default).                                |
| `--access-key-id <key>`           | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`       | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`        | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Read-only. Personal lookup also requires Console access. No renewal or payment is triggered.
- Interactive use: prefer `auth login --oauth`. The AK/SK auth label means OpenAPI credentials are needed; OAuth STS counts — you do not have to create a permanent AccessKey. See `auth login --help`.
- CI with STS: set AccessKey ID, Secret, and Security Token together — BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or the ALIBABA_CLOUD_* equivalents. Keep them valid for the whole job.

#### Examples

```bash
bl token-plan autorenew get
```

```bash
bl token-plan autorenew get --edition personal
```

```bash
bl token-plan autorenew get --edition team --output json
```

```bash
bl token-plan autorenew get --dry-run
```

### `bl token-plan catalog`

| Field              | Value                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| **Name**           | `token-plan catalog`                                                                                           |
| **Description**    | Compare Token Plan billing cycles, quotes, monthly credits, availability and models without signing in         |
| **Authentication** | No Auth                                                                                                        |
| **Usage**          | `bl token-plan catalog [--edition <personal\|team\|all>] [--include-models] [--anonymous] [--region <region>]` |

#### Flags

| Flag                                    | Type   | Required | Description                                            |
| --------------------------------------- | ------ | -------- | ------------------------------------------------------ |
| `--edition <personal\|team\|all>`       | string | no       | Select personal, team or all (default).                |
| `--region <cn-beijing\|ap-southeast-1>` | string | no       | Catalog region, Beijing or Singapore.                  |
| `--anonymous`                           | switch | no       | Skip account enrichment.                               |
| `--include-models`                      | switch | no       | Include the model list alongside each edition's count. |

#### Notes

- Domestic quotes are totals for each supported payment period, per seat for teams. Personal monthly Credits are plan card references. International team queries list models only.

#### Examples

```bash
bl token-plan catalog
```

```bash
bl token-plan catalog --edition team
```

```bash
bl token-plan catalog --anonymous
```

```bash
bl token-plan catalog --anonymous --region ap-southeast-1
```

```bash
bl token-plan catalog --edition personal --include-models
```

```bash
bl token-plan catalog --include-models --output json
```

### `bl token-plan create-key`

| Field              | Value                                                                    |
| ------------------ | ------------------------------------------------------------------------ |
| **Name**           | `token-plan create-key`                                                  |
| **Description**    | Create a Token Plan API key for a seat                                   |
| **Authentication** | AK/SK                                                                    |
| **Usage**          | `bl token-plan create-key --account-id <id> --workspace-id <id> [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                                            |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------- |
| `--account-id <id>`            | string | yes      | Target member account ID                                               |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID, config: workspace_id)         |
| `--description <text>`         | string | no       | API key description                                                    |
| `--caller-uac-account-id <id>` | string | no       | Caller UAC account ID                                                  |
| `--namespace-id <id>`          | string | no       | Product namespace ID (Token Plan default: namespace-1)                 |
| `--access-key-id <key>`        | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`    | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`     | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Interactive use: prefer `auth login --oauth`. The AK/SK auth label means OpenAPI credentials are needed; OAuth STS counts — you do not have to create a permanent AccessKey. See `auth login --help`.
- CI with STS: set AccessKey ID, Secret, and Security Token together — BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or the ALIBABA_CLOUD_* equivalents. Keep them valid for the whole job.

#### Examples

```bash
bl token-plan create-key --account-id acc_123 --workspace-id ws_456
```

```bash
bl token-plan create-key --account-id acc_123 --workspace-id ws_456 --description 'Dev key'
```

### `bl token-plan harness-quota`

| Field              | Value                                           |
| ------------------ | ----------------------------------------------- |
| **Name**           | `token-plan harness-quota`                      |
| **Description**    | Show Token Plan harness entitlement quota usage |
| **Authentication** | Console                                         |
| **Usage**          | `bl token-plan harness-quota [flags]`           |

#### Flags

| Flag                                     | Type   | Required | Description                                                |
| ---------------------------------------- | ------ | -------- | ---------------------------------------------------------- |
| `--type <official_tool\|infrastructure>` | string | no       | Filter harness list by type: official_tool, infrastructure |
| `--console-region <region>`              | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)   |
| `--console-site <site>`                  | string | no       | Console site: domestic, international                      |
| `--console-switch-agent <uid>`           | number | no       | Switch agent UID for delegated access                      |
| `--workspace-id <id>`                    | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                   |

#### Examples

```bash
bl token-plan harness-quota
```

```bash
bl token-plan harness-quota --type official_tool
```

```bash
bl token-plan harness-quota --output json
```

### `bl token-plan list-seats`

| Field              | Value                                     |
| ------------------ | ----------------------------------------- |
| **Name**           | `token-plan list-seats`                   |
| **Description**    | List Token Plan subscription seat details |
| **Authentication** | AK/SK                                     |
| **Usage**          | `bl token-plan list-seats [flags]`        |

#### Flags

| Flag                           | Type   | Required | Description                                                                       |
| ------------------------------ | ------ | -------- | --------------------------------------------------------------------------------- |
| `--page-no <n>`                | number | no       | Page number (default: 1)                                                          |
| `--page-size <n>`              | number | no       | Page size (default: 10)                                                           |
| `--caller-uac-account-id <id>` | string | no       | Caller UAC account ID                                                             |
| `--namespace-id <id>`          | string | no       | Product namespace ID (Token Plan default: namespace-1)                            |
| `--status <status>`            | array  | no       | Seat status filter (repeatable): CREATING, NORMAL, LIMIT, RELEASE, STOP, REFUNDED |
| `--status-list-str <json>`     | string | no       | StatusList as JSON string, e.g. '["NORMAL"]'                                      |
| `--seat-id <id>`               | string | no       | Filter by seat ID                                                                 |
| `--seat-type <type>`           | string | no       | Seat tier: standard, pro, or max                                                  |
| `--query-assigned <bool>`      | string | no       | Filter by assignment: true=assigned, false=unassigned                             |
| `--access-key-id <key>`        | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                    |
| `--access-key-secret <key>`    | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)            |
| `--security-token <token>`     | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)              |

#### Notes

- Interactive use: prefer `auth login --oauth`. The AK/SK auth label means OpenAPI credentials are needed; OAuth STS counts — you do not have to create a permanent AccessKey. See `auth login --help`.
- CI with STS: set AccessKey ID, Secret, and Security Token together — BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or the ALIBABA_CLOUD_* equivalents. Keep them valid for the whole job.

#### Examples

```bash
bl token-plan list-seats
```

```bash
bl token-plan list-seats --page-size 20 --status NORMAL
```

```bash
bl token-plan list-seats --query-assigned true --seat-type standard
```

### `bl token-plan org get`

| Field              | Value                                                        |
| ------------------ | ------------------------------------------------------------ |
| **Name**           | `token-plan org get`                                         |
| **Description**    | Show the current Token Plan organization and its SSO options |
| **Authentication** | AK/SK                                                        |
| **Usage**          | `bl token-plan org get`                                      |

#### Flags

| Flag                        | Type   | Required | Description                                                            |
| --------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Interactive use: prefer `auth login --oauth`. The AK/SK auth label means OpenAPI credentials are needed; OAuth STS counts — you do not have to create a permanent AccessKey. See `auth login --help`.
- CI with STS: set AccessKey ID, Secret, and Security Token together — BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or the ALIBABA_CLOUD_* equivalents. Keep them valid for the whole job.

#### Examples

```bash
bl token-plan org get
```

```bash
bl token-plan org get --output json
```

```bash
bl token-plan org get --dry-run
```

### `bl token-plan status`

| Field              | Value                                                                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| **Name**           | `token-plan status`                                                                                              |
| **Description**    | Check remaining Credits, seat ownership, recovery steps and 24-hour model and tool activity                      |
| **Authentication** | Console or OpenAPI by mode                                                                                       |
| **Usage**          | `bl token-plan status [--edition <personal\|team\|all>] [--seat-id <id>] [--tier <tier>] [--assignment <state>]` |

#### Flags

| Flag                                  | Type   | Required | Description                                                            |
| ------------------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--tier <standard\|pro\|max>`         | string | no       | Filter visible seats by tier in team mode.                             |
| `--assignment <assigned\|unassigned>` | string | no       | Filter visible seats by assignment in team mode.                       |
| `--seat-id <id>`                      | string | no       | Show one visible team seat.                                            |
| `--edition <personal\|team\|all>`     | string | no       | All visible editions (default), personal or team.                      |
| `--console-region <region>`           | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)               |
| `--console-site <site>`               | string | no       | Console site: domestic, international                                  |
| `--console-switch-agent <uid>`        | number | no       | Switch agent UID for delegated access                                  |
| `--workspace-id <id>`                 | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                               |
| `--access-key-id <key>`               | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`           | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`            | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- All shows the account, organization, roles, auto-renewal and balances for one OpenAPI identity. Check partial and errors before using the separate personal and team balances.
- Team mode uses OpenAPI credentials (OAuth STS supported). BSS supplies tier, seat and shared balances. Failed reads fall back independently to ModelStudio stats or paged details. Check sources and errors. --seat-id skips team summaries.
- Read-only. The preview lists all possible requests. Plans without tool benefits skip both tool queries.

#### Examples

```bash
bl token-plan status
```

```bash
bl token-plan status --edition personal --output json
```

```bash
bl token-plan status --edition all
```

```bash
bl token-plan status --edition all --output json
```

```bash
bl token-plan status --edition team
```

```bash
bl token-plan status --edition team --tier standard --assignment assigned
```

```bash
bl token-plan status --edition team --seat-id seat-example --output json
```

```bash
bl token-plan status --dry-run
```
