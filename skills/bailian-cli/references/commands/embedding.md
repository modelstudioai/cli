# `bl embedding` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command               | Authentication | Description                          |
| --------------------- | -------------- | ------------------------------------ |
| `bl embedding create` | API Key        | Create text or multimodal embeddings |

## Command details

### `bl embedding create`

| Field              | Value                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------ |
| **Name**           | `embedding create`                                                                         |
| **Description**    | Create text or multimodal embeddings                                                       |
| **Authentication** | API Key                                                                                    |
| **Usage**          | `bl embedding create (--text <text> \| --image <url-or-path> \| --video <url>)... [flags]` |

#### Flags

| Flag                    | Type    | Required | Description                                                                                                                                                            |
| ----------------------- | ------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--text <text>`         | array   | no       | Text to embed (repeatable; order preserved among --text values)                                                                                                        |
| `--image <url-or-path>` | array   | no       | Image URL or local path (repeatable; public HTTP(S) URL or Data URI preferred for large files)                                                                         |
| `--video <url>`         | array   | no       | Public HTTP(S) video URL only (repeatable; local video paths are not supported)                                                                                        |
| `--model <model>`       | string  | no       | Embedding model (default: text-embedding-v4 for text-only; qwen3-vl-embedding when media is present)                                                                   |
| `--dimensions <n>`      | number  | no       | Embedding dimensions (model-dependent)                                                                                                                                 |
| `--fuse <bool>`         | boolean | no       | Enable fusion for qwen3-vl-embedding (maps to parameters.enable_fusion); ignored on always-fusion models; rejected elsewhere                                           |
| `--out <path>`          | string  | no       | Save the full server response JSON to a file. Text/JSON stdout then print a summary only; if the write fails, the same full response JSON is printed to stdout instead |
| `--api-key <key>`       | string  | no       | API key                                                                                                                                                                |
| `--base-url <url>`      | string  | no       | API base URL                                                                                                                                                           |

#### Notes

- Content order is fixed as text → image → video across flags (repeatable flags keep their own order). Multiple inputs do not imply fusion — use --fuse with qwen3-vl-embedding. Text embeddings use the OpenAI-compatible API in this release (no text_type / instruct / sparse). Dated tongyi-*-2026-03-06 snapshots stay independent-only here. Default multimodal model qwen3-vl-embedding is Beijing-only; on international endpoints use --model tongyi-embedding-vision-plus. Default text stdout prints a summary only (model/count/dimensions); full vectors require --output json or --out. With --out, text/JSON stdout stay summary-only after a successful write; if the write fails, the same full response JSON is printed to stdout instead. --dry-run never writes --out. Local video is unsupported; prefer public HTTP(S) URLs for large images. Billed per call; this command does not auto-batch. For knowledge-base indexing / retrieval use knowledge commands, not embedding create.

#### Examples

```bash
bl embedding create --text "城市夜景" --text "繁忙街道" --dimensions 1024 --dry-run --output json
```

```bash
bl embedding create --text "城市夜景" --image ./city.png --model qwen3-vl-embedding --fuse true --out vectors.json
```
