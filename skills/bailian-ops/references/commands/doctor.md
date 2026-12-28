# `bl doctor` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

[Diagnosis](../guides/error-diagnosis.md) · [Support handoff](../guides/ticket-workflow.md)

Index: [index.md](index.md)

## Commands in this group

| Command            | Authentication                  | Description                                                                          |
| ------------------ | ------------------------------- | ------------------------------------------------------------------------------------ |
| `bl doctor ask`    | API Key when required by source | Run a Bailian diagnosis from one message: questions, error codes and server messages |
| `bl doctor export` | No Auth                         | Export a redacted support package from the last (or a given) diagnosis report        |

## Command details

### `bl doctor ask`

| Field              | Value                                                                                |
| ------------------ | ------------------------------------------------------------------------------------ |
| **Name**           | `doctor ask`                                                                         |
| **Description**    | Run a Bailian diagnosis from one message: questions, error codes and server messages |
| **Authentication** | API Key when required by source                                                      |
| **Usage**          | `bl doctor ask [<question>] [--message <text>] [flags]`                              |

#### Flags

| Flag                           | Type   | Required | Description                                                        |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------ |
| `--message <text>`             | string | no       | Question, error code or server message to diagnose (kept verbatim) |
| `--api-key <key>`              | string | no       | API key                                                            |
| `--base-url <url>`             | string | no       | API base URL                                                       |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)           |
| `--console-site <site>`        | string | no       | Console site: domestic, international                              |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                              |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                           |

#### Notes

- When the message mentions an error code or HTTP status and no API key is configured, the command routes fully offline against the installed docs wiki (no credential, no network).
- The look-back window is chosen by the agent (1-30 days, default 7); there are no time flags.
- A bare question positional is an alias for --message.
- Every answer ends with a ready-to-run ticket command pre-filled from the question (concise summarized title, product and category set; models pick the title and category when available). Run it only if the answer is unsatisfying; submission asks for confirmation.

#### Examples

```bash
bl doctor ask
```

```bash
bl doctor ask --message "Why are my calls failing with 429?"
```

```bash
bl doctor ask --message "Throttling.RateQuota"
```

```bash
bl doctor ask "Does qwen4-max support prime mode?"
```

```bash
bl doctor ask --message "InvalidApiKey" --output json
```

### `bl doctor export`

| Field              | Value                                                                         |
| ------------------ | ----------------------------------------------------------------------------- |
| **Name**           | `doctor export`                                                               |
| **Description**    | Export a redacted support package from the last (or a given) diagnosis report |
| **Authentication** | No Auth                                                                       |
| **Usage**          | `bl doctor export [--report <path>] [--out <path>] [flags]`                   |

#### Flags

| Flag              | Type   | Required | Description                                               |
| ----------------- | ------ | -------- | --------------------------------------------------------- |
| `--report <path>` | string | no       | Report JSON to export (default: the last saved diagnosis) |
| `--out <path>`    | string | no       | Output file (default: bailian-doctor-export.json)         |

#### Notes

- The package is previewable: it contains only error codes, request ids and the check summary.

#### Examples

```bash
bl doctor export
```

```bash
bl doctor export --report ./report.json --out ./support-package.json
```
