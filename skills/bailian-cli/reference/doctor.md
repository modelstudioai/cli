# `bl doctor` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command              | Authentication                  | Description                                                                      |
| -------------------- | ------------------------------- | -------------------------------------------------------------------------------- |
| `bl doctor`          | API Key                         | Run a Bailian health diagnosis (optionally guided by a question)                 |
| `bl doctor endpoint` | API Key                         | Diagnose a dedicated endpoint: model mapping, instances and capacity             |
| `bl doctor error`    | API Key when required by source | Diagnose an API error code (offline routing by default; --ask for live evidence) |
| `bl doctor export`   | No Auth                         | Export a redacted support package from the last (or a given) diagnosis report    |
| `bl doctor model`    | API Key                         | Diagnose a model: errors, latency, quota, entitlement and deprecation risk       |

## Command details

### `bl doctor`

| Field              | Value                                                            |
| ------------------ | ---------------------------------------------------------------- |
| **Name**           | `doctor`                                                         |
| **Description**    | Run a Bailian health diagnosis (optionally guided by a question) |
| **Authentication** | API Key                                                          |
| **Usage**          | `bl doctor [<question>] [flags]`                                 |

#### Flags

| Flag                           | Type   | Required | Description                                                  |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------ |
| `--days <days>`                | number | no       | Look back N days (default: 7)                                |
| `--start-time <time>`          | string | no       | Window start (ISO date or millisecond timestamp)             |
| `--end-time <time>`            | string | no       | Window end (ISO date or millisecond timestamp; default: now) |
| `--api-key <key>`              | string | no       | API key                                                      |
| `--base-url <url>`             | string | no       | API base URL                                                 |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)     |
| `--console-site <site>`        | string | no       | Console site: domestic, international                        |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                        |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                     |

#### Examples

```bash
bl doctor
```

```bash
bl doctor "Why are my calls failing with 429?"
```

```bash
bl doctor --days 1 --output json
```

### `bl doctor endpoint`

| Field              | Value                                                                |
| ------------------ | -------------------------------------------------------------------- |
| **Name**           | `doctor endpoint`                                                    |
| **Description**    | Diagnose a dedicated endpoint: model mapping, instances and capacity |
| **Authentication** | API Key                                                              |
| **Usage**          | `bl doctor endpoint <endpoint-id> [flags]`                           |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--api-key <key>`              | string | no       | API key                                                  |
| `--base-url <url>`             | string | no       | API base URL                                             |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Examples

```bash
bl doctor endpoint <endpoint-id>
```

```bash
bl doctor endpoint <endpoint-id> --output json
```

### `bl doctor error`

| Field              | Value                                                                            |
| ------------------ | -------------------------------------------------------------------------------- |
| **Name**           | `doctor error`                                                                   |
| **Description**    | Diagnose an API error code (offline routing by default; --ask for live evidence) |
| **Authentication** | API Key when required by source                                                  |
| **Usage**          | `bl doctor error [<error-code>] [--http <status>] [flags]`                       |

#### Flags

| Flag                           | Type   | Required | Description                                                  |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------ |
| `--http <status>`              | number | no       | HTTP status code to route when no error code is given        |
| `--message <text>`             | string | no       | Server error message (kept verbatim in the report)           |
| `--request-id <id>`            | string | no       | Failed request id; switches to live evidence collection      |
| `--ask`                        | switch | no       | Collect live evidence and analyze with the LLM agent         |
| `--model <model>`              | string | no       | Scope live evidence to a model                               |
| `--days <days>`                | number | no       | Look back N days (default: 7)                                |
| `--start-time <time>`          | string | no       | Window start (ISO date or millisecond timestamp)             |
| `--end-time <time>`            | string | no       | Window end (ISO date or millisecond timestamp; default: now) |
| `--api-key <key>`              | string | no       | API key                                                      |
| `--base-url <url>`             | string | no       | API base URL                                                 |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)     |
| `--console-site <site>`        | string | no       | Console site: domestic, international                        |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                        |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                     |

#### Notes

- Without --ask/--model/--request-id the command runs fully offline against the installed docs wiki and needs no credential.
- An HTTP status mentioned in --message (e.g. 429) is routed automatically when no code or --http is given.

#### Examples

```bash
bl doctor error InvalidApiKey
```

```bash
bl doctor error InvalidApiKey --http 401
```

```bash
bl doctor error --http 429
```

```bash
bl doctor error --message "调用模型出现429怎么办"
```

```bash
bl doctor error Throttling.RateQuota --ask
```

```bash
bl doctor error --model qwen-plus --request-id <id>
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

### `bl doctor model`

| Field              | Value                                                                      |
| ------------------ | -------------------------------------------------------------------------- |
| **Name**           | `doctor model`                                                             |
| **Description**    | Diagnose a model: errors, latency, quota, entitlement and deprecation risk |
| **Authentication** | API Key                                                                    |
| **Usage**          | `bl doctor model <model> [flags]`                                          |

#### Flags

| Flag                           | Type   | Required | Description                                                  |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------ |
| `--deep`                       | switch | no       | Also collect recent failure request samples                  |
| `--days <days>`                | number | no       | Look back N days (default: 7)                                |
| `--start-time <time>`          | string | no       | Window start (ISO date or millisecond timestamp)             |
| `--end-time <time>`            | string | no       | Window end (ISO date or millisecond timestamp; default: now) |
| `--api-key <key>`              | string | no       | API key                                                      |
| `--base-url <url>`             | string | no       | API base URL                                                 |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)     |
| `--console-site <site>`        | string | no       | Console site: domestic, international                        |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                        |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                     |

#### Examples

```bash
bl doctor model qwen-plus
```

```bash
bl doctor model qwen-plus --deep --days 1
```

```bash
bl doctor model qwen-plus --output json
```
