# `bl video` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command             | Authentication | Description                                                                                                           |
| ------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------- |
| `bl video download` | API Key        | Download a completed video by task ID                                                                                 |
| `bl video edit`     | API Key        | Edit a video with happyhorse-1.0-video-edit (prompt-based style/object edits; preset comic/ink restyle → video style) |
| `bl video generate` | API Key        | Generate a video from text or image (happywan / wan3.0-video / happyhorse-1.1-i2v)                                    |
| `bl video ref`      | API Key        | Reference-to-video generation (happywan / wan3.0-video / happyhorse-1.1-r2v): multi-subject, multi-shot with voice    |
| `bl video retalk`   | API Key        | Drive a talking-head video with audio (VideoRetalk)                                                                   |
| `bl video style`    | API Key        | Restyle a video with 8 presets (video-style-transform); for prompt-based edit use video edit                          |
| `bl video task get` | API Key        | [Deprecated soon] Query async task status                                                                             |

## Command details

### `bl video download`

| Field              | Value                                           |
| ------------------ | ----------------------------------------------- |
| **Name**           | `video download`                                |
| **Description**    | Download a completed video by task ID           |
| **Authentication** | API Key                                         |
| **Usage**          | `bl video download --task-id <id> --out <path>` |

#### Flags

| Flag               | Type   | Required | Description                                                    |
| ------------------ | ------ | -------- | -------------------------------------------------------------- |
| `--task-id <id>`   | string | yes      | Task ID to download from                                       |
| `--out <path>`     | string | yes      | Output file path                                               |
| `--force`          | switch | no       | Replace an existing output file (default: refuse to overwrite) |
| `--api-key <key>`  | string | no       | API key                                                        |
| `--base-url <url>` | string | no       | API base URL                                                   |

#### Notes

- For HappyWan or Prime async tasks, pass the returned base_url as --base-url and config as --config. Reuse any API key override from the submission.
- Wan and Happy models require separate activation on the China site. Open Model Service Management: https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- An existing --out file is no longer overwritten silently: the command exits with a usage error before downloading. --force replaces only a file that already existed at preflight. This command saves video URLs only. Each video item index is that URL's mixed original task index, which may not start at 0 when the task also has images or translations. Cross-command retry uses task get / task download --index. FAILED, CANCELED, and UNKNOWN tasks are unrecoverable, keep the server message, and use recovery none.
- The result always includes artifacts[]: a task that is not SUCCEEDED, has no URL, or cannot be queried is reported as a failed item (stage poll) with task_id before the command exits non-zero.

#### Examples

```bash
bl video download --task-id 3b256896-xxxx --out video.mp4
```

```bash
bl video download --task-id 3b256896-xxxx --out video.mp4 --quiet
```

```bash
bl video download --task-id 3b256896-xxxx --out video.mp4 --force
```

### `bl video edit`

| Field              | Value                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `video edit`                                                                                                          |
| **Description**    | Edit a video with happyhorse-1.0-video-edit (prompt-based style/object edits; preset comic/ink restyle → video style) |
| **Authentication** | API Key                                                                                                               |
| **Usage**          | `bl video edit --video <url> --prompt <text> [flags]`                                                                 |

#### Flags

| Flag                             | Type    | Required | Description                                                                                |
| -------------------------------- | ------- | -------- | ------------------------------------------------------------------------------------------ |
| `--model <model>`                | string  | no       | Model ID (default: happyhorse-1.0-video-edit; also wan2.7-videoedit)                       |
| `--video <url>`                  | string  | yes      | Input video URL or local file (mp4/mov, 2-10s)                                             |
| `--prompt <text>`                | string  | no       | Edit instruction (e.g. "Convert the scene to a claymation style")                          |
| `--ref-image <url>`              | string  | no       | Reference image URL (up to 4, comma-separated)                                             |
| `--negative-prompt <text>`       | string  | no       | Negative prompt to exclude unwanted content                                                |
| `--resolution <res>`             | string  | no       | Resolution: 720P or 1080P (default: 1080P)                                                 |
| `--ratio <ratio>`                | string  | no       | Aspect ratio (16:9, 9:16, 1:1, 4:3, 3:4)                                                   |
| `--duration <seconds>`           | number  | no       | Output video duration in seconds (2-10)                                                    |
| `--audio-setting <auto\|origin>` | string  | no       | Audio: auto (default) or origin (keep original)                                            |
| `--prompt-extend <bool>`         | boolean | no       | Enable prompt extend (true/false). Omit flag to omit the parameter (DashScope default).    |
| `--watermark <bool>`             | boolean | no       | Enable watermark (true/false). Omit flag to use the Profile setting or CLI default (true). |
| `--seed <n>`                     | number  | no       | Random seed for reproducible generation                                                    |
| `--out <path>`                   | string  | no       | Save video to this file on completion                                                      |
| `--download <path>`              | string  | no       | Alias of --out                                                                             |
| `--out-dir <dir>`                | string  | no       | Save auto-named outputs to this directory (mutually exclusive with --out)                  |
| `--force`                        | switch  | no       | Replace an existing output file (default: refuse to overwrite)                             |
| `--no-download`                  | switch  | no       | Wait for completion and return remote URLs without saving files                            |
| `--async`                        | switch  | no       | Return async task id without waiting                                                       |
| `--concurrent <n>`               | number  | no       | Run N parallel requests (default: 1)                                                       |
| `--poll-interval <seconds>`      | number  | no       | Polling interval when waiting (default: 15)                                                |
| `--api-key <key>`                | string  | no       | API key                                                                                    |
| `--base-url <url>`               | string  | no       | API base URL                                                                               |

#### Notes

- Wan and Happy models require separate activation on the China site. Open Model Service Management: https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Only compatible edit models are accepted (happyhorse-1.0-video-edit, wan2.7-videoedit). Use video generate / video ref for HappyWan or Wan generation models.
- Wait-mode uses at least 600s (--timeout lower values are raised). An existing --out/--download file is not overwritten silently; pass --force. --async cannot be combined with --out/--download/--out-dir. A single wait-mode task uses each video URL's mixed original index; later retry uses task get / task download --index. Wait-mode FAILED, CANCELED, and UNKNOWN items use recovery none.

#### Examples

```bash
bl video edit --video https://example.com/input.mp4 --prompt "Convert the entire scene to claymation style"
```

```bash
bl video edit --video https://example.com/input.mp4 --prompt "Replace the outfit with the style shown in the image" --ref-image https://example.com/clothes.png
```

```bash
bl video edit --video https://example.com/input.mp4 --prompt "Convert to anime style" --resolution 720P --download output.mp4
```

```bash
bl video edit --video https://example.com/input.mp4 --prompt "Put clothes on the kitten in the video" --watermark false
```

### `bl video generate`

| Field              | Value                                                                              |
| ------------------ | ---------------------------------------------------------------------------------- |
| **Name**           | `video generate`                                                                   |
| **Description**    | Generate a video from text or image (happywan / wan3.0-video / happyhorse-1.1-i2v) |
| **Authentication** | API Key                                                                            |
| **Usage**          | `bl video generate --prompt <text> [--image <url>] [flags]`                        |

#### Flags

| Flag                        | Type    | Required | Description                                                                                                          |
| --------------------------- | ------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| `--model <model>`           | string  | no       | Model ID (built-in default: happywan)                                                                                |
| `--prompt <text>`           | string  | yes      | Video description                                                                                                    |
| `--image <url>`             | string  | no       | Input image URL for image-to-video generation                                                                        |
| `--last-frame <url>`        | string  | no       | Last frame image URL (alone with HappyWan, or with --image for first+last frame mode)                                |
| `--negative-prompt <text>`  | string  | no       | Negative prompt to exclude unwanted content                                                                          |
| `--resolution <res>`        | string  | no       | Resolution tier: 480P / 720P / 1080P (default: 1080P; valid values depend on the model)                              |
| `--ratio <ratio>`           | string  | no       | Aspect ratio (e.g. 16:9, 9:16, 1:1)                                                                                  |
| `--duration <seconds>`      | number  | no       | Video duration in seconds (omit for model API default / HappyWan smart duration; HappyWan: integer -1 or 2–45)       |
| `--prompt-extend <bool>`    | boolean | no       | Enable prompt extend (true/false). Omit flag to omit the parameter (DashScope default).                              |
| `--watermark <bool>`        | boolean | no       | Enable watermark (true/false). Omit flag to use the Profile setting or CLI default (true).                           |
| `--seed <n>`                | number  | no       | Random seed for reproducible generation                                                                              |
| `--out <path>`              | string  | no       | Save the video to this file on completion (single output only)                                                       |
| `--download <path>`         | string  | no       | Alias of --out (kept for compatibility)                                                                              |
| `--out-dir <dir>`           | string  | no       | Save auto-named outputs to this directory (mutually exclusive with --out)                                            |
| `--force`                   | switch  | no       | Replace an existing output file (default: refuse to overwrite)                                                       |
| `--no-download`             | switch  | no       | Wait for completion and return remote URLs without saving files                                                      |
| `--file <url-or-path>`      | string  | no       | Reference file URL or local path for file-to-video (wan3.0-video only; mutually exclusive with --image/--last-frame) |
| `--prime`                   | switch  | no       | Use Prime mode with a workspace-scoped endpoint                                                                      |
| `--workspace-id <id>`       | string  | no       | Workspace ID for the default Prime endpoint (or set BAILIAN_WORKSPACE_ID)                                            |
| `--async`                   | switch  | no       | Return async task id without waiting                                                                                 |
| `--concurrent <n>`          | number  | no       | Run N parallel requests (default: 1)                                                                                 |
| `--poll-interval <seconds>` | number  | no       | Polling interval when waiting (default: 5)                                                                           |
| `--api-key <key>`           | string  | no       | API key                                                                                                              |
| `--base-url <url>`          | string  | no       | API base URL                                                                                                         |

#### Notes

- Wan and Happy models require separate activation on the China site. Open Model Service Management: https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Explicit --model auto routes to the official Bailian MCP with a reduced parameter set; MCP-incompatible flags (such as --seed / --file / --negative-prompt / --prompt-extend) fail fast with a usage error and do not fall back to REST.
- MCP auto-mode task IDs cannot be queried with task get or video download. Re-download from the returned artifact URL while the link is still valid, for example with task download --url.
- Without an explicit --model, --file, --negative-prompt, --prompt-extend and --seed select wan3.0-video when the Profile default is unset, HappyWan, or auto; other Profile defaults keep their configured model. A Profile default of auto therefore falls back to wan3.0-video for those legacy flags instead of entering MCP.
- Omitting --duration uses the model API default (HappyWan smart duration), not a fixed 5s. HappyWan --duration must be an integer: -1 or 2–45.
- Resolution tiers by model: happywan, happywan-prime and wan3.0-video accept 480P / 720P / 1080P (4K only on happywan-prime); happyhorse i2v accepts 480P / 720P / 1080P; wan2.7-series models accept only 720P / 1080P.
- Prime mode requires an explicit model.
- HappyWan requires a workspace endpoint in the API key's region (Token Plan allows standard happywan). The old shared DashScope endpoint does not support it. Pass --base-url, or set BAILIAN_WORKSPACE_ID for Beijing when no base URL is configured.
- For HappyWan or Prime async tasks, pass the returned base_url as --base-url and config as --config. Reuse any API key override from the submission.
- Prime endpoint: configured --base-url, DASHSCOPE_BASE_URL, or profile base_url takes precedence; otherwise workspace is resolved from --workspace-id, BAILIAN_WORKSPACE_ID, then config workspace_id.
- --timeout is the total budget for submit, polling and download (default 300s); long videos may need a larger --timeout. On timeout the remote task may still finish and be billed. REST tasks keep task_id for later task download or video download; MCP auto mode keeps the artifact URL for later task download --url.
- An existing --out/--download file is no longer overwritten silently: the command exits with a usage error before submitting. Scripts that relied on overwriting must add --force. --out and --out-dir are mutually exclusive, and --out cannot be combined with --concurrent > 1 or --async.
- Results add artifacts[] (index, status, path/url, task_id, stage, error, recovery) next to the existing fields; failed items are reported before the command exits non-zero. A single wait-mode task uses each video URL's mixed original index. Concurrent tasks remap report indexes to unique batch numbers; later retry uses task get / task download --index. Wait-mode FAILED, CANCELED, and UNKNOWN items use recovery none.

#### Examples

```bash
bl video generate --prompt "A person reading a book, static shot"
```

```bash
bl video generate --prompt "Ocean waves at sunset." --out sunset.mp4
```

```bash
bl video generate --prompt "Ocean waves at sunset." --concurrent 2 --out-dir ./videos
```

```bash
bl video generate --image https://example.com/cat.png --prompt "Make the cat in the scene move"
```

```bash
bl video generate --prompt "Mountain landscape" --resolution 720P --duration 5
```

```bash
bl video generate --prompt "A cat playing with a ball" --watermark false
```

```bash
bl video generate --prime --workspace-id <id> --model wan3.0-video-prime --prompt "Ocean waves at sunset"
```

### `bl video ref`

| Field              | Value                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| **Name**           | `video ref`                                                                                                        |
| **Description**    | Reference-to-video generation (happywan / wan3.0-video / happyhorse-1.1-r2v): multi-subject, multi-shot with voice |
| **Authentication** | API Key                                                                                                            |
| **Usage**          | `bl video ref --prompt <text> --image <url>... [--ref-video <url>...] [flags]`                                     |

#### Flags

| Flag                        | Type    | Required | Description                                                                                                                                              |
| --------------------------- | ------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--model <model>`           | string  | no       | Model ID (built-in default: happywan)                                                                                                                    |
| `--prompt <text>`           | string  | yes      | Video description with reference markers (image1, video1, etc.)                                                                                          |
| `--image <url>`             | array   | no       | Reference image URL or local file (repeatable for multiple subjects)                                                                                     |
| `--ref-video <url>`         | array   | no       | Reference video URL or local file (repeatable)                                                                                                           |
| `--image-voice <url>`       | array   | no       | Voice URL for corresponding image (pairs by position). On happywan and wan3.0-video emitted as reference_audio (refer to Audio 1, Audio 2 in prompt)     |
| `--video-voice <url>`       | array   | no       | Voice URL for corresponding ref-video (pairs by position). On happywan and wan3.0-video emitted as reference_audio (refer to Audio 1, Audio 2 in prompt) |
| `--resolution <res>`        | string  | no       | Resolution tier: 480P / 720P / 1080P (default: 1080P; valid values depend on the model)                                                                  |
| `--ratio <ratio>`           | string  | no       | Aspect ratio (16:9, 9:16, 1:1)                                                                                                                           |
| `--duration <seconds>`      | number  | no       | Video duration in seconds (omit for model API default / HappyWan smart duration; HappyWan: integer -1 or 2–45)                                           |
| `--prompt-extend <bool>`    | boolean | no       | Enable prompt extend (true/false). Omit flag to omit the parameter (DashScope default).                                                                  |
| `--watermark <bool>`        | boolean | no       | Enable watermark (true/false). Omit flag to use the Profile setting or CLI default (true).                                                               |
| `--seed <n>`                | number  | no       | Random seed for reproducible generation                                                                                                                  |
| `--out <path>`              | string  | no       | Save video to this file on completion                                                                                                                    |
| `--download <path>`         | string  | no       | Alias of --out                                                                                                                                           |
| `--out-dir <dir>`           | string  | no       | Save auto-named outputs to this directory (mutually exclusive with --out)                                                                                |
| `--force`                   | switch  | no       | Replace an existing output file (default: refuse to overwrite)                                                                                           |
| `--no-download`             | switch  | no       | Wait for completion and return remote URLs without saving files                                                                                          |
| `--async`                   | switch  | no       | Return async task id without waiting                                                                                                                     |
| `--concurrent <n>`          | number  | no       | Run N parallel requests (default: 1)                                                                                                                     |
| `--poll-interval <seconds>` | number  | no       | Polling interval when waiting (default: 15)                                                                                                              |
| `--api-key <key>`           | string  | no       | API key                                                                                                                                                  |
| `--base-url <url>`          | string  | no       | API base URL                                                                                                                                             |

#### Notes

- Wan and Happy models require separate activation on the China site. Open Model Service Management: https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Without an explicit --model, --prompt-extend and --seed select wan3.0-video when the Profile default is unset, HappyWan, or auto; other Profile defaults keep their configured model.
- Omitting --duration uses the model API default (HappyWan smart duration), not a fixed 5s. HappyWan --duration must be an integer: -1 or 2–45. --image-voice / --video-voice pair by position and must not exceed the matching media count.
- Wait-mode uses at least 600s (--timeout lower values are raised). An existing --out/--download file is not overwritten silently; pass --force. --async cannot be combined with --out/--download/--out-dir. A single wait-mode task uses each video URL's mixed original index; later retry uses task get / task download --index. Wait-mode FAILED, CANCELED, and UNKNOWN items use recovery none.
- Resolution tiers by model: happywan, happywan-prime and wan3.0-video accept 480P / 720P / 1080P (4K only on happywan-prime); happyhorse r2v accepts 480P except happyhorse-1.0-r2v; wan2.7-series models accept only 720P / 1080P.
- HappyWan requires a workspace endpoint in the API key's region (Token Plan allows standard happywan). The old shared DashScope endpoint does not support it. Pass --base-url, or set BAILIAN_WORKSPACE_ID for Beijing when no base URL is configured.
- For HappyWan or Prime async tasks, pass the returned base_url as --base-url and config as --config. Reuse any API key override from the submission.

#### Examples

```bash
bl video ref --prompt "Image1 running on the grass" --image person.jpg
```

```bash
bl video ref --prompt "Video 1 plays guitar, Image 1 walks over" --ref-video scene.mp4 --image person.jpg
```

```bash
bl video ref --prompt "Image 1 speaks" --image person.jpg --image-voice voice.mp3 --resolution 1080P
```

```bash
bl video ref --prompt "Image 1 and Image 2 have a conversation" --image a.jpg --image b.jpg --image-voice va.mp3 --image-voice vb.mp3
```

```bash
bl video ref --prompt "Image 1 drinks water" --image person.jpg --watermark false
```

### `bl video retalk`

| Field              | Value                                                                 |
| ------------------ | --------------------------------------------------------------------- |
| **Name**           | `video retalk`                                                        |
| **Description**    | Drive a talking-head video with audio (VideoRetalk)                   |
| **Authentication** | API Key                                                               |
| **Usage**          | `bl video retalk --video <url-or-path> --audio <url-or-path> [flags]` |

#### Flags

| Flag                        | Type    | Required | Description                                                                                |
| --------------------------- | ------- | -------- | ------------------------------------------------------------------------------------------ |
| `--video <url-or-path>`     | string  | yes      | Input video URL or local file (mp4/avi/mov)                                                |
| `--audio <url-or-path>`     | string  | yes      | Driving audio URL or local file (wav/mp3/aac)                                              |
| `--ref-image <url-or-path>` | string  | no       | Optional reference face image when the video has multiple people                           |
| `--video-extension <bool>`  | boolean | no       | Extend video by alternating reverse/forward playback when audio is longer (default: false) |
| `--face-threshold <n>`      | number  | no       | Face match threshold 120–200 (default: 170; only with --ref-image)                         |
| `--out <path>`              | string  | no       | Save video to this file on completion (default: <output-dir>/videos/<task_id>.mp4)         |
| `--download <path>`         | string  | no       | Alias of --out                                                                             |
| `--out-dir <dir>`           | string  | no       | Save auto-named outputs to this directory (mutually exclusive with --out)                  |
| `--force`                   | switch  | no       | Replace an existing output file (default: refuse to overwrite)                             |
| `--no-download`             | switch  | no       | Wait for completion and return remote URLs without saving files                            |
| `--async`                   | switch  | no       | Return async task id without waiting                                                       |
| `--poll-interval <seconds>` | number  | no       | Polling interval when waiting (default: 15)                                                |
| `--api-key <key>`           | string  | no       | API key                                                                                    |
| `--base-url <url>`          | string  | no       | API base URL                                                                               |

#### Notes

- Fixed model videoretalk (Beijing only). Wait-mode polling uses at least 600s (--timeout lower values are raised).
- An existing --out/--download file is no longer overwritten silently; pass --force to replace. A single wait-mode task uses each video URL's mixed original index; later retry uses task get / task download --index. --async cannot be combined with --out/--download/--out-dir. Wait-mode FAILED, CANCELED, and UNKNOWN items use recovery none.

#### Examples

```bash
bl video retalk --video https://example.com/face.mp4 --audio https://example.com/speech.wav --download out.mp4
```

```bash
bl video retalk --video ./face.mp4 --audio ./speech.wav --ref-image ./person.jpg --face-threshold 170
```

### `bl video style`

| Field              | Value                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------- |
| **Name**           | `video style`                                                                                |
| **Description**    | Restyle a video with 8 presets (video-style-transform); for prompt-based edit use video edit |
| **Authentication** | API Key                                                                                      |
| **Usage**          | `bl video style --video <url> [flags]`                                                       |

#### Flags

| Flag                        | Type    | Required | Description                                                                                                                                                      |
| --------------------------- | ------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--video <url>`             | string  | yes      | Input video public URL (local paths not supported in v1)                                                                                                         |
| `--style <n>`               | number  | no       | Style ID 0–7 (default: 0). 0 Japanese comic, 1 American comic, 2 fresh comic, 3 3D cartoon, 4 Chinese cartoon, 5 paper art, 6 simple illustration, 7 Chinese ink |
| `--fps <n>`                 | number  | no       | Output video FPS 15–25 (default: 15; maps to video_fps)                                                                                                          |
| `--animate-emotion <bool>`  | boolean | no       | Animate facial emotion (server default: true)                                                                                                                    |
| `--min-len <n>`             | number  | no       | Short-side length 540 or 720 (server default: 720; 720P costs more than 540P)                                                                                    |
| `--super-resolution <bool>` | boolean | no       | Enable super-resolution (maps to use_SR; server default: false; with min_len=540 outputs 1080P billed as 540P)                                                   |
| `--out <path>`              | string  | no       | Save video to this file on completion (default: <output-dir>/videos/<task_id>.mp4)                                                                               |
| `--download <path>`         | string  | no       | Alias of --out                                                                                                                                                   |
| `--out-dir <dir>`           | string  | no       | Save auto-named outputs to this directory (mutually exclusive with --out)                                                                                        |
| `--force`                   | switch  | no       | Replace an existing output file (default: refuse to overwrite)                                                                                                   |
| `--no-download`             | switch  | no       | Wait for completion and return remote URLs without saving files                                                                                                  |
| `--async`                   | switch  | no       | Return async task id without waiting                                                                                                                             |
| `--poll-interval <seconds>` | number  | no       | Polling interval when waiting (default: 15)                                                                                                                      |
| `--api-key <key>`           | string  | no       | API key                                                                                                                                                          |
| `--base-url <url>`          | string  | no       | API base URL                                                                                                                                                     |

#### Notes

- Fixed model video-style-transform (Beijing only). Wait-mode polling uses at least 600s (--timeout lower values are raised).
- An existing --out/--download file is no longer overwritten silently; --force replaces only a file that already existed at preflight. A single wait-mode task uses each video URL's mixed original index; later retry uses task get / task download --index. --async cannot be combined with --out/--download/--out-dir. Wait-mode FAILED, CANCELED, and UNKNOWN items use recovery none.

#### Examples

```bash
bl video style --video https://example.com/clip.mp4 --style 0 --download styled.mp4
```

```bash
bl video style --video https://example.com/clip.mp4 --style 4 --fps 15 --min-len 540 --super-resolution true
```

### `bl video task get`

| Field              | Value                                     |
| ------------------ | ----------------------------------------- |
| **Name**           | `video task get`                          |
| **Description**    | [Deprecated soon] Query async task status |
| **Authentication** | API Key                                   |
| **Usage**          | `bl video task get --task-id <id>`        |

#### Flags

| Flag               | Type   | Required | Description   |
| ------------------ | ------ | -------- | ------------- |
| `--task-id <id>`   | string | yes      | Async task ID |
| `--api-key <key>`  | string | no       | API key       |
| `--base-url <url>` | string | no       | API base URL  |

#### Notes

- Deprecated soon: use `bl task get` instead. This command will be removed in a future release.
- For HappyWan or Prime async tasks, pass the returned base_url as --base-url and config as --config. Reuse any API key override from the submission.
- Wan and Happy models require separate activation on the China site. Open Model Service Management: https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Works for video, image, translation, and music async tasks. The result includes choices, image_url, Data, audio_url, raw_audio_url, and collected artifact URLs when the server returns them. artifacts[] lists distinct URLs in mixed original order, with output_video_url before video_url. Music URLs are appended after video, image, translation, and results. The array order is the index used by task download --index. HappyShrimp music tasks need the same Beijing workspace --base-url used at submission.

#### Examples

```bash
bl video task get --task-id 3b256896-3e70-xxxx-xxxx-xxxxxxxxxxxx
```

```bash
bl video task get --task-id 3b256896-3e70-xxxx --output json
```
