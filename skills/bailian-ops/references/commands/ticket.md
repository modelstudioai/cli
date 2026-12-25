# `bl ticket` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

[Ticket workflow](../guides/ticket-workflow.md)

Index: [index.md](index.md)

## Commands in this group

| Command              | Authentication | Description                                                                                        |
| -------------------- | -------------- | -------------------------------------------------------------------------------------------------- |
| `bl ticket category` | AK/SK          | List the problem categories of an Alibaba Cloud product; a category is required to create a ticket |
| `bl ticket close`    | AK/SK          | Close an Alibaba Cloud ticket                                                                      |
| `bl ticket create`   | AK/SK          | Create an Alibaba Cloud ticket                                                                     |
| `bl ticket evaluate` | AK/SK          | Evaluate a finished Alibaba Cloud ticket                                                           |
| `bl ticket get`      | AK/SK          | Show an Alibaba Cloud ticket                                                                       |
| `bl ticket list`     | AK/SK          | List Alibaba Cloud tickets                                                                         |
| `bl ticket notes`    | AK/SK          | List the communication records of an Alibaba Cloud ticket                                          |
| `bl ticket product`  | AK/SK          | List Alibaba Cloud products that accept tickets, grouped by product directory                      |
| `bl ticket reopen`   | AK/SK          | Reopen a closed Alibaba Cloud ticket with a reason                                                 |
| `bl ticket reply`    | AK/SK          | Reply to an Alibaba Cloud ticket                                                                   |

## Command details

### `bl ticket category`

| Field              | Value                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| **Name**           | `ticket category`                                                                                  |
| **Description**    | List the problem categories of an Alibaba Cloud product; a category is required to create a ticket |
| **Authentication** | AK/SK                                                                                              |
| **Usage**          | `bl ticket category [--product <id\|name>] [flags]`                                                |

#### Flags

| Flag                        | Type   | Required | Description                                                                |
| --------------------------- | ------ | -------- | -------------------------------------------------------------------------- |
| `--product <id\|name>`      | string | no       | Product ID or exact product name from `ticket product`                     |
| `--name <keyword>`          | string | no       | Fuzzy match on category name                                               |
| `--lang <zh\|en\|jp>`       | string | no       | Response language for names and labels (default: follows the CLI language) |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)             |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)     |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)       |

#### Notes

- Tickets are an Alibaba Cloud resource, so this command needs OpenAPI credentials. Interactive use: prefer `auth login --oauth`; the OAuth session's STS credential is accepted, so you do not need a permanent AccessKey. See `auth login --help`.
- The endpoint follows the configured site (`--console-site`): the China site uses workorder.aliyuncs.com and the international site uses workorder.ap-southeast-1.aliyuncs.com. Tickets are not shared between sites.

#### Examples

```bash
bl ticket category --product 18550
```

```bash
bl ticket category --product 百炼
```

```bash
bl ticket category --product 百炼 --name 欠费
```

```bash
bl ticket category --output json
```

### `bl ticket close`

| Field              | Value                                                                                                 |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| **Name**           | `ticket close`                                                                                        |
| **Description**    | Close an Alibaba Cloud ticket                                                                         |
| **Authentication** | AK/SK                                                                                                 |
| **Usage**          | `bl ticket close <ticket-id> [flags]`                                                                 |
| **Risk**           | `high`                                                                                                |
| **Risk message**   | This closes a real ticket; support will stop working on it. Reopen it with `ticket reopen` if needed. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                        | Type   | Required | Description                                                             |
| --------------------------- | ------ | -------- | ----------------------------------------------------------------------- |
| `--uid <uid>`               | string | no       | Alibaba Cloud UID that owns the tickets (default: the caller's account) |
| `--yes`                     | switch | no       | Confirm this high-risk operation                                        |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)          |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)  |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)    |

#### Notes

- Tickets are an Alibaba Cloud resource, so this command needs OpenAPI credentials. Interactive use: prefer `auth login --oauth`; the OAuth session's STS credential is accepted, so you do not need a permanent AccessKey. See `auth login --help`.
- The endpoint follows the configured site (`--console-site`): the China site uses workorder.aliyuncs.com and the international site uses workorder.ap-southeast-1.aliyuncs.com. Tickets are not shared between sites.

#### Examples

```bash
bl ticket close 0005PYGCW --dry-run
```

```bash
# Only after explicit user confirmation:
bl ticket close 0005PYGCW --yes
```

### `bl ticket create`

| Field              | Value                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| **Name**           | `ticket create`                                                                                            |
| **Description**    | Create an Alibaba Cloud ticket                                                                             |
| **Authentication** | AK/SK                                                                                                      |
| **Usage**          | `bl ticket create --product <id\|name> --category <id\|name> --title <title> --description <text> [flags]` |
| **Risk**           | `high`                                                                                                     |
| **Risk message**   | This submits a real ticket to Alibaba Cloud support; support staff will see and act on it.                 |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                          | Type   | Required | Description                                                                |
| ----------------------------- | ------ | -------- | -------------------------------------------------------------------------- |
| `--product <id\|name>`        | string | yes      | Product ID or exact product name from `ticket product`                     |
| `--category <id\|name>`       | string | yes      | Problem category ID or exact name from `ticket category`                   |
| `--title <title>`             | string | yes      | Ticket title                                                               |
| `--description <text>`        | string | yes      | Ticket description (plain text)                                            |
| `--severity <normal\|urgent>` | string | no       | Severity: normal (default) or urgent                                       |
| `--email <email>`             | string | no       | Contact email for this ticket                                              |
| `--creator-id <uid>`          | string | no       | UID of the submitting account (only for reseller scenarios)                |
| `--uid <uid>`                 | string | no       | Alibaba Cloud UID that owns the tickets (default: the caller's account)    |
| `--lang <zh\|en\|jp>`         | string | no       | Response language for names and labels (default: follows the CLI language) |
| `--yes`                       | switch | no       | Confirm this high-risk operation                                           |
| `--access-key-id <key>`       | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)             |
| `--access-key-secret <key>`   | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)     |
| `--security-token <token>`    | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)       |

#### Notes

- Tickets are an Alibaba Cloud resource, so this command needs OpenAPI credentials. Interactive use: prefer `auth login --oauth`; the OAuth session's STS credential is accepted, so you do not need a permanent AccessKey. See `auth login --help`.
- The endpoint follows the configured site (`--console-site`): the China site uses workorder.aliyuncs.com and the international site uses workorder.ap-southeast-1.aliyuncs.com. Tickets are not shared between sites.
- The service allows at most 5 CreateTicket calls per minute. Attachments are not supported by this command yet.

#### Examples

```bash
bl ticket create --product 18550 --category 53812 --title "ECS backup failed" --description "Backup failed at 02:00" --dry-run
```

```bash
# Only after explicit user confirmation:
bl ticket create --product 18550 --category 53812 --title "..." --description "..." --severity urgent --yes  # Execute only after confirming
```

### `bl ticket evaluate`

| Field              | Value                                                                         |
| ------------------ | ----------------------------------------------------------------------------- |
| **Name**           | `ticket evaluate`                                                             |
| **Description**    | Evaluate a finished Alibaba Cloud ticket                                      |
| **Authentication** | AK/SK                                                                         |
| **Usage**          | `bl ticket evaluate <ticket-id> --solved <true\|false> --score <1-5> [flags]` |
| **Risk**           | `high`                                                                        |
| **Risk message**   | This submits a real rating for the ticket to Alibaba Cloud support.           |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                        | Type   | Required | Description                                                             |
| --------------------------- | ------ | -------- | ----------------------------------------------------------------------- |
| `--solved <true\|false>`    | string | yes      | Whether the ticket solved your problem                                  |
| `--score <1-5>`             | number | yes      | Star rating from 1 to 5                                                 |
| `--content <text>`          | string | no       | Evaluation text                                                         |
| `--uid <uid>`               | string | no       | Alibaba Cloud UID that owns the tickets (default: the caller's account) |
| `--yes`                     | switch | no       | Confirm this high-risk operation                                        |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)          |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)  |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)    |

#### Notes

- Tickets are an Alibaba Cloud resource, so this command needs OpenAPI credentials. Interactive use: prefer `auth login --oauth`; the OAuth session's STS credential is accepted, so you do not need a permanent AccessKey. See `auth login --help`.
- The endpoint follows the configured site (`--console-site`): the China site uses workorder.aliyuncs.com and the international site uses workorder.ap-southeast-1.aliyuncs.com. Tickets are not shared between sites.

#### Examples

```bash
bl ticket evaluate 0005PYGCW --solved true --score 5 --content "Thanks" --dry-run
```

```bash
# Only after explicit user confirmation:
bl ticket evaluate 0005PYGCW --solved true --score 5 --yes  # Execute only after confirming
```

### `bl ticket get`

| Field              | Value                               |
| ------------------ | ----------------------------------- |
| **Name**           | `ticket get`                        |
| **Description**    | Show an Alibaba Cloud ticket        |
| **Authentication** | AK/SK                               |
| **Usage**          | `bl ticket get <ticket-id> [flags]` |

#### Flags

| Flag                        | Type   | Required | Description                                                             |
| --------------------------- | ------ | -------- | ----------------------------------------------------------------------- |
| `--uid <uid>`               | string | no       | Alibaba Cloud UID that owns the tickets (default: the caller's account) |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)          |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)  |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)    |

#### Notes

- Tickets are an Alibaba Cloud resource, so this command needs OpenAPI credentials. Interactive use: prefer `auth login --oauth`; the OAuth session's STS credential is accepted, so you do not need a permanent AccessKey. See `auth login --help`.
- The endpoint follows the configured site (`--console-site`): the China site uses workorder.aliyuncs.com and the international site uses workorder.ap-southeast-1.aliyuncs.com. Tickets are not shared between sites.

#### Examples

```bash
bl ticket get 0005PYGCW
```

```bash
bl ticket get 0005PYGCW --output json
```

### `bl ticket list`

| Field              | Value                      |
| ------------------ | -------------------------- |
| **Name**           | `ticket list`              |
| **Description**    | List Alibaba Cloud tickets |
| **Authentication** | AK/SK                      |
| **Usage**          | `bl ticket list [flags]`   |

#### Flags

| Flag                                    | Type   | Required | Description                                                                                                                                    |
| --------------------------------------- | ------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `--status <status,status,...>`          | string | no       | Filter by status (comma-separated): assigned, dealing, wait_feedback, feedback, wait_confirm, confirmed; labels and ordinals are accepted      |
| `--keyword <keyword>`                   | string | no       | Fuzzy match against the ticket description                                                                                                     |
| `--created-from <date\|ms>`             | string | no       | Tickets created on or after this time; only applied together with --created-to (2026-01-01, 2026-01-01 10:00, ISO 8601, or epoch milliseconds) |
| `--created-to <date\|ms>`               | string | no       | Tickets created before this time; only applied together with --created-from (same formats)                                                     |
| `--ticket-id <ticket-id,ticket-id,...>` | string | no       | Only these tickets (comma-separated ticket IDs)                                                                                                |
| `--page-number <n>`                     | number | no       | Page number (default: 1)                                                                                                                       |
| `--page-size <10-100>`                  | number | no       | Page size (default: 10, range 10-100)                                                                                                          |
| `--uid <uid>`                           | string | no       | Alibaba Cloud UID that owns the tickets (default: the caller's account)                                                                        |
| `--access-key-id <key>`                 | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)                                                                                 |
| `--access-key-secret <key>`             | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)                                                                         |
| `--security-token <token>`              | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)                                                                           |

#### Notes

- Tickets are an Alibaba Cloud resource, so this command needs OpenAPI credentials. Interactive use: prefer `auth login --oauth`; the OAuth session's STS credential is accepted, so you do not need a permanent AccessKey. See `auth login --help`.
- The endpoint follows the configured site (`--console-site`): the China site uses workorder.aliyuncs.com and the international site uses workorder.ap-southeast-1.aliyuncs.com. Tickets are not shared between sites.

#### Examples

```bash
bl ticket list
```

```bash
bl ticket list --status wait_feedback
```

```bash
bl ticket list --status 待反馈,处理中 --page-size 20
```

```bash
bl ticket list --created-from 2026-01-01 --created-to 2026-12-31 --keyword ecs
```

```bash
bl ticket list --ticket-id 0005PYGCW,0006S6ZL6E
```

```bash
bl ticket list --output json
```

### `bl ticket notes`

| Field              | Value                                                     |
| ------------------ | --------------------------------------------------------- |
| **Name**           | `ticket notes`                                            |
| **Description**    | List the communication records of an Alibaba Cloud ticket |
| **Authentication** | AK/SK                                                     |
| **Usage**          | `bl ticket notes <ticket-id> [flags]`                     |

#### Flags

| Flag                        | Type   | Required | Description                                                             |
| --------------------------- | ------ | -------- | ----------------------------------------------------------------------- |
| `--uid <uid>`               | string | no       | Alibaba Cloud UID that owns the tickets (default: the caller's account) |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)          |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)  |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)    |

#### Notes

- Tickets are an Alibaba Cloud resource, so this command needs OpenAPI credentials. Interactive use: prefer `auth login --oauth`; the OAuth session's STS credential is accepted, so you do not need a permanent AccessKey. See `auth login --help`.
- The endpoint follows the configured site (`--console-site`): the China site uses workorder.aliyuncs.com and the international site uses workorder.ap-southeast-1.aliyuncs.com. Tickets are not shared between sites.

#### Examples

```bash
bl ticket notes 0005PYGCW
```

```bash
bl ticket notes 0005PYGCW --output json
```

### `bl ticket product`

| Field              | Value                                                                         |
| ------------------ | ----------------------------------------------------------------------------- |
| **Name**           | `ticket product`                                                              |
| **Description**    | List Alibaba Cloud products that accept tickets, grouped by product directory |
| **Authentication** | AK/SK                                                                         |
| **Usage**          | `bl ticket product [flags]`                                                   |

#### Flags

| Flag                        | Type   | Required | Description                                                                |
| --------------------------- | ------ | -------- | -------------------------------------------------------------------------- |
| `--name <keyword>`          | string | no       | Fuzzy match on product name                                                |
| `--lang <zh\|en\|jp>`       | string | no       | Response language for names and labels (default: follows the CLI language) |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)             |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)     |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)       |

#### Notes

- Tickets are an Alibaba Cloud resource, so this command needs OpenAPI credentials. Interactive use: prefer `auth login --oauth`; the OAuth session's STS credential is accepted, so you do not need a permanent AccessKey. See `auth login --help`.
- The endpoint follows the configured site (`--console-site`): the China site uses workorder.aliyuncs.com and the international site uses workorder.ap-southeast-1.aliyuncs.com. Tickets are not shared between sites.

#### Examples

```bash
bl ticket product
```

```bash
bl ticket product --name 百炼
```

```bash
bl ticket product --name bailian --lang en
```

```bash
bl ticket product --output json
```

### `bl ticket reopen`

| Field              | Value                                                                              |
| ------------------ | ---------------------------------------------------------------------------------- |
| **Name**           | `ticket reopen`                                                                    |
| **Description**    | Reopen a closed Alibaba Cloud ticket with a reason                                 |
| **Authentication** | AK/SK                                                                              |
| **Usage**          | `bl ticket reopen <ticket-id> (--content <text> \| --content-file <path>) [flags]` |
| **Risk**           | `high`                                                                             |
| **Risk message**   | This reopens a real ticket and sends the reason to Alibaba Cloud support.          |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                        | Type   | Required | Description                                                               |
| --------------------------- | ------ | -------- | ------------------------------------------------------------------------- |
| `--content <text>`          | string | no       | Plain text content                                                        |
| `--content-file <path>`     | string | no       | Read the content from a UTF-8 text file (takes precedence over --content) |
| `--uid <uid>`               | string | no       | Alibaba Cloud UID that owns the tickets (default: the caller's account)   |
| `--yes`                     | switch | no       | Confirm this high-risk operation                                          |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)            |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)    |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)      |

#### Notes

- Tickets are an Alibaba Cloud resource, so this command needs OpenAPI credentials. Interactive use: prefer `auth login --oauth`; the OAuth session's STS credential is accepted, so you do not need a permanent AccessKey. See `auth login --help`.
- The endpoint follows the configured site (`--console-site`): the China site uses workorder.aliyuncs.com and the international site uses workorder.ap-southeast-1.aliyuncs.com. Tickets are not shared between sites.
- The service allows at most 10 ReopenTicket calls per minute.

#### Examples

```bash
bl ticket reopen 0005PYGCW --content "The problem came back" --dry-run
```

```bash
# Only after explicit user confirmation:
bl ticket reopen 0005PYGCW --content "The problem came back" --yes  # Execute only after confirming
```

### `bl ticket reply`

| Field              | Value                                                                             |
| ------------------ | --------------------------------------------------------------------------------- |
| **Name**           | `ticket reply`                                                                    |
| **Description**    | Reply to an Alibaba Cloud ticket                                                  |
| **Authentication** | AK/SK                                                                             |
| **Usage**          | `bl ticket reply <ticket-id> (--content <text> \| --content-file <path>) [flags]` |
| **Risk**           | `high`                                                                            |
| **Risk message**   | This sends a real reply to Alibaba Cloud support; support staff will see it.      |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                        | Type   | Required | Description                                                               |
| --------------------------- | ------ | -------- | ------------------------------------------------------------------------- |
| `--content <text>`          | string | no       | Plain text content                                                        |
| `--content-file <path>`     | string | no       | Read the content from a UTF-8 text file (takes precedence over --content) |
| `--encrypt`                 | switch | no       | Encrypt the reply content                                                 |
| `--uid <uid>`               | string | no       | Alibaba Cloud UID that owns the tickets (default: the caller's account)   |
| `--yes`                     | switch | no       | Confirm this high-risk operation                                          |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)            |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET)    |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)      |

#### Notes

- Tickets are an Alibaba Cloud resource, so this command needs OpenAPI credentials. Interactive use: prefer `auth login --oauth`; the OAuth session's STS credential is accepted, so you do not need a permanent AccessKey. See `auth login --help`.
- The endpoint follows the configured site (`--console-site`): the China site uses workorder.aliyuncs.com and the international site uses workorder.ap-southeast-1.aliyuncs.com. Tickets are not shared between sites.

#### Examples

```bash
bl ticket reply 0005PYGCW --content "The issue is still happening" --dry-run
```

```bash
# Only after explicit user confirmation:
bl ticket reply 0005PYGCW --content "The issue is still happening" --yes  # Execute only after confirming
```
