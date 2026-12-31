# `bl music` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command             | Authentication | Description                                                |
| ------------------- | -------------- | ---------------------------------------------------------- |
| `bl music edit`     | API Key        | Edit existing music with HappyShrimp 2.0                   |
| `bl music generate` | API Key        | Generate music from text with HappyShrimp 2.0              |
| `bl music ref`      | API Key        | Create new music from reference audio with HappyShrimp 2.0 |
| `bl music task get` | API Key        | [Deprecated soon] Query a HappyShrimp music task           |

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
| `--out <path>`              | string  | no       | Save audio to this file (.wav selects WAV, otherwise MP3)                                          |
| `--download <path>`         | string  | no       | Alias of --out (kept for compatibility; .wav selects WAV)                                          |
| `--out-dir <dir>`           | string  | no       | Save auto-named outputs to this directory (mutually exclusive with --out)                          |
| `--force`                   | switch  | no       | Replace an existing output file (default: refuse to overwrite)                                     |
| `--no-download`             | switch  | no       | Wait for completion and return remote URLs without saving files                                    |
| `--async`                   | switch  | no       | Return async task id without waiting                                                               |
| `--audio <url-or-path>`     | array   | no       | MP3/WAV path or URL (repeat up to 3 times in order). Data URIs are subject to shell length limits. |
| `--ref-audios <json>`       | string  | no       | Alternative to --audio: JSON array with url, optional tags and paired start_ms/end_ms              |
| `--api-key <key>`           | string  | no       | API key                                                                                            |
| `--base-url <url>`          | string  | no       | API base URL                                                                                       |

#### Notes

- Activate HappyShrimp separately in Model Service Management (China site): https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.
- Waits and saves MP3 under music/ by default. Use --async to return immediately, then query with task get and download with task download on the same Beijing workspace. For long tasks increase --timeout.
- An existing --out/--download file is not overwritten silently; pass --force to replace a file that already existed at preflight. --out and --out-dir are mutually exclusive. --async cannot be combined with --out/--download/--out-dir/--no-download. Wait-mode results add artifacts[].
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
| `--out <path>`              | string  | no       | Save audio to this file (.wav selects WAV, otherwise MP3)                                  |
| `--download <path>`         | string  | no       | Alias of --out (kept for compatibility; .wav selects WAV)                                  |
| `--out-dir <dir>`           | string  | no       | Save auto-named outputs to this directory (mutually exclusive with --out)                  |
| `--force`                   | switch  | no       | Replace an existing output file (default: refuse to overwrite)                             |
| `--no-download`             | switch  | no       | Wait for completion and return remote URLs without saving files                            |
| `--async`                   | switch  | no       | Return async task id without waiting                                                       |
| `--api-key <key>`           | string  | no       | API key                                                                                    |
| `--base-url <url>`          | string  | no       | API base URL                                                                               |

#### Notes

- Activate HappyShrimp separately in Model Service Management (China site): https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.
- Waits and saves MP3 under music/ by default. Use --async to return immediately, then query with task get and download with task download on the same Beijing workspace. For long tasks increase --timeout.
- An existing --out/--download file is not overwritten silently; pass --force to replace a file that already existed at preflight. --out and --out-dir are mutually exclusive. --async cannot be combined with --out/--download/--out-dir/--no-download. Wait-mode results add artifacts[].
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
| `--out <path>`              | string  | no       | Save audio to this file (.wav selects WAV, otherwise MP3)                                          |
| `--download <path>`         | string  | no       | Alias of --out (kept for compatibility; .wav selects WAV)                                          |
| `--out-dir <dir>`           | string  | no       | Save auto-named outputs to this directory (mutually exclusive with --out)                          |
| `--force`                   | switch  | no       | Replace an existing output file (default: refuse to overwrite)                                     |
| `--no-download`             | switch  | no       | Wait for completion and return remote URLs without saving files                                    |
| `--async`                   | switch  | no       | Return async task id without waiting                                                               |
| `--audio <url-or-path>`     | array   | no       | MP3/WAV path or URL (repeat up to 3 times in order). Data URIs are subject to shell length limits. |
| `--ref-audios <json>`       | string  | no       | Alternative to --audio: JSON array with url, optional tags and paired start_ms/end_ms              |
| `--api-key <key>`           | string  | no       | API key                                                                                            |
| `--base-url <url>`          | string  | no       | API base URL                                                                                       |

#### Notes

- Activate HappyShrimp separately in Model Service Management (China site): https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.
- Waits and saves MP3 under music/ by default. Use --async to return immediately, then query with task get and download with task download on the same Beijing workspace. For long tasks increase --timeout.
- An existing --out/--download file is not overwritten silently; pass --force to replace a file that already existed at preflight. --out and --out-dir are mutually exclusive. --async cannot be combined with --out/--download/--out-dir/--no-download. Wait-mode results add artifacts[].
- The AIGC watermark is audible.
- Use only authorized material. Each MP3/WAV must be 320 KB–25 MB, 10–600 seconds, 16–48 kHz. Refer to inputs as audio 1, audio 2 and audio 3 in order.

#### Examples

```bash
bl music ref --audio ./demo.wav --prompt "Create a new piece with the rhythm of audio 1" --async
```

### `bl music task get`

| Field              | Value                                                  |
| ------------------ | ------------------------------------------------------ |
| **Name**           | `music task get`                                       |
| **Description**    | [Deprecated soon] Query a HappyShrimp music task       |
| **Authentication** | API Key                                                |
| **Usage**          | `bl music task get --task-id <id> [--download <path>]` |

#### Flags

| Flag                | Type   | Required | Description                                                        |
| ------------------- | ------ | -------- | ------------------------------------------------------------------ |
| `--task-id <id>`    | string | yes      | Music task ID                                                      |
| `--download <path>` | string | no       | Save audio to this path (kept for compatibility; .wav selects WAV) |
| `--force`           | switch | no       | Replace an existing output file (default: refuse to overwrite)     |
| `--api-key <key>`   | string | no       | API key                                                            |
| `--base-url <url>`  | string | no       | API base URL                                                       |

#### Notes

- Deprecated soon: use `bl task get` instead. This command will be removed in a future release.
- Activate HappyShrimp separately in Model Service Management (China site): https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Use the same Beijing workspace endpoint for submission and lookup, e.g. --base-url https://<workspace-id>.cn-beijing.maas.aliyuncs.com. Links expire in 24 hours.
- Query only unless --download is set. Prefer task get and task download on the same Beijing workspace endpoint. --download is kept for compatibility; .wav selects WAV, otherwise MP3. An existing --download file needs --force to replace a file that already existed at preflight. artifacts[] lists audio_url then raw_audio_url when the server returns them.

#### Examples

```bash
bl music task get --task-id <id> --base-url <url> --output json
```

```bash
bl music task get --task-id <id> --download song.wav
```
