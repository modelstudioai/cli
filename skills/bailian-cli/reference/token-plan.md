# `bl token-plan` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                       | Authentication | Description                                     |
| ----------------------------- | -------------- | ----------------------------------------------- |
| `bl token-plan add-member`    | AK/SK          | Add a member to a Token Plan organization       |
| `bl token-plan assign-seats`  | AK/SK          | Batch assign Token Plan seats to members        |
| `bl token-plan create-key`    | AK/SK          | Create a Token Plan API key for a seat          |
| `bl token-plan harness-quota` | Console        | Show Token Plan harness entitlement quota usage |
| `bl token-plan list-seats`    | AK/SK          | List Token Plan subscription seat details       |

## Command details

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

- For first interactive use, prefer `auth login --oauth`. The AK/SK authentication label means OpenAPI signing credentials are required; it does not require creating a long-lived AccessKey. See `auth login --help` Notes.
- For unattended CI with temporary STS, supply AccessKey ID, AccessKey Secret, and Security Token from the same session: BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET / ALIBABA_CLOUD_SECURITY_TOKEN. Ensure they remain valid when the job runs.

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

- For first interactive use, prefer `auth login --oauth`. The AK/SK authentication label means OpenAPI signing credentials are required; it does not require creating a long-lived AccessKey. See `auth login --help` Notes.
- For unattended CI with temporary STS, supply AccessKey ID, AccessKey Secret, and Security Token from the same session: BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET / ALIBABA_CLOUD_SECURITY_TOKEN. Ensure they remain valid when the job runs.

#### Examples

```bash
bl token-plan assign-seats --workspace-id ws_456 --seat-type standard --account-id acc_123
```

```bash
bl token-plan assign-seats --workspace-id ws_456 --seat-type pro --account-id acc_1 --account-id acc_2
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

- For first interactive use, prefer `auth login --oauth`. The AK/SK authentication label means OpenAPI signing credentials are required; it does not require creating a long-lived AccessKey. See `auth login --help` Notes.
- For unattended CI with temporary STS, supply AccessKey ID, AccessKey Secret, and Security Token from the same session: BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET / ALIBABA_CLOUD_SECURITY_TOKEN. Ensure they remain valid when the job runs.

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

- For first interactive use, prefer `auth login --oauth`. The AK/SK authentication label means OpenAPI signing credentials are required; it does not require creating a long-lived AccessKey. See `auth login --help` Notes.
- For unattended CI with temporary STS, supply AccessKey ID, AccessKey Secret, and Security Token from the same session: BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET / ALIBABA_CLOUD_SECURITY_TOKEN. Ensure they remain valid when the job runs.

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
