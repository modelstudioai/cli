# `bl workspace` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command             | Authentication | Description                                                 |
| ------------------- | -------------- | ----------------------------------------------------------- |
| `bl workspace init` | AK/SK          | Initialize Bailian workspace and activate postpaid services |
| `bl workspace list` | Console        | List all workspaces                                         |

## Command details

### `bl workspace init`

| Field              | Value                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| **Name**           | `workspace init`                                                                                 |
| **Description**    | Initialize Bailian workspace and activate postpaid services                                      |
| **Authentication** | AK/SK                                                                                            |
| **Usage**          | `bl workspace init [flags]`                                                                      |
| **Risk**           | `high`                                                                                           |
| **Risk message**   | This initializes the workspace, configures user permissions, and may activate postpaid services. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                        | Type   | Required | Description                                                            |
| --------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--yes`                     | switch | no       | Confirm this high-risk operation                                       |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Use --dry-run to preview or --yes to execute. Uses the selected OpenAPI credentials (AK/SK or Aliyun OAuth) unless you pass an explicit key pair.
- For production OAuth, configure --bailiancontrol-host at login. If signed out of Console, exchanging stored OpenAPI credentials signs you back in.

#### Examples

```bash
bl workspace init --dry-run
```

```bash
# Only after explicit user confirmation:
bl workspace init --yes
```

```bash
# Only after explicit user confirmation:
bl workspace init --access-key-id <id> --access-key-secret <secret> --yes
```

### `bl workspace list`

| Field              | Value                       |
| ------------------ | --------------------------- |
| **Name**           | `workspace list`            |
| **Description**    | List all workspaces         |
| **Authentication** | Console                     |
| **Usage**          | `bl workspace list [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--list <n>`                   | string | no       | Limit number of results                                  |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Examples

```bash
bl workspace list
```

```bash
bl workspace list --list 5
```

```bash
bl workspace list --output json
```
