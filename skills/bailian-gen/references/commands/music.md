# `bl music` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command             | Authentication | Description                                                  |
| ------------------- | -------------- | ------------------------------------------------------------ |
| `bl music generate` | API Key        | Generate or edit music with HappyShrimp 2.0                  |
| `bl music task get` | API Key        | Query a HappyShrimp music task and optionally save its audio |

## Command details

### `bl music generate`

| Field              | Value                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------- |
| **Name**           | `music generate`                                                                      |
| **Description**    | Generate or edit music with HappyShrimp 2.0                                           |
| **Authentication** | API Key                                                                               |
| **Usage**          | `bl music generate --prompt <text> [--lyrics <text>] [--audio <url-or-path>] [flags]` |

#### Flags

| Flag                        | Type    | Required | Description                                                                           |
| --------------------------- | ------- | -------- | ------------------------------------------------------------------------------------- |
| `--model <happyshrimp-2.0>` | string  | no       | Music model (default: happyshrimp-2.0)                                                |
| `--prompt <text>`           | string  | yes      | Describe the music or edits (up to 5000 characters)                                   |
| `--lyrics <text>`           | string  | no       | Custom lyrics (up to 5000 characters, automatic if omitted)                           |
| `--title <text>`            | string  | no       | Song title (up to 50 characters)                                                      |
| `--audio <url-or-path>`     | array   | no       | Reference MP3/WAV URL, local path or Data URI (repeat up to 3 times in order)         |
| `--ref-audios <json>`       | string  | no       | Alternative to --audio: JSON array with url, optional tags and paired start_ms/end_ms |
| `--watermark <bool>`        | boolean | no       | Audible AIGC watermark (service default: true)                                        |
| `--poll-interval <seconds>` | number  | no       | Polling interval in seconds (default: 5)                                              |
| `--workspace-id <id>`       | string  | no       | Beijing workspace ID (or BAILIAN_WORKSPACE_ID)                                        |
| `--download <path>`         | string  | no       | Save audio to this path (.wav selects WAV, otherwise MP3)                             |
| `--async`                   | switch  | no       | Return async task id without waiting                                                  |
| `--api-key <key>`           | string  | no       | API key                                                                               |
| `--base-url <url>`          | string  | no       | API base URL                                                                          |

#### Notes

- Activate HappyShrimp separately in Model Service Management (China site): https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.
- Waits and saves MP3 under music/ by default. Use --async to return immediately, then music task get with the same workspace. For long tasks increase --timeout.
- Use only authorized material. Each MP3/WAV must be 320 KB–25 MB, 10–600 seconds, 16–48 kHz. Refer to inputs as audio 1, audio 2 and audio 3 in order.

#### Examples

```bash
bl music generate --workspace-id <id> --prompt "Quiet instrumental music" --timeout 900
```

```bash
bl music generate --workspace-id <id> --prompt "Rearrange audio 1" --audio ./demo.wav --async
```

### `bl music task get`

| Field              | Value                                                        |
| ------------------ | ------------------------------------------------------------ |
| **Name**           | `music task get`                                             |
| **Description**    | Query a HappyShrimp music task and optionally save its audio |
| **Authentication** | API Key                                                      |
| **Usage**          | `bl music task get --task-id <id> [--download <path>]`       |

#### Flags

| Flag                  | Type   | Required | Description                                               |
| --------------------- | ------ | -------- | --------------------------------------------------------- |
| `--task-id <id>`      | string | yes      | Music task ID                                             |
| `--workspace-id <id>` | string | no       | Beijing workspace ID (or BAILIAN_WORKSPACE_ID)            |
| `--download <path>`   | string | no       | Save audio to this path (.wav selects WAV, otherwise MP3) |
| `--api-key <key>`     | string | no       | API key                                                   |
| `--base-url <url>`    | string | no       | API base URL                                              |

#### Notes

- Activate HappyShrimp separately in Model Service Management (China site): https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.

#### Examples

```bash
bl music task get --task-id <id> --workspace-id <id> --output json
```

```bash
bl music task get --task-id <id> --workspace-id <id> --download song.wav
```
