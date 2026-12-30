# `bl rerank` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command     | Authentication | Description                            |
| ----------- | -------------- | -------------------------------------- |
| `bl rerank` | API Key        | Rerank candidate documents for a query |

## Command details

### `bl rerank`

| Field              | Value                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `rerank`                                                                                                              |
| **Description**    | Rerank candidate documents for a query                                                                                |
| **Authentication** | API Key                                                                                                               |
| **Usage**          | `bl rerank (--query <text> \| --query-image <url-or-path>) (--document <text>... \| --documents-file <path>) [flags]` |

#### Flags

| Flag                          | Type    | Required | Description                                                                                         |
| ----------------------------- | ------- | -------- | --------------------------------------------------------------------------------------------------- |
| `--query <text>`              | string  | no       | Query text (mutually exclusive with --query-image)                                                  |
| `--query-image <url-or-path>` | string  | no       | Query image URL or local path (qwen3-vl-rerank only; mutually exclusive with --query)               |
| `--document <text>`           | array   | no       | Candidate document text (repeatable; mutually exclusive with --documents-file)                      |
| `--documents-file <path>`     | string  | no       | JSON file containing candidate documents                                                            |
| `--model <model>`             | string  | no       | Rerank model (default: qwen3-rerank; also gte-rerank-v2, qwen3.7-text-rerank, qwen3-vl-rerank)      |
| `--top-n <n>`                 | number  | no       | Return top N results (positive integer; values larger than the candidate count are allowed)         |
| `--instruct <text>`           | string  | no       | Rerank instruction (qwen3 / qwen3.7 / qwen3-vl; rejected by gte-rerank-v2)                          |
| `--return-documents <bool>`   | boolean | no       | Ask the server to return document payloads (false is preserved; qwen3.7 support follows the server) |
| `--fps <n>`                   | number  | no       | Video frame sampling rate for qwen3-vl-rerank only, in (0, 5] frames per second                     |
| `--api-key <key>`             | string  | no       | API key                                                                                             |
| `--base-url <url>`            | string  | no       | API base URL                                                                                        |

#### Notes

- relevance_score is comparable only within one request; this CLI never re-sorts or merges scores across batches. Text mode previews documents from local inputs when the server omits them. Paths in --documents-file are resolved relative to that file's directory; --query-image uses the process cwd. If qwen3-vl-rerank is unavailable on the current endpoint, text rerank can fall back to qwen3-rerank. Local video is unsupported. Billed per call (up to 500 candidates). For knowledge-base retrieval / server-side hybrid ranking use knowledge commands, not rerank.

#### Examples

```bash
bl rerank --query "城市夜景" --document "白天的田野" --document "霓虹街道与夜空" --top-n 1 --return-documents true --dry-run --output json
```

```bash
bl rerank --model qwen3-vl-rerank --query "城市夜景" --documents-file candidates.json --output json
```
