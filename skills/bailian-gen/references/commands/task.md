# `bl task` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command            | Authentication | Description                                         |
| ------------------ | -------------- | --------------------------------------------------- |
| `bl task download` | API Key        | Download completed task artifacts by task ID or URL |
| `bl task get`      | API Key        | Query async task status                             |

## Command details

### `bl task download`

| Field              | Value                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| **Name**           | `task download`                                                                                    |
| **Description**    | Download completed task artifacts by task ID or URL                                                |
| **Authentication** | API Key                                                                                            |
| **Usage**          | `bl task download (--task-id <id> \| --url <url>) [--index <n>] [--out <path> \| --out-dir <dir>]` |

#### Flags

| Flag               | Type   | Required | Description                                                               |
| ------------------ | ------ | -------- | ------------------------------------------------------------------------- |
| `--task-id <id>`   | string | no       | Completed async task ID to download from                                  |
| `--url <url>`      | string | no       | Download this still-valid artifact URL directly                           |
| `--index <n>`      | number | no       | Download only this 0-based artifact index from the task                   |
| `--out <path>`     | string | no       | Save a single artifact to this file                                       |
| `--out-dir <dir>`  | string | no       | Save auto-named outputs to this directory (mutually exclusive with --out) |
| `--force`          | switch | no       | Replace an existing output file (default: refuse to overwrite)            |
| `--api-key <key>`  | string | no       | API key                                                                   |
| `--base-url <url>` | string | no       | API base URL                                                              |

#### Notes

- For HappyWan or Prime async tasks, pass the returned base_url as --base-url and config as --config. Reuse any API key override from the submission.
- Wan and Happy models require separate activation on the China site. Open Model Service Management: https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Pass exactly one of --task-id or --url. --task-id re-queries the original task and saves every returned artifact (video, image, translation, or music). Use --index to fetch one item by the mixed original task order; output_video_url is ordered before video_url. Without --out or --out-dir, HappyShrimp audio_url and raw_audio_url save under music; other mp3, wav, and pcm files save under speech; remaining items save under videos, images, or translations. Direct --url downloads have no task source, so mp3 and wav stay under speech. Filenames keep the original index. A translation URL with no extension uses Data.FileType, then bin. HappyShrimp music tasks need the same Beijing workspace --base-url used at submission. --force replaces only a file that already existed at preflight. FAILED, CANCELED, and UNKNOWN tasks are unrecoverable, keep the server message, and use recovery none.

#### Examples

```bash
bl task download --task-id 3b256896-xxxx --out result.mp4
```

```bash
bl task download --task-id 3b256896-xxxx --index 1 --out-dir ./out
```

```bash
bl task download --url https://example.com/result.png --out image.png
```

### `bl task get`

| Field              | Value                        |
| ------------------ | ---------------------------- |
| **Name**           | `task get`                   |
| **Description**    | Query async task status      |
| **Authentication** | API Key                      |
| **Usage**          | `bl task get --task-id <id>` |

#### Flags

| Flag               | Type   | Required | Description   |
| ------------------ | ------ | -------- | ------------- |
| `--task-id <id>`   | string | yes      | Async task ID |
| `--api-key <key>`  | string | no       | API key       |
| `--base-url <url>` | string | no       | API base URL  |

#### Notes

- For HappyWan or Prime async tasks, pass the returned base_url as --base-url and config as --config. Reuse any API key override from the submission.
- Wan and Happy models require separate activation on the China site. Open Model Service Management: https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage
- Works for video, image, translation, and music async tasks. The result includes choices, image_url, Data, audio_url, raw_audio_url, and collected artifact URLs when the server returns them. artifacts[] lists distinct URLs in mixed original order, with output_video_url before video_url. Music URLs are appended after video, image, translation, and results. The array order is the index used by task download --index. HappyShrimp music tasks need the same Beijing workspace --base-url used at submission.

#### Examples

```bash
bl task get --task-id 3b256896-3e70-xxxx-xxxx-xxxxxxxxxxxx
```

```bash
bl task get --task-id 3b256896-3e70-xxxx --output json
```
