# `bl usage` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                | Authentication | Description                                                  |
| ---------------------- | -------------- | ------------------------------------------------------------ |
| `bl usage coding-plan` | Console        | Show Coding Plan quota usage                                 |
| `bl usage token-plan`  | Console        | Show personal Token Plan quota usage and promotional Credits |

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
