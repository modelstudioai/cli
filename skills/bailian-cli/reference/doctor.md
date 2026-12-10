# `bl doctor` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command             | Authentication                  | Description                                                        |
| ------------------- | ------------------------------- | ------------------------------------------------------------------ |
| `bl doctor`         | No Auth                         | Run an offline local checkup of the Bailian CLI                    |
| `bl doctor account` | API Key when required by source | Report account-side fields with read-only queries                  |
| `bl doctor agent`   | No Auth                         | Check skill installation links for each local agent host (offline) |
| `bl doctor auth`    | API Key when required by source | Verify Bailian credentials against the platform (online)           |

## Command details

### `bl doctor`

| Field              | Value                                           |
| ------------------ | ----------------------------------------------- |
| **Name**           | `doctor`                                        |
| **Description**    | Run an offline local checkup of the Bailian CLI |
| **Authentication** | No Auth                                         |
| **Usage**          | `bl doctor [flags]`                             |

#### Flags

_No command-specific flags._

#### Notes

- Offline by design: reports local state only. It does not verify credentials, network reachability, or MCP connectivity; those run only via an explicit subcommand.

#### Examples

```bash
bl doctor
```

```bash
bl doctor --output json
```

### `bl doctor account`

| Field              | Value                                             |
| ------------------ | ------------------------------------------------- |
| **Name**           | `doctor account`                                  |
| **Description**    | Report account-side fields with read-only queries |
| **Authentication** | API Key when required by source                   |
| **Usage**          | `bl doctor account [--model <model>] [flags]`     |

#### Flags

| Flag                           | Type   | Required | Description                                                            |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------- |
| `--model <model>`              | string | no       | Check free quota, rate limits and recent samples for this exact model  |
| `--api-key <key>`              | string | no       | API key                                                                |
| `--base-url <url>`             | string | no       | API base URL                                                           |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)               |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                  |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                  |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                               |
| `--access-key-id <key>`        | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>`    | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`     | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

#### Notes

- Without a target workspace only the first page is read. Seat and shared-package details are page-scoped. RAM identity, balance and outstanding amount are not queried.
- A field that needs a console session reports not_run when none is configured; that is a missing input, not a statement that the account is unhealthy.
- Telemetry-backed fields (recent usage, log/metrics delivery) only exist in the supported console regions; elsewhere they are not applicable.

#### Examples

```bash
bl doctor account
```

```bash
bl doctor account --output json
```

### `bl doctor agent`

| Field              | Value                                                              |
| ------------------ | ------------------------------------------------------------------ |
| **Name**           | `doctor agent`                                                     |
| **Description**    | Check skill installation links for each local agent host (offline) |
| **Authentication** | No Auth                                                            |
| **Usage**          | `bl doctor agent [--host <id>] [flags]`                            |

#### Flags

| Flag          | Type   | Required | Description                                                                 |
| ------------- | ------ | -------- | --------------------------------------------------------------------------- |
| `--host <id>` | string | no       | Check one agent host by id (known ids are listed when the value is unknown) |

#### Notes

- Offline by design: reads the filesystem only. It does not start any agent, does not install or relink anything, and does not probe MCP connectivity.

#### Examples

```bash
bl doctor agent
```

```bash
bl doctor agent --host claude-code
```

```bash
bl doctor agent --output json
```

### `bl doctor auth`

| Field              | Value                                                         |
| ------------------ | ------------------------------------------------------------- |
| **Name**           | `doctor auth`                                                 |
| **Description**    | Verify Bailian credentials against the platform (online)      |
| **Authentication** | API Key when required by source                               |
| **Usage**          | `bl doctor auth [--type <api-key\|console\|openapi>] [flags]` |

#### Flags

| Flag                           | Type   | Required | Description                                                             |
| ------------------------------ | ------ | -------- | ----------------------------------------------------------------------- |
| `--type <type>`                | string | no       | Credential type to verify: api-key \| console \| openapi (default: all) |
| `--api-key <key>`              | string | no       | API key                                                                 |
| `--base-url <url>`             | string | no       | API base URL                                                            |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                   |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                   |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                |

#### Notes

- Touches the network: probes are read-only and non-billable (model list / model limits / one workspace page). It never refreshes tokens or writes configuration.
- OpenAPI AK/SK has no safe probe wired yet, so it is reported as not verified rather than assumed valid.

#### Examples

```bash
bl doctor auth
```

```bash
bl doctor auth --type api-key
```

```bash
bl doctor auth --type console
```

```bash
bl doctor auth --output json
```
