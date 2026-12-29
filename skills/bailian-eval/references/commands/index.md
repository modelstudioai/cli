# `bailian-eval` command reference

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Command **details** are in sibling `<group>.md` files in this directory.
This index only covers groups owned by this skill. Other `bl` groups live in sibling bailian-* skills.
Use this index for the skill-scoped quick index and global flags.

## Quick index

| Command                             | Authentication | Description                                                                                                  | Detail             |
| ----------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------ | ------------------ |
| `bl eval annotation import`         | Console        | Import manual annotations from a JSONL file, one {case_code, labels} per line                                | [eval.md](eval.md) |
| `bl eval annotation set`            | Console        | Submit a manual annotation for one sample row                                                                | [eval.md](eval.md) |
| `bl eval baseline create`           | Console        | Create a baseline evaluation task (taskType GRADER_BENCHMARK) on a benchmark catalog                         | [eval.md](eval.md) |
| `bl eval benchmark get`             | Console        | Get one benchmark by code, including its item count and level schema                                         | [eval.md](eval.md) |
| `bl eval benchmark list`            | Console        | List the benchmark catalog of the current region, grouped by category                                        | [eval.md](eval.md) |
| `bl eval bucket apply`              | Console        | Apply a full bucket config to a finished task and wait until it is ACTIVE                                    | [eval.md](eval.md) |
| `bl eval bucket clear`              | Console        | Clear the ACTIVE bucket config of a view by its config code                                                  | [eval.md](eval.md) |
| `bl eval case export`               | Console        | Export evaluation cases to a local XLSX or JSONL file                                                        | [eval.md](eval.md) |
| `bl eval case get`                  | Console        | Get one case: full content of a sample row, or all samples of one question                                   | [eval.md](eval.md) |
| `bl eval case list`                 | Console        | List evaluation cases per inference (sample) or per question (aggregate pass@k)                              | [eval.md](eval.md) |
| `bl eval case save-dataset`         | Console        | Export evaluation cases back into a platform dataset (eval or training set)                                  | [eval.md](eval.md) |
| `bl eval dimension copy`            | Console        | Copy a dimension version into a new dimension group draft                                                    | [eval.md](eval.md) |
| `bl eval dimension create`          | Console        | Create a dimension group with its first draft version                                                        | [eval.md](eval.md) |
| `bl eval dimension delete`          | Console        | Delete a whole dimension group, including the draft and every published version                              | [eval.md](eval.md) |
| `bl eval dimension get`             | Console        | Get a dimension version by ID, or another version of the same group                                          | [eval.md](eval.md) |
| `bl eval dimension list`            | Console        | List dimension groups with their latest published and current draft IDs, or published versions only          | [eval.md](eval.md) |
| `bl eval dimension optimize`        | Console        | Optimize a rough judge prompt into a complete executable prompt (async)                                      | [eval.md](eval.md) |
| `bl eval dimension publish`         | Console        | Publish the current draft of a dimension group                                                               | [eval.md](eval.md) |
| `bl eval dimension template get`    | Console        | Get one preset grader template with its full graderConfig                                                    | [eval.md](eval.md) |
| `bl eval dimension template list`   | Console        | List preset grader templates, or the editor's default template per type                                      | [eval.md](eval.md) |
| `bl eval dimension test`            | Console        | Trial-run a grader on sample inputs without touching the saved draft (async)                                 | [eval.md](eval.md) |
| `bl eval dimension update`          | Console        | Update the current draft of a dimension group; --name renames the group                                      | [eval.md](eval.md) |
| `bl eval dimension version get`     | Console        | Get the full configuration of one version of a dimension group                                               | [eval.md](eval.md) |
| `bl eval dimension version list`    | Console        | List every version (draft and published) of a dimension group                                                | [eval.md](eval.md) |
| `bl eval dimension version restore` | Console        | Overwrite the current draft with the configuration of an older version                                       | [eval.md](eval.md) |
| `bl eval dimension version update`  | Console        | Update the version record of one published version                                                           | [eval.md](eval.md) |
| `bl eval ranking create`            | Console        | Create a ranking bound to dimensions; bound dimensions cannot change afterwards                              | [eval.md](eval.md) |
| `bl eval ranking delete`            | Console        | Delete a ranking; bound tasks are kept                                                                       | [eval.md](eval.md) |
| `bl eval ranking get`               | Console        | Get a ranking with its rows: per-task scores per bound dimension                                             | [eval.md](eval.md) |
| `bl eval ranking list`              | Console        | List rankings                                                                                                | [eval.md](eval.md) |
| `bl eval ranking task add`          | Console        | Bind existing tasks to a ranking                                                                             | [eval.md](eval.md) |
| `bl eval ranking task remove`       | Console        | Remove tasks from a ranking; the tasks themselves are kept                                                   | [eval.md](eval.md) |
| `bl eval report compare`            | Console        | Compare 2–5 evaluation tasks of the same modality side by side                                               | [eval.md](eval.md) |
| `bl eval report get`                | Console        | Get the evaluation report: task detail plus scores, pass rate, per-dimension statistics, bad cases and usage | [eval.md](eval.md) |
| `bl eval target get`                | Console        | Get the dynamic inference parameter schema of an evaluation target                                           | [eval.md](eval.md) |
| `bl eval target list`               | Console        | List models eligible for evaluation, or available judge models                                               | [eval.md](eval.md) |
| `bl eval task abort`                | Console        | Abort a running evaluation task; WAITING and terminal tasks are refused                                      | [eval.md](eval.md) |
| `bl eval task create`               | Console        | Create a custom evaluation task (taskType GRADER); inference starts on the server                            | [eval.md](eval.md) |
| `bl eval task delete`               | Console        | Delete a finished evaluation task with its reports                                                           | [eval.md](eval.md) |
| `bl eval task dimension add`        | Console        | Add published manual dimensions to a task that is waiting for marking                                        | [eval.md](eval.md) |
| `bl eval task dimension remove`     | Console        | Remove dimensions from a task; their annotations are cleared and bucket configs expire                       | [eval.md](eval.md) |
| `bl eval task get`                  | Console        | Get an evaluation task; --follow waits until it finishes or starts manual marking                            | [eval.md](eval.md) |
| `bl eval task list`                 | Console        | List evaluation tasks                                                                                        | [eval.md](eval.md) |
| `bl eval task rename`               | Console        | Rename an evaluation task                                                                                    | [eval.md](eval.md) |

## By group

| Group  | Commands                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Reference          |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `eval` | `annotation import`, `annotation set`, `baseline create`, `benchmark get`, `benchmark list`, `bucket apply`, `bucket clear`, `case export`, `case get`, `case list`, `case save-dataset`, `dimension copy`, `dimension create`, `dimension delete`, `dimension get`, `dimension list`, `dimension optimize`, `dimension publish`, `dimension template get`, `dimension template list`, `dimension test`, `dimension update`, `dimension version get`, `dimension version list`, `dimension version restore`, `dimension version update`, `ranking create`, `ranking delete`, `ranking get`, `ranking list`, `ranking task add`, `ranking task remove`, `report compare`, `report get`, `target get`, `target list`, `task abort`, `task create`, `task delete`, `task dimension add`, `task dimension remove`, `task get`, `task list`, `task rename` | [eval.md](eval.md) |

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
- For an ordinary model API key, set `DASHSCOPE_API_KEY` and `DASHSCOPE_BASE_URL` together or run `bl auth login --api-key <key> --base-url <url>`.
- Token Plan keys (`sk-sp-`) default to the subscription endpoint. Use them for model calls. Manage subscriptions through OpenAPI or OAuth.
- For OpenAPI commands, prefer `bl auth login --oauth` (STS). Alternatives include `bl auth login --open-api` / `BAILIAN_ACCESS_KEY_*` / `ALIBABA_CLOUD_ACCESS_KEY_*` (include Security Token for STS).
- Output defaults vary by command and may depend on whether stdout is a terminal. For scripts, set `--output json` explicitly where supported. Check `DASHSCOPE_OUTPUT` and config for overrides.
