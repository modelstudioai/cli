# `bl token-plan` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

[Token Plan offers, usage, seats and agent setup](../guides/token-plan.md)

Index: [index.md](index.md)

## Commands in this group

| Command                            | Authentication             | Description                                                                                            |
| ---------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------ |
| `bl token-plan account get`        | AK/SK                      | Show your Token Plan account, organization roles and workspace memberships                             |
| `bl token-plan add-member`         | AK/SK                      | Add a member to a Token Plan organization                                                              |
| `bl token-plan assign-seats`       | AK/SK                      | Assign seats after checking the entire batch                                                           |
| `bl token-plan autorenew get`      | AK/SK                      | Check Token Plan auto-renewal status and renewal periods                                               |
| `bl token-plan autorenew periods`  | AK/SK                      | List supported renewal periods                                                                         |
| `bl token-plan autorenew set`      | AK/SK                      | Change auto-renewal after checking the subscription                                                    |
| `bl token-plan catalog`            | No Auth                    | Compare Token Plan billing cycles, quotes, monthly credits, availability and models without signing in |
| `bl token-plan connect`            | Console or OpenAPI by mode | Verify a subscription and configure one agent                                                          |
| `bl token-plan create-key`         | AK/SK                      | Create a Token Plan API key for a seat                                                                 |
| `bl token-plan harness-quota`      | Console                    | Show Token Plan harness entitlement quota usage                                                        |
| `bl token-plan invite link create` | AK/SK                      | Create a private invitation link                                                                       |
| `bl token-plan invite link get`    | AK/SK                      | Check invitation, optionally save privately                                                            |
| `bl token-plan invite link revoke` | AK/SK                      | Permanently revoke the current invitation link                                                         |
| `bl token-plan key create`         | Console                    | Create a personal key in a new private file                                                            |
| `bl token-plan key get`            | Console                    | Read personal key IDs only                                                                             |
| `bl token-plan key reset`          | Console                    | Reset personal key. The old key stops working immediately.                                             |
| `bl token-plan list-seats`         | AK/SK                      | List Token Plan subscription seat details                                                              |
| `bl token-plan org get`            | AK/SK                      | Show the current Token Plan organization and its SSO options                                           |
| `bl token-plan payment get`        | AK/SK                      | Check Alipay withholding agreement                                                                     |
| `bl token-plan payment unbind`     | AK/SK                      | Unbind Alipay. Future automatic deductions may fail.                                                   |
| `bl token-plan revoke-seats`       | AK/SK                      | Revoke seats only. Membership remains and key invalidation is not guaranteed.                          |
| `bl token-plan status`             | Console or OpenAPI by mode | Check remaining Credits, seat ownership, recovery steps and 24-hour model and tool activity            |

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
| **Risk**           | `high`                                                                 |
| **Risk message**   | Add the named account with the displayed role                          |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                                      | Type   | Required | Description                                                            |
| ----------------------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--account-name <name>`                   | string | yes      | Member display name                                                    |
| `--org-id <id>`                           | string | yes      | Organization ID                                                        |
| `--org-role-code <ORG_ADMIN\|ORG_MEMBER>` | string | no       | Organization role: ORG_ADMIN or ORG_MEMBER (default: ORG_MEMBER)       |
| `--spec-type <type>`                      | string | no       | Seat tier to assign on creation: standard, pro, or max                 |
| `--caller-uac-account-id <id>`            | string | no       | Caller UAC account ID                                                  |
| `--namespace-id <id>`                     | string | no       | Product namespace ID (Token Plan default: namespace-1)                 |
| `--workspace-id <id>`                     | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID, config: workspace_id)         |
| `--yes`                                   | switch | no       | Confirm this high-risk operation                                       |
| `--access-key-id <key>`                   | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`               | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`                | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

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
| **Description**    | Assign seats after checking the entire batch                                                  |
| **Authentication** | AK/SK                                                                                         |
| **Usage**          | `bl token-plan assign-seats --workspace-id <id> --account-id <id> --seat-type <type> [flags]` |
| **Risk**           | `high`                                                                                        |
| **Risk message**   | Assign seats after checking the entire batch                                                  |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                                            |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------- |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID, config: workspace_id)         |
| `--caller-uac-account-id <id>` | string | no       | Caller UAC account ID                                                  |
| `--namespace-id <id>`          | string | no       | Product namespace ID (Token Plan default: namespace-1)                 |
| `--account-id <id>`            | array  | yes      | Member account ID (repeatable)                                         |
| `--seat-type <type>`           | string | yes      | Seat tier                                                              |
| `--locale <locale>`            | string | no       | API locale                                                             |
| `--yes`                        | switch | no       | Confirm this high-risk operation                                       |
| `--access-key-id <key>`        | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`    | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`     | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Interactive use: prefer `auth login --oauth`. The AK/SK auth label means OpenAPI credentials are needed; OAuth STS counts — you do not have to create a permanent AccessKey. See `auth login --help`.
- CI with STS: set AccessKey ID, Secret, and Security Token together — BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or the ALIBABA_CLOUD_* equivalents. Keep them valid for the whole job.

#### Examples

```bash
bl token-plan assign-seats --workspace-id ws_456 --account-id acc_1 --account-id acc_2 --seat-type pro --dry-run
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

### `bl token-plan autorenew periods`

| Field              | Value                                                        |
| ------------------ | ------------------------------------------------------------ |
| **Name**           | `token-plan autorenew periods`                               |
| **Description**    | List supported renewal periods                               |
| **Authentication** | AK/SK                                                        |
| **Usage**          | `bl token-plan autorenew periods --edition <personal\|team>` |

#### Flags

| Flag                         | Type   | Required | Description                                                            |
| ---------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--edition <personal\|team>` | string | yes      | Target subscription                                                    |
| `--access-key-id <key>`      | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`  | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`   | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Examples

```bash
bl token-plan autorenew periods --edition team
```

### `bl token-plan autorenew set`

| Field              | Value                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------- |
| **Name**           | `token-plan autorenew set`                                                                    |
| **Description**    | Change auto-renewal after checking the subscription                                           |
| **Authentication** | AK/SK                                                                                         |
| **Usage**          | `bl token-plan autorenew set --edition <personal\|team> --mode <on\|off> [--period <period>]` |
| **Risk**           | `high`                                                                                        |
| **Risk message**   | Change automatic renewal. Enabling may result in future charges.                              |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                         | Type   | Required | Description                                                            |
| ---------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--edition <personal\|team>` | string | yes      | Target subscription                                                    |
| `--mode <on\|off>`           | string | yes      | Turn renewal on or off                                                 |
| `--period <period>`          | string | no       | Supported period, e.g. 1M or 1Y                                        |
| `--yes`                      | switch | no       | Confirm this high-risk operation                                       |
| `--access-key-id <key>`      | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`  | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`   | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Examples

```bash
bl token-plan autorenew set --edition personal --mode on --period 1M --dry-run
```

```bash
bl token-plan autorenew set --edition team --mode off --dry-run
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

- Sign in for estimated personal purchase status and reasons (JSON: editions[].offers[].eligibility). Confirm billing cycle and eligibility on Buy.
- Domestic quotes are totals for each supported payment period, per seat for teams. Personal monthly Credits are plan card references. International teams support monthly and annual USD quotes per seat, before tax; check taxes on Buy. Their tier quotas use verified product configuration, not live subscription balances.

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

### `bl token-plan connect`

| Field              | Value                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| **Name**           | `token-plan connect`                                                                                       |
| **Description**    | Verify a subscription and configure one agent                                                              |
| **Authentication** | Console or OpenAPI by mode                                                                                 |
| **Usage**          | `bl token-plan connect --edition <edition> --agent <name> --model <model> [--preview] [--key-file <path>]` |
| **Risk**           | `high`                                                                                                     |
| **Risk message**   | Update local agent configuration and credentials. No model calls.                                          |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                                                                      | Type   | Required | Description                                                            |
| ------------------------------------------------------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--edition <personal\|team>`                                              | string | yes      | Target subscription                                                    |
| `--preview`                                                               | switch | no       | Inspect live state without writing                                     |
| `--agent <claude-code\|qwen-code\|opencode\|openclaw\|hermes\|codex\|pi>` | string | yes      | Host agent                                                             |
| `--model <model>`                                                         | string | yes      | Model in this edition                                                  |
| `--key-file <path>`                                                       | string | no       | Private Token Plan key file (sk-sp-) required for writes               |
| `--with-tools <code>`                                                     | array  | no       | Tool plan code for setup guidance (repeatable)                         |
| `--yes`                                                                   | switch | no       | Confirm this high-risk operation                                       |
| `--console-region <region>`                                               | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)               |
| `--console-site <site>`                                                   | string | no       | Console site: domestic, international                                  |
| `--console-switch-agent <uid>`                                            | number | no       | Switch agent UID for delegated access                                  |
| `--workspace-id <id>`                                                     | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                               |
| `--access-key-id <key>`                                                   | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`                                               | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`                                                | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Choose a model ID from catalog --include-models. No key creation, bulk installation or inference. A local check cannot prove a key works. Tools are guidance only.

#### Examples

```bash
bl token-plan connect --edition personal --agent codex --model <model-id> --preview
```

### `bl token-plan create-key`

| Field              | Value                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------- |
| **Name**           | `token-plan create-key`                                                                       |
| **Description**    | Create a Token Plan API key for a seat                                                        |
| **Authentication** | AK/SK                                                                                         |
| **Usage**          | `bl token-plan create-key --account-id <id> --workspace-id <id> --secret-file <path> [flags]` |
| **Risk**           | `high`                                                                                        |
| **Risk message**   | Create a team seat key and save once                                                          |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                                            |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------- |
| `--secret-file <path>`         | string | yes      | New private file for the secret (0600, never overwrite)                |
| `--account-id <id>`            | string | yes      | Target member account ID                                               |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID, config: workspace_id)         |
| `--name <text>`                | string | no       | API key name (1–128 characters, default: CLI)                          |
| `--description <text>`         | string | no       | API key description (up to 200 characters)                             |
| `--caller-uac-account-id <id>` | string | no       | Caller UAC account ID                                                  |
| `--namespace-id <id>`          | string | no       | Product namespace ID (Token Plan default: namespace-1)                 |
| `--yes`                        | switch | no       | Confirm this high-risk operation                                       |
| `--access-key-id <key>`        | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`    | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`     | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Interactive use: prefer `auth login --oauth`. The AK/SK auth label means OpenAPI credentials are needed; OAuth STS counts — you do not have to create a permanent AccessKey. See `auth login --help`.
- CI with STS: set AccessKey ID, Secret, and Security Token together — BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or the ALIBABA_CLOUD_* equivalents. Keep them valid for the whole job.

#### Examples

```bash
bl token-plan create-key --account-id acc_123 --workspace-id ws_456 --secret-file ./seat.key
```

```bash
bl token-plan create-key --account-id acc_123 --workspace-id ws_456 --secret-file ./seat.key --name dev --description 'Dev key'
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

### `bl token-plan invite link create`

| Field              | Value                                                                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| **Name**           | `token-plan invite link create`                                                                                  |
| **Description**    | Create a private invitation link                                                                                 |
| **Authentication** | AK/SK                                                                                                            |
| **Usage**          | `bl token-plan invite link create --org-id <id> --sso-source <source> --expire-type <type> --secret-file <path>` |
| **Risk**           | `high`                                                                                                           |
| **Risk message**   | Create a private invitation link                                                                                 |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                                                | Type   | Required | Description                                                            |
| --------------------------------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--org-id <id>`                                     | string | yes      | Expected organization                                                  |
| `--secret-file <path>`                              | string | yes      | New private file for the secret (0600, never overwrite)                |
| `--sso-source <DINGTALK\|SAML>`                     | string | yes      | Authentication source                                                  |
| `--expire-type <DAYS_7\|DAYS_30\|MONTHS_6\|YEAR_1>` | string | yes      | Link lifetime                                                          |
| `--yes`                                             | switch | no       | Confirm this high-risk operation                                       |
| `--access-key-id <key>`                             | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`                         | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`                          | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Examples

```bash
bl token-plan invite link create --org-id org_example --sso-source SAML --expire-type DAYS_7 --secret-file ./invite.txt --dry-run
```

### `bl token-plan invite link get`

| Field              | Value                                                                |
| ------------------ | -------------------------------------------------------------------- |
| **Name**           | `token-plan invite link get`                                         |
| **Description**    | Check invitation, optionally save privately                          |
| **Authentication** | AK/SK                                                                |
| **Usage**          | `bl token-plan invite link get --org-id <id> [--secret-file <path>]` |

#### Flags

| Flag                        | Type   | Required | Description                                                            |
| --------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--org-id <id>`             | string | yes      | Expected organization                                                  |
| `--secret-file <path>`      | string | no       | New private file for the secret (0600, never overwrite)                |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Examples

```bash
bl token-plan invite link get --org-id org_example --dry-run
```

### `bl token-plan invite link revoke`

| Field              | Value                                                    |
| ------------------ | -------------------------------------------------------- |
| **Name**           | `token-plan invite link revoke`                          |
| **Description**    | Permanently revoke the current invitation link           |
| **Authentication** | AK/SK                                                    |
| **Usage**          | `bl token-plan invite link revoke --org-id <id> [--yes]` |
| **Risk**           | `high`                                                   |
| **Risk message**   | Permanently revoke the current invitation link           |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                        | Type   | Required | Description                                                            |
| --------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--org-id <id>`             | string | yes      | Expected organization                                                  |
| `--yes`                     | switch | no       | Confirm this high-risk operation                                       |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Examples

```bash
bl token-plan invite link revoke --org-id org_example --dry-run
```

### `bl token-plan key create`

| Field              | Value                                                           |
| ------------------ | --------------------------------------------------------------- |
| **Name**           | `token-plan key create`                                         |
| **Description**    | Create a personal key in a new private file                     |
| **Authentication** | Console                                                         |
| **Usage**          | `bl token-plan key create --secret-file <path> [flags] [--yes]` |
| **Risk**           | `high`                                                          |
| **Risk message**   | Create a personal key in a new private file                     |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--secret-file <path>`         | string | yes      | New private file for the secret (0600, never overwrite)  |
| `--parent-key-id <id>`         | string | no       | Main key ID for a child key                              |
| `--name <name>`                | string | no       | Key name (1–128, default CLI)                            |
| `--description <text>`         | string | no       | Description (up to 200 characters)                       |
| `--yes`                        | switch | no       | Confirm this high-risk operation                         |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Examples

```bash
bl token-plan key create --secret-file ./personal.key --dry-run
```

```bash
bl token-plan key create --name Dev --description Testing --parent-key-id 42 --secret-file ./child.key --dry-run
```

### `bl token-plan key get`

| Field              | Value                                       |
| ------------------ | ------------------------------------------- |
| **Name**           | `token-plan key get`                        |
| **Description**    | Read personal key IDs only                  |
| **Authentication** | Console                                     |
| **Usage**          | `bl token-plan key get [--include-derived]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--include-derived`            | switch | no       | Include child IDs                                        |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Examples

```bash
bl token-plan key get --include-derived --output json
```

### `bl token-plan key reset`

| Field              | Value                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------- |
| **Name**           | `token-plan key reset`                                                                 |
| **Description**    | Reset personal key. The old key stops working immediately.                             |
| **Authentication** | Console                                                                                |
| **Usage**          | `bl token-plan key reset --secret-file <path> [flags] [--confirm-target <code> --yes]` |
| **Risk**           | `high`                                                                                 |
| **Risk message**   | Reset personal key. The old key stops working immediately.                             |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                                                |
| ------------------------------ | ------ | -------- | -------------------------------------------------------------------------- |
| `--secret-file <path>`         | string | yes      | New private file for the secret (0600, never overwrite)                    |
| `--parent-key-id <id>`         | string | no       | Main key ID for a child key                                                |
| `--confirm-target <code>`      | string | no       | Target code shown after remote verification. Required with --yes to reset. |
| `--child-key-id <id>`          | string | no       | Child to reset with --parent-key-id                                        |
| `--yes`                        | switch | no       | Confirm this high-risk operation                                           |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                   |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                      |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                      |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                   |

#### Notes

- --dry-run checks the local file only. Run without --dry-run or --yes to review the account, site and key IDs. After explicit approval, repeat with the displayed --confirm-target code and --yes.

#### Examples

```bash
bl token-plan key reset --secret-file ./personal.key --dry-run
```

```bash
bl token-plan key reset --child-key-id 43 --parent-key-id 42 --secret-file ./child.key --dry-run
```

```bash
bl token-plan key reset --secret-file ./personal.key
```

```bash
# Only after explicit user confirmation:
bl token-plan key reset --secret-file ./personal.key --confirm-target <code> --yes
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
| `--page-no <n>`                | number | no       | Return only one page (default: all)                                               |
| `--page-size <n>`              | number | no       | Page size (default: 20 for all pages)                                             |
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

### `bl token-plan payment get`

| Field              | Value                                                  |
| ------------------ | ------------------------------------------------------ |
| **Name**           | `token-plan payment get`                               |
| **Description**    | Check Alipay withholding agreement                     |
| **Authentication** | AK/SK                                                  |
| **Usage**          | `bl token-plan payment get --edition <personal\|team>` |

#### Flags

| Flag                         | Type   | Required | Description                                                            |
| ---------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--edition <personal\|team>` | string | yes      | Target subscription                                                    |
| `--access-key-id <key>`      | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`  | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`   | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Examples

```bash
bl token-plan payment get --edition personal
```

### `bl token-plan payment unbind`

| Field              | Value                                                             |
| ------------------ | ----------------------------------------------------------------- |
| **Name**           | `token-plan payment unbind`                                       |
| **Description**    | Unbind Alipay. Future automatic deductions may fail.              |
| **Authentication** | AK/SK                                                             |
| **Usage**          | `bl token-plan payment unbind --edition <personal\|team> [--yes]` |
| **Risk**           | `high`                                                            |
| **Risk message**   | Unbind Alipay. Future automatic deductions may fail.              |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                         | Type   | Required | Description                                                            |
| ---------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--edition <personal\|team>` | string | yes      | Target subscription                                                    |
| `--yes`                      | switch | no       | Confirm this high-risk operation                                       |
| `--access-key-id <key>`      | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`  | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`   | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Examples

```bash
bl token-plan payment unbind --edition team --dry-run
```

### `bl token-plan revoke-seats`

| Field              | Value                                                                         |
| ------------------ | ----------------------------------------------------------------------------- |
| **Name**           | `token-plan revoke-seats`                                                     |
| **Description**    | Revoke seats only. Membership remains and key invalidation is not guaranteed. |
| **Authentication** | AK/SK                                                                         |
| **Usage**          | `bl token-plan revoke-seats --workspace-id <id> --account-id <id> [flags]`    |
| **Risk**           | `high`                                                                        |
| **Risk message**   | Revoke seats only. Membership remains and key invalidation is not guaranteed. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                                            |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------- |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID, config: workspace_id)         |
| `--caller-uac-account-id <id>` | string | no       | Caller UAC account ID                                                  |
| `--namespace-id <id>`          | string | no       | Product namespace ID (Token Plan default: namespace-1)                 |
| `--account-id <id>`            | array  | yes      | Member account ID (repeatable)                                         |
| `--seat-type <type>`           | string | no       | Seat tier                                                              |
| `--locale <locale>`            | string | no       | API locale                                                             |
| `--yes`                        | switch | no       | Confirm this high-risk operation                                       |
| `--access-key-id <key>`        | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`    | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`     | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Interactive use: prefer `auth login --oauth`. The AK/SK auth label means OpenAPI credentials are needed; OAuth STS counts — you do not have to create a permanent AccessKey. See `auth login --help`.
- CI with STS: set AccessKey ID, Secret, and Security Token together — BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or the ALIBABA_CLOUD_* equivalents. Keep them valid for the whole job.

#### Examples

```bash
bl token-plan revoke-seats --workspace-id ws_456 --account-id acc_1 --account-id acc_2 --dry-run
```

### `bl token-plan status`

| Field              | Value                                                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `token-plan status`                                                                                                                 |
| **Description**    | Check remaining Credits, seat ownership, recovery steps and 24-hour model and tool activity                                         |
| **Authentication** | Console or OpenAPI by mode                                                                                                          |
| **Usage**          | `bl token-plan status [--include-prices] [--edition <personal\|team\|all>] [--seat-id <id>] [--tier <tier>] [--assignment <state>]` |

#### Flags

| Flag                                  | Type   | Required | Description                                                            |
| ------------------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--include-prices`                    | switch | no       | Also query public catalog prices (no order)                            |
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

- Personal usage reports promotional Credits separately from base quota, add-ons and tool benefits. Check usage.promoStatus before using usage.promoRemainingCredits.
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
