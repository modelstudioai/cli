# `bl benefit` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                                | Authentication | Description                                                                      |
| -------------------------------------- | -------------- | -------------------------------------------------------------------------------- |
| `bl benefit free-tier`                 | Console        | Query account-wide free-tier balances and auto-stop status by model              |
| `bl benefit free-tier free-quota-only` | Console        | Stop model calls when free quota is exhausted (--on) or allow paid usage (--off) |

## Command details

### `bl benefit free-tier`

| Field              | Value                                                                                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `benefit free-tier`                                                                                                                                                                                      |
| **Description**    | Query account-wide free-tier balances and auto-stop status by model                                                                                                                                      |
| **Authentication** | Console                                                                                                                                                                                                  |
| **Usage**          | `bl benefit free-tier [--model <model,...>] [--model-type <type,...>] [--quota-status <status>] [--free-quota-only <state>] [--expiring <days>] [--sort <field>] [--page <n>] [--page-size <n>] [--all]` |

#### Flags

| Flag                                                                                 | Type   | Required | Description                                                                                          |
| ------------------------------------------------------------------------------------ | ------ | -------- | ---------------------------------------------------------------------------------------------------- |
| `--quota-status <available\|used-50-to-80\|used-80-plus\|exhausted-or-expired\|all>` | string | no       | Quota status. Browse available balances by default. Use all to include exhausted and expired models. |
| `--model-type <type,...>`                                                            | string | no       | Model types, comma-separated. Choose text, vision, multimodal, audio or embedding.                   |
| `--free-quota-only <on\|off\|unsupported>`                                           | string | no       | Filter by the free quota only setting. This query does not change the setting.                       |
| `--page <n>`                                                                         | number | no       | Page number, starting at 1 (default: 1)                                                              |
| `--page-size <n>`                                                                    | number | no       | Rows per page (default: 20)                                                                          |
| `--model <model>`                                                                    | string | no       | Model name(s) to query, comma-separated for multiple                                                 |
| `--expiring <days>`                                                                  | string | no       | Only show quotas expiring within N days                                                              |
| `--sort <remaining\|expires>`                                                        | string | no       | Sort by remaining percentage or expiry date, ascending                                               |
| `--all`                                                                              | switch | no       | Return all matching rows. Cannot be combined with --page or --page-size.                             |
| `--console-region <region>`                                                          | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                             |
| `--console-site <site>`                                                              | string | no       | Console site: domestic, international                                                                |
| `--console-switch-agent <uid>`                                                       | number | no       | Switch agent UID for delegated access                                                                |

#### Notes

- used-50-to-80 covers 50% to under 80% used. used-80-plus covers 80% or more with a balance. A model lookup or an unsupported switch filter includes all statuses unless --quota-status is set.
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

```bash
bl benefit free-tier --quota-status exhausted-or-expired --all
```

```bash
bl benefit free-tier --model-type text,audio --free-quota-only off
```

```bash
bl benefit free-tier --quota-status all --page 2 --page-size 10 --output json
```

### `bl benefit free-tier free-quota-only`

| Field              | Value                                                                                                                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `benefit free-tier free-quota-only`                                                                                                                                                                                     |
| **Description**    | Stop model calls when free quota is exhausted (--on) or allow paid usage (--off)                                                                                                                                        |
| **Authentication** | Console                                                                                                                                                                                                                 |
| **Usage**          | `bl benefit free-tier free-quota-only (--model <model,...> \| --all) (--on \| --off) [--yes]`                                                                                                                           |
| **Risk**           | `high`                                                                                                                                                                                                                  |
| **Risk message**   | This changes free-tier auto-stop for the current Console account across workspaces. Enabling it makes calls fail once free quota is exhausted; disabling it allows pay-as-you-go charges after free quota is exhausted. |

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
