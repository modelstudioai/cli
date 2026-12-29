# `bailian-finetune` command reference

> Auto-generated from `packages/cli/src/commands.ts`. Do not edit by hand.
> Regenerate: `pnpm --filter bailian-cli run generate:reference`.

Command **details** are in sibling `<group>.md` files in this directory.
This index only covers groups owned by this skill. Other `bl` groups live in sibling bailian-* skills.
Use this index for the skill-scoped quick index and global flags.

## Quick index

| Command                                 | Authentication | Description                                                                                                                                     | Detail                     |
| --------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `bl cmodel base-models`                 | Console        | List base models that can be imported as custom models                                                                                          | [cmodel.md](cmodel.md)     |
| `bl cmodel delete`                      | API Key        | Delete a custom model and its Bailian-side import record                                                                                        | [cmodel.md](cmodel.md)     |
| `bl cmodel get`                         | API Key        | Get details of a custom model (import job)                                                                                                      | [cmodel.md](cmodel.md)     |
| `bl cmodel import`                      | API Key        | Import a custom model from OSS (creates an import job)                                                                                          | [cmodel.md](cmodel.md)     |
| `bl cmodel list`                        | API Key        | List custom models (import jobs)                                                                                                                | [cmodel.md](cmodel.md)     |
| `bl cmodel watch`                       | API Key        | Probe a custom model's import status (default: single non-blocking fetch). Pass --follow to poll until terminal.                                | [cmodel.md](cmodel.md)     |
| `bl dataset create`                     | Console        | Create an evaluation dataset with its first version from a local file                                                                           | [dataset.md](dataset.md)   |
| `bl dataset delete`                     | API Key        | Delete a dataset file by ID                                                                                                                     | [dataset.md](dataset.md)   |
| `bl dataset generate`                   | API Key        | Generate decision training data with a teacher model: synthesize states, label probabilities, convert soft targets, split, and write a manifest | [dataset.md](dataset.md)   |
| `bl dataset get`                        | API Key        | Get details of a single dataset file                                                                                                            | [dataset.md](dataset.md)   |
| `bl dataset groups`                     | Console        | List Console dataset groups                                                                                                                     | [dataset.md](dataset.md)   |
| `bl dataset list`                       | API Key        | List uploaded dataset files                                                                                                                     | [dataset.md](dataset.md)   |
| `bl dataset publish`                    | Console        | Publish one dataset version (releaseStatus 0 draft → 2 published)                                                                               | [dataset.md](dataset.md)   |
| `bl dataset split`                      | No Auth        | Split labeled decision JSONL into train/development files locally (dedup + seeded shuffle, no API calls)                                        | [dataset.md](dataset.md)   |
| `bl dataset upload`                     | API Key        | Upload a dataset file (.jsonl or .zip) to Bailian                                                                                               | [dataset.md](dataset.md)   |
| `bl dataset validate`                   | No Auth        | Locally validate a dataset file (.jsonl or .zip) without uploading                                                                              | [dataset.md](dataset.md)   |
| `bl dataset version`                    | Console        | List Console dataset versions by group or get one version by ID                                                                                 | [dataset.md](dataset.md)   |
| `bl deploy audio create`                | API Key        | Create an audio (TTS) model deployment                                                                                                          | [deploy.md](deploy.md)     |
| `bl deploy capacity auto-renew disable` | API Key        | Disable automatic renewal for one prepaid capacity instance                                                                                     | [deploy.md](deploy.md)     |
| `bl deploy capacity auto-renew enable`  | API Key        | Enable automatic renewal for one prepaid capacity instance                                                                                      | [deploy.md](deploy.md)     |
| `bl deploy capacity create`             | API Key        | Purchase an additional capacity instance for a ModelCode                                                                                        | [deploy.md](deploy.md)     |
| `bl deploy capacity delete`             | API Key        | Release a capacity instance without deleting its ModelCode                                                                                      | [deploy.md](deploy.md)     |
| `bl deploy capacity get`                | API Key        | Get a throughput reservation capacity instance                                                                                                  | [deploy.md](deploy.md)     |
| `bl deploy capacity list`               | API Key        | List throughput reservation capacity instances                                                                                                  | [deploy.md](deploy.md)     |
| `bl deploy capacity renew`              | API Key        | Renew a prepaid capacity instance, optionally changing capacity                                                                                 | [deploy.md](deploy.md)     |
| `bl deploy capacity scale`              | API Key        | Scale the absolute capacity of one reservation instance                                                                                         | [deploy.md](deploy.md)     |
| `bl deploy capacity unsubscribe`        | No Auth        | Build the Aliyun billing console unsubscribe link for a prepaid capacity instance                                                               | [deploy.md](deploy.md)     |
| `bl deploy delete`                      | API Key        | Delete a model deployment (PTU must be STOPPED with all capacity released)                                                                      | [deploy.md](deploy.md)     |
| `bl deploy get`                         | API Key        | Get details of a single model deployment                                                                                                        | [deploy.md](deploy.md)     |
| `bl deploy image create`                | API Key        | Create an image generation model deployment                                                                                                     | [deploy.md](deploy.md)     |
| `bl deploy instances`                   | Console        | List Console independent deployment services                                                                                                    | [deploy.md](deploy.md)     |
| `bl deploy list`                        | API Key        | List model deployments and throughput reservations                                                                                              | [deploy.md](deploy.md)     |
| `bl deploy models`                      | API Key        | List models available for deployment                                                                                                            | [deploy.md](deploy.md)     |
| `bl deploy operation get`               | API Key        | Query a throughput reservation capacity operation once                                                                                          | [deploy.md](deploy.md)     |
| `bl deploy operation wait`              | API Key        | Wait for a capacity operation and refresh confirmed capacity                                                                                    | [deploy.md](deploy.md)     |
| `bl deploy overflow`                    | API Key        | Set the overflow strategy for a throughput reservation ModelCode                                                                                | [deploy.md](deploy.md)     |
| `bl deploy pause`                       | Console        | Pause a running model deployment (stops billing for mu/ptu)                                                                                     | [deploy.md](deploy.md)     |
| `bl deploy price`                       | Console        | Estimate Console deployment pricing (lora / cu / ptu / ptu-v2 / mu / tpm-mu)                                                                    | [deploy.md](deploy.md)     |
| `bl deploy resume`                      | Console        | Resume a paused model deployment (brings service back online)                                                                                   | [deploy.md](deploy.md)     |
| `bl deploy router create`               | API Key        | Create a postpaid model router                                                                                                                  | [deploy.md](deploy.md)     |
| `bl deploy router delete`               | API Key        | Delete a model router                                                                                                                           | [deploy.md](deploy.md)     |
| `bl deploy router get`                  | API Key        | Get model router details                                                                                                                        | [deploy.md](deploy.md)     |
| `bl deploy router list`                 | API Key        | List model routers                                                                                                                              | [deploy.md](deploy.md)     |
| `bl deploy router update`               | API Key        | Update selected fields of a running model router configuration                                                                                  | [deploy.md](deploy.md)     |
| `bl deploy router versions`             | API Key        | List available model-routing versions and candidates                                                                                            | [deploy.md](deploy.md)     |
| `bl deploy scale`                       | API Key        | Scale a deployment's capacity                                                                                                                   | [deploy.md](deploy.md)     |
| `bl deploy text create`                 | API Key        | Create a text model deployment                                                                                                                  | [deploy.md](deploy.md)     |
| `bl deploy update`                      | API Key        | Update a deployment's rate limits (rpm_limit / tpm_limit)                                                                                       | [deploy.md](deploy.md)     |
| `bl finetune audio create`              | API Key        | Create an audio TTS fine-tune job (CosyVoice sft-lora; qwen-audio-tts-flash sft full-parameter)                                                 | [finetune.md](finetune.md) |
| `bl finetune cancel`                    | API Key        | Cancel a running fine-tune job                                                                                                                  | [finetune.md](finetune.md) |
| `bl finetune capability`                | No Auth        | Query fine-tune training capability — by model (which training types it supports) or by training type (which models support it)                 | [finetune.md](finetune.md) |
| `bl finetune checkpoints`               | API Key        | List checkpoints produced by a fine-tune job                                                                                                    | [finetune.md](finetune.md) |
| `bl finetune compress cancel`           | API Key        | Cancel a compression job                                                                                                                        | [finetune.md](finetune.md) |
| `bl finetune compress create`           | API Key        | Create a model compression job                                                                                                                  | [finetune.md](finetune.md) |
| `bl finetune compress delete`           | API Key        | Delete a compression job record                                                                                                                 | [finetune.md](finetune.md) |
| `bl finetune compress get`              | API Key        | Get a compression job                                                                                                                           | [finetune.md](finetune.md) |
| `bl finetune compress list`             | API Key        | List model compression jobs                                                                                                                     | [finetune.md](finetune.md) |
| `bl finetune compress logs`             | API Key        | Get compression job logs                                                                                                                        | [finetune.md](finetune.md) |
| `bl finetune compress templates`        | API Key        | List quantizable models and their compression templates                                                                                         | [finetune.md](finetune.md) |
| `bl finetune compress watch`            | API Key        | Probe or follow a compression job's status                                                                                                      | [finetune.md](finetune.md) |
| `bl finetune decision create`           | API Key        | Create a decision model fine-tune job (efficient_sft; choice/noul/score training data)                                                          | [finetune.md](finetune.md) |
| `bl finetune delete`                    | API Key        | Delete a fine-tune job record                                                                                                                   | [finetune.md](finetune.md) |
| `bl finetune export`                    | API Key        | Publish a checkpoint as a deployable model                                                                                                      | [finetune.md](finetune.md) |
| `bl finetune get`                       | API Key        | Get details of a single fine-tune job                                                                                                           | [finetune.md](finetune.md) |
| `bl finetune image create`              | API Key        | Create an image generation model fine-tune job (sft-lora)                                                                                       | [finetune.md](finetune.md) |
| `bl finetune list`                      | API Key        | List fine-tune jobs                                                                                                                             | [finetune.md](finetune.md) |
| `bl finetune logs`                      | API Key        | Fetch training logs for a fine-tune job                                                                                                         | [finetune.md](finetune.md) |
| `bl finetune metrics`                   | API Key        | Query the training metrics of a fine-tune job                                                                                                   | [finetune.md](finetune.md) |
| `bl finetune mtu instances get`         | API Key        | Get an MTU prepaid instance by ID                                                                                                               | [finetune.md](finetune.md) |
| `bl finetune mtu instances list`        | API Key        | List MTU prepaid instances with capacity usage and expiry                                                                                       | [finetune.md](finetune.md) |
| `bl finetune mtu instances purchase`    | API Key        | Purchase an MTU prepaid instance (async order; use --follow to wait for the terminal state)                                                     | [finetune.md](finetune.md) |
| `bl finetune mtu instances renew`       | API Key        | Renew an MTU prepaid instance for additional billing cycles                                                                                     | [finetune.md](finetune.md) |
| `bl finetune mtu instances scale`       | API Key        | Scale an MTU prepaid instance to a new capacity                                                                                                 | [finetune.md](finetune.md) |
| `bl finetune mtu instances unsubscribe` | API Key        | Unsubscribe an MTU prepaid instance and stop its billing                                                                                        | [finetune.md](finetune.md) |
| `bl finetune mtu specs`                 | API Key        | List enabled training-unit (MTU) specs with stock and purchase state                                                                            | [finetune.md](finetune.md) |
| `bl finetune mtu usage records`         | API Key        | List MTU usage records with filters and pagination                                                                                              | [finetune.md](finetune.md) |
| `bl finetune mtu usage summary`         | API Key        | Summarize MTU GPU-hour usage and job counts                                                                                                     | [finetune.md](finetune.md) |
| `bl finetune mtu usage total`           | API Key        | Report the cumulative MTU usage duration for a spec                                                                                             | [finetune.md](finetune.md) |
| `bl finetune opd authorize`             | Console        | Check and authorize OPD distillation access (whitelist, service roles, enablement)                                                              | [finetune.md](finetune.md) |
| `bl finetune opd cancel`                | API Key        | Cancel a running OPD job                                                                                                                        | [finetune.md](finetune.md) |
| `bl finetune opd delete`                | API Key        | Delete an OPD job record                                                                                                                        | [finetune.md](finetune.md) |
| `bl finetune opd get`                   | API Key        | Get an OPD job                                                                                                                                  | [finetune.md](finetune.md) |
| `bl finetune opd logs`                  | API Key        | Fetch OPD job logs                                                                                                                              | [finetune.md](finetune.md) |
| `bl finetune opd params`                | API Key        | Query OPD (pg_opd or pg_opd_lora) training / resource parameter configuration for a student model                                               | [finetune.md](finetune.md) |
| `bl finetune opd run`                   | API Key        | Submit a pure Model OPD distillation job (pg_opd or pg_opd_lora) via the fine-tunes OpenAPI                                                     | [finetune.md](finetune.md) |
| `bl finetune opd watch`                 | API Key        | Probe an OPD job's status (default: single non-blocking fetch). Pass --follow to poll until terminal.                                           | [finetune.md](finetune.md) |
| `bl finetune params`                    | API Key        | Query the training hyper-parameter configuration for a base model                                                                               | [finetune.md](finetune.md) |
| `bl finetune preset-datasets`           | API Key        | List the preset datasets that can be mixed into a fine-tuning job                                                                               | [finetune.md](finetune.md) |
| `bl finetune price`                     | Console        | Estimate the training cost for a fine-tune job (token or MTU billing)                                                                           | [finetune.md](finetune.md) |
| `bl finetune rl authorize`              | Console        | Check and authorize reinforcement-learning access (whitelist, service roles, enablement)                                                        | [finetune.md](finetune.md) |
| `bl finetune rl cancel`                 | API Key        | Cancel a running RL job                                                                                                                         | [finetune.md](finetune.md) |
| `bl finetune rl delete`                 | API Key        | Delete an RL job record                                                                                                                         | [finetune.md](finetune.md) |
| `bl finetune rl get`                    | API Key        | Get an RL job                                                                                                                                   | [finetune.md](finetune.md) |
| `bl finetune rl list`                   | API Key        | List RL jobs                                                                                                                                    | [finetune.md](finetune.md) |
| `bl finetune rl logs`                   | API Key        | Fetch RL job logs                                                                                                                               | [finetune.md](finetune.md) |
| `bl finetune rl run`                    | API Key        | Submit a reinforcement-learning training job                                                                                                    | [finetune.md](finetune.md) |
| `bl finetune rl watch`                  | API Key        | Probe an RL job's status (default: single non-blocking fetch). Pass --follow to poll until terminal.                                            | [finetune.md](finetune.md) |
| `bl finetune runtime clean`             | No Auth        | Reclaim orphaned sandbox run directories and superseded runtime versions                                                                        | [finetune.md](finetune.md) |
| `bl finetune runtime doctor`            | No Auth        | Check the RL runtime and sandbox isolation (credential deny, home redirect, SDK import)                                                         | [finetune.md](finetune.md) |
| `bl finetune runtime prepare`           | No Auth        | Prepare the managed Python/SDK runtime used by RL and OPD jobs                                                                                  | [finetune.md](finetune.md) |
| `bl finetune text create`               | API Key        | Create a text model fine-tune job (sft \| sft-lora \| dpo \| dpo-lora \| cpt)                                                                   | [finetune.md](finetune.md) |
| `bl finetune train-options`             | Console        | Query a base model's dynamic train options (modality / reasoning-mode combinations)                                                             | [finetune.md](finetune.md) |
| `bl finetune video create`              | API Key        | Create a video generation model fine-tune job (Wan i2v/kf2v, efficient_sft)                                                                     | [finetune.md](finetune.md) |
| `bl finetune watch`                     | API Key        | Probe a fine-tune job's status (default: single non-blocking fetch). Pass --follow to poll until terminal.                                      | [finetune.md](finetune.md) |

## By group

| Group      | Commands                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Reference                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| `cmodel`   | `base-models`, `delete`, `get`, `import`, `list`, `watch`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | [cmodel.md](cmodel.md)     |
| `dataset`  | `create`, `delete`, `generate`, `get`, `groups`, `list`, `publish`, `split`, `upload`, `validate`, `version`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | [dataset.md](dataset.md)   |
| `deploy`   | `audio create`, `capacity auto-renew disable`, `capacity auto-renew enable`, `capacity create`, `capacity delete`, `capacity get`, `capacity list`, `capacity renew`, `capacity scale`, `capacity unsubscribe`, `delete`, `get`, `image create`, `instances`, `list`, `models`, `operation get`, `operation wait`, `overflow`, `pause`, `price`, `resume`, `router create`, `router delete`, `router get`, `router list`, `router update`, `router versions`, `scale`, `text create`, `update`                                                                                                                                                                                                                                                                                                                                                                                             | [deploy.md](deploy.md)     |
| `finetune` | `audio create`, `cancel`, `capability`, `checkpoints`, `compress cancel`, `compress create`, `compress delete`, `compress get`, `compress list`, `compress logs`, `compress templates`, `compress watch`, `decision create`, `delete`, `export`, `get`, `image create`, `list`, `logs`, `metrics`, `mtu instances get`, `mtu instances list`, `mtu instances purchase`, `mtu instances renew`, `mtu instances scale`, `mtu instances unsubscribe`, `mtu specs`, `mtu usage records`, `mtu usage summary`, `mtu usage total`, `opd authorize`, `opd cancel`, `opd delete`, `opd get`, `opd logs`, `opd params`, `opd run`, `opd watch`, `params`, `preset-datasets`, `price`, `rl authorize`, `rl cancel`, `rl delete`, `rl get`, `rl list`, `rl logs`, `rl run`, `rl watch`, `runtime clean`, `runtime doctor`, `runtime prepare`, `text create`, `train-options`, `video create`, `watch` | [finetune.md](finetune.md) |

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
