# `bl doctor` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

[Diagnosis](../guides/error-diagnosis.md) · [Support handoff](../guides/ticket-workflow.md)

Index: [index.md](index.md)

## Commands in this group

| Command             | Authentication                  | Description                                                                          |
| ------------------- | ------------------------------- | ------------------------------------------------------------------------------------ |
| `bl doctor`         | No Auth                         | Run an offline local checkup of the Bailian CLI                                      |
| `bl doctor account` | API Key when required by source | Report account-side fields with read-only queries                                    |
| `bl doctor agent`   | No Auth                         | Check skill installation links and managed MCP registrations (offline)               |
| `bl doctor ask`     | API Key when required by source | Run a Bailian diagnosis from one message: questions, error codes and server messages |
| `bl doctor auth`    | API Key when required by source | Verify Bailian credentials against the platform (online)                             |
| `bl doctor export`  | No Auth                         | Export a redacted support package from the last (or a given) diagnosis report        |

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

- Without a target workspace only the first page is read. Seat and shared-package details are page-scoped. Account id comes from Console loginInfo.
- Console fields require an already-held session (static token or OAuth cache). Doctor never exchanges or refreshes Console tokens; missing sessions report not_run.
- Without --model, the free-tier check evaluates a sample of up to 20 models from the catalog.
- Without --model, online usage covers seven calendar days including today for the OpenAPI signing identity. Model samples and log/metrics delivery require a supported Console region.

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

### `bl doctor ask`

| Field              | Value                                                                                |
| ------------------ | ------------------------------------------------------------------------------------ |
| **Name**           | `doctor ask`                                                                         |
| **Description**    | Run a Bailian diagnosis from one message: questions, error codes and server messages |
| **Authentication** | API Key when required by source                                                      |
| **Usage**          | `bl doctor ask [<question>] [--message <text>] [flags]`                              |

#### Flags

| Flag                           | Type   | Required | Description                                                        |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------ |
| `--message <text>`             | string | no       | Question, error code or server message to diagnose (kept verbatim) |
| `--api-key <key>`              | string | no       | API key                                                            |
| `--base-url <url>`             | string | no       | API base URL                                                       |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)           |
| `--console-site <site>`        | string | no       | Console site: domestic, international                              |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                              |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                           |

#### Notes

- When the message mentions an error code or HTTP status and no API key is configured, the command routes fully offline against the installed docs wiki (no credential, no network).
- The look-back window is chosen by the agent (1-30 days, default 7); there are no time flags.
- A bare question positional is an alias for --message.
- Every answer ends with a ready-to-run ticket command pre-filled from the question (concise summarized title, product and category set; models pick the title and category when available). Run it only if the answer is unsatisfying; submission asks for confirmation.

#### Examples

```bash
bl doctor ask
```

```bash
bl doctor ask --message "Why are my calls failing with 429?"
```

```bash
bl doctor ask --message "Throttling.RateQuota"
```

```bash
bl doctor ask "Does qwen4-max support prime mode?"
```

```bash
bl doctor ask --message "InvalidApiKey" --output json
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

- Touches the network: probes are read-only and non-billable (model list / one workspace page). It never refreshes tokens or writes configuration.
- OpenAPI credentials have no safe probe wired yet, so they are reported as not verified rather than assumed valid.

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

### `bl doctor export`

| Field              | Value                                                                         |
| ------------------ | ----------------------------------------------------------------------------- |
| **Name**           | `doctor export`                                                               |
| **Description**    | Export a redacted support package from the last (or a given) diagnosis report |
| **Authentication** | No Auth                                                                       |
| **Usage**          | `bl doctor export [--report <path>] [--out <path>] [flags]`                   |

#### Flags

| Flag              | Type   | Required | Description                                               |
| ----------------- | ------ | -------- | --------------------------------------------------------- |
| `--report <path>` | string | no       | Report JSON to export (default: the last saved diagnosis) |
| `--out <path>`    | string | no       | Output file (default: bailian-doctor-export.json)         |

#### Notes

- The package is previewable: it contains only error codes, request ids and the check summary.

#### Examples

```bash
bl doctor export
```

```bash
bl doctor export --report ./report.json --out ./support-package.json
```
