# `bl dataset` commands

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Index: [index.md](index.md)

## Commands in this group

| Command               | Authentication | Description                                                                                                                                     |
| --------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `bl dataset create`   | Console        | Create an evaluation dataset with its first version from a local file                                                                           |
| `bl dataset delete`   | API Key        | Delete a dataset file by ID                                                                                                                     |
| `bl dataset generate` | API Key        | Generate decision training data with a teacher model: synthesize states, label probabilities, convert soft targets, split, and write a manifest |
| `bl dataset get`      | API Key        | Get details of a single dataset file                                                                                                            |
| `bl dataset groups`   | Console        | List Console dataset groups                                                                                                                     |
| `bl dataset list`     | API Key        | List uploaded dataset files                                                                                                                     |
| `bl dataset publish`  | Console        | Publish one dataset version (releaseStatus 0 draft → 2 published)                                                                               |
| `bl dataset split`    | No Auth        | Split labeled decision JSONL into train/development files locally (dedup + seeded shuffle, no API calls)                                        |
| `bl dataset upload`   | API Key        | Upload a dataset file (.jsonl or .zip) to Bailian                                                                                               |
| `bl dataset validate` | No Auth        | Locally validate a dataset file (.jsonl or .zip) without uploading                                                                              |
| `bl dataset version`  | Console        | List Console dataset versions by group or get one version by ID                                                                                 |

## Command details

### `bl dataset create`

| Field              | Value                                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `dataset create`                                                                                                     |
| **Description**    | Create an evaluation dataset with its first version from a local file                                                |
| **Authentication** | Console                                                                                                              |
| **Usage**          | `bl dataset create --name <name> --schema <schema> --file <path> [--description <text>] [--publish] [--no-validate]` |

#### Flags

| Flag                                                                                                                                                        | Type   | Required | Description                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | --------------------------------------------------------------------------------------------------------------------- |
| `--name <name>`                                                                                                                                             | string | yes      | Dataset group name                                                                                                    |
| `--description <text>`                                                                                                                                      | string | no       | Dataset group description                                                                                             |
| `--schema <eval-prompt-completion\|eval-chatml\|eval-vision\|eval-text-to-image\|eval-image-to-image\|eval-video-first-frame\|eval-video-first-last-frame>` | string | yes      | Evaluation set format; decides datasetGroupType and the accepted file type                                            |
| `--file <path>`                                                                                                                                             | string | yes      | Local evaluation set file (.jsonl, .xls/.xlsx or .zip per --schema)                                                   |
| `--publish`                                                                                                                                                 | switch | no       | Release the first version right after the import succeeds; without it the version stays a draft until dataset publish |
| `--no-validate`                                                                                                                                             | switch | no       | Skip the local format validation before upload                                                                        |
| `--console-region <region>`                                                                                                                                 | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                              |
| `--console-site <site>`                                                                                                                                     | string | no       | Console site: domestic, international                                                                                 |
| `--console-switch-agent <uid>`                                                                                                                              | number | no       | Switch agent UID for delegated access                                                                                 |
| `--workspace-id <id>`                                                                                                                                       | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                              |

#### Notes

- --schema maps to the console datasetGroupType: eval-prompt-completion (2, .xls/.xlsx); eval-chatml (17, .jsonl/.xls/.xlsx); eval-vision (18, .zip); eval-text-to-image (22, .zip); eval-image-to-image (23, .zip); eval-video-first-frame (19, .zip); eval-video-first-last-frame (20, .zip).
- The file is validated locally first (same rules as dataset validate --schema) and uploaded through the console OSS post policy; one create call then makes the group, the first version and starts the import. The service payload is printed as returned; pass the version's datasetId to dataset version --dataset-id --follow to wait for the import and release.
- Evaluation tasks only accept published versions. --publish sets releaseAfterImport so the service releases the version after the import; without it run dataset publish --dataset-id.
- A selected workspace is resolved to its Console identity before business requests, overriding --console-switch-agent for this invocation only. Resolution failure stops the query; dry-run only previews this step.

#### Examples

```bash
bl dataset create --name qa-evaluation --schema eval-chatml --file ./evaluation.jsonl --publish --output json
```

```bash
bl dataset create --name image-evaluation-set --schema eval-text-to-image --file ./image-evaluation.zip --publish --output json
```

```bash
bl dataset create --name draft-set --schema eval-vision --file ./vision.zip
```

### `bl dataset delete`

| Field              | Value                                                                     |
| ------------------ | ------------------------------------------------------------------------- |
| **Name**           | `dataset delete`                                                          |
| **Description**    | Delete a dataset file by ID                                               |
| **Authentication** | API Key                                                                   |
| **Usage**          | `bl dataset delete --file-id <id>`                                        |
| **Risk**           | `high`                                                                    |
| **Risk message**   | This permanently deletes the specified dataset file and cannot be undone. |

> **Agent safety:** Never add `--yes` automatically. On `type="requires_confirmation"`, stop and ask for explicit user confirmation of the same action and scope.

#### Flags

| Flag               | Type   | Required | Description                      |
| ------------------ | ------ | -------- | -------------------------------- |
| `--file-id <id>`   | string | yes      | Dataset file ID (required)       |
| `--yes`            | switch | no       | Confirm this high-risk operation |
| `--api-key <key>`  | string | no       | API key                          |
| `--base-url <url>` | string | no       | API base URL                     |

#### Examples

```bash
bl dataset delete --file-id file-id-xxx
```

```bash
bl dataset delete --file-id file-id-xxx --dry-run
```

```bash
# Only after explicit user confirmation:
bl dataset delete --file-id file-id-xxx --yes
```

### `bl dataset generate`

| Field              | Value                                                                                                                                                                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `dataset generate`                                                                                                                                                                                                                                                                                                                    |
| **Description**    | Generate decision training data with a teacher model: synthesize states, label probabilities, convert soft targets, split, and write a manifest                                                                                                                                                                                       |
| **Authentication** | API Key                                                                                                                                                                                                                                                                                                                               |
| **Usage**          | `bl dataset generate --workload <path> [--samples <count>] [--unknowable <count>] [--out-dir <dir>] [--prefix <name>] [--model <model>] [--seed <n>] [--batch <n>] [--concurrency <n>] [--target-temp <t>] [--no-soft-target] [--states-only \| --from-states <path> [--resume-raw <path>] \| --from-raw <path>] [--schema decision]` |

#### Flags

| Flag                   | Type   | Required | Description                                                                                          |
| ---------------------- | ------ | -------- | ---------------------------------------------------------------------------------------------------- |
| `--workload <path>`    | string | no       | workload.json business config (required). Every field's meaning and format is listed in Notes below. |
| `--samples <count>`    | number | no       | Ordinary samples to generate (default: 200)                                                          |
| `--unknowable <count>` | number | no       | Extra evidence-free states with uniform targets (default: 0)                                         |
| `--out-dir <dir>`      | string | no       | Output directory (default: data)                                                                     |
| `--prefix <name>`      | string | no       | Output file name prefix (default: tickets)                                                           |
| `--model <model>`      | string | no       | Teacher/generator model (default: qwen4-max)                                                         |
| `--seed <n>`           | number | no       | Shuffle seed for plans and split (default: 0)                                                        |
| `--batch <n>`          | number | no       | States per generation call (default: 5)                                                              |
| `--concurrency <n>`    | number | no       | Parallel API calls (default: 8)                                                                      |
| `--target-temp <t>`    | number | no       | Soft-target smoothing temperature; 1.0 keeps the teacher distribution (default: 1.5)                 |
| `--no-soft-target`     | switch | no       | Hard labels only (unknowable rows keep uniform targets)                                              |
| `--states-only`        | switch | no       | Stop after generating states; no labelling spend                                                     |
| `--from-states <path>` | string | no       | Label an existing JSONL of {state, plan?} records instead of generating                              |
| `--resume-raw <path>`  | string | no       | With --from-states: skip states already labelled in this raw file                                    |
| `--from-raw <path>`    | string | no       | Zero API calls: re-convert saved teacher labels (e.g. to adjust --target-temp)                       |
| `--schema <decision>`  | string | no       | Record schema. Only "decision" (state/questions) is supported today.                                 |
| `--api-key <key>`      | string | no       | API key                                                                                              |
| `--base-url <url>`     | string | no       | API base URL                                                                                         |

#### Notes

- Only decision-model data (state/questions records) is supported today; --schema accepts "decision" only.
- Generation and labelling call the teacher model and consume tokens (billing applies). Use --dry-run to preview plans and prompts, --states-only to stop before labelling spend, or --from-raw for a zero-API re-conversion.
- For workload.json field definitions and rules for constructing each question type, see "workload.json format" in the bailian-finetune skill.
- questions (required): the question table, id → {type, criteria, instructions?}. choice: criteria is an object of 1–255 "option name → description"; score: criteria is an array of 2–255 level descriptions ordered low → high; noul: criteria optional, only "true"/"false" keys. instructions is optional free text.
- description (required for generation): one sentence describing the input business data; injected into the generation prompt.
- state_schema (required for generation): input field name → non-empty example value; field names appear verbatim in every generated state.
- id_fields (optional, default ["ticket_id"]): state key fields used for dedup and resume; values are record ids, not model input.
- axes (optional): profile axis name → value list, for balanced generation. An axis named after a question id is the intended answer (score axes use 0-based level indices); axes you omit are randomized.
- guidance (optional): business rules injected into both the generation and labelling prompts.
- difficulty_hints (optional): clean / unknowable keys override the built-in generation difficulty hints.
- Crash resilience: states append per batch and labels append per row; continue labelling with --from-states plus --resume-raw. Raw labels keep teacher probabilities so --from-raw can re-derive targets at a new --target-temp without any API call.
- Outputs <prefix>.train.jsonl / <prefix>.development.jsonl (15% development), <prefix>.manifest.json (workload sha256, label balance, generator/teacher agreement, usage), and raw teacher labels under <out-dir>/raw. The state token-budget check is skipped (needs the Python transformers tokenizer).
- Labelling forces enable_search=false so probabilities depend only on the STATE. The shuffle PRNG differs from Python random.Random: the same seed reproduces results within this CLI only. Request timeout uses the global --timeout.

#### Examples

```bash
bl dataset generate --workload workload.json --samples 200 --unknowable 20 --out-dir output/demo
```

```bash
bl dataset generate --workload workload.json --samples 20 --dry-run
```

```bash
bl dataset generate --workload workload.json --states-only
```

```bash
bl dataset generate --workload workload.json --from-states data/states.jsonl --resume-raw data/raw/labeled.jsonl
```

```bash
bl dataset generate --workload workload.json --from-raw data/raw/labeled.jsonl --target-temp 1.0
```

### `bl dataset get`

| Field              | Value                                |
| ------------------ | ------------------------------------ |
| **Name**           | `dataset get`                        |
| **Description**    | Get details of a single dataset file |
| **Authentication** | API Key                              |
| **Usage**          | `bl dataset get --file-id <id>`      |

#### Flags

| Flag               | Type   | Required | Description                |
| ------------------ | ------ | -------- | -------------------------- |
| `--file-id <id>`   | string | yes      | Dataset file ID (required) |
| `--api-key <key>`  | string | no       | API key                    |
| `--base-url <url>` | string | no       | API base URL               |

#### Examples

```bash
bl dataset get --file-id file-xxx
```

```bash
bl dataset get --file-id file-xxx --output json
```

### `bl dataset groups`

| Field              | Value                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `dataset groups`                                                                                                                       |
| **Description**    | List Console dataset groups                                                                                                            |
| **Authentication** | Console                                                                                                                                |
| **Usage**          | `bl dataset groups [--page <n>] [--page-size <n>] [--name <name>] [--type training\|evaluation] [--scenario <scenario>] [--non-empty]` |

#### Flags

| Flag                                                                                                                                             | Type   | Required | Description                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | -------- | ----------------------------------------------------------------------------------------------------- |
| `--page <n>`                                                                                                                                     | number | no       | Page number, a positive safe integer (default: 1)                                                     |
| `--page-size <n>`                                                                                                                                | number | no       | Groups per page, a positive safe integer (default: 10)                                                |
| `--name <name>`                                                                                                                                  | string | no       | Nonblank dataset group name for server-side filtering; trimmed before sending                         |
| `--type <training\|evaluation>`                                                                                                                  | string | no       | Restrict to training or evaluation set groups by datasetGroupType                                     |
| `--scenario <text-generation\|vision-understanding\|text-to-image\|image-to-image\|image-to-video-first-frame\|image-to-video-first-last-frame>` | string | no       | Restrict to the evaluation set types of one scenario (text-generation also matches the legacy type 2) |
| `--non-empty`                                                                                                                                    | switch | no       | Only groups that own at least one version; the same source as the evaluation task dataset picker      |
| `--console-region <region>`                                                                                                                      | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                              |
| `--console-site <site>`                                                                                                                          | string | no       | Console site: domestic, international                                                                 |
| `--console-switch-agent <uid>`                                                                                                                   | number | no       | Switch agent UID for delegated access                                                                 |
| `--workspace-id <id>`                                                                                                                            | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                              |

#### Notes

- Fetches only the requested page. records contains dataset groups; items is the server's total count for the query. All business-response fields are preserved. The API Key / file_id semantics of dataset list are unchanged.
- Each group's datasets is only a one-version preview, not its complete version list. Pass datasetGroupId to dataset version --dataset-group-id for {result:[...]} (no completeness guarantee or pagination); use dataset version --dataset-id with a version's datasetId for details (--include-status is detail-only). Exactly one ID flag is required; they cannot be combined. fileId is not datasetId.
- --name is trimmed and sent to the server without local filtering. Without --type or --scenario no type filter is sent and the server default scope applies; this is not an account-wide exhaustive listing. There is no --all option.
- --scenario narrows to the datasetGroupType values of that evaluation scenario, so it implies evaluation sets and cannot be combined with --type training. --non-empty switches to the queryNonEmpty source used by the evaluation task page; its response shape is preserved as returned.
- The preview requests one import task per version, without guaranteeing the latest task or all tasks. Status codes are preserved as returned; no release, validation, or training readiness is inferred.
- A selected workspace is resolved to its Console identity before business requests, overriding --console-switch-agent for this invocation only. Resolution failure stops the query; dry-run only previews this step.

#### Examples

```bash
bl dataset groups
```

```bash
bl dataset groups --page 2 --page-size 20
```

```bash
bl dataset groups --name example-dataset --dry-run
```

```bash
bl dataset groups --type evaluation --scenario text-generation
```

```bash
bl dataset groups --scenario vision-understanding --non-empty
```

### `bl dataset list`

| Field              | Value                                                               |
| ------------------ | ------------------------------------------------------------------- |
| **Name**           | `dataset list`                                                      |
| **Description**    | List uploaded dataset files                                         |
| **Authentication** | API Key                                                             |
| **Usage**          | `bl dataset list [--page <n>] [--page-size <n>] [--purpose <name>]` |

#### Flags

| Flag               | Type   | Required | Description                                             |
| ------------------ | ------ | -------- | ------------------------------------------------------- |
| `--page <n>`       | number | no       | Page number (default: 1)                                |
| `--page-size <n>`  | number | no       | Results per page (default: 10, max 100)                 |
| `--purpose <name>` | string | no       | Filter by purpose (e.g. "fine-tune"). Omit to list all. |
| `--api-key <key>`  | string | no       | API key                                                 |
| `--base-url <url>` | string | no       | API base URL                                            |

#### Examples

```bash
bl dataset list
```

```bash
bl dataset list --purpose fine-tune
```

```bash
bl dataset list --page-size 20
```

```bash
bl dataset list --output json
```

### `bl dataset publish`

| Field              | Value                                                             |
| ------------------ | ----------------------------------------------------------------- |
| **Name**           | `dataset publish`                                                 |
| **Description**    | Publish one dataset version (releaseStatus 0 draft → 2 published) |
| **Authentication** | Console                                                           |
| **Usage**          | `bl dataset publish --dataset-id <id>`                            |

#### Flags

| Flag                           | Type   | Required | Description                                                             |
| ------------------------------ | ------ | -------- | ----------------------------------------------------------------------- |
| `--dataset-id <id>`            | string | yes      | Console dataset version ID (datasetId), not a file ID or datasetGroupId |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                   |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                   |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                |

#### Notes

- Publishing is asynchronous: the version moves through releaseStatus 1 (publishing) before 2 (published) or 3 (failed). Use dataset version --dataset-id <id> --follow to wait. Evaluation tasks only accept published versions.
- The service payload is printed as returned; errors are passed through unchanged.
- A selected workspace is resolved to its Console identity before business requests, overriding --console-switch-agent for this invocation only. Resolution failure stops the query; dry-run only previews this step.

#### Examples

```bash
bl dataset publish --dataset-id <dataset-id>
```

```bash
bl dataset publish --dataset-id <dataset-id> --dry-run
```

### `bl dataset split`

| Field              | Value                                                                                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `dataset split`                                                                                                                                                      |
| **Description**    | Split labeled decision JSONL into train/development files locally (dedup + seeded shuffle, no API calls)                                                             |
| **Authentication** | No Auth                                                                                                                                                              |
| **Usage**          | `bl dataset split --input <path> [--out-dir <dir>] [--prefix <name>] [--seed <n>] [--dev-ratio <ratio>] [--workload <path>] [--id-fields <a,b>] [--schema decision]` |

#### Flags

| Flag                  | Type   | Required | Description                                                              |
| --------------------- | ------ | -------- | ------------------------------------------------------------------------ |
| `--input <path>`      | string | yes      | Labeled JSONL file to split (use - for stdin)                            |
| `--out-dir <dir>`     | string | no       | Output directory (default: output/custom)                                |
| `--prefix <name>`     | string | no       | Output file name prefix (default: tickets)                               |
| `--seed <n>`          | number | no       | Shuffle seed for a reproducible split (default: 0)                       |
| `--dev-ratio <ratio>` | number | no       | Development share in (0, 1), floor(n * ratio) records (default: 0.15)    |
| `--workload <path>`   | string | no       | workload.json used to read id_fields for dedup                           |
| `--id-fields <a,b>`   | string | no       | Comma-separated record-id fields ignored by dedup (overrides --workload) |
| `--schema <decision>` | string | no       | Record schema. Only "decision" (state/questions) is supported today.     |

#### Notes

- Only decision-model data (state/questions records) is supported today; --schema accepts "decision" only.
- Dedup compares states ignoring record-id fields (id_fields from --workload, default ticket_id, or --id-fields); any duplicate state aborts with a usage error.
- At least 7 records are required so both output files are non-empty.
- development takes floor(n * --dev-ratio) records after a seeded shuffle; the rest go to train. The PRNG differs from Python random.Random, so the same seed reproduces splits within this CLI only.
- Outputs <prefix>.train.jsonl and <prefix>.development.jsonl under --out-dir, then self-checks them with the decision training schema; --dry-run previews counts without writing.

#### Examples

```bash
bl dataset split --input labeled.jsonl
```

```bash
bl dataset split --input labeled.jsonl --out-dir output/custom --prefix tickets
```

```bash
bl dataset split --input labeled.jsonl --workload workload.json --seed 42
```

```bash
bl dataset split --input labeled.jsonl --dev-ratio 0.2 --dry-run
```

### `bl dataset upload`

| Field              | Value                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Name**           | `dataset upload`                                                                                                                                 |
| **Description**    | Upload a dataset file (.jsonl or .zip) to Bailian                                                                                                |
| **Authentication** | API Key                                                                                                                                          |
| **Usage**          | `bl dataset upload --file <path> [--purpose <name>] [--schema <name\|numCode\|alias>] [--no-validate] [--full-validate] [--refresh-type-config]` |

#### Flags

| Flag                    | Type   | Required | Description                                                                                                                                                                                                                                                                   |
| ----------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--file <path>`         | string | yes      | Local dataset file (.jsonl or .zip; ≤300MB text/CPT/decision/TTS, ≤1GB image/video zip)                                                                                                                                                                                       |
| `--purpose <name>`      | string | no       | Dataset purpose tag (default: "fine-tune")                                                                                                                                                                                                                                    |
| `--schema <s>`          | string | no       | Dataset type: a type name or number from the dataset type configuration, or a legacy alias (chatml, dpo, cpt, decision, tts, tts-eval, image, video). Omit to recognize the type from the first record; without a type configuration the legacy per-record detection is used. |
| `--refresh-type-config` | switch | no       | Refresh the dataset type configuration from the console before validating; otherwise the cached snapshot is reused                                                                                                                                                            |
| `--no-validate`         | switch | no       | Skip the local JSONL pre-flight check (not recommended)                                                                                                                                                                                                                       |
| `--full-validate`       | switch | no       | JSON.parse every line instead of sampling (slower)                                                                                                                                                                                                                            |
| `--api-key <key>`       | string | no       | API key                                                                                                                                                                                                                                                                       |
| `--base-url <url>`      | string | no       | API base URL                                                                                                                                                                                                                                                                  |

#### Notes

- Supports .jsonl (text/decision) and .zip (audio/image/video archives with a data.jsonl manifest). Seven record schemas are recognized: chatml = {messages:[...]} (SFT); dpo = {messages:[...], chosen, rejected}; cpt = {text:"..."}; decision = {state:{content}, questions:{...}}; tts = {wav_fn:"train/xxx.wav", text:"..."}; image = {img_path:"..."}; video = {first_frame_path:...}.
- With no --schema, state/questions is validated as decision data, wav_fn as TTS, img_path as image, chosen/rejected as DPO, text (no messages) as CPT, otherwise ChatML.
- Upload cap: 300MB for text, CPT, decision and TTS data; 1GB for image/video ZIPs. Without --schema, ZIP archives are sniffed from their first data.jsonl record so image/video ZIPs get 1GB automatically; pass --schema only to override. Upload uses the OpenAI-compatible /compatible-mode/v1/files endpoint so the purpose tag is persisted.
- Local/API upload follows the profile endpoint's region and is supported in both cn-beijing and Singapore (ap-southeast-1, ws-example.ap-southeast-1.maas.aliyuncs.com). Importing from OSS and OSS dataset mounting (finetune create --datasets oss://...) are cn-beijing-only.

#### Examples

```bash
bl dataset upload --file train.jsonl
```

```bash
bl dataset upload --file dpo.jsonl --schema dpo
```

```bash
bl dataset upload --file cpt.jsonl --schema cpt
```

```bash
bl dataset upload --file decision.jsonl --schema decision
```

```bash
bl dataset upload --file audio.zip --schema tts
```

```bash
bl dataset upload --file train.jsonl --full-validate
```

```bash
bl dataset upload --file train.jsonl --no-validate
```

```bash
bl dataset upload --file train.jsonl --schema train_sft
```

### `bl dataset validate`

| Field              | Value                                                                                                                                                                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `dataset validate`                                                                                                                                                                                                                                              |
| **Description**    | Locally validate a dataset file (.jsonl or .zip) without uploading                                                                                                                                                                                              |
| **Authentication** | No Auth                                                                                                                                                                                                                                                         |
| **Usage**          | `bl dataset validate --file <path> [--full-validate] [--schema <name\|numCode\|alias\|eval-prompt-completion\|eval-chatml\|eval-vision\|eval-text-to-image\|eval-image-to-image\|eval-video-first-frame\|eval-video-first-last-frame>] [--refresh-type-config]` |

#### Flags

| Flag                              | Type   | Required | Description                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--file <path>`                   | string | yes      | Local dataset file (.jsonl or .zip)                                                                                                                                                                                                                                                                                                                                                                           |
| `--full-validate`                 | switch | no       | JSON.parse every line instead of sampling (slower)                                                                                                                                                                                                                                                                                                                                                            |
| `--schema <name\|numCode\|alias>` | string | no       | Dataset type: a type name from the dataset type configuration (e.g. train_sft), its number (e.g. 0), a legacy alias (chatml, dpo, cpt, decision, tts, tts-eval, image, video), or an evaluation set format: eval-prompt-completion\|eval-chatml\|eval-vision\|eval-text-to-image\|eval-image-to-image\|eval-video-first-frame\|eval-video-first-last-frame. Omit to recognize the type from the first record. |
| `--refresh-type-config`           | switch | no       | Refresh the dataset type configuration from the console before validating (needs a console login); otherwise the cached snapshot is reused                                                                                                                                                                                                                                                                    |

#### Notes

- Without --schema the dataset type is recognized from the first record of the main file (data.jsonl inside ZIPs) using the dataset type configuration's detection rules (higher priority first; several matches at one level are an ambiguity error, no match is unrecognized — pass --schema in both cases). The configuration is cached locally and refreshed through the console when stale; without any configuration the legacy per-record detection is used with a warning.
- Recognition only checks field presence; values are checked afterwards by the type's public JSON Schema and its registered specialized checks. The CLI does not decide training/validation formats or produce isValid — a local pass does not guarantee the formal import succeeds.
- Default scan: every line gets a structural check, then ~160 lines (front 50, evenly spaced 100, last 10) are JSON.parsed against the active schema.
- Schemas: chatml = {messages:[...]}; dpo = {messages:[...], chosen, rejected}; cpt = {text:"..."}; decision = {state:{content}, questions:{...}}; tts = {wav_fn:"train/xxx.wav", text:"..."}; tts-eval = {"text": "...", "language": "..."} — the qwen-audio-tts evaluation set (at most 100 records, explicit --schema only); image = {img_path:"..."}; video = {first_frame_path:"...", video_path:"..."}.
- With no --schema, state/questions is validated as decision data, wav_fn as TTS, img_path as image, first_frame_path/video_path as video, chosen/rejected as DPO, text (no messages) as CPT, otherwise ChatML.
- ZIP archives (.zip) are validated structurally (data.jsonl present, media references resolve) in addition to per-record content checks. For the tts schema the archive may follow the qwen-audio-tts layout (everything wrapped in user_data/), speaker is checked to be all-or-none across data.jsonl, an optional speakers.jsonl is cross-checked against it, and WAV durations are estimated from headers to flag the 30-minute-per-speaker requirement (an error for qwen-audio-tts models, a warning otherwise). Use --full-validate to JSON.parse every line.
- Size cap follows --schema, same as dataset upload: 300MB for text, CPT, decision and TTS data; 1GB for image/video ZIPs. Without --schema, ZIP archives are sniffed from their first data.jsonl record so image/video ZIPs get 1GB automatically.
- Evaluation set schemas (eval-prompt-completion|eval-chatml|eval-vision|eval-text-to-image|eval-image-to-image|eval-video-first-frame|eval-video-first-last-frame) are validated for dataset create: eval-chatml requires JSONL {messages} with an assistant reference answer; multimodal ZIPs require a root data.jsonl and every referenced media file; XLS/XLSX only checks the extension and size. Size caps: 20MB prompt-completion, 200MB chatml, 2GB multimodal ZIP.

#### Examples

```bash
bl dataset validate --file train.jsonl
```

```bash
bl dataset validate --file dpo.jsonl --schema dpo
```

```bash
bl dataset validate --file cpt.jsonl --schema cpt
```

```bash
bl dataset validate --file decision.jsonl --schema decision
```

```bash
bl dataset validate --file audio.zip --schema tts
```

```bash
bl dataset validate --file tts-eval.jsonl --schema tts-eval
```

```bash
bl dataset validate --file wan-i2v-training-dataset.zip --schema video
```

```bash
bl dataset validate --file eval.jsonl --full-validate
```

```bash
bl dataset validate --file train.jsonl --output json
```

```bash
bl dataset validate --file evaluation.jsonl --schema eval-chatml --full-validate
```

```bash
bl dataset validate --file vision-evaluation.zip --schema eval-vision
```

```bash
bl dataset validate --file train.jsonl --schema train_sft
```

```bash
bl dataset validate --file audio.zip --schema 10 --refresh-type-config
```

### `bl dataset version`

| Field              | Value                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**           | `dataset version`                                                                                                                                   |
| **Description**    | List Console dataset versions by group or get one version by ID                                                                                     |
| **Authentication** | Console                                                                                                                                             |
| **Usage**          | `bl dataset version (--dataset-group-id <id> \| --dataset-id <id> [--include-status] [--follow] [--interval <seconds>] [--poll-timeout <seconds>])` |

#### Flags

| Flag                           | Type   | Required | Description                                                                                                                                       |
| ------------------------------ | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--dataset-group-id <id>`      | string | no       | List versions of this Console dataset group; mutually exclusive with --dataset-id                                                                 |
| `--dataset-id <id>`            | string | no       | Console dataset version ID, not an API file ID                                                                                                    |
| `--include-status`             | switch | no       | Also query import/release state; only valid with --dataset-id                                                                                     |
| `--follow`                     | switch | no       | Poll the import task and releaseStatus until both settle (published, release failed, or a draft that stays unpublished); implies --include-status |
| `--interval <seconds>`         | number | no       | Poll interval in seconds for --follow (default: 5)                                                                                                |
| `--poll-timeout <seconds>`     | number | no       | Total wait budget in seconds for --follow (default: 1800); exit 5 on expiry                                                                       |
| `--console-region <region>`    | string | no       | Console gateway region (e.g. cn-beijing, ap-southeast-1)                                                                                          |
| `--console-site <site>`        | string | no       | Console site: domestic, international                                                                                                             |
| `--console-switch-agent <uid>` | number | no       | Switch agent UID for delegated access                                                                                                             |
| `--workspace-id <id>`          | string | no       | Workspace ID (env: BAILIAN_WORKSPACE_ID)                                                                                                          |

#### Notes

- Exactly one of --dataset-group-id or --dataset-id is required; they cannot be combined. --include-status is only valid with --dataset-id, not group listing. IDs are never inferred from their format.
- Find datasetGroupId with dataset groups, then list versions with --dataset-group-id and get details with a returned datasetId via --dataset-id. An optional fileId belongs to the file/training workflow and cannot substitute for either Console ID; dataset list still returns API file IDs.
- Group listing returns result and preserves all other service fields; a raw array is wrapped as result. There are no pagination flags and no guarantee of exhaustive results. Version/task fields are included when returned; listing does not issue individual detail queries.
- Uses the .m_efm APIs without guessing a corpus suffix. dataset contains metadata; --include-status adds version and status_query. The file query using --file-id remains separate.
- Version releaseStatus: 0 draft, 1 publishing, 2 published, 3 failed. Import taskStatus: 0 initializing, 3 importing, 10 failed, 20 succeeded, 23 partially succeeded. Codes are preserved; unknown/missing states never imply success. No separate validation result or training readiness is inferred.
- The status query requests one import task; it does not assert that task is the latest or includes all tasks. No exact match means status was not obtained, not that the version does not exist. A second-query failure preserves metadata and exits nonzero; a returned failed resource state is still a successful query.
- --follow polls the same two queries until the import taskStatus is 10/20/23 and releaseStatus is 2/3, or the version stays a draft (0) across two polls after the import finished. A draft only leaves that state through dataset publish. The output adds follow {polls, elapsed_ms}; expiry exits 5 and the last observed state is not printed.
- A selected workspace is resolved to its Console identity before business requests, overriding --console-switch-agent for this invocation only. Resolution failure stops the query; dry-run only previews this step.

#### Examples

```bash
bl dataset version --dataset-group-id example-group-id
```

```bash
bl dataset version --dataset-group-id example-group-id --dry-run
```

```bash
bl dataset version --dataset-id example-version-id
```

```bash
bl dataset version --dataset-id example-version-id --include-status --output json
```

```bash
bl dataset version --dataset-id example-version-id --follow
```
