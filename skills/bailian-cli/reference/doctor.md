# `bl doctor` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command             | Authentication                  | Description                                                            |
| ------------------- | ------------------------------- | ---------------------------------------------------------------------- |
| `bl doctor`         | No Auth                         | Run an offline local checkup of the Bailian CLI                        |
| `bl doctor account` | API Key when required by source | Report account-side fields with read-only queries                      |
| `bl doctor agent`   | No Auth                         | Check skill installation links and managed MCP registrations (offline) |
| `bl doctor auth`    | API Key when required by source | Verify Bailian credentials against the platform (online)               |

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

- Offline by design: reports local state only. Managed MCP registrations are read from disk; credential validity, network reachability, and MCP connectivity are not probed here.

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

- Without a target workspace only the first page is read. Seat and shared-package details are page-scoped. Account id comes from Console loginInfo. Balance uses BSS QueryAccountBalance; outstanding uses QueryBillOverview for the current and previous Asia/Shanghai billing cycles.
- Console fields require an already-held session (static token or OAuth cache). Doctor never exchanges or refreshes Console tokens; missing sessions report not_run.
- Without --model, free-tier reads a capped catalog sample rather than every model.
- Telemetry-backed fields (recent usage, log/metrics delivery) only exist in the supported console regions; elsewhere they are not applicable.

#### Examples

```bash
bl doctor account
```

```bash
bl doctor account --output json
```

### `bl doctor agent`

| Field              | Value                                                                  |
| ------------------ | ---------------------------------------------------------------------- |
| **Name**           | `doctor agent`                                                         |
| **Description**    | Check skill installation links and managed MCP registrations (offline) |
| **Authentication** | No Auth                                                                |
| **Usage**          | `bl doctor agent [--host <id>] [flags]`                                |

#### Flags

| Flag          | Type   | Required | Description                                                                 |
| ------------- | ------ | -------- | --------------------------------------------------------------------------- |
| `--host <id>` | string | no       | Check one agent host by id (known ids are listed when the value is unknown) |

#### Notes

- Offline by design: reads skill links and managed MCP registrations from disk. It does not start any agent, install or relink skills, or probe MCP connectivity.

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
