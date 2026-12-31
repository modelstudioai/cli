# `bailian-gen` command reference

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Command **details** are in sibling `<group>.md` files in this directory.
This index only covers groups owned by this skill. Other `bl` groups live in sibling bailian-* skills.
Use this index for the skill-scoped quick index and global flags.

## Quick index

| Command                       | Authentication | Description                                                                                                           | Detail                 |
| ----------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `bl image edit`               | API Key        | Edit an existing image with text instructions (Qwen-Image / Wan 2.7)                                                  | [image.md](image.md)   |
| `bl image generate`           | API Key        | Generate images (Qwen-Image / wan2.x)                                                                                 | [image.md](image.md)   |
| `bl image task`               | API Key        | Check an asynchronous image task and optionally save completed images                                                 | [image.md](image.md)   |
| `bl image translate`          | API Key        | Translate text in an image (Qwen-MT-Image)                                                                            | [image.md](image.md)   |
| `bl music edit`               | API Key        | Edit existing music with HappyShrimp 2.0                                                                              | [music.md](music.md)   |
| `bl music generate`           | API Key        | Generate music from text with HappyShrimp 2.0                                                                         | [music.md](music.md)   |
| `bl music ref`                | API Key        | Create new music from reference audio with HappyShrimp 2.0                                                            | [music.md](music.md)   |
| `bl music task get`           | API Key        | [Deprecated soon] Query a HappyShrimp music task                                                                      | [music.md](music.md)   |
| `bl omni`                     | API Key        | Multimodal chat with text + audio output (Qwen-Omni)                                                                  | [omni.md](omni.md)     |
| `bl omni translate`           | API Key        | Translate a document, image or audio file (Qwen-MT-Uni)                                                               | [omni.md](omni.md)     |
| `bl speech generate`          | API Key        | Generate podcast/dialogue audio content from a text prompt                                                            | [speech.md](speech.md) |
| `bl speech recognize`         | API Key        | Recognize speech from audio files (FunAudio-ASR / Qwen-Audio-ASR / Qwen3-ASR)                                         | [speech.md](speech.md) |
| `bl speech synthesize`        | API Key        | Synthesize speech from text                                                                                           | [speech.md](speech.md) |
| `bl speech vocabulary create` | API Key        | Create a precompiled hot-word vocabulary for ASR                                                                      | [speech.md](speech.md) |
| `bl speech vocabulary delete` | API Key        | Delete a precompiled hot-word vocabulary                                                                              | [speech.md](speech.md) |
| `bl speech vocabulary get`    | API Key        | Get details of a precompiled hot-word vocabulary                                                                      | [speech.md](speech.md) |
| `bl speech vocabulary list`   | API Key        | List precompiled hot-word vocabularies                                                                                | [speech.md](speech.md) |
| `bl speech vocabulary update` | API Key        | Replace the contents of a precompiled hot-word vocabulary                                                             | [speech.md](speech.md) |
| `bl speech voice clone`       | API Key        | Clone a custom voice from reference audio                                                                             | [speech.md](speech.md) |
| `bl speech voice delete`      | API Key        | Delete a custom voice                                                                                                 | [speech.md](speech.md) |
| `bl speech voice design`      | API Key        | Design a custom voice from a text description                                                                         | [speech.md](speech.md) |
| `bl speech voice get`         | API Key        | Get details of a custom voice                                                                                         | [speech.md](speech.md) |
| `bl speech voice list`        | API Key        | List custom voices                                                                                                    | [speech.md](speech.md) |
| `bl speech voice preview`     | API Key        | Fetch the reference audio URL for a cloned voice                                                                      | [speech.md](speech.md) |
| `bl speech voice update`      | API Key        | Update the reference audio of a cloned voice                                                                          | [speech.md](speech.md) |
| `bl task download`            | API Key        | Download completed task artifacts by task ID or URL                                                                   | [task.md](task.md)     |
| `bl task get`                 | API Key        | Query async task status                                                                                               | [task.md](task.md)     |
| `bl video download`           | API Key        | Download a completed video by task ID                                                                                 | [video.md](video.md)   |
| `bl video edit`               | API Key        | Edit a video with happyhorse-1.0-video-edit (prompt-based style/object edits; preset comic/ink restyle → video style) | [video.md](video.md)   |
| `bl video generate`           | API Key        | Generate a video from text or image (happywan / wan3.0-video / happyhorse-1.1-i2v)                                    | [video.md](video.md)   |
| `bl video ref`                | API Key        | Reference-to-video generation (happywan / wan3.0-video / happyhorse-1.1-r2v): multi-subject, multi-shot with voice    | [video.md](video.md)   |
| `bl video retalk`             | API Key        | Drive a talking-head video with audio (VideoRetalk)                                                                   | [video.md](video.md)   |
| `bl video style`              | API Key        | Restyle a video with 8 presets (video-style-transform); for prompt-based edit use video edit                          | [video.md](video.md)   |
| `bl video task get`           | API Key        | [Deprecated soon] Query async task status                                                                             | [video.md](video.md)   |
| `bl vision describe`          | API Key        | Describe an image or video using Qwen-VL                                                                              | [vision.md](vision.md) |

## By group

| Group    | Commands                                                                                                                                                                                                                                             | Reference              |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `image`  | `edit`, `generate`, `task`, `translate`                                                                                                                                                                                                              | [image.md](image.md)   |
| `music`  | `edit`, `generate`, `ref`, `task get`                                                                                                                                                                                                                | [music.md](music.md)   |
| `omni`   | `(root)`, `translate`                                                                                                                                                                                                                                | [omni.md](omni.md)     |
| `speech` | `generate`, `recognize`, `synthesize`, `vocabulary create`, `vocabulary delete`, `vocabulary get`, `vocabulary list`, `vocabulary update`, `voice clone`, `voice delete`, `voice design`, `voice get`, `voice list`, `voice preview`, `voice update` | [speech.md](speech.md) |
| `task`   | `download`, `get`                                                                                                                                                                                                                                    | [task.md](task.md)     |
| `video`  | `download`, `edit`, `generate`, `ref`, `retalk`, `style`, `task get`                                                                                                                                                                                 | [video.md](video.md)   |
| `vision` | `describe`                                                                                                                                                                                                                                           | [vision.md](vision.md) |

## Global flags

Available on every command (in addition to command-specific flags):

| Flag                    | Type   | Required | Description                                                                                                                             |
| ----------------------- | ------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `--introspect`          | switch | no       | Print the machine-readable command schema (JSON) and exit                                                                               |
| `--output <text\|json>` | string | no       | Output format: text, json                                                                                                               |
| `--timeout <seconds>`   | number | no       | Request timeout                                                                                                                         |
| `--quiet`               | switch | no       | Suppress non-essential output                                                                                                           |
| `--verbose`             | switch | no       | Print HTTP request/response details                                                                                                     |
| `--dry-run`             | switch | no       | Dry run mode                                                                                                                            |
| `--config <name>`       | string | no       | Use a config profile for this command                                                                                                   |
| `--biz-from <source>`   | string | no       | Business source for usage analytics; callers/skills should pass their name so command calls are attributed to the calling skill/product |
| `--help`                | switch | no       | Show help                                                                                                                               |
| `--version`             | switch | no       | Print version                                                                                                                           |

A few commands opt out of specific global flags; the command's own reference lists them under its flags table.

## Model auth flags

Available on model-domain commands (API-key auth); also listed per command below:

| Flag               | Type   | Required | Description  |
| ------------------ | ------ | -------- | ------------ |
| `--api-key <key>`  | string | no       | API key      |
| `--base-url <url>` | string | no       | API base URL |

## Console auth flags

Available on console-domain commands (console login auth); also listed per command below:

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

## OpenAPI auth flags

Available on OpenAPI-domain commands (AK/SK auth); also listed per command below:

| Flag                        | Type   | Required | Description                                                            |
| --------------------------- | ------ | -------- | ---------------------------------------------------------------------- |
| `--access-key-id <key>`     | string | no       | Alibaba Cloud Access Key ID (env: ALIBABA_CLOUD_ACCESS_KEY_ID)         |
| `--access-key-secret <key>` | string | no       | Alibaba Cloud Access Key Secret (env: ALIBABA_CLOUD_ACCESS_KEY_SECRET) |
| `--security-token <token>`  | string | no       | Alibaba Cloud STS Security Token (env: ALIBABA_CLOUD_SECURITY_TOKEN)   |

## Notes

- Use this index to locate commands. Before giving command-specific steps, read the linked command-group reference for its authentication requirements, flags, notes, and examples; the index is not a substitute for that reference.
- For first interactive Console or OpenAPI use, prefer `bl auth login --oauth` (Console session + OpenAPI STS). Credentials do not imply full business permissions.
- Console commands (`flow-agent list`, `benefit free-tier`, `console call`) need console credentials: preferred `bl auth login --oauth`; compatible `bl auth login --console`.
- Most API commands use `DASHSCOPE_API_KEY` or `bl auth login --api-key`. Token Plan subscription API Keys are for model consumption, not Token Plan management.
- For OpenAPI commands, prefer `bl auth login --oauth` (STS). Alternatives include `bl auth login --open-api` / `BAILIAN_ACCESS_KEY_*` / `ALIBABA_CLOUD_ACCESS_KEY_*` (include Security Token for STS).
- Output defaults vary by command and may depend on whether stdout is a terminal. For scripts, set `--output json` explicitly where supported. Check `DASHSCOPE_OUTPUT` and config for overrides.
