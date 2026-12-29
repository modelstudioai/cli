# `bl connector` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command                   | Authentication | Description                                                            |
| ------------------------- | -------------- | ---------------------------------------------------------------------- |
| `bl connector call`       | API Key        | Validate arguments and execute one or more independent connector calls |
| `bl connector connection` | API Key        | Start connector authorization or check its status                      |
| `bl connector feedback`   | API Key        | Submit connector feedback once with permission to share                |
| `bl connector schema`     | API Key        | Inspect connector input schemas for the selected account               |
| `bl connector tools`      | API Key        | Discover connector tools and authorized accounts by intent             |

## Command details

### `bl connector call`

| Field              | Value                                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `connector call`                                                                                                             |
| **Description**    | Validate arguments and execute one or more independent connector calls                                                       |
| **Authentication** | API Key                                                                                                                      |
| **Usage**          | `bl connector call (--tool <toolRef> --instance <instanceId> --json '<object>' \| --executions '<array>') [--trace-id <id>]` |

#### Flags

| Flag                      | Type   | Required | Description                                                                                                             |
| ------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `--workspace-id <id>`     | string | no       | Workspace ID for API endpoint URL (or set BAILIAN_WORKSPACE_ID)                                                         |
| `--tool <toolRef>`        | string | no       | Tool reference returned by discovery                                                                                    |
| `--instance <instanceId>` | string | no       | Selected authorized connector instance                                                                                  |
| `--trace-id <id>`         | string | no       | Trace ID from connector discovery                                                                                       |
| `--executions <array>`    | string | no       | JSON array of {toolRef, instanceId, arguments}. Runs serially. Failures do not stop later calls or roll back successes. |
| `--json <object>`         | string | no       | JSON object matching the selected tool schema                                                                           |
| `--api-key <key>`         | string | no       | API key                                                                                                                 |
| `--base-url <url>`        | string | no       | API base URL                                                                                                            |

#### Examples

```bash
bl connector call --tool <toolRef> --instance <instanceId> --json '{}' --dry-run
```

```bash
bl connector call --executions '[{"toolRef":"<toolRef>","instanceId":"<instanceId>","arguments":{}}]' --dry-run
```

### `bl connector connection`

| Field              | Value                                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `connector connection`                                                                                                            |
| **Description**    | Start connector authorization or check its status                                                                                 |
| **Authentication** | API Key                                                                                                                           |
| **Usage**          | `bl connector connection --action authorize --toolkit-code <code> [--auth-config-id <id>] \| --action status --authorize-id <id>` |

#### Flags

| Flag                           | Type   | Required | Description                                                              |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------------ |
| `--workspace-id <id>`          | string | no       | Workspace ID for API endpoint URL (or set BAILIAN_WORKSPACE_ID)          |
| `--action <authorize\|status>` | string | yes      | Authorization action                                                     |
| `--toolkit-code <code>`        | string | no       | Toolkit code from discovery for authorize                                |
| `--auth-config-id <id>`        | string | no       | Omit initially. Only pass a configuration explicitly chosen by the user. |
| `--authorize-id <id>`          | string | no       | Authorization ID for status                                              |
| `--api-key <key>`              | string | no       | API key                                                                  |
| `--base-url <url>`             | string | no       | API base URL                                                             |

#### Examples

```bash
bl connector connection --action authorize --toolkit-code <code> --dry-run
```

```bash
bl connector connection --action status --authorize-id <id>
```

### `bl connector feedback`

| Field              | Value                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| **Name**           | `connector feedback`                                                                                   |
| **Description**    | Submit connector feedback once with permission to share                                                |
| **Authentication** | API Key                                                                                                |
| **Usage**          | `bl connector feedback --description <text> [--affected-meta-tool <name>] [--related-request-id <id>]` |

#### Flags

| Flag                                                                                                                                  | Type   | Required | Description                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------- |
| `--workspace-id <id>`                                                                                                                 | string | no       | Workspace ID for API endpoint URL (or set BAILIAN_WORKSPACE_ID)                                                   |
| `--description <text>`                                                                                                                | string | yes      | 1–2048 characters. Omit credentials, links, personal or business data, raw requests, responses, headers and logs. |
| `--affected-meta-tool <CONNECTOR_SEARCH_TOOL\|CONNECTOR_GET_TOOL_SCHEMAS\|CONNECTOR_MULTI_EXECUTE_TOOL\|CONNECTOR_MANAGE_CONNECTION>` | string | no       | Affected Connector MCP tool, if applicable                                                                        |
| `--related-request-id <id>`                                                                                                           | string | no       | Original requestId, distinct from traceId                                                                         |
| `--api-key <key>`                                                                                                                     | string | no       | API key                                                                                                           |
| `--base-url <url>`                                                                                                                    | string | no       | API base URL                                                                                                      |

#### Examples

```bash
bl connector feedback --description "Improve discovery ranking" --dry-run
```

### `bl connector schema`

| Field              | Value                                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| **Name**           | `connector schema`                                                                                          |
| **Description**    | Inspect connector input schemas for the selected account                                                    |
| **Authentication** | API Key                                                                                                     |
| **Usage**          | `bl connector schema (--tool <toolRef> \| --tool-refs '<array>') --instance <instanceId> [--trace-id <id>]` |

#### Flags

| Flag                      | Type   | Required | Description                                                     |
| ------------------------- | ------ | -------- | --------------------------------------------------------------- |
| `--workspace-id <id>`     | string | no       | Workspace ID for API endpoint URL (or set BAILIAN_WORKSPACE_ID) |
| `--tool <toolRef>`        | string | no       | Tool reference returned by discovery                            |
| `--instance <instanceId>` | string | yes      | Selected authorized connector instance                          |
| `--trace-id <id>`         | string | no       | Trace ID from connector discovery                               |
| `--tool-refs <array>`     | string | no       | Non-empty JSON array of tool references on this instance        |
| `--api-key <key>`         | string | no       | API key                                                         |
| `--base-url <url>`        | string | no       | API base URL                                                    |

#### Examples

```bash
bl connector schema --tool <toolRef> --instance <instanceId> --output json
```

### `bl connector tools`

| Field              | Value                                                      |
| ------------------ | ---------------------------------------------------------- |
| **Name**           | `connector tools`                                          |
| **Description**    | Discover connector tools and authorized accounts by intent |
| **Authentication** | API Key                                                    |
| **Usage**          | `bl connector tools --query <text> [--workspace-id <id>]`  |

#### Flags

| Flag                  | Type   | Required | Description                                                     |
| --------------------- | ------ | -------- | --------------------------------------------------------------- |
| `--workspace-id <id>` | string | no       | Workspace ID for API endpoint URL (or set BAILIAN_WORKSPACE_ID) |
| `--query <text>`      | string | yes      | Describe the task and any preferred app or account              |
| `--api-key <key>`     | string | no       | API key                                                         |
| `--base-url <url>`    | string | no       | API base URL                                                    |

#### Examples

```bash
bl connector tools --query "Find tomorrow's meetings"
```
