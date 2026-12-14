# `bl benefit` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                                | Authentication | Description                                                                      |
| -------------------------------------- | -------------- | -------------------------------------------------------------------------------- |
| `bl benefit free-tier`                 | Console        | Query free-tier quota for models (all models if --model is omitted)              |
| `bl benefit free-tier free-quota-only` | Console        | Stop model calls when free quota is exhausted (--on) or allow paid usage (--off) |

## Command details

### `bl benefit free-tier`

| Field              | Value                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| **Name**           | `benefit free-tier`                                                                                |
| **Description**    | Query free-tier quota for models (all models if --model is omitted)                                |
| **Authentication** | Console                                                                                            |
| **Usage**          | `bl benefit free-tier [--model <model>[,model2,...]] [--expiring <days>] [--sort <field>] [--all]` |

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

#### Notes

- JSON usageBand is low (<50% used), medium (50–<80%), high (80–<100%), exhausted or null for unknown/expired quotas.

#### Examples

```bash
bl benefit free-tier
```

```bash
bl benefit free-tier --model qwen3-max
```

```bash
bl benefit free-tier --model qwen3-max,qwen-turbo
```

```bash
bl benefit free-tier --expiring 30
```

```bash
bl benefit free-tier --sort remaining
```

```bash
bl benefit free-tier --all
```

```bash
bl benefit free-tier --model qwen-turbo --output json
```

```bash
bl benefit free-tier --model qwen3-max --console-region cn-beijing
```

### `bl benefit free-tier free-quota-only`

| Field              | Value                                                                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `benefit free-tier free-quota-only`                                                                                                                                   |
| **Description**    | Stop model calls when free quota is exhausted (--on) or allow paid usage (--off)                                                                                      |
| **Authentication** | Console                                                                                                                                                               |
| **Usage**          | `bl benefit free-tier free-quota-only (--model <model,...> \| --all) (--on \| --off) [--yes]`                                                                         |
| **Risk**           | `high`                                                                                                                                                                |
| **Risk message**   | This changes free-tier auto-stop. Enabling it makes calls fail once free quota is exhausted; disabling it allows pay-as-you-go charges after free quota is exhausted. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--model <model>`              | string | no       | Model name(s), comma-separated for multiple              |
| `--all`                        | switch | no       | Apply to all free-tier models                            |
| `--on`                         | switch | no       | Stop when free quota runs out                            |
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
bl benefit free-tier free-quota-only --model qwen-plus --on --dry-run
```

```bash
# Only after explicit user confirmation:
bl benefit free-tier free-quota-only --model qwen-plus,qwen-turbo --on --yes
```

```bash
bl benefit free-tier free-quota-only --all --off --dry-run
```
