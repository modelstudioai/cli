# `bl music` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command             | Authentication | Description                                                  |
| ------------------- | -------------- | ------------------------------------------------------------ |
| `bl music edit`     | API Key        | Edit existing music with HappyShrimp 2.0                     |
| `bl music generate` | API Key        | Generate music from text with HappyShrimp 2.0                |
| `bl music ref`      | API Key        | Create new music from reference audio with HappyShrimp 2.0   |
| `bl music task get` | API Key        | Query a HappyShrimp music task and optionally save its audio |

## Command details

### `bl music edit`

| Field              | Value                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------- |
| **Name**           | `music edit`                                                                           |
| **Description**    | Edit existing music with HappyShrimp 2.0                                               |
| **Authentication** | API Key                                                                                |
| **Usage**          | `bl music edit --prompt <text> (--audio <url-or-path> \| --ref-audios <json>) [flags]` |

#### Flags

| Flag                        | Type    | Required | Description                                                                                        |
| --------------------------- | ------- | -------- | -------------------------------------------------------------------------------------------------- |
| `--model <happyshrimp-2.0>` | string  | no       | Music model (default: happyshrimp-2.0)                                                             |
| `--prompt <text>`           | string  | yes      | Describe the music or edits (up to 5000 characters)                                                |
| `--lyrics <text>`           | string  | no       | Custom lyrics (up to 5000 characters, automatic if omitted)                                        |
| `--title <text>`            | string  | no       | Song title (up to 50 characters)                                                                   |
| `--watermark <bool>`        | boolean | no       | Enable watermark (true/false). Omit flag to use the Profile setting or CLI default (true).         |
| `--poll-interval <seconds>` | number  | no       | Polling interval in seconds (default: 5)                                                           |
| `--download <path>`         | string  | no       | Save audio to this path (.wav selects WAV, otherwise MP3)                                          |
| `--async`                   | switch  | no       | Return async task id without waiting                                                               |
| `--audio <url-or-path>`     | array   | no       | MP3/WAV path or URL (repeat up to 3 times in order). Data URIs are subject to shell length limits. |
| `--ref-audios <json>`       | string  | no       | Alternative to --audio: JSON array with url, optional tags and paired start_ms/end_ms              |
| `--api-key <key>`           | string  | no       | API key                                                                                            |
| `--base-url <url>`          | string  | no       | API base URL                                                                                       |

#### Notes

- Activate HappyShrimp separately in Model Service Management (China site): https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.
- Waits and saves MP3 under music/ by default. Use --async to return immediately, then music task get with the same workspace. For long tasks increase --timeout.
- The AIGC watermark is audible.
- Use only authorized material. Each MP3/WAV must be 320 KB–25 MB, 10–600 seconds, 16–48 kHz. Refer to inputs as audio 1, audio 2 and audio 3 in order.

#### Examples

```bash
bl music edit --audio ./demo.wav --prompt "Rearrange audio 1 for piano and strings" --async
```

### `bl music generate`

| Field              | Value                                                         |
| ------------------ | ------------------------------------------------------------- |
| **Name**           | `music generate`                                              |
| **Description**    | Generate music from text with HappyShrimp 2.0                 |
| **Authentication** | API Key                                                       |
| **Usage**          | `bl music generate --prompt <text> [--lyrics <text>] [flags]` |

#### Flags

| Flag                        | Type    | Required | Description                                                                                |
| --------------------------- | ------- | -------- | ------------------------------------------------------------------------------------------ |
| `--model <happyshrimp-2.0>` | string  | no       | Music model (default: happyshrimp-2.0)                                                     |
| `--prompt <text>`           | string  | yes      | Describe the music or edits (up to 5000 characters)                                        |
| `--lyrics <text>`           | string  | no       | Custom lyrics (up to 5000 characters, automatic if omitted)                                |
| `--title <text>`            | string  | no       | Song title (up to 50 characters)                                                           |
| `--watermark <bool>`        | boolean | no       | Enable watermark (true/false). Omit flag to use the Profile setting or CLI default (true). |
| `--poll-interval <seconds>` | number  | no       | Polling interval in seconds (default: 5)                                                   |
| `--download <path>`         | string  | no       | Save audio to this path (.wav selects WAV, otherwise MP3)                                  |
| `--async`                   | switch  | no       | Return async task id without waiting                                                       |
| `--api-key <key>`           | string  | no       | API key                                                                                    |
| `--base-url <url>`          | string  | no       | API base URL                                                                               |

#### Notes

- Activate HappyShrimp separately in Model Service Management (China site): https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.
- Waits and saves MP3 under music/ by default. Use --async to return immediately, then music task get with the same workspace. For long tasks increase --timeout.
- The AIGC watermark is audible.
- Use music ref to create from reference audio or music edit to change an existing track.

#### Examples

```bash
bl music generate --base-url <url> --prompt "Quiet instrumental music" --timeout 900
```

### `bl music ref`

| Field              | Value                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------- |
| **Name**           | `music ref`                                                                           |
| **Description**    | Create new music from reference audio with HappyShrimp 2.0                            |
| **Authentication** | API Key                                                                               |
| **Usage**          | `bl music ref --prompt <text> (--audio <url-or-path> \| --ref-audios <json>) [flags]` |

#### Flags

| Flag                        | Type    | Required | Description                                                                                        |
| --------------------------- | ------- | -------- | -------------------------------------------------------------------------------------------------- |
| `--model <happyshrimp-2.0>` | string  | no       | Music model (default: happyshrimp-2.0)                                                             |
| `--prompt <text>`           | string  | yes      | Describe the music or edits (up to 5000 characters)                                                |
| `--lyrics <text>`           | string  | no       | Custom lyrics (up to 5000 characters, automatic if omitted)                                        |
| `--title <text>`            | string  | no       | Song title (up to 50 characters)                                                                   |
| `--watermark <bool>`        | boolean | no       | Enable watermark (true/false). Omit flag to use the Profile setting or CLI default (true).         |
| `--poll-interval <seconds>` | number  | no       | Polling interval in seconds (default: 5)                                                           |
| `--download <path>`         | string  | no       | Save audio to this path (.wav selects WAV, otherwise MP3)                                          |
| `--async`                   | switch  | no       | Return async task id without waiting                                                               |
| `--audio <url-or-path>`     | array   | no       | MP3/WAV path or URL (repeat up to 3 times in order). Data URIs are subject to shell length limits. |
| `--ref-audios <json>`       | string  | no       | Alternative to --audio: JSON array with url, optional tags and paired start_ms/end_ms              |
| `--api-key <key>`           | string  | no       | API key                                                                                            |
| `--base-url <url>`          | string  | no       | API base URL                                                                                       |

#### Notes

- Activate HappyShrimp separately in Model Service Management (China site): https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.
- Waits and saves MP3 under music/ by default. Use --async to return immediately, then music task get with the same workspace. For long tasks increase --timeout.
- The AIGC watermark is audible.
- Use only authorized material. Each MP3/WAV must be 320 KB–25 MB, 10–600 seconds, 16–48 kHz. Refer to inputs as audio 1, audio 2 and audio 3 in order.

#### Examples

```bash
bl music ref --audio ./demo.wav --prompt "Create a new piece with the rhythm of audio 1" --async
```

### `bl music task get`

| Field              | Value                                                        |
| ------------------ | ------------------------------------------------------------ |
| **Name**           | `music task get`                                             |
| **Description**    | Query a HappyShrimp music task and optionally save its audio |
| **Authentication** | API Key                                                      |
| **Usage**          | `bl music task get --task-id <id> [--download <path>]`       |

#### Flags

| Flag                | Type   | Required | Description                                               |
| ------------------- | ------ | -------- | --------------------------------------------------------- |
| `--task-id <id>`    | string | yes      | Music task ID                                             |
| `--download <path>` | string | no       | Save audio to this path (.wav selects WAV, otherwise MP3) |
| `--api-key <key>`   | string | no       | API key                                                   |
| `--base-url <url>`  | string | no       | API base URL                                              |

#### Notes

- Activate HappyShrimp separately in Model Service Management (China site): https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.

#### Examples

```bash
bl music task get --task-id <id> --base-url <url> --output json
```

```bash
bl music task get --task-id <id> --download song.wav
```
