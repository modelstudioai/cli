# `bl vision` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command              | Authentication | Description                              |
| -------------------- | -------------- | ---------------------------------------- |
| `bl vision describe` | API Key        | Describe an image or video using Qwen-VL |

## Command details

### `bl vision describe`

| Field              | Value                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `vision describe`                                                                                                                      |
| **Description**    | Describe an image or video using Qwen-VL                                                                                               |
| **Authentication** | API Key                                                                                                                                |
| **Usage**          | `bl vision describe --image <path-or-url> [--video <url>] [--prompt <text>] [--ocr-task <task>] [--min-pixels <n>] [--max-pixels <n>]` |

#### Flags

| Flag                                                                                                                                               | Type   | Required | Description                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--image <path-or-url>`                                                                                                                            | string | no       | Local image path or URL                                                                                                                                          |
| `--video <url>`                                                                                                                                    | array  | no       | Video file URL or local path (mp4/mov/avi/mkv/webm)                                                                                                              |
| `--prompt <text>`                                                                                                                                  | string | no       | Question about the content (default: auto-detected)                                                                                                              |
| `--model <model>`                                                                                                                                  | string | no       | Vision model (default: qwen3-vl-plus; with --ocr-task the default becomes qwen-vl-ocr and only qwen-vl-ocr, qwen-vl-ocr-2025-11-20 and qwen3.5-ocr are accepted) |
| `--ocr-task <advanced_recognition\|key_information_extraction\|table_parsing\|document_parsing\|formula_recognition\|text_recognition\|multi_lan>` | string | no       | Built-in OCR task (uses the native API)                                                                                                                          |
| `--min-pixels <n>`                                                                                                                                 | number | no       | Minimum pixels for the image item (bounds depend on the model)                                                                                                   |
| `--max-pixels <n>`                                                                                                                                 | number | no       | Maximum pixels for the image item (bounds depend on the model)                                                                                                   |
| `--api-key <key>`                                                                                                                                  | string | no       | API key                                                                                                                                                          |
| `--base-url <url>`                                                                                                                                 | string | no       | API base URL                                                                                                                                                     |

#### Notes

- --ocr-task switches to the native DashScope multimodal-generation API: the response nests choices under output.choices instead of a top-level choices array, so parse the two modes differently.
- Without --ocr-task, --dry-run prints an input summary rather than the wire body: min_pixels / max_pixels appear at the top of that summary, while the actual request attaches them to the image content item next to type and image_url. With --ocr-task the previewed body is the real request.
- The qwen-vl-ocr default applies only when --ocr-task is set; without it the model, request path and output stay exactly as before.
- Pixel bounds are model-specific (qwen3.5-ocr and qwen-vl-ocr-2025-11-20 start at 3072, qwen-vl-ocr at 3136, qwen3-vl-plus at 65536) and are not checked locally; the service reports out-of-range values.
- Built-in OCR tasks take a single image only, reject --video, and need a standard DashScope connection (not Token Plan). Output length is capped per model (qwen-vl-ocr up to 4096 tokens), so long tables or documents can be truncated; the CLI warns when the service reports length truncation.
- Not supported in this release: enable_rotate, custom extraction schema (ocr_options.task_config.result_schema), multi-turn OCR and PDF input.
- OCR results often contain personal data (identity documents, invoices). Keep the JSON out of project logs and fixtures, and never run live tests against real credentials or identity documents.

#### Examples

```bash
bl vision describe --image photo.jpg
```

```bash
bl vision describe --image https://example.com/photo.jpg --prompt "What breed is this dog?"
```

```bash
bl vision describe --video https://example.com/video.mp4 --prompt "Summarize the video content"
```

```bash
bl vision describe --video ./local-video.mp4
```

```bash
bl vision describe --image photo.png --prompt "Extract the text" --model qwen3-vl-plus
```

```bash
bl vision describe --image receipt.png --ocr-task key_information_extraction
```

```bash
bl vision describe --image table.png --ocr-task table_parsing --model qwen3.5-ocr --min-pixels 3072 --max-pixels 8388608 --prompt "Convert the table to HTML"
```
