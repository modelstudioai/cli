# `bl eval` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

[Evaluation workflow](../guides/evaluation-workflow.md) · [Graders](../guides/custom-grader.md) · [Reports](../guides/report-comparison.md) · [Annotation](../guides/human-annotation.md)

Index: [index.md](index.md)

## Commands in this group

| Command                             | Authentication | Description                                                                                                  |
| ----------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------ |
| `bl eval annotation import`         | Console        | Import manual annotations from a JSONL file, one {case_code, labels} per line                                |
| `bl eval annotation set`            | Console        | Submit a manual annotation for one sample row                                                                |
| `bl eval baseline create`           | Console        | Create a baseline evaluation task (taskType GRADER_BENCHMARK) on a benchmark catalog                         |
| `bl eval benchmark get`             | Console        | Get one benchmark by code, including its item count and level schema                                         |
| `bl eval benchmark list`            | Console        | List the benchmark catalog of the current region, grouped by category                                        |
| `bl eval bucket apply`              | Console        | Apply a full bucket config to a finished task and wait until it is ACTIVE                                    |
| `bl eval bucket clear`              | Console        | Clear the ACTIVE bucket config of a view by its config code                                                  |
| `bl eval case export`               | Console        | Export evaluation cases to a local XLSX or JSONL file                                                        |
| `bl eval case get`                  | Console        | Get one case: full content of a sample row, or all samples of one question                                   |
| `bl eval case list`                 | Console        | List evaluation cases per inference (sample) or per question (aggregate pass@k)                              |
| `bl eval case save-dataset`         | Console        | Export evaluation cases back into a platform dataset (eval or training set)                                  |
| `bl eval dimension copy`            | Console        | Copy a dimension version into a new dimension group draft                                                    |
| `bl eval dimension create`          | Console        | Create a dimension group with its first draft version                                                        |
| `bl eval dimension delete`          | Console        | Delete a whole dimension group, including the draft and every published version                              |
| `bl eval dimension get`             | Console        | Get a dimension version by ID, or another version of the same group                                          |
| `bl eval dimension list`            | Console        | List dimension groups with their latest published and current draft IDs, or published versions only          |
| `bl eval dimension optimize`        | Console        | Optimize a rough judge prompt into a complete executable prompt (async)                                      |
| `bl eval dimension publish`         | Console        | Publish the current draft of a dimension group                                                               |
| `bl eval dimension template get`    | Console        | Get one preset grader template with its full graderConfig                                                    |
| `bl eval dimension template list`   | Console        | List preset grader templates, or the editor's default template per type                                      |
| `bl eval dimension test`            | Console        | Trial-run a grader on sample inputs without touching the saved draft (async)                                 |
| `bl eval dimension update`          | Console        | Update the current draft of a dimension group; --name renames the group                                      |
| `bl eval dimension version get`     | Console        | Get the full configuration of one version of a dimension group                                               |
| `bl eval dimension version list`    | Console        | List every version (draft and published) of a dimension group                                                |
| `bl eval dimension version restore` | Console        | Overwrite the current draft with the configuration of an older version                                       |
| `bl eval dimension version update`  | Console        | Update the version record of one published version                                                           |
| `bl eval ranking create`            | Console        | Create a ranking bound to dimensions; bound dimensions cannot change afterwards                              |
| `bl eval ranking delete`            | Console        | Delete a ranking; bound tasks are kept                                                                       |
| `bl eval ranking get`               | Console        | Get a ranking with its rows: per-task scores per bound dimension                                             |
| `bl eval ranking list`              | Console        | List rankings                                                                                                |
| `bl eval ranking task add`          | Console        | Bind existing tasks to a ranking                                                                             |
| `bl eval ranking task remove`       | Console        | Remove tasks from a ranking; the tasks themselves are kept                                                   |
| `bl eval report compare`            | Console        | Compare 2–5 evaluation tasks of the same modality side by side                                               |
| `bl eval report get`                | Console        | Get the evaluation report: task detail plus scores, pass rate, per-dimension statistics, bad cases and usage |
| `bl eval target get`                | Console        | Get the dynamic inference parameter schema of an evaluation target                                           |
| `bl eval target list`               | Console        | List models eligible for evaluation, or available judge models                                               |
| `bl eval task abort`                | Console        | Abort a running evaluation task; WAITING and terminal tasks are refused                                      |
| `bl eval task create`               | Console        | Create a custom evaluation task (taskType GRADER); inference starts on the server                            |
| `bl eval task delete`               | Console        | Delete a finished evaluation task with its reports                                                           |
| `bl eval task dimension add`        | Console        | Add published manual dimensions to a task that is waiting for marking                                        |
| `bl eval task dimension remove`     | Console        | Remove dimensions from a task; their annotations are cleared and bucket configs expire                       |
| `bl eval task get`                  | Console        | Get an evaluation task; --follow waits until it finishes or starts manual marking                            |
| `bl eval task list`                 | Console        | List evaluation tasks                                                                                        |
| `bl eval task rename`               | Console        | Rename an evaluation task                                                                                    |

## Command details

### `bl eval annotation import`

| Field              | Value                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval annotation import`                                                                                 |
| **Description**    | Import manual annotations from a JSONL file, one {case_code, labels} per line                            |
| **Authentication** | Console                                                                                                  |
| **Usage**          | `bl eval annotation import --file <labels.jsonl\|-> [--yes]`                                             |
| **Risk**           | `high`                                                                                                   |
| **Risk message**   | Every row overwrites the existing annotation of its case; rows that fail keep their previous annotation. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                                                         |
| ------------------------------ | ------ | -------- | ----------------------------------------------------------------------------------- |
| `--file <path\|->`             | string | yes      | JSONL file or stdin: {"case_code": "<code>", "labels": {"<dimension-key>": "Pass"}} |
| `--yes`                        | switch | no       | Confirm this high-risk operation                                                    |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                            |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                               |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                               |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                            |

#### Notes

- All rows are processed even when some fail. The output lists succeeded/failed counts with each failure and the service error; the exit status is non-zero when anything failed.
- Rows are submitted one at a time: the Console gateway throttles annotation requests by rate (BailianGateway.FlowControl.Throttled). A failed row keeps its previous annotation; re-run the same file to retry.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval annotation import --file ./labels.jsonl
```

### `bl eval annotation set`

| Field              | Value                                                              |
| ------------------ | ------------------------------------------------------------------ |
| **Name**           | `eval annotation set`                                              |
| **Description**    | Submit a manual annotation for one sample row                      |
| **Authentication** | Console                                                            |
| **Usage**          | `bl eval annotation set --case-code <code> --labels <json\|@file>` |

#### Flags

| Flag                           | Type   | Required | Description                                                                                            |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------------------------------------------ |
| `--case-code <code>`           | string | yes      | Sample row code (evalOutputCode) from case list --view sample                                          |
| `--labels <json\|@file>`       | string | yes      | Dimension labels {"<dimension-key>": "<value>"}; keys are columnConfig.graderColumns[].key of the task |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                               |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                                                  |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                                                  |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                               |

#### Notes

- One sample with several inferences has one code per inference; annotate each. Use annotation import for many rows.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval annotation set --case-code <code> --labels '{"<dimension-key>": "Pass"}'
```

```bash
bl eval annotation set --case-code <code> --labels @labels.json
```

### `bl eval baseline create`

| Field              | Value                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval baseline create`                                                                                                                              |
| **Description**    | Create a baseline evaluation task (taskType GRADER_BENCHMARK) on a benchmark catalog                                                                |
| **Authentication** | Console                                                                                                                                             |
| **Usage**          | `bl eval baseline create --name <name> --target-id <model-id> --scenario <scenario> --benchmark-codes <code,code> [--sample-percent <n>] [options]` |
| **Risk**           | `high`                                                                                                                                              |
| **Risk message**   | Creating this task runs the selected benchmarks against the model and bills inference tokens.                                                       |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                                                 | Type   | Required | Description                                                                                               |
| ---------------------------------------------------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `--name <name>`                                      | string | no       | Task name                                                                                                 |
| `--target-id <id>`                                   | string | no       | Model to evaluate                                                                                         |
| `--scenario <text-generation\|vision-understanding>` | string | no       | Baseline scenarios are text-generation and vision-understanding only                                      |
| `--benchmark-codes <code,code>`                      | string | no       | Benchmark codes from benchmark list, comma-separated (e.g. mmmlu_v1)                                      |
| `--benchmark-config <json\|@file>`                   | string | no       | Drill-down levels per benchmark: {"<code>":["level/path"]}; omitted codes run the full set                |
| `--sample-percent <n>`                               | number | no       | Sample 1–100 percent of each benchmark; omit for the full set                                             |
| `--system-prompt <text>`                             | string | no       | System prompt of the evaluated model                                                                      |
| `--system-prompt-file <path>`                        | string | no       | Read the system prompt from a file                                                                        |
| `--model-params <json\|@file>`                       | string | no       | Inference parameters as inline JSON/YAML or @file; sent to the model as-is                                |
| `--concurrency <n>`                                  | number | no       | Concurrency 1–20; defaults to 8 for text and vision, 3 for image generation, 1 for video                  |
| `--config-file <json\|path\|@file>`                  | string | no       | JSON/YAML configuration (inline, file path or @file); explicit options override fields with the same name |
| `--yes`                                              | switch | no       | Confirm this high-risk operation                                                                          |
| `--console-region <region>`                          | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                  |
| `--console-site <site>`                              | string | no       | Console site: domestic, international                                                                     |
| `--console-switch-agent <uid>`                       | number | no       | Switch agent UID for delegated access                                                                     |
| `--workspace-id <id>`                                | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                  |

#### Notes

- The benchmark catalog of the current region is read first; unknown codes or a missing catalog are refused before creation. dry-run skips the catalog and model lookups.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval baseline create --name text-baseline --target-id qwen-plus --scenario text-generation --benchmark-codes mmmlu_v1,humaneval_v1 --sample-percent 20
```

### `bl eval benchmark get`

| Field              | Value                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval benchmark get`                                                                                                       |
| **Description**    | Get one benchmark by code, including its item count and level schema                                                       |
| **Authentication** | Console                                                                                                                    |
| **Usage**          | `bl eval benchmark get --benchmark-code <code> [--scenario text-generation\|vision-understanding] [--category <category>]` |

#### Flags

| Flag                                                 | Type   | Required | Description                                                                                                     |
| ---------------------------------------------------- | ------ | -------- | --------------------------------------------------------------------------------------------------------------- |
| `--benchmark-code <code>`                            | string | yes      | Benchmark code, e.g. mmmlu_v1                                                                                   |
| `--scenario <text-generation\|vision-understanding>` | string | no       | Restrict the lookup to one evaluation scenario; omit to search all scenarios                                    |
| `--category <category>`                              | string | no       | Keep one category only, e.g. general, math, code, long_context, domain or safety; omit to return all categories |
| `--console-region <region>`                          | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                        |
| `--console-site <site>`                              | string | no       | Console site: domestic, international                                                                           |
| `--console-switch-agent <uid>`                       | number | no       | Switch agent UID for delegated access                                                                           |
| `--workspace-id <id>`                                | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                        |

#### Notes

- There is no per-benchmark detail API; the catalog is listed and filtered locally by code. Exit 1 when the code is unknown in the current region.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval benchmark get --benchmark-code mmmlu_v1
```

```bash
bl eval benchmark get --benchmark-code mmmlu_v1 --scenario text-generation
```

### `bl eval benchmark list`

| Field              | Value                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| **Name**           | `eval benchmark list`                                                                               |
| **Description**    | List the benchmark catalog of the current region, grouped by category                               |
| **Authentication** | Console                                                                                             |
| **Usage**          | `bl eval benchmark list [--scenario text-generation\|vision-understanding] [--category <category>]` |

#### Flags

| Flag                                                 | Type   | Required | Description                                                                                                     |
| ---------------------------------------------------- | ------ | -------- | --------------------------------------------------------------------------------------------------------------- |
| `--scenario <text-generation\|vision-understanding>` | string | no       | Filter by evaluation scenario; omit to return all benchmarks of the tenant                                      |
| `--category <category>`                              | string | no       | Keep one category only, e.g. general, math, code, long_context, domain or safety; omit to return all categories |
| `--console-region <region>`                          | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                        |
| `--console-site <site>`                              | string | no       | Console site: domestic, international                                                                           |
| `--console-switch-agent <uid>`                       | number | no       | Switch agent UID for delegated access                                                                           |
| `--workspace-id <id>`                                | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                        |

#### Notes

- The response is a map of category → benchmark list. The code of each entry (e.g. mmmlu_v1) is what baseline create --benchmark-codes expects.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval benchmark list --scenario text-generation
```

```bash
bl eval benchmark list --scenario text-generation --category math
```

### `bl eval bucket apply`

| Field              | Value                                                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Name**           | `eval bucket apply`                                                                                                                                                            |
| **Description**    | Apply a full bucket config to a finished task and wait until it is ACTIVE                                                                                                      |
| **Authentication** | Console                                                                                                                                                                        |
| **Usage**          | `bl eval bucket apply --task-id <id> --config-file <json\|path\|@file> [--view sample\|aggregate] [--k <n>] [--eval-target-code <code>] [--interval <s>] [--poll-timeout <s>]` |
| **Risk**           | `high`                                                                                                                                                                         |
| **Risk message**   | Applying replaces the whole bucket config of this view and invalidates the previous buckets.                                                                                   |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                                | Type   | Required | Description                                                                                                                                 |
| ----------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `--task-id <id>`                    | number | yes      | Evaluation task ID                                                                                                                          |
| `--config-file <json\|path\|@file>` | string | yes      | Bucket config {"buckets":[{"bucketName":"...","conditions":[{"dimensionKey":"...","operator":"FAIL"}]}]}; order is filled by array position |
| `--view <sample\|aggregate>`        | string | no       | sample: one row per inference; aggregate: one row per question (pass@k). Defaults to sample                                                 |
| `--k <n>`                           | number | no       | pass@k; aggregate views only (default: 1)                                                                                                   |
| `--eval-target-code <code>`         | string | no       | Evaluation target code; read from the task detail when omitted                                                                              |
| `--interval <seconds>`              | number | no       | Poll interval in seconds (default: 3)                                                                                                       |
| `--poll-timeout <seconds>`          | number | no       | Total wait budget in seconds (default: 600); exit 5 on expiry                                                                               |
| `--yes`                             | switch | no       | Confirm this high-risk operation                                                                                                            |
| `--console-region <region>`         | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                                                    |
| `--console-site <site>`             | string | no       | Console site: domestic, international                                                                                                       |
| `--console-switch-agent <uid>`      | number | no       | Switch agent UID for delegated access                                                                                                       |
| `--workspace-id <id>`               | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                                                    |

#### Notes

- Only finished tasks are accepted (server-checked). Sample view conditions use operator PASS/FAIL; aggregate view uses BETWEEN with min/max and pass@k. dimensionKey comes from columnConfig.graderColumns[].key in task get. The OTHER bucket is generated by the service.
- Output is the final getEvalBucketConfig payload: bucketConfigCode, status, processedCount/totalCount and buckets[].bucketCode for case export --bucket-codes.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval bucket apply --task-id 123 --config-file ./buckets.json --view sample
```

```bash
bl eval bucket apply --task-id 123 --config-file ./buckets.json --view aggregate --k 3
```

### `bl eval bucket clear`

| Field              | Value                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------- |
| **Name**           | `eval bucket clear`                                                                       |
| **Description**    | Clear the ACTIVE bucket config of a view by its config code                               |
| **Authentication** | Console                                                                                   |
| **Usage**          | `bl eval bucket clear --bucket-config-code <code> [--yes]`                                |
| **Risk**           | `high`                                                                                    |
| **Risk message**   | This removes every bucket of the config; case filters by these bucket codes stop working. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--bucket-config-code <code>`  | string | yes      | Bucket config code returned by bucket apply              |
| `--yes`                        | switch | no       | Confirm this high-risk operation                         |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- There is no per-bucket delete: apply replaces a whole config, clear removes one. Run bucket apply again to change buckets.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval bucket clear --bucket-config-code <code> --dry-run
```

```bash
# Only after explicit user confirmation:
bl eval bucket clear --bucket-config-code <code> --yes
```

### `bl eval case export`

| Field              | Value                                                                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Name**           | `eval case export`                                                                                                                                                                                                                   |
| **Description**    | Export evaluation cases to a local XLSX or JSONL file                                                                                                                                                                                |
| **Authentication** | Console                                                                                                                                                                                                                              |
| **Usage**          | `bl eval case export --task-id <id> [--out <path>] [--format xlsx\|jsonl] [--eval-target-code <code>] [--view sample\|aggregate] [--k <n>] [--bucket-config-code <code> --bucket-codes <c,c>] [--interval <s>] [--poll-timeout <s>]` |

#### Flags

| Flag                           | Type   | Required | Description                                                                                 |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------------------------------- |
| `--task-id <id>`               | number | yes      | Evaluation task ID                                                                          |
| `--eval-target-code <code>`    | string | no       | Evaluation target code; read from the task detail (target-<modelId>) when omitted           |
| `--out <path>`                 | string | no       | Output file; defaults to <task-id>.<format> in the current directory                        |
| `--format <xlsx\|jsonl>`       | string | no       | File format (default: xlsx)                                                                 |
| `--view <sample\|aggregate>`   | string | no       | sample: one row per inference; aggregate: one row per question (pass@k). Defaults to sample |
| `--k <n>`                      | number | no       | pass@k; aggregate views only (default: 1)                                                   |
| `--bucket-config-code <code>`  | string | no       | Bucket config code returned by bucket apply; filters by bucket                              |
| `--bucket-codes <code,code>`   | string | no       | Comma-separated bucket codes; OTHER is the system bucket                                    |
| `--interval <seconds>`         | number | no       | Poll interval in seconds (default: 3)                                                       |
| `--poll-timeout <seconds>`     | number | no       | Total wait budget in seconds (default: 3600); exit 5 on expiry                              |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                    |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                                       |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                                       |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                    |

#### Notes

- Export runs as a server-side async task polled every 3 seconds. The output is {path, size, sizeText, result} where result is the final download payload. Refused for WAITING and legacy baseline tasks.
- Baseline tasks (GRADER_BENCHMARK) are always produced as XLSX by the service; --format jsonl is refused once the download name is known instead of saving an XLSX file under a .jsonl path.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval case export --task-id 123 --format xlsx --out ./result.xlsx
```

```bash
bl eval case export --task-id 123 --format jsonl --bucket-config-code <code> --bucket-codes <bucket-code> --out ./hard.jsonl
```

```bash
bl eval case export --task-id 123 --view aggregate --k 3
```

### `bl eval case get`

| Field              | Value                                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval case get`                                                                                                                                          |
| **Description**    | Get one case: full content of a sample row, or all samples of one question                                                                               |
| **Authentication** | Console                                                                                                                                                  |
| **Usage**          | `bl eval case get --view sample --case-code <code> [--no-realtime] \| --view aggregate --task-id <id> --eval-target-code <code> --eval-data-code <code>` |

#### Flags

| Flag                           | Type   | Required | Description                                                                                 |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------------------------------- |
| `--view <sample\|aggregate>`   | string | no       | sample: one row per inference; aggregate: one row per question (pass@k). Defaults to sample |
| `--task-id <id>`               | number | no       | Task ID (aggregate view)                                                                    |
| `--case-code <code>`           | string | no       | Sample row code (evalOutputCode) from case list --view sample                               |
| `--no-realtime`                | switch | no       | Do not refresh short-lived media URLs (default refreshes)                                   |
| `--eval-target-code <code>`    | string | no       | Evaluation target code (aggregate view)                                                     |
| `--eval-data-code <code>`      | string | no       | Question code (evalDataCode) from case list --view aggregate                                |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                    |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                                       |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                                       |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                    |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval case get --view sample --case-code <code>
```

```bash
bl eval case get --view aggregate --task-id 123 --eval-target-code <code> --eval-data-code <code>
```

### `bl eval case list`

| Field              | Value                                                                                                                                                                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval case list`                                                                                                                                                                                                                                                           |
| **Description**    | List evaluation cases per inference (sample) or per question (aggregate pass@k)                                                                                                                                                                                            |
| **Authentication** | Console                                                                                                                                                                                                                                                                    |
| **Usage**          | `bl eval case list --task-id <id> [--view sample\|aggregate] [--k <n>] [--eval-target-code <code>] [--status <s,s>] [--search-input <text>] [--search-output <text>] [--filters <json>] [--bucket-config-code <code> --bucket-codes <c,c>] [--page <n>] [--page-size <n>]` |

#### Flags

| Flag                           | Type   | Required | Description                                                                                                                     |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `--task-id <id>`               | number | yes      | Evaluation task ID                                                                                                              |
| `--view <sample\|aggregate>`   | string | no       | sample: one row per inference; aggregate: one row per question (pass@k). Defaults to sample                                     |
| `--k <n>`                      | number | no       | pass@k; aggregate views only (default: 1)                                                                                       |
| `--bucket-config-code <code>`  | string | no       | Bucket config code returned by bucket apply; filters by bucket                                                                  |
| `--bucket-codes <code,code>`   | string | no       | Comma-separated bucket codes; OTHER is the system bucket                                                                        |
| `--status <status,status>`     | string | no       | Filter by case status, comma-separated (sample view only)                                                                       |
| `--search-input <text>`        | string | no       | Search the input and reference answer (sample view only)                                                                        |
| `--search-output <text>`       | string | no       | Search the model output (sample view only)                                                                                      |
| `--filters <json\|@file>`      | string | no       | Dimension filters: [{"fieldName":"<dimension-key>","fieldType":"...","filterOperator":"...","values":[...]}] (sample view only) |
| `--eval-target-code <code>`    | string | no       | Evaluation target code; read from the task detail when omitted                                                                  |
| `--page <n>`                   | number | no       | Page number (default: 1)                                                                                                        |
| `--page-size <n>`              | number | no       | Items per page (default: server maximum)                                                                                        |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                                        |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                                                                           |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                                                                           |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                                        |

#### Notes

- Sample rows carry the `code` used by annotation set/import and case get; the list truncates long fields, so read case get for full content. Normal filters and bucket filters are mutually exclusive; aggregate view only supports bucket filters.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval case list --task-id 123 --view sample --page 1 --page-size 50 --output json
```

```bash
bl eval case list --task-id 123 --view aggregate --k 3
```

```bash
bl eval case list --task-id 123 --status FAIL --search-input 天气
```

```bash
bl eval case list --task-id 123 --bucket-config-code <code> --bucket-codes <bucket-code>
```

### `bl eval case save-dataset`

| Field              | Value                                                                                                                                                                                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval case save-dataset`                                                                                                                                                                                                                                             |
| **Description**    | Export evaluation cases back into a platform dataset (eval or training set)                                                                                                                                                                                          |
| **Authentication** | Console                                                                                                                                                                                                                                                              |
| **Usage**          | `bl eval case save-dataset --task-id <id> --name <dataset-name> [--dataset-type eval\|eval-chatml\|train] [--eval-target-code <code>] [--view sample\|aggregate] [--k <n>] [--bucket-config-code <code> --bucket-codes <c,c>] [--interval <s>] [--poll-timeout <s>]` |
| **Risk**           | `high`                                                                                                                                                                                                                                                               |
| **Risk message**   | This creates a new dataset version in the platform dataset library.                                                                                                                                                                                                  |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                                        | Type   | Required | Description                                                                                 |
| ------------------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------- |
| `--task-id <id>`                            | number | yes      | Evaluation task ID                                                                          |
| `--eval-target-code <code>`                 | string | no       | Evaluation target code; read from the task detail (target-<modelId>) when omitted           |
| `--name <name>`                             | string | no       | New evaluation set name (max 50 characters)                                                 |
| `--dataset-type <eval\|eval-chatml\|train>` | string | no       | Platform dataset type to create; eval by default. eval-chatml is text-generation only       |
| `--view <sample\|aggregate>`                | string | no       | sample: one row per inference; aggregate: one row per question (pass@k). Defaults to sample |
| `--k <n>`                                   | number | no       | pass@k; aggregate views only (default: 1)                                                   |
| `--bucket-config-code <code>`               | string | no       | Bucket config code returned by bucket apply; filters by bucket                              |
| `--bucket-codes <code,code>`                | string | no       | Comma-separated bucket codes; OTHER is the system bucket                                    |
| `--interval <seconds>`                      | number | no       | Poll interval in seconds (default: 3)                                                       |
| `--poll-timeout <seconds>`                  | number | no       | Total wait budget in seconds (default: 3600); exit 5 on expiry                              |
| `--yes`                                     | switch | no       | Confirm this high-risk operation                                                            |
| `--console-region <region>`                 | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                    |
| `--console-site <site>`                     | string | no       | Console site: domestic, international                                                       |
| `--console-switch-agent <uid>`              | number | no       | Switch agent UID for delegated access                                                       |
| `--workspace-id <id>`                       | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                    |

#### Notes

- datasetType is derived from the task scenario and --dataset-type: eval (default), eval-chatml (text-generation only) or train. The output keeps every field the service returns; datasetId/datasetName appear when the service provides them. Refused for WAITING and legacy baseline tasks.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval case save-dataset --task-id 123 --name hard-cases --dataset-type train
```

```bash
bl eval case save-dataset --task-id 123 --name hard-eval --bucket-config-code <code> --bucket-codes <bucket-code>
```

### `bl eval dimension copy`

| Field              | Value                                                                             |
| ------------------ | --------------------------------------------------------------------------------- |
| **Name**           | `eval dimension copy`                                                             |
| **Description**    | Copy a dimension version into a new dimension group draft                         |
| **Authentication** | Console                                                                           |
| **Usage**          | `bl eval dimension copy --dimension-id <id> --name <name> [--description <text>]` |

#### Flags

| Flag                           | Type   | Required | Description                                                                        |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------------------- |
| `--dimension-id <id>`          | number | yes      | Dimension version ID; any version ID of the group works for group-level operations |
| `--name <name>`                | string | yes      | Name of the new dimension group (max 50 characters)                                |
| `--description <text>`         | string | no       | Description of the new group; defaults to the source description                   |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                           |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                              |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                              |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                           |

#### Notes

- The copy is a new DRAFT; run dimension publish on the returned dimensionId to release it.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension copy --dimension-id 123 --name answer-quality-v2
```

### `bl eval dimension create`

| Field              | Value                                                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval dimension create`                                                                                                                                   |
| **Description**    | Create a dimension group with its first draft version                                                                                                     |
| **Authentication** | Console                                                                                                                                                   |
| **Usage**          | `bl eval dimension create --name <name> --type <type> [type options] [--template-code <code>] [--config-file <json\|path\|@file>] [--description <text>]` |

#### Flags

| Flag                                             | Type   | Required | Description                                                                                               |
| ------------------------------------------------ | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `--name <name>`                                  | string | no       | Dimension group name (max 50 characters)                                                                  |
| `--type <llm-score\|llm-classify\|rule\|manual>` | string | yes      | Dimension type; decides which type-specific options are required                                          |
| `--judge-target-id <model-id>`                   | string | no       | Judge model ID for llm-score / llm-classify; see target list --capability                                 |
| `--prompt <text>`                                | string | no       | Judge prompt for LLM dimensions; mutually exclusive with --prompt-file                                    |
| `--prompt-file <path>`                           | string | no       | Read the judge prompt from a file; mutually exclusive with --prompt                                       |
| `--pass-labels <a,b>`                            | string | no       | Comma-separated passing labels for llm-classify / manual                                                  |
| `--fail-labels <a,b>`                            | string | no       | Comma-separated failing labels for llm-classify / manual                                                  |
| `--min-score <n>`                                | number | no       | Minimum score for llm-score / rule; required together with --max-score                                    |
| `--max-score <n>`                                | number | no       | Maximum score for llm-score / rule; required together with --min-score                                    |
| `--pass-threshold <n>`                           | number | no       | Pass threshold within [min, max] for llm-score / rule                                                     |
| `--code <python>`                                | string | no       | Python source for --type rule; mutually exclusive with --code-file                                        |
| `--code-file <path>`                             | string | no       | Read the Python source from a file; mutually exclusive with --code                                        |
| `--samples <path>`                               | string | no       | JSONL file of sample records; each line becomes one paramsSamples input (max 100)                         |
| `--description <text>`                           | string | no       | Dimension description                                                                                     |
| `--template-code <code>`                         | string | no       | Start from a preset template's graderConfig; explicit options override its fields                         |
| `--config-file <json\|path\|@file>`              | string | no       | JSON/YAML configuration (inline, file path or @file); explicit options override fields with the same name |
| `--console-region <region>`                      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                  |
| `--console-site <site>`                          | string | no       | Console site: domestic, international                                                                     |
| `--console-switch-agent <uid>`                   | number | no       | Switch agent UID for delegated access                                                                     |
| `--workspace-id <id>`                            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                  |

#### Notes

- Only llm-score (score_model), llm-classify (label_model), rule (rule_script) and manual can be created. The new version is a DRAFT; run dimension publish to release it.
- --config-file accepts either a full request object {name, description, graderType, graderConfig, paramsSamples} or a bare graderConfig; explicit options override the same-named fields. dry-run does not fetch the template, so the preview shows explicit options only.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension create --name answer-quality --type llm-score --judge-target-id qwen-plus --prompt "Rate the answer." --min-score 0 --max-score 5 --pass-threshold 3
```

```bash
bl eval dimension create --name useful --type llm-classify --judge-target-id qwen-plus --prompt "Is it useful?" --pass-labels "Yes" --fail-labels "No"
```

```bash
bl eval dimension create --name manual-quality --type manual --pass-labels "优秀,可用" --fail-labels "不可用"
```

```bash
bl eval dimension create --name exact --type rule --code "def grade(completion, output): return 1 if completion.strip() == output.strip() else 0" --min-score 0 --max-score 1 --pass-threshold 1
```

### `bl eval dimension delete`

| Field              | Value                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------- |
| **Name**           | `eval dimension delete`                                                                  |
| **Description**    | Delete a whole dimension group, including the draft and every published version          |
| **Authentication** | Console                                                                                  |
| **Usage**          | `bl eval dimension delete --dimension-id <id> [--yes]`                                   |
| **Risk**           | `high`                                                                                   |
| **Risk message**   | This permanently deletes the dimension group with all its versions and cannot be undone. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                                                        |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------------------- |
| `--dimension-id <id>`          | number | yes      | Dimension version ID; any version ID of the group works for group-level operations |
| `--yes`                        | switch | no       | Confirm this high-risk operation                                                   |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                           |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                              |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                              |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                           |

#### Notes

- The server refuses deletion while the group is referenced; the CLI passes that error through unchanged. --dimension-id may be any version ID of the group.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension delete --dimension-id 123 --dry-run
```

```bash
# Only after explicit user confirmation:
bl eval dimension delete --dimension-id 123 --yes
```

### `bl eval dimension get`

| Field              | Value                                                               |
| ------------------ | ------------------------------------------------------------------- |
| **Name**           | `eval dimension get`                                                |
| **Description**    | Get a dimension version by ID, or another version of the same group |
| **Authentication** | Console                                                             |
| **Usage**          | `bl eval dimension get --dimension-id <id> [--version-number <n>]`  |

#### Flags

| Flag                           | Type   | Required | Description                                                                        |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------------------- |
| `--dimension-id <id>`          | number | yes      | Dimension version ID; any version ID of the group works for group-level operations |
| `--version-number <n>`         | number | no       | Version number inside the group that owns --dimension-id                           |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                           |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                              |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                              |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                           |

#### Notes

- With --version-number the response is {requested, version}: the requested version's detail and the full configuration of the selected version of that group.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension get --dimension-id 123
```

```bash
bl eval dimension get --dimension-id 123 --version-number 2
```

### `bl eval dimension list`

| Field              | Value                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval dimension list`                                                                                                                          |
| **Description**    | List dimension groups with their latest published and current draft IDs, or published versions only                                            |
| **Authentication** | Console                                                                                                                                        |
| **Usage**          | `bl eval dimension list [--name <name>] [--type <type>] [--published] [--page <n>] [--page-size <n>] [--order-by <field>] [--order asc\|desc]` |

#### Flags

| Flag                                             | Type   | Required | Description                                                                                        |
| ------------------------------------------------ | ------ | -------- | -------------------------------------------------------------------------------------------------- |
| `--name <name>`                                  | string | no       | Filter by name (server-side)                                                                       |
| `--type <llm-score\|llm-classify\|rule\|manual>` | string | no       | Filter by dimension type                                                                           |
| `--published`                                    | switch | no       | List published versions instead of groups; use it to find manual dimensions for task dimension add |
| `--page <n>`                                     | number | no       | Page number, starting at 1 (default: 1)                                                            |
| `--page-size <n>`                                | number | no       | Items per page (default: 10)                                                                       |
| `--order-by <field>`                             | string | no       | Sort field; default is the server default                                                          |
| `--order <asc\|desc>`                            | string | no       | Sort direction                                                                                     |
| `--console-region <region>`                      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                           |
| `--console-site <site>`                          | string | no       | Console site: domestic, international                                                              |
| `--console-switch-agent <uid>`                   | number | no       | Switch agent UID for delegated access                                                              |
| `--workspace-id <id>`                            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                           |

#### Notes

- The group list has no status filter; --published switches to the version paging API with statuses=[PUBLISHED].
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension list --name quality
```

```bash
bl eval dimension list --type manual --published
```

```bash
bl eval dimension list --page 1 --page-size 20 --order desc
```

### `bl eval dimension optimize`

| Field              | Value                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval dimension optimize`                                                                                                  |
| **Description**    | Optimize a rough judge prompt into a complete executable prompt (async)                                                    |
| **Authentication** | Console                                                                                                                    |
| **Usage**          | `bl eval dimension optimize --type <type> (--prompt <text> \| --prompt-file <path>) [--interval <s>] [--poll-timeout <s>]` |

#### Flags

| Flag                               | Type   | Required | Description                                                     |
| ---------------------------------- | ------ | -------- | --------------------------------------------------------------- |
| `--type <llm-score\|llm-classify>` | string | yes      | Dimension type the prompt is written for                        |
| `--prompt <text>`                  | string | no       | Rough prompt to optimize; mutually exclusive with --prompt-file |
| `--prompt-file <path>`             | string | no       | Read the prompt from a file; mutually exclusive with --prompt   |
| `--interval <seconds>`             | number | no       | Poll interval in seconds (default: 2)                           |
| `--poll-timeout <seconds>`         | number | no       | Total wait budget in seconds (default: 120); exit 5 on expiry   |
| `--console-region <region>`        | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)        |
| `--console-site <site>`            | string | no       | Console site: domestic, international                           |
| `--console-switch-agent <uid>`     | number | no       | Switch agent UID for delegated access                           |
| `--workspace-id <id>`              | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                        |

#### Notes

- Nothing is saved: the optimized prompt is only printed in optimizedPrompt; write it into a file and pass it to dimension create --prompt-file.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension optimize --type llm-score --prompt "给回答的实用性打分"
```

```bash
bl eval dimension optimize --type llm-classify --prompt-file ./rough-prompt.txt
```

### `bl eval dimension publish`

| Field              | Value                                                                          |
| ------------------ | ------------------------------------------------------------------------------ |
| **Name**           | `eval dimension publish`                                                       |
| **Description**    | Publish the current draft of a dimension group                                 |
| **Authentication** | Console                                                                        |
| **Usage**          | `bl eval dimension publish --dimension-id <id> [--version-description <text>]` |

#### Flags

| Flag                           | Type   | Required | Description                                                                        |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------------------- |
| `--dimension-id <id>`          | number | yes      | Dimension version ID; any version ID of the group works for group-level operations |
| `--version-description <text>` | string | no       | Version record shown in the version list                                           |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                           |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                              |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                              |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                           |

#### Notes

- --dimension-id may be any version ID of the group; the draft is located automatically. The published version becomes read-only; further edits create a new draft.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension publish --dimension-id 123 --version-description "首版评分标准"
```

### `bl eval dimension template get`

| Field              | Value                                                                   |
| ------------------ | ----------------------------------------------------------------------- |
| **Name**           | `eval dimension template get`                                           |
| **Description**    | Get one preset grader template with its full graderConfig               |
| **Authentication** | Console                                                                 |
| **Usage**          | `bl eval dimension template get --template-code <code> [--type <type>]` |

#### Flags

| Flag                                             | Type   | Required | Description                                              |
| ------------------------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--template-code <code>`                         | string | yes      | Template code returned by dimension template list        |
| `--type <llm-score\|llm-classify\|rule\|manual>` | string | no       | Narrow the server-side search to one dimension type      |
| `--console-region <region>`                      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`                          | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>`                   | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`                            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- There is no lookup by code; the preset list is paged and filtered locally by templateCode. --type only narrows the search.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension template get --template-code general_quality
```

```bash
bl eval dimension template get --template-code general_quality --type llm-score
```

### `bl eval dimension template list`

| Field              | Value                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval dimension template list`                                                                                                        |
| **Description**    | List preset grader templates, or the editor's default template per type                                                               |
| **Authentication** | Console                                                                                                                               |
| **Usage**          | `bl eval dimension template list [--type <type>] [--category <category>] [--name <name>] [--page <n>] [--page-size <n>] \| --default` |

#### Flags

| Flag                                             | Type   | Required | Description                                                                                |
| ------------------------------------------------ | ------ | -------- | ------------------------------------------------------------------------------------------ |
| `--type <llm-score\|llm-classify\|rule\|manual>` | string | no       | Filter by dimension type                                                                   |
| `--category <category>`                          | string | no       | Filter by template category, e.g. GENERAL_QUALITY                                          |
| `--name <name>`                                  | string | no       | Filter by name (server-side)                                                               |
| `--page <n>`                                     | number | no       | Page number, starting at 1 (default: 1)                                                    |
| `--page-size <n>`                                | number | no       | Items per page (default: 10)                                                               |
| `--default`                                      | switch | no       | Query the editor's default template instead (one per type); filters and paging are ignored |
| `--console-region <region>`                      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                   |
| `--console-site <site>`                          | string | no       | Console site: domestic, international                                                      |
| `--console-switch-agent <uid>`                   | number | no       | Switch agent UID for delegated access                                                      |
| `--workspace-id <id>`                            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                   |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension template list --type llm-score
```

```bash
bl eval dimension template list --category GENERAL_QUALITY --name 相关性
```

```bash
bl eval dimension template list --default
```

### `bl eval dimension test`

| Field              | Value                                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval dimension test`                                                                                                             |
| **Description**    | Trial-run a grader on sample inputs without touching the saved draft (async)                                                      |
| **Authentication** | Console                                                                                                                           |
| **Usage**          | `bl eval dimension test --dimension-id <id> --samples <path> \| --type <type> --config-file <json\|path\|@file> --samples <path>` |

#### Flags

| Flag                                             | Type   | Required | Description                                                                                               |
| ------------------------------------------------ | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `--dimension-id <id>`                            | number | no       | Trial-run the saved configuration of this dimension version ID                                            |
| `--type <llm-score\|llm-classify\|rule\|manual>` | string | no       | Grader type of the configuration to trial-run; not a filter                                               |
| `--config-file <json\|path\|@file>`              | string | no       | JSON/YAML configuration (inline, file path or @file); explicit options override fields with the same name |
| `--samples <path>`                               | string | yes      | JSONL file of trial inputs; each line becomes one CHATML input whose keys match the prompt variables      |
| `--interval <seconds>`                           | number | no       | Poll interval in seconds (default: 2)                                                                     |
| `--poll-timeout <seconds>`                       | number | no       | Total wait budget in seconds (default: 120); exit 5 on expiry                                             |
| `--console-region <region>`                      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                  |
| `--console-site <site>`                          | string | no       | Console site: domestic, international                                                                     |
| `--console-switch-agent <uid>`                   | number | no       | Switch agent UID for delegated access                                                                     |
| `--workspace-id <id>`                            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                  |

#### Notes

- Exactly one source: --dimension-id (any version ID; its detail supplies graderType and graderConfig) or --type plus --config-file (a graderConfig object). The service executes the given configuration only; nothing is saved.
- The judge model of an LLM grader may reject inputs that miss its prompt variables; each failed line is reported in its own result entry.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension test --dimension-id 123 --samples ./grader-samples.jsonl
```

```bash
bl eval dimension test --type llm-score --config-file ./grader-config.json --samples ./grader-samples.jsonl
```

### `bl eval dimension update`

| Field              | Value                                                                                                                                                                                                                                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval dimension update`                                                                                                                                                                                                                                                                                                                                  |
| **Description**    | Update the current draft of a dimension group; --name renames the group                                                                                                                                                                                                                                                                                  |
| **Authentication** | Console                                                                                                                                                                                                                                                                                                                                                  |
| **Usage**          | `bl eval dimension update --dimension-id <id> [--name <name>] [--description <text>] [--judge-target-id <id>] [--prompt <text>\|--prompt-file <path>] [--pass-labels <a,b>] [--fail-labels <a,b>] [--min-score <n> --max-score <n>] [--pass-threshold <n>] [--code <python>\|--code-file <path>] [--samples <path>] [--config-file <json\|path\|@file>]` |

#### Flags

| Flag                                | Type   | Required | Description                                                                                               |
| ----------------------------------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `--dimension-id <id>`               | number | yes      | Dimension version ID; any version ID of the group works for group-level operations                        |
| `--name <name>`                     | string | no       | New group name (max 50 characters); renames the dimension group                                           |
| `--judge-target-id <model-id>`      | string | no       | Judge model ID for llm-score / llm-classify; see target list --capability                                 |
| `--prompt <text>`                   | string | no       | Judge prompt for LLM dimensions; mutually exclusive with --prompt-file                                    |
| `--prompt-file <path>`              | string | no       | Read the judge prompt from a file; mutually exclusive with --prompt                                       |
| `--pass-labels <a,b>`               | string | no       | Comma-separated passing labels for llm-classify / manual                                                  |
| `--fail-labels <a,b>`               | string | no       | Comma-separated failing labels for llm-classify / manual                                                  |
| `--min-score <n>`                   | number | no       | Minimum score for llm-score / rule; required together with --max-score                                    |
| `--max-score <n>`                   | number | no       | Maximum score for llm-score / rule; required together with --min-score                                    |
| `--pass-threshold <n>`              | number | no       | Pass threshold within [min, max] for llm-score / rule                                                     |
| `--code <python>`                   | string | no       | Python source for --type rule; mutually exclusive with --code-file                                        |
| `--code-file <path>`                | string | no       | Read the Python source from a file; mutually exclusive with --code                                        |
| `--samples <path>`                  | string | no       | JSONL file of sample records; each line becomes one paramsSamples input (max 100)                         |
| `--config-file <json\|path\|@file>` | string | no       | JSON/YAML configuration (inline, file path or @file); explicit options override fields with the same name |
| `--description <text>`              | string | no       | New description                                                                                           |
| `--console-region <region>`         | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                  |
| `--console-site <site>`             | string | no       | Console site: domestic, international                                                                     |
| `--console-switch-agent <uid>`      | number | no       | Switch agent UID for delegated access                                                                     |
| `--workspace-id <id>`               | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                  |

#### Notes

- --dimension-id may be any version ID of the group; the CLI locates the current DRAFT. Explicit options are overlaid on the draft's graderConfig; --config-file (a graderConfig object) replaces it entirely. --name alone only renames the group.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension update --dimension-id 123 --name better-name
```

```bash
bl eval dimension update --dimension-id 123 --prompt "Score 1-5 for helpfulness."
```

```bash
bl eval dimension update --dimension-id 123 --config-file ./grader-config.json
```

### `bl eval dimension version get`

| Field              | Value                                                                    |
| ------------------ | ------------------------------------------------------------------------ |
| **Name**           | `eval dimension version get`                                             |
| **Description**    | Get the full configuration of one version of a dimension group           |
| **Authentication** | Console                                                                  |
| **Usage**          | `bl eval dimension version get --dimension-id <id> --version-number <n>` |

#### Flags

| Flag                           | Type   | Required | Description                                                                        |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------------------- |
| `--dimension-id <id>`          | number | yes      | Dimension version ID; any version ID of the group works for group-level operations |
| `--version-number <n>`         | number | yes      | Version number inside the group that owns --dimension-id                           |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                           |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                              |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                              |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                           |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension version get --dimension-id 123 --version-number 1
```

### `bl eval dimension version list`

| Field              | Value                                                         |
| ------------------ | ------------------------------------------------------------- |
| **Name**           | `eval dimension version list`                                 |
| **Description**    | List every version (draft and published) of a dimension group |
| **Authentication** | Console                                                       |
| **Usage**          | `bl eval dimension version list --dimension-id <id>`          |

#### Flags

| Flag                           | Type   | Required | Description                                                                        |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------------------- |
| `--dimension-id <id>`          | number | yes      | Dimension version ID; any version ID of the group works for group-level operations |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                           |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                              |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                              |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                           |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension version list --dimension-id 123
```

### `bl eval dimension version restore`

| Field              | Value                                                                                |
| ------------------ | ------------------------------------------------------------------------------------ |
| **Name**           | `eval dimension version restore`                                                     |
| **Description**    | Overwrite the current draft with the configuration of an older version               |
| **Authentication** | Console                                                                              |
| **Usage**          | `bl eval dimension version restore --dimension-id <id> --version-number <n> [--yes]` |
| **Risk**           | `high`                                                                               |
| **Risk message**   | This replaces the current draft's configuration; unsaved draft edits are lost.       |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                                                        |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------------------- |
| `--dimension-id <id>`          | number | yes      | Dimension version ID; any version ID of the group works for group-level operations |
| `--version-number <n>`         | number | yes      | Version number inside the group that owns --dimension-id                           |
| `--yes`                        | switch | no       | Confirm this high-risk operation                                                   |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                           |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                              |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                              |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                           |

#### Notes

- Only the draft changes; the published versions are untouched. Publish again to release the restored configuration.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension version restore --dimension-id 123 --version-number 2 --dry-run
```

```bash
# Only after explicit user confirmation:
bl eval dimension version restore --dimension-id 123 --version-number 2 --yes
```

### `bl eval dimension version update`

| Field              | Value                                                                               |
| ------------------ | ----------------------------------------------------------------------------------- |
| **Name**           | `eval dimension version update`                                                     |
| **Description**    | Update the version record of one published version                                  |
| **Authentication** | Console                                                                             |
| **Usage**          | `bl eval dimension version update --dimension-id <id> --version-description <text>` |

#### Flags

| Flag                           | Type   | Required | Description                                                                        |
| ------------------------------ | ------ | -------- | ---------------------------------------------------------------------------------- |
| `--dimension-id <id>`          | number | yes      | Dimension version ID; any version ID of the group works for group-level operations |
| `--version-description <text>` | string | no       | Version record shown in the version list                                           |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                           |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                              |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                              |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                           |

#### Notes

- --dimension-id must be the ID of the version itself; pass the id returned by dimension publish or version list.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval dimension version update --dimension-id 123 --version-description "首版评分标准"
```

### `bl eval ranking create`

| Field              | Value                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval ranking create`                                                                                      |
| **Description**    | Create a ranking bound to dimensions; bound dimensions cannot change afterwards                            |
| **Authentication** | Console                                                                                                    |
| **Usage**          | `bl eval ranking create --name <name> --dimension-ids <id,id> [--description <text>] [--task-ids <id,id>]` |

#### Flags

| Flag                           | Type   | Required | Description                                                                            |
| ------------------------------ | ------ | -------- | -------------------------------------------------------------------------------------- |
| `--name <name>`                | string | yes      | Ranking name (max 50 characters)                                                       |
| `--description <text>`         | string | no       | Ranking description                                                                    |
| `--dimension-ids <id,id>`      | string | yes      | Dimension version IDs to rank by, comma-separated; group codes are resolved by the CLI |
| `--task-ids <id,id>`           | string | no       | Task IDs, comma-separated                                                              |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                               |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                                  |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                                  |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                               |

#### Notes

- The service needs both dimensionIds and dimensionGroupCodes; the CLI reads each dimension detail to fill the group codes. Task count limits are left to the server.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval ranking create --name model-quality --dimension-ids 101,102
```

```bash
bl eval ranking create --name model-quality --dimension-ids 101 --task-ids 1001,1002
```

### `bl eval ranking delete`

| Field              | Value                                                                 |
| ------------------ | --------------------------------------------------------------------- |
| **Name**           | `eval ranking delete`                                                 |
| **Description**    | Delete a ranking; bound tasks are kept                                |
| **Authentication** | Console                                                               |
| **Usage**          | `bl eval ranking delete --ranking-id <id> [--yes]`                    |
| **Risk**           | `high`                                                                |
| **Risk message**   | This deletes the ranking; the bound evaluation tasks are not deleted. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--ranking-id <id>`            | number | yes      | Ranking ID                                               |
| `--yes`                        | switch | no       | Confirm this high-risk operation                         |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- The delete request is {leaderboardId} without reqDTO, unlike the other ranking APIs.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval ranking delete --ranking-id 7 --dry-run
```

```bash
# Only after explicit user confirmation:
bl eval ranking delete --ranking-id 7 --yes
```

### `bl eval ranking get`

| Field              | Value                                                                      |
| ------------------ | -------------------------------------------------------------------------- |
| **Name**           | `eval ranking get`                                                         |
| **Description**    | Get a ranking with its rows: per-task scores per bound dimension           |
| **Authentication** | Console                                                                    |
| **Usage**          | `bl eval ranking get --ranking-id <id> [--filters <json>] [--sort <json>]` |

#### Flags

| Flag                           | Type   | Required | Description                                                                                   |
| ------------------------------ | ------ | -------- | --------------------------------------------------------------------------------------------- |
| `--ranking-id <id>`            | number | yes      | Ranking ID                                                                                    |
| `--filters <json\|@file>`      | string | no       | Dimension filters: [{"dimensionId":101,"operator":"GE","value":80}]; operators GE/LE/GT/LT/EQ |
| `--sort <json>`                | string | no       | Sort by one dimension: {"dimensionId":101,"order":"desc"}                                     |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                      |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                                         |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                                         |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                      |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval ranking get --ranking-id 7
```

```bash
bl eval ranking get --ranking-id 7 --sort '{"dimensionId":101,"order":"desc"}'
```

```bash
bl eval ranking get --ranking-id 7 --filters '[{"dimensionId":101,"operator":"GE","value":80}]'
```

### `bl eval ranking list`

| Field              | Value                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval ranking list`                                                                                                                      |
| **Description**    | List rankings                                                                                                                            |
| **Authentication** | Console                                                                                                                                  |
| **Usage**          | `bl eval ranking list [--name <name>] [--dimension-ids <id,id>] [--page <n>] [--page-size <n>] [--order-by <field>] [--order asc\|desc]` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--name <name>`                | string | no       | Filter by name (server-side)                             |
| `--dimension-ids <id,id>`      | string | no       | Only rankings bound to these dimension IDs               |
| `--page <n>`                   | number | no       | Page number, starting at 1 (default: 1)                  |
| `--page-size <n>`              | number | no       | Items per page (default: 10)                             |
| `--order-by <field>`           | string | no       | Sort field; default is the server default                |
| `--order <asc\|desc>`          | string | no       | Sort direction                                           |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval ranking list --page 1 --page-size 20
```

```bash
bl eval ranking list --dimension-ids 101,102
```

```bash
bl eval ranking list --order-by gmt_create --order desc
```

### `bl eval ranking task add`

| Field              | Value                                                           |
| ------------------ | --------------------------------------------------------------- |
| **Name**           | `eval ranking task add`                                         |
| **Description**    | Bind existing tasks to a ranking                                |
| **Authentication** | Console                                                         |
| **Usage**          | `bl eval ranking task add --ranking-id <id> --task-ids <id,id>` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--ranking-id <id>`            | number | yes      | Ranking ID                                               |
| `--task-ids <id,id>`           | string | yes      | Task IDs, comma-separated                                |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Tasks must share the ranking's dimensions; constraints are validated by the server and its error is passed through.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval ranking task add --ranking-id 7 --task-ids 1001,1002
```

### `bl eval ranking task remove`

| Field              | Value                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------- |
| **Name**           | `eval ranking task remove`                                                               |
| **Description**    | Remove tasks from a ranking; the tasks themselves are kept                               |
| **Authentication** | Console                                                                                  |
| **Usage**          | `bl eval ranking task remove --ranking-id <id> --task-ids <id,id> [--yes]`               |
| **Risk**           | `high`                                                                                   |
| **Risk message**   | The tasks disappear from this ranking; delete them with task delete if no longer needed. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--ranking-id <id>`            | number | yes      | Ranking ID                                               |
| `--task-ids <id,id>`           | string | yes      | Task IDs, comma-separated                                |
| `--yes`                        | switch | no       | Confirm this high-risk operation                         |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval ranking task remove --ranking-id 7 --task-ids 1001 --dry-run
```

```bash
# Only after explicit user confirmation:
bl eval ranking task remove --ranking-id 7 --task-ids 1001 --yes
```

### `bl eval report compare`

| Field              | Value                                                          |
| ------------------ | -------------------------------------------------------------- |
| **Name**           | `eval report compare`                                          |
| **Description**    | Compare 2–5 evaluation tasks of the same modality side by side |
| **Authentication** | Console                                                        |
| **Usage**          | `bl eval report compare --task-ids <id,id>[,id...]`            |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--task-ids <id,id>`           | string | yes      | 2–5 task IDs of the same modality, comma-separated       |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Each task contributes {task, statistic} exactly like report get; tasks of different modalities are refused before any statistic is requested.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval report compare --task-ids 101,102
```

```bash
bl eval report compare --task-ids 101,102,103
```

### `bl eval report get`

| Field              | Value                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| **Name**           | `eval report get`                                                                                            |
| **Description**    | Get the evaluation report: task detail plus scores, pass rate, per-dimension statistics, bad cases and usage |
| **Authentication** | Console                                                                                                      |
| **Usage**          | `bl eval report get --task-id <id>`                                                                          |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--task-id <id>`               | number | yes      | Evaluation task ID                                       |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- The response is {task, statistic}: modelEvalService.get and getEvalStatistic. Legacy baseline tasks are supported.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval report get --task-id 123
```

### `bl eval target get`

| Field              | Value                                                              |
| ------------------ | ------------------------------------------------------------------ |
| **Name**           | `eval target get`                                                  |
| **Description**    | Get the dynamic inference parameter schema of an evaluation target |
| **Authentication** | Console                                                            |
| **Usage**          | `bl eval target get --target-id <id>`                              |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--target-id <model-id>`       | string | yes      | Model ID                                                 |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- predictConfig is returned by the service as a JSON string and is parsed here for readability. Modality and evaluation eligibility are only reported by target list.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval target get --target-id qwen-plus
```

### `bl eval target list`

| Field              | Value                                                                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval target list`                                                                                                                                                    |
| **Description**    | List models eligible for evaluation, or available judge models                                                                                                        |
| **Authentication** | Console                                                                                                                                                               |
| **Usage**          | `bl eval target list [--source official\|deployed] [--scenario <scenario>] [--capability judge-score\|judge-classify] [--name <name>] [--page <n>] [--page-size <n>]` |

#### Flags

| Flag                                                                                                                                             | Type   | Required | Description                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | -------- | ------------------------------------------------------------------------------------------------------------ |
| `--source <official\|deployed>`                                                                                                                  | string | no       | official: server-paged foundation models; deployed: up to 100 deployed models, not paged; omit to merge both |
| `--scenario <text-generation\|vision-understanding\|text-to-image\|image-to-image\|image-to-video-first-frame\|image-to-video-first-last-frame>` | string | no       | Only models whose capabilities match this evaluation scenario                                                |
| `--capability <judge-score\|judge-classify>`                                                                                                     | string | no       | List judge models for LLM dimensions instead of evaluation targets; ignores --source                         |
| `--name <name>`                                                                                                                                  | string | no       | Filter by name (server-side)                                                                                 |
| `--page <n>`                                                                                                                                     | number | no       | Page number, starting at 1 (default: 1)                                                                      |
| `--page-size <n>`                                                                                                                                | number | no       | Items per page (default: 10)                                                                                 |
| `--console-region <region>`                                                                                                                      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                     |
| `--console-site <site>`                                                                                                                          | string | no       | Console site: domestic, international                                                                        |
| `--console-switch-agent <uid>`                                                                                                                   | number | no       | Switch agent UID for delegated access                                                                        |
| `--workspace-id <id>`                                                                                                                            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                     |

#### Notes

- Deployed models are fetched once (up to 100) and only those with supportEval=true are returned, like the console. Official models are paged by the server with --page/--page-size (at most 50 per page).
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval target list --scenario text-generation
```

```bash
bl eval target list --source deployed
```

```bash
bl eval target list --capability judge-score
```

```bash
bl eval target list --name qwen --page 1 --page-size 20
```

### `bl eval task abort`

| Field              | Value                                                                   |
| ------------------ | ----------------------------------------------------------------------- |
| **Name**           | `eval task abort`                                                       |
| **Description**    | Abort a running evaluation task; WAITING and terminal tasks are refused |
| **Authentication** | Console                                                                 |
| **Usage**          | `bl eval task abort --task-id <id> [--yes]`                             |
| **Risk**           | `high`                                                                  |
| **Risk message**   | Aborting stops inference and grading; the task cannot be resumed.       |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--task-id <id>`               | number | yes      | Evaluation task ID                                       |
| `--yes`                        | switch | no       | Confirm this high-risk operation                         |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- The task status is read first; WAITING, FINISH, ABORTED and FAILED tasks cannot be aborted, like the console.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval task abort --task-id 123 --dry-run
```

```bash
# Only after explicit user confirmation:
bl eval task abort --task-id 123 --yes
```

### `bl eval task create`

| Field              | Value                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval task create`                                                                                                                                                                          |
| **Description**    | Create a custom evaluation task (taskType GRADER); inference starts on the server                                                                                                           |
| **Authentication** | Console                                                                                                                                                                                     |
| **Usage**          | `bl eval task create --name <name> --target-id <model-id> --scenario <scenario> (--dataset-id <id> \| --result-file <path>) (--dimension-ids <ids> \| --dimension-config <json>) [options]` |
| **Risk**           | `high`                                                                                                                                                                                      |
| **Risk message**   | Creating this task starts model inference on the server and bills tokens for the evaluated model and any LLM judge dimensions.                                                              |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                                                                                                                                             | Type   | Required | Description                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `--name <name>`                                                                                                                                  | string | no       | Evaluation task name (max 50 characters)                                                                                          |
| `--description <text>`                                                                                                                           | string | no       | Task description                                                                                                                  |
| `--target-id <id>`                                                                                                                               | string | no       | Model to evaluate                                                                                                                 |
| `--scenario <text-generation\|vision-understanding\|text-to-image\|image-to-image\|image-to-video-first-frame\|image-to-video-first-last-frame>` | string | no       | Evaluation scenario; must match the evaluation dataset type                                                                       |
| `--dataset-id <id>`                                                                                                                              | string | no       | Published evaluation dataset version ID (online inference)                                                                        |
| `--result-file <path>`                                                                                                                           | string | no       | Existing inference results (XLS/XLSX, max 2 MB) to grade offline; text-generation only                                            |
| `--dimension-ids <id,id>`                                                                                                                        | string | no       | Published dimension version IDs, comma-separated                                                                                  |
| `--dimension-config <json\|@file>`                                                                                                               | string | no       | Template dimensions with params: [{"type":"template","templateCode":"...","templateParams":{...}}]; combines with --dimension-ids |
| `--system-prompt <text>`                                                                                                                         | string | no       | System prompt of the evaluated model                                                                                              |
| `--system-prompt-file <path>`                                                                                                                    | string | no       | Read the system prompt from a file                                                                                                |
| `--model-params <json\|@file>`                                                                                                                   | string | no       | Inference parameters as inline JSON/YAML or @file; sent to the model as-is                                                        |
| `--concurrency <n>`                                                                                                                              | number | no       | Concurrency 1–20; defaults to 8 for text and vision, 3 for image generation, 1 for video                                          |
| `--samples-per-case <n>`                                                                                                                         | number | no       | Inferences per sample; default 1, at most 20                                                                                      |
| `--ranking-id <id>`                                                                                                                              | number | no       | Join this ranking at creation time                                                                                                |
| `--config-file <json\|path\|@file>`                                                                                                              | string | no       | JSON/YAML configuration (inline, file path or @file); explicit options override fields with the same name                         |
| `--yes`                                                                                                                                          | switch | no       | Confirm this high-risk operation                                                                                                  |
| `--console-region <region>`                                                                                                                      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                                          |
| `--console-site <site>`                                                                                                                          | string | no       | Console site: domestic, international                                                                                             |
| `--console-switch-agent <uid>`                                                                                                                   | number | no       | Switch agent UID for delegated access                                                                                             |
| `--workspace-id <id>`                                                                                                                            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                                          |

#### Notes

- Multimodal scenarios accept manual dimensions only (checked against the dimension detail before submit) and do not accept --result-file. Template dimensions are validated by the server.
- --config-file accepts the same field names as the flags (camelCase); explicit flags override it. dry-run previews the request without resolving the model, dataset or upload.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval task create --name qa-eval --target-id qwen-plus --scenario text-generation --dataset-id <dataset-id> --dimension-ids 101,102 --concurrency 8 --samples-per-case 3
```

```bash
bl eval task create --name offline --target-id qwen-plus --scenario text-generation --result-file ./results.xlsx --dimension-ids 101
```

### `bl eval task delete`

| Field              | Value                                                                              |
| ------------------ | ---------------------------------------------------------------------------------- |
| **Name**           | `eval task delete`                                                                 |
| **Description**    | Delete a finished evaluation task with its reports                                 |
| **Authentication** | Console                                                                            |
| **Usage**          | `bl eval task delete --task-id <id> [--yes]`                                       |
| **Risk**           | `high`                                                                             |
| **Risk message**   | This permanently deletes the task and its evaluation results and cannot be undone. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--task-id <id>`               | number | yes      | Evaluation task ID                                       |
| `--yes`                        | switch | no       | Confirm this high-risk operation                         |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Only FINISH, ABORTED and FAILED tasks can be deleted. A task bound to a ranking is refused by the server; run ranking task remove first.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval task delete --task-id 123 --dry-run
```

```bash
# Only after explicit user confirmation:
bl eval task delete --task-id 123 --yes
```

### `bl eval task dimension add`

| Field              | Value                                                                 |
| ------------------ | --------------------------------------------------------------------- |
| **Name**           | `eval task dimension add`                                             |
| **Description**    | Add published manual dimensions to a task that is waiting for marking |
| **Authentication** | Console                                                               |
| **Usage**          | `bl eval task dimension add --task-id <id> --dimension-ids <id,id>`   |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--task-id <id>`               | number | yes      | Evaluation task ID                                       |
| `--dimension-ids <id,id>`      | string | yes      | Published dimension version IDs, comma-separated         |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Only published manual dimensions are accepted; find them with dimension list --type manual --published.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval task dimension add --task-id 123 --dimension-ids 201,202
```

### `bl eval task dimension remove`

| Field              | Value                                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval task dimension remove`                                                                                         |
| **Description**    | Remove dimensions from a task; their annotations are cleared and bucket configs expire                               |
| **Authentication** | Console                                                                                                              |
| **Usage**          | `bl eval task dimension remove --task-id <id> --dimension-ids <id,id> [--yes]`                                       |
| **Risk**           | `high`                                                                                                               |
| **Risk message**   | Removing a dimension deletes its scores and manual annotations on this task and invalidates existing bucket configs. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--task-id <id>`               | number | yes      | Evaluation task ID                                       |
| `--dimension-ids <id,id>`      | string | yes      | Published dimension version IDs, comma-separated         |
| `--yes`                        | switch | no       | Confirm this high-risk operation                         |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval task dimension remove --task-id 123 --dimension-ids 201 --dry-run
```

```bash
# Only after explicit user confirmation:
bl eval task dimension remove --task-id 123 --dimension-ids 201 --yes
```

### `bl eval task get`

| Field              | Value                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| **Name**           | `eval task get`                                                                                |
| **Description**    | Get an evaluation task; --follow waits until it finishes or starts manual marking              |
| **Authentication** | Console                                                                                        |
| **Usage**          | `bl eval task get --task-id <id> [--follow] [--interval <seconds>] [--poll-timeout <seconds>]` |

#### Flags

| Flag                           | Type   | Required | Description                                                                                               |
| ------------------------------ | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `--task-id <id>`               | number | yes      | Evaluation task ID                                                                                        |
| `--follow`                     | switch | no       | Poll until FINISH/ABORTED/FAILED, or MARKING (manual grading pending). Ctrl+C stops waiting and exits 130 |
| `--interval <seconds>`         | number | no       | Poll interval in seconds (default: 10)                                                                    |
| `--poll-timeout <seconds>`     | number | no       | Total wait budget in seconds (default: 3600); exit 5 on expiry                                            |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                  |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                                                     |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                                                     |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                  |

#### Notes

- The response is the raw task detail; columnConfig.graderColumns[].key holds the dimension keys used by annotation and bucket commands.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval task get --task-id 123
```

```bash
bl eval task get --task-id 123 --follow --interval 10 --poll-timeout 86400
```

### `bl eval task list`

| Field              | Value                                                                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `eval task list`                                                                                                                                                           |
| **Description**    | List evaluation tasks                                                                                                                                                      |
| **Authentication** | Console                                                                                                                                                                    |
| **Usage**          | `bl eval task list [--name <name>] [--status <status>] [--type custom\|baseline\|legacy-baseline] [--page <n>] [--page-size <n>] [--order-by <field>] [--order asc\|desc]` |

#### Flags

| Flag                                                                     | Type   | Required | Description                                                             |
| ------------------------------------------------------------------------ | ------ | -------- | ----------------------------------------------------------------------- |
| `--name <name>`                                                          | string | no       | Filter by name (server-side)                                            |
| `--status <WAITING\|RUNNING\|SCORING\|MARKING\|FINISH\|ABORTED\|FAILED>` | string | no       | Filter by task status                                                   |
| `--type <custom\|baseline\|legacy-baseline>`                             | string | no       | Filter by task type; omit to list every type including legacy baselines |
| `--page <n>`                                                             | number | no       | Page number, starting at 1 (default: 1)                                 |
| `--page-size <n>`                                                        | number | no       | Items per page (default: 10)                                            |
| `--order-by <field>`                                                     | string | no       | Sort field; default is the server default                               |
| `--order <asc\|desc>`                                                    | string | no       | Sort direction                                                          |
| `--console-region <region>`                                              | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                |
| `--console-site <site>`                                                  | string | no       | Console site: domestic, international                                   |
| `--console-switch-agent <uid>`                                           | number | no       | Switch agent UID for delegated access                                   |
| `--workspace-id <id>`                                                    | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                |

#### Notes

- Default page size is the server maximum. --order-by gmt_create sorts by creation time.
- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval task list --type custom --status FINISH --page 1 --page-size 20
```

```bash
bl eval task list --name qa --order-by gmt_create --order desc
```

### `bl eval task rename`

| Field              | Value                                              |
| ------------------ | -------------------------------------------------- |
| **Name**           | `eval task rename`                                 |
| **Description**    | Rename an evaluation task                          |
| **Authentication** | Console                                            |
| **Usage**          | `bl eval task rename --task-id <id> --name <name>` |

#### Flags

| Flag                           | Type   | Required | Description                                              |
| ------------------------------ | ------ | -------- | -------------------------------------------------------- |
| `--task-id <id>`               | number | yes      | Evaluation task ID                                       |
| `--name <name>`                | string | no       | New task name (max 50 characters)                        |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1) |
| `--console-site <site>`        | string | no       | Console site: domestic, international                    |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                    |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                 |

#### Notes

- Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.
- When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.

#### Examples

```bash
bl eval task rename --task-id 123 --name qa-v2
```
