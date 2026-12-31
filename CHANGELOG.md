# Changelog

All notable changes to the `bailian-cli` packages are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). The `bailian-cli`, `bailian-cli-core`, `bailian-cli-runtime`, `bailian-cli-commands`, `knowledge-studio-cli`, `bailian-kb-dsh`, and `bailian-memo-dsh` packages share a single version number.

[中文版](CHANGELOG.zh.md) · [README](README.md) · [Contributing](CONTRIBUTING.md)

## [2.33.0] - 2026-12-31

### Image generation & editing

- [Added] **Async generation and result retrieval**: With qwen-image-3.5, `--async` returns `task_ids` immediately; query and download with `bl image task --task-id <id> --out-dir <dir>` using the same Profile.
- [Added] **Consistent editing**: `image edit --consistent-edit` keeps unedited areas unchanged where possible (qwen-image-3.5 only). Pass the previous output as `--image` each round; prefer one RGB base image.
- [Added] **3.5 output controls**: New `--force-rgba` (transparent background), `--prompt-extend-mode`, `--enable-thinking` and `--response-format b64_json` (single sync image only); qwen-image-3.5 only.
- [Changed] **Default image model qwen-image-3.5 (Breaking change)**: `image generate/edit` without a model now use qwen-image-3.5 instead of qwen-image-3.0. For `--negative-prompt`, pass `--model qwen-image-3.0` explicitly.
- [Changed] **Pipeline image steps follow the Profile (Breaking change)**: Previously pinned to qwen-image-3.0, they now use the Profile `default_image_model` (default 3.5). To pin a model, set `model` explicitly in the step.
- [Fixed] **Login keeps the saved image model**: Re-login no longer overwrites a saved `default_image_model` with the preset; the Token Plan preset for new logins is now qwen-image-3.5.
- [Fixed] **dry-run no longer uploads local images**: `image edit --dry-run` only previews the request instead of making temporary uploads.

### Speech

- [Added] **Qwen Audio 4 TTS**: `speech synthesize --model qwen-audio-4-tts` adds V4 voices (`--list-voices`), `--duration` and cloned-voice timbre/prosody mixing. Requires a regular API key.
- [Added] **Qwen Audio 4 ASR**: `speech recognize --model qwen-audio-4-asr` transcribes one audio file up to 5 minutes synchronously, with new `--acoustic-scene` and `--keep-dialect`. Requires a regular API key.
- [Changed] **Hotword vocabulary quota guidance**: Corrected to 50 precompiled vocabularies per account shared across models, up to 50 super hot words each; qwen-audio-4-asr uses instant hot words via `--vocabulary`.
- [Fixed] **dry-run no longer uploads local audio**: `speech recognize --dry-run` only previews instead of making temporary uploads.

### Diagnostics & quotas

- [Added] **doctor answers usage and cost questions**: Free-form `doctor ask` questions can call read-only usage/billing commands directly for evidence; write operations and paid generation stay excluded.
- [Fixed] **Quota usage readings**: `monitor quota check` counts TPM from total_tokens; missing data shows "-" (JSON `rpmUsage`/`tpmUsage` = -1) instead of a false 0.

### Login

- [Changed] **Login result pages redesigned**: `auth login` (OAuth/console) browser pages show the masked account, Profile, workspace and next steps; failure pages never echo callback secrets.

## [2.32.0] - 2026-12-30

### Usage & billing

- [Changed] **`usage stats` / `usage summary` retirement (Breaking change)**: The deprecated commands no longer query; they print migration guidance and exit with code 2. Use `bl usage overview --workspace-id <id>` for totals and `bl usage models` for model rows (both need OpenAPI credentials); query free quota with `bl benefit free-tier`.

### Free tier

- [Fixed] **Auto-stop switch safety**: `usage freetier --off` without `--model` verifies the quota list is complete before bulk disabling; if completeness cannot be verified it fails with no changes. `--model` runs affect only the named models even when the server returns the whole account.
- [Fixed] **Exhausted and expired quota display**: `benefit free-tier` recognizes server `EXHAUST`/`EXPIRED` statuses; exhausted quotas now show usage instead of a blank gauge.

### Diagnostics

- [Changed] **doctor account usage via OpenAPI (Breaking change)**: Without `--model`, recent usage reads online calls for the last 7 calendar days (including today) under the OpenAPI signing identity and requires OpenAPI credentials. JSON `structured` drops `success`/`models`/`contradictory`; read `total_calls` instead.
- [Fixed] **Free-tier check states**: `doctor account` classifies exhausted/expired quotas from server status and reads auto-stop status inline, reducing unknown results.

## [2.31.0] - 2026-12-30

### Token Plan

- [Added] **Plan comparison**: `bl token-plan catalog --anonymous` compares tiers, quotes, monthly credits and model coverage without signing in; signed-in runs add estimated purchase eligibility. Confirm final pricing on the Buy page.
- [Added] **Subscription and usage status**: `bl token-plan status --edition personal` shows subscription, quota windows, promotional Credits and seats; `bl usage token-plan` adds promotional balance fields. Use `--edition team` for team plans.
- [Added] **Key and invitation management**: New `token-plan key get/create/reset` and `invite link get/create/revoke`. Secrets go only to a new 0600 private file. Reset invalidates the old key immediately and requires `--confirm-target` plus `--yes`.
- [Added] **Renewal and organization queries**: New `autorenew get/set/periods`, `payment get/unbind`, `account get`, `org get` and `revoke-seats`. Revoking a seat keeps the member in the organization.
- [Added] **Coding-tool setup**: `bl token-plan connect --edition personal --agent codex --model <model-id> --preview` verifies the subscription before configuring one agent. Writes require a 0600 `--key-file`; no key is created automatically.
- [Changed] **create-key secret delivery (Breaking change)**: `--secret-file <new-file>` is now required and the plaintext key is no longer printed. Add `--yes` after confirmation. Update existing scripts with both flags.
- [Changed] **Write confirmation and results (Breaking change)**: Writes such as add-member and assign-seats now require `--yes` and return a report with `state`. `pending` means unverified — check remote state before retrying; do not resubmit blindly.
- [Changed] **list-seats defaults**: Returns all seats by default (previously page 1, 10 rows); non-admin callers see only their own assigned seats. Pass `--page-no` for a single page.

### Monitoring & logs

- [Changed] **quota/alert/log move under monitor**: Use `bl monitor quota|alert|log …`. Old paths remain as deprecated aliases with a warning and will be removed in a future release. Migrate scripts to the new paths.
- [Changed] **Empty log detail results**: `monitor log audit/inference/trace get` now exit 0 with `null` when nothing is found (previously exit 1). Scripts should check for null instead of retrying on a non-zero exit.

### Datasets

- [Added] **Type-config recognition**: `dataset validate/upload` recognize the type from the backend type configuration. `--schema` accepts a configuration name, number or legacy alias; `--refresh-type-config` refreshes the local snapshot. Without configuration, legacy per-record detection runs with a warning.

### Fine-tuning OPD

- [Added] **LoRA distillation**: `finetune opd run/params` gain `--training-type pg-opd-lora` (default pg-opd). LoRA hyper-parameters pass through `--hp` unchanged; the CLI fills no defaults.
- [Added] **finetune list workspace filter**: `--workspace-id` scopes the job list for API keys that access multiple workspaces.
- [Fixed] **opd run --watch result**: A succeeded job no longer exits 1 with a duplicate-result error. Only the terminal job state is printed; Ctrl-C still returns the last state with job_id.

### Auth

- [Fixed] **Missing-credential guidance**: Missing-credential errors, `auth status` and the AK/SK wizard now share site/region-aware next steps. Token Plan profiles point to the subscription page; wizard JSON includes `paste_command`.

### dsh plugins

- [Fixed] **Bundle path privacy**: kb/memo plugin bundles no longer embed build-machine absolute paths.

## [2.30.0] - 2026-12-28

### Diagnostics

- [Added] **Local checkup**: New `bl doctor` checks PATH, version, compatibility, config and credential presence offline; `bl doctor agent [--host <id>]` checks skill links and managed MCP registrations. No network, no writes.
- [Added] **Credential verification**: `bl doctor auth [--type api-key|console|openapi]` verifies credentials online with read-only, non-billable probes; it never refreshes tokens or writes config. OpenAPI credentials are reported as not verified.
- [Added] **Account evidence**: `bl doctor account [--model <model>]` reads identity, workspaces, free-tier quota, plan usage and team seats read-only. Console fields need an existing session; one failed field does not hide the rest.
- [Added] **Script-readable reports**: JSON `findings[]` carries fixed `id`, `status` and `reasonCode`. Exit 1 only means a top-level `fail`; exit 0 does not mean every check passed — `unknown` is unverified.

### Agent integration

- [Changed] **Codex credential isolation (Breaking change)**: `bl config agent --agent codex` no longer writes the key into Codex's global `~/.codex/auth.json`; it now uses a provider-only credential file. Re-run the command to migrate; existing configs keep working until then.
- [Changed] **Codex version requirement (Breaking change)**: The default responses protocol now requires Codex >= 0.118.0 and Node.js on PATH; detected older versions are rejected. Legacy Codex <= 0.80.0 can use `--wire-api chat`.
- [Fixed] **Project-local Codex binaries**: Version detection no longer executes `codex` found inside the project or via relative PATH entries (symlink targets included); such installs are treated as unknown.

## [2.29.0] - 2026-12-28

### Skills

- [Added] **Evaluation and ops skills**: New `bailian-eval` and `bailian-ops` skills index command manuals and scenario guides by task; `bl skill init` installs them with the family.
- [Added] **QwenWork install target**: Skill commands detect QwenWork (`~/.qwenworkcn`) apart from Qwen Code; use `--agent qwenwork`. Independently installed QwenWork skills are preserved with a `QWENWORK_SKILL_PRESERVED` warning.
- [Changed] **Command manual ownership**: eval, monitor, log, alert, doctor, ticket and quota manuals move to the new skills; cmodel moves to bailian-finetune. Refresh installed skills with `bl skill update --source oss`.
- [Changed] **On-demand skill installation**: When a task needs a missing domain skill, agents ask once and install only that skill (`bl skill add --name <skill> --agent <agent-id> --scope <scope>`); when skipped, they continue with `--help`.
- [Changed] **Per-skill version checks**: Each official skill's version is checked on first use; agents ask before updating and re-verify afterwards instead of refreshing silently.

### CLI updates

- [Fixed] **Workspace setup hints**: Missing-workspace errors suggested the invalid `config set workspace_id <id>`; they now show the working `config set --key workspace_id --value <id>`.
- [Fixed] **Help matches real commands**: Hints and examples now use actual paths such as `flow-agent workflow save` and `deploy text create`; `log trace get --hours` documents its real 24-hour default; `speech synthesize` usage marks `--voice` required.

## [2.28.0] - 2026-12-25

### Music generation

- [Added] **Music creation commands**: New `bl music generate`, `bl music ref`, `bl music edit` and `bl music task get` create music from text, create from reference audio, edit existing tracks and query or download tasks with HappyShrimp 2.0.
- [Added] **Lyrics and reference audio**: `--lyrics`/`--title` set custom lyrics and song title; `--audio` takes up to 3 MP3/WAV inputs (320 KB–25 MB, 10–600 s); `--ref-audios` adds tags and paired start/end milliseconds.
- [Added] **Saving and async runs**: By default waits and saves MP3 under `music/`; `--download` ending in `.wav` saves WAV. `--async` only submits; query later with `music task get` on the same workspace. Download links expire in 24 hours.
- [Added] **Requirements**: Beijing workspace endpoint only (`--base-url`); activate HappyShrimp separately on the China site. The default watermark is audible in the audio.

### Document parsing

- [Added] **Local file input**: `--file-url` on `bl parsex parse submit` / `extract submit` now accepts local paths and uploads to Console OSS before submission. Upload needs `bl auth login --oauth`; files stay in OSS after submission.

### Image & video generation

- [Added] **Activation guidance**: On `AccessDenied.Unpurchased` for Wan/Happy models, errors now include the Model Service Management link; FAILED task lookups still exit 0 with a new JSON `hint` field.
- [Changed] **Resolution tier docs**: `--resolution` help now lists 480P/720P/1080P tiers per model (4K only on happywan-prime; wan2.7 only 720P/1080P); validation unchanged.

### Auth

- [Fixed] **Pinned shared endpoints reject before key creation**: When config pins a shared endpoint but the model needs a workspace, the usage error now comes before automatic API-key creation. Set `--base-url` to the workspace API Host or sign in to Console with a workspace ID.

### Skills

- [Changed] **Activation wait rule**: On `AccessDenied.Unpurchased`, bailian-gen must include the Model Service Management link and wait for the user to confirm activation before retrying, instead of switching models or generating local substitutes.

### CLI updates

- [Fixed] **Telemetry drops local paths**: The `--download` flag is now recorded as download intent (`true`) in telemetry instead of the local path.

## [2.27.1] - 2026-12-24

### Usage & billing

- [Fixed] **Analysis keeps verified results**: When some interpretations fail verification, `bl usage analyze` / `bl billing analyze` no longer fail or discard everything; only unverified statements are omitted and figures are kept. Check JSON `status`: `partial` means omissions, listed in `issues`.
- [Fixed] **Usage query date and split hints**: For ranges before 2026-09-01, retry suggestions now use granularity-matched `--start`/`--end`; over-limit errors advise splitting at the same granularity (bounds inclusive, limits unchanged); hour/minute spans no longer miscount across daylight-saving transitions.

### Auth

- [Fixed] **OAuth session recovery**: An interrupted OAuth refresh no longer forces re-login: the next command re-reads the session, adopts credentials another process renewed, or retries once if only the old token remains. Re-login is needed only when the server rejects the token.
- [Fixed] **Console read-only retry**: When a console token is rejected mid-request, read-only queries (workspace list, free-tier quota, model list, plan usage) renew it under the same OAuth identity and retry once in-command; writes are not auto-retried.

## [2.27.0] - 2026-12-23

### Diagnosis

- [Added] **One-message diagnosis**: `bl doctor ask "question"` (or `--message`) answers questions and diagnoses errors; with an API key, qwen4-max plans evidence collection (paid calls), picks a 1–30-day look-back window, and cites documentation.
- [Added] **Offline error-code routing**: Without an API key, messages containing an error code or HTTP status route fully offline against the installed bailian-docs-llm-wiki (zero network); unmatched codes are never interpreted.
- [Added] **Redacted support package**: `bl doctor export` builds a support package from the last (or `--report`) diagnosis with only error codes, request ids and the check summary; request/response bodies and auth headers are excluded.

### Tickets

- [Added] **Ticket management**: The new `bl ticket` family lists, creates, replies to, reopens, closes and rates Alibaba Cloud tickets; needs OpenAPI credentials — `auth login --oauth` suffices.
- [Added] **Submission confirmation and site isolation**: create/reply/reopen/close/evaluate are high-risk: scripts need `--yes`, `--dry-run` previews; endpoints follow `--console-site`, and tickets are not shared between the China and international sites.
- [Added] **Diagnosis-to-ticket handoff**: Every `doctor ask` answer ends with a ticket command pre-filled from the question; run it only if the answer is unsatisfying.

### Logs

- [Changed] **Single-request default window**: `bl log audit get` / `bl log inference get` now look back 15 days instead of 24 hours when no time flags are given; explicit `--hours`/`--start-time` behavior is unchanged.

### Skills

- [Added] **skill_fanout switch**: After `bl config set --key skill_fanout --value false`, `skill init/add/update` install only under `~/.bailian/skills` without linking agents; explicit `--agent` still installs into that agent.
- [Changed] **Wiki auto-sync no longer links agents**: The advisor's silent docs-wiki sync only refreshes the copy under `~/.bailian/skills`; run `bl skill add --name bailian-docs-llm-wiki` to link it into agents.
- [Fixed] **Over-length skill descriptions**: bailian-cli and bailian-finetune SKILL.md descriptions exceeded the 1024-character Agent Skills limit and were rejected by validators; trimmed, with a regression guard test.

## [2.26.0] - 2026-12-23

### Usage & billing

- [Added] **AI usage and billing analysis**: `bl usage analyze` / `bl billing analyze` compare the last 1–31 days (default 7, UTC+8) with the previous period in one paid Chat call; the default model is `qwen4-max`, independent of the default text model, override with `--analysis-model`.
- [Added] **Reports and offline reuse**: `--report file.html|pdf` writes a visual report (PDF needs local Chrome/Chromium; Edge on Windows) and never overwrites existing files; live reads need OpenAPI credentials, `--input` reuses query JSON offline.

### Monitoring

- [Added] **Stability review**: `bl monitor summary` summarizes the last 30 days (max 31) of model calls read-only: totals, failing models, cause classification, evidence and prioritized todos; `--depth quick|standard|deep` controls depth, missing data is unknown, times use the machine timezone.
- [Added] **Script gating and archiving**: `--fail-on warning|alert` exits non-zero after printing the report; `--out` archives the JSON report without overwriting existing files; `--sample` without `--depth` runs deep.

### MCP

- [Changed] **Region routing and fail-fast checks**: On international sites, MCP management and `bl mcp tool` commands fail before any request with guidance to use a Beijing workspace; `bl mcp tools`/`bl mcp call` require an explicit trusted `--url` (it receives your API key). Beijing defaults and explicit `--base-url` are unchanged.

### Skills

- [Added] **Public catalog without credentials**: `bl skill search --source oss` searches the public OSS registry without a workspace or API key; international sites default to OSS. `bl skill list` merges store and OSS by default, with separate rows per source and `local` for untracked directories.
- [Changed] **Updates cover both catalogs by default (Breaking change)**: `bl skill update` and `--all` now update store and OSS installs together and need an API key when store installs exist; use `--source oss` or `--name all` for OSS only, `--source store` for store only. International sites remain OSS-only.
- [Changed] **Source value renamed cloud to store (Breaking change)**: JSON `source` in `skill list`/`skill get` is now `store`; `skill update` rows gain `source` (`store`/`oss`); combined `skill list` adds `registries.store/oss`. `--source cloud` still works. Scripts must match `store`.
- [Fixed] **SkillLocation type export**: `bailian-cli-core` now exports the `SkillLocation` type used by skill catalog declarations.

## [2.25.0] - 2026-12-17

### Usage & billing

- [Added] **Usage and cost queries**: Query usage with `bl usage overview/models/trend/breakdown/dimensions` and costs with `bl billing overview/trend/details/breakdown/dimensions`; supports filters, grouping and pagination with OpenAPI credentials (AK/SK or Aliyun OAuth).
- [Added] **Billing detail export**: `bl billing export` waits and downloads by default; `--async` only submits. Resume or download with `bl billing export get --task-id <id>`; list records with `bl billing export list`.
- [Deprecated] **Legacy usage commands**: `usage free/freetier/stats/summary` still work and point to `benefit free-tier`, `benefit free-tier free-quota-only` and `usage overview`/`usage models`. Pass `--workspace-id` explicitly to keep the original workspace scope.

### Free tier

- [Added] **Account-wide query and switch**: `bl benefit free-tier` queries balances, expiry and auto-stop status across the account with filters and pagination; `bl benefit free-tier free-quota-only` changes the switch and requires explicit `--on`/`--off` plus `--yes`.
- [Fixed] **Large-account queries**: Free-tier quotas and auto-stop statuses are queried in batches of up to 100 models and split automatically on server limits, so large accounts no longer fail the whole batch.

### Training & deployment

- [Added] **Singapore region**: `bl cmodel import` supports Singapore (ap-southeast-1) with the host following the profile endpoint; the training capability pre-check follows the endpoint region unless a console region is set explicitly.
- [Changed] **RL region check**: `bl finetune rl` commands fail fast on non-Beijing official endpoints with a hint to use a cn-beijing profile, instead of failing after submission.

### Workspace

- [Changed] **Init confirmation and credentials (Breaking change)**: `bl workspace init` is now high-risk; scripts must add `--yes` (otherwise exit code 7). It uses saved OpenAPI credentials (AK/SK or Aliyun OAuth) by default; explicit AK/SK still works, and `--dry-run` previews.

### Speech synthesis

- [Fixed] **Timeout covers downloads**: In non-streaming `bl speech synthesize`, the timeout now also bounds audio downloads; on timeout all concurrent requests and downloads are aborted and the command exits with a timeout error instead of waiting indefinitely.

### Skills

- [Added] **Usage & billing skill**: `bl skill init` now installs `bailian-usage-and-billing`; the shared protocol adds capability-reach (T1/T2/T3) and related-capability recommendation rules.

## [2.24.0] - 2026-12-16

### Model defaults

- [Changed] **Default text model (Breaking change)**: With no model specified, `bl text chat`, `bl search web`, `bl dataset generate`, pipeline text steps and the `bl managed-agent init` template now use `qwen4-max` (was `qwen3.8-max`). Specify `qwen3.8-max` explicitly to keep the old model.
- [Changed] **Token Plan login preset (Breaking change)**: Re-logging in with a Token Plan key rewrites the preset to `qwen4-max` and `happywan` video defaults (was the `happyhorse-1.1` series). Saved Profiles stay unchanged until re-login; set models explicitly after login to keep the old ones.

### Video generation

- [Fixed] **Legacy-flag model selection**: Without an explicit `--model`, `--file`, `--negative-prompt`, `--prompt-extend` and `--seed` no longer fail when the Profile default is HappyWan or auto; they select `wan3.0-video`. Other Profile defaults keep priority.
- [Fixed] **Blank Profile defaults**: A whitespace-only video default model is treated as unset and falls back to normal selection instead of being submitted as a model ID.

### CLI updates

- [Changed] **Update source follows npm config**: Version checks and manual recovery commands now use your npm registry (`npm_config_registry`, user/global npmrc; official when unset). Binary discovery stays on CDN with an official-npm fallback.
- [Changed] **Yank confirmation**: Only the official npm version table confirms a yank; mirror sync lag no longer triggers downgrades. Install targets must be published on both the mirror and official npm.
- [Changed] **Updates when official npm is unreachable**: A mirror-only new version triggers a notice instead of auto-install; notice details carry `official_confirm_required: true`. `bl update` installs nothing unconfirmed (`status: unchanged`).

### CLI runtime

- [Fixed] **Windows exit crash**: On affected Windows Node builds (23–26; fixed in 24.20 / 26.7), exiting right after a network request could crash with a libuv assertion. The CLI now settles network handles before exiting.

## [2.23.0] - 2026-12-15

### CLI updates

- [Changed] **`--to` version pinning (Breaking change)**: `bl update --to <version>` now persists the chosen version until the next update without `--to`, instead of applying once. To resume automatic updates, run `bl update` without `--to`.
- [Changed] **Automatic updates in CI and scripts (Breaking change)**: Ordinary commands no longer upgrade silently in non-interactive runs (CI, pipes, agents); they keep the installed version and only notify. Run `bl update` when an upgrade is needed.
- [Changed] **Update result verification**: A successful `bl update` exit can mean rollback. Check JSON `status`: `restored` means the old version was put back (read `version`), `unchanged` means no update occurred (see `reason`).
- [Changed] **Yanked releases and downgrades**: Without `--to`, `bl update` replaces a release no longer published with the latest remaining stable, but keeps a newer install that is still published (`status: unchanged`, `reason: ahead`).
- [Changed] **npm install source**: npm updates now use your configured npm registry instead of forcing the official registry.
- [Fixed] **Windows updates**: PowerShell (`.ps1`) shims now launch via PowerShell, and a failed update restores every published binary.

### Fine-tuning

- [Added] **Qwen-Audio-TTS training**: `bl finetune audio create` supports `qwen-audio-3.0-tts-flash` full-parameter sft. Datasets use `oss://bucket/key` mounts or file IDs; `--validations` (OSS mounts only, at most 100 records) maps to `evaluation_datasets`; `--lm-epoch` (5–15) is the only hyper-parameter. `--dry-run` estimates the training cost.
- [Added] **TTS dataset validation**: `bl dataset validate` adds the `tts-eval` schema and extends `tts` with WAV-header duration estimates, speaker consistency checks, a sub-1-second clip warning, and the per-speaker 30-minute minimum (an error for qwen-audio-tts, a warning otherwise).

### Auth

- [Added] **Automatic model key and workspace endpoint**: With a saved Console login, the first `bl` model command creates an ordinary API key into the Profile and resolves the workspace endpoint for models such as HappyWan/Prime. Explicit `--api-key`/`--base-url`/env overrides skip this.
- [Changed] **When Console login creates the key**: `bl auth login --console` no longer creates an API key at login; the first model command creates it. Scripts that need a key immediately should run a model command once or import one via `bl auth login --api-key`.
- [Fixed] **Console session renewal**: Renewal stays bound to the confirmed Profile, so a delayed refresh after switching Profiles or signing out no longer writes credentials back to the wrong Profile, and regional routing is preserved.
- [Fixed] **V4 API key redaction**: Debug logs and the personal-memory plugin no longer leak complete V4-format API keys; the whole key is now redacted.

### Batch Chat

- [Fixed] **`--batch` endpoint priority**: `bl text chat --batch` now overrides `DASHSCOPE_BASE_URL` and the Profile URL to reach the Batch host. An explicit `--base-url` still wins; international, Token Plan and realtime endpoints are still rejected.

## [2.22.0] - 2026-12-11

### Added

- Manage application memory libraries and extraction rules with `bl memory library` and `bl memory rule`. Use `library get --statistics` to check usage and `bl memory entity list/get` to look up users. Deleting a rule requires both `--library-id` and `--project-id`. To delete a library, use the Bailian console.
- Import local memories with `bl memory sync --user-id <id>` and either `--file <path>` or `--dir <path>`. Use `--dry-run` to preview the writes. By default, sync stores the text directly. Add `--extract` to extract facts from it. Each run submits the selected input again.

### Changed

- Knowledge Agent creation, updates and reads now use JSON booleans for the six `enable_*` switches. The CLI accepts legacy `"true"` and `"false"` strings in configuration files and normalizes them on readback. `bl knowledge service list --status` accepts `draft`, `deployed` and `edited`. To verify a deletion, replace `--status deleted` with a lookup by `--agent-id` and check for an empty result.

### Fixed

- `bl memory search` validates `--top-k` as an integer from 1 to 100 and accepts case-insensitive `pro` and `lite` values for `--plan-version`.
- Pressing Ctrl+Z during hidden callback input for `bl auth login --oauth --no-browser` now cancels the login and restores the terminal on Unix-like systems.

## [2.21.0] - 2026-12-09

### Changed

- **Default video model (BREAKING)**. `bl video generate` and `bl video ref` now default to HappyWan (`happywan`) for text, frame, and reference inputs. The old shared DashScope endpoint does not support HappyWan, and the CLI reports a usage error before upload or submission. Pass the new workspace endpoint for your API key's region via `--base-url`. For Beijing, `BAILIAN_WORKSPACE_ID` can supply the workspace when the base URL is unset. For HappyWan and Prime submissions, `--async` returns `base_url` and `config` alongside the task ID(s). Reuse them as `--base-url` and `--config` when querying or downloading. To keep existing scripts on Wan 3.0, pass `--model wan3.0-video` or set it in your Profile. Existing Token Plan model selection is unchanged. Wan-specific options still select Wan 3.0 when no model is set. Omitting `--duration` uses the model API default (HappyWan smart duration), not a fixed 5s; HappyWan `--duration` must be an integer `-1` or `2–45`.

### Fixed

- **Video settings**. `--last-frame` uses the image-to-video Profile default, and `--duration` help explains that the model API supplies the default. The config UI displays defaults as placeholders so saving a Profile keeps unset fields unset.
- **Video dry-run / pairing / edit gate**. `video generate` / `ref` / `edit` `--dry-run` no longer uploads local media; Data URI inputs are redacted, and Token Plan local images preview as redacted Data URIs (matching the real inline send path). Extra `--image-voice` / `--video-voice` values fail with a usage error instead of being dropped. `video edit` accepts `happyhorse-1.0-video-edit` and `wan2.7-videoedit`, and rejects generation models such as HappyWan. Token Plan allows explicit `--model happywan` while still rejecting HappyWan Prime and the old shared DashScope endpoint. Regional IDs such as `happywan-prime-us` reuse HappyWan duration checks and `reference_audio` assembly. Legacy models still omit `--duration 0` rather than sending `duration: 0`.

## [2.20.0] - 2026-12-08

### Added

- Query Managed Agent totals by workspace, Agent, or Session with `bl managed-agent usage summary`. Use `bl managed-agent usage trend` for workspace or Agent trends. Text output uses tables, and JSON output includes the full result.
- Bind a deployed knowledge retrieval service with `bl managed-agent agent create --knowledge-application-id` or `agents.<key>.knowledge_application_id` in `agents.yaml`.
- Mount a Bailian memory library with `--resource` on `bl managed-agent session create` or `bl managed-agent session run`, or set the Agent's default resource in `agents.yaml`.

## [2.19.0] - 2026-12-07

### Changed

- **AEM command telemetry**: Report the primary account ID verified through Console or OAuth as `uid` for account-level deduplication. The existing installation UUID is now reported as `device_id`.

## [2.18.2] - 2026-12-04

### Added

- **`bl finetune mtu`**: Manage prepaid Model Training Units (MTU) end to end. `bl finetune mtu specs` lists purchasable specs with capacity, stock, supported models and adaptation; `bl finetune mtu instances list` / `get` inspect holdings and consumption, and `bl finetune mtu usage records` / `total` / `summary` report usage per spec or instance. `bl finetune mtu instances purchase` / `scale` / `renew` / `unsubscribe` place real billing orders — each prints a plan and requires `--yes` (use `--dry-run` to preview without ordering); `purchase --follow` polls the order until it turns active.

## [2.18.1] - 2026-12-04

### Fixed

- **`bl usage freetier --all`**: When enabling auto-stop without `--model`, only models with a valid free quota are targeted, so the batch no longer stops early on models without free-tier support.
- **ParseX help**: Notes no longer mention the pre-release workspace host; help text matches the public API surface.

## [2.18.0] - 2026-12-03

### Added

- **`bl embedding create`**: Create text or multimodal embeddings (`--text` / `--image` / `--video`). Defaults to `text-embedding-v4` for text-only input and `qwen3-vl-embedding` when media is present; use `--fuse` for multimodal fusion and `--out` / `--output json` for full vectors.
- **`bl rerank`**: Rerank candidate documents with text or multimodal models (default `qwen3-rerank`; also `gte-rerank-v2`, `qwen3.7-text-rerank`, `qwen3-vl-rerank`). Pass documents via repeatable `--document` or `--documents-file`.
- **`bl text chat` built-in tools**: `--builtin-tool` enables Responses tools (`web_search`, `web_extractor`, `code_interpreter`, `web_search_image`, `image_search`); Chat maps `web_search` and `code_interpreter`. Responses-only `--image` attaches `input_image` to the last user message.
- **`bl vision describe` OCR tasks**: `--ocr-task` switches to the native DashScope OCR API for built-in tasks (`advanced_recognition`, `key_information_extraction`, `table_parsing`, `document_parsing`, `formula_recognition`, `text_recognition`, `multi_lan`). OCR default model is `qwen-vl-ocr`; plain describe without `--ocr-task` is unchanged.

### Changed

- **Auth recommendation**: Welcome banner, recovery hints, config UI, and docs recommend `bl auth login --oauth` first. Model API key gaps still point to `--api-key` / `DASHSCOPE_API_KEY` (OAuth does not provision inference keys); console browser login remains a compatible fallback.
- **`BAILIAN_PRE` pre-release routing**: With `BAILIAN_PRE=1`, the CLI rewrites known DashScope, batch DashScope, and workspace MaaS hosts to their pre-release counterparts and no longer blocks commands at entry. Missing pre-release backends surface as normal request errors. Exception: `finetune rl` / `opd` still use the sandbox SDK’s online management gateway under `BAILIAN_PRE`.

## [2.17.0] - 2026-12-03

### Added

- **Model evaluation**: Add `bl eval` commands for evaluation targets, benchmarks, dimensions, tasks, baselines, reports, cases, annotations, buckets and rankings.
- **Evaluation datasets**: Add schema-aware local validation and the `bl dataset create` / `bl dataset publish` lifecycle commands. Extend dataset group filtering and version status polling for evaluation workflows.

### Fixed

- **Evaluation task safety**: Validate merged configuration and benchmark selections, apply scenario-specific concurrency defaults, and find evaluation targets across all result pages.
- **Async operations**: Honor timeouts and interrupts during in-flight requests, and surface failed or expired tasks instead of reporting success.
- **Evaluation dataset handling**: Correct sampled validation around blank lines, check media references in unsampled records, enforce directory-aware media paths, and avoid synchronously loading large uploads into memory.

## [2.16.0] - 2026-12-02

> Aliyun OAuth login: `bl auth login --oauth` exchanges a browser authorization for an auto-renewing console session.

### Added

- **Aliyun OAuth login**: `bl auth login --oauth` signs in with an Aliyun account (China site by default; `--console-site international` for the international site) and keeps the console session and OpenAPI credentials renewed automatically. OAuth credentials coexist with API key, console and AK/SK credentials.
  - `--no-browser` prints the authorization URL for another device; paste the full callback URL back to finish login without a local port listener.

### Changed

- **`bl auth generate-access-token`**: AK/SK flags are now optional — the command reuses saved OpenAPI credentials (including OAuth-managed sessions); `--access-key-id` / `--access-key-secret` are only needed when no credentials are stored.
- **`bl auth status`**: reports the Aliyun OAuth session and OAuth-managed console/OpenAPI credentials.

### Fixed

- **Token Plan international routing**: `bl token-plan` commands recognize the international Model Studio endpoint (`modelstudio.ap-southeast-1.aliyuncs.com`) and route to the intl OpenAPI host instead of misrouting by region preset.

## [2.15.1] - 2026-12-02

### Added

- **`bl deploy price`**: New command quoting the console dedicated-deployment pricing for six plans — `lora` / `cu` / `ptu` via the catalog unit price, `tpm-mu` / `mu` via the prepaid or postpaid order quote, and `ptu-v2` via the console reserved-throughput order quote (kTPM ×1000, prepaid day and 8-hour windows). Flags mirror the console creation form, and quotes, quota constraints and error gates align with the console.
- **`bl finetune price` MTU billing**: `--mtu-spec-code` quotes postpaid training-unit billing (`--unit-count`, `--duration-hours`, priced per unit per hour); `--datasets` is not required in this mode.
- **`bl finetune price` vision & mixed-training inputs**: New `--max-pixels`, `--max-steps`, `--max-token-length` and `--mixed-strategy code:ratio,...` flags align the estimate with the planned create request. Image models (wan2.7-image\*) are epoch-independent; when the server cannot estimate a configuration, cost fields are omitted and the actual bill prevails.

### Changed

- **Fine-tune fee fallback price**: When a model's catalog entry has no "ft" price (e.g. CosyVoice), `bl finetune fee` / `get` / `watch` fall back to the console unit price instead of omitting the fee.
- **MTU-billed jobs**: `bl finetune watch` / `get` no longer compute a token-based fee for MTU-billed jobs (their fee accrues per training unit, not per token).

## [2.15.0] - 2026-12-01

### Added

- Find workspace connector tools and authorized accounts with `bl connector tools --query`. Use `bl connector schema` to inspect the selected tool’s inputs and `bl connector call` to run it on the selected account.

## [2.14.1] - 2026-12-01

### Added

- **Hyper-parameter provenance**: `bl finetune <modality> create` output adds `parameter_sources`, reporting for every hyper-parameter whether it came from the user, the parameter schema default or recommended value, a train option default, or the training profile.
- **`bl finetune price` cost inputs**: new `--batch-size` and `--max-length` flags align the estimate with the planned create request; the result reports the `hyper_parameters` used for the estimate.

### Changed

- **Dataset upload caps**: fine-tune datasets (text, CPT, decision, TTS) now accept files up to 300 MB (was 200 MB); image and video ZIPs accept up to 1 GB (was 2 GB), matching the official upload rules. Without `--schema`, ZIP archives are inspected from their first `data.jsonl` record so image and video archives get the 1 GB cap automatically; pass `--schema image|video` when detection fails. Applies to `bl dataset upload` and `bl dataset validate`.
- **`batch_size` power of two**: `bl finetune text create` rejects a `batch_size` that is not a positive power of two when the parameter schema declares an integer input.
- **RL `max_prompt_length`**: `bl finetune rl run` rejects `max_prompt_length >= max_length` after merging the YAML spec and `--hp`; `--dry-run` runs the same check.
- **Console workspace hint**: when `--workspace-id` does not match an accessible workspace, the error hint lists the requested ID, the match count and up to 10 accessible workspace IDs.

### Fixed

- **Dataset upload errors**: `bl dataset upload` now reports the rejected file, server code and rejected count when the server returns `failed_uploads`, and lists the response key layout when no file ID is returned. Oversize errors report the exact file size and cap; unsupported formats name the file.

## [2.14.0] - 2026-11-27

### Added

- Inspect servers with `bl mcp get`, create, update or delete custom servers, and activate or deactivate official and custom servers in batches. Use `bl mcp tool search`, `list`, and `call` to find, list and invoke tools through OpenAPI.
- Search official and private workspace skills with `bl skill search`. Select cloud skills by `--code` and public OSS skills by `--name`. Choose an agent and user or project scope at installation time. For cloud skills, you can pin a version, preview update differences, or remove an installation offline.

### Changed

- `bl mcp list` now requires a standard Bailian API key and reports local agent registrations. **(BREAKING)**
- `bl skill list` and `bl skill update` now default to the cloud catalog. To keep using OSS, run `bl skill list --source oss` and `bl skill update --all`. **(BREAKING)**
- `bl mcp connect` and `bl skill add` activate inactive MCP services they need by default, which can incur charges. Preview the operation with `--dry-run`. To skip activation, use `--and-activate=false` for connections or `--with-mcp false` for skill installations.

### Fixed

- `bl mcp tools` now follows pagination so servers with multiple pages return their full tool list.

## [2.13.0] - 2026-11-27

### Added

- **`bl finetune preset-datasets`**: New command listing the preset datasets that can be mixed into a fine-tuning job for a base model and training type (`--base-model`, `--training-type`, optional `--model-version`). Entries keep the server fields verbatim (`dataset_code`, `dataset_title`, `dataset_desc`); an empty result is a success.
- **Mixed training**: `bl finetune text create` accepts `--augmentation-types` (preset dataset codes, sent lowercased) and `--augmentation-ratio` (one ratio per type, `0.0`–`2.0`; the two flags must be given together). Passing types turns on data augmentation.
- **OSS-mounted datasets**: `--datasets` / `--validations` of `bl finetune text create` accept `oss://<bucket>/<object key>` entries that the service reads in place, skipping local validation, upload and the sample-count pre-check. `--oss-region` sets the bucket region (default `cn-beijing`) and is sent as given.
- **OpenAPI AccessKey browser guide**: `bl auth login --open-api` without `--access-key-id` / `--access-key-secret` opens the console AccessKey setup page (or prints the URL with `--no-browser`) and shows a paste-ready follow-up command; passing both key flags still validates and saves as before. `bl auth status` points to the same guide when OpenAPI credentials are missing.

### Changed

- **`bl finetune train-options` unknown model (BREAKING)**: a model id that is not in the trainable catalog and has no dynamic options previously succeeded with `training_options: null`; it now exits with usage exit code `2` and empty stdout.
- **`bl finetune train-options` status**: successful results carry a `status` for a null `training_options`: `configured`, `not_configured` (confirmed in the catalog, no dynamic options), or `unverified` (catalog lookup failed).

### Fixed

- **Required hyper-parameters**: `bl finetune text create` fills an omitted `n_epochs`, `batch_size` or `max_length` from the model's parameter schema defaults; the create API rejects a job when one of them is missing.
- **Command output flush**: stdout/stderr are fully flushed before process exit, so piped or redirected output is no longer truncated when a reader is slow.
- **OpenAPI guide follow-up**: the paste-ready `bl auth login --open-api ...` command keeps the chosen `--console-site` and `--config`, and a slow system browser opener is reported as unconfirmed instead of as a hard failure.

## [2.12.0] - 2026-11-25

### Added

- **Video retalk**: New `bl video retalk` generates talking-head video from driving audio (fixed model `videoretalk`, Beijing only). Requires `--video` and `--audio` (URL or local path); optional `--ref-image` / `--face-threshold` for multi-person input and `--video-extension` when audio exceeds video length.
- **Video style transform**: New `bl video style` applies one of eight preset styles (fixed model `video-style-transform`, Beijing only) via `--style` `0`–`7`. Accepts a public video URL; optional `--fps`, `--animate-emotion`, `--min-len`, and `--super-resolution`. Prompt-based edits remain under `bl video edit`.

### Changed

- **Default TTS model**: `bl speech synthesize` and the Profile `default_speech_model` now default to `qwen-audio-3.1-tts-flash` (was `cosyvoice-v3-flash`). Voice IDs remain model-specific; CosyVoice voices require an explicit `--model cosyvoice-v3-flash`.

## [2.11.2] - 2026-11-24

### Added

- **Decision-model fine-tuning pipeline**: End-to-end data preparation and training for decision models.
  - `bl dataset generate` synthesizes labeled decision training samples from a `workload.json` business config.
  - `bl dataset split` splits a labeled JSONL file into training and evaluation sets.
  - `bl finetune decision create` submits decision-model fine-tuning (LoRA / efficient_sft); `bl dataset validate` understands the decision sample schema.
- **`bl finetune train-options`**: New command querying a model's dynamic training options (option definitions, defaults, supported combinations) from the Console. `training_options: null` means the model takes no training options. `--training-type` defaults to `sft`.
- **Training-option flags for text fine-tuning**: `bl finetune text create` accepts `--modality` and `--reasoning-mode` for models with dynamic training options (e.g. vision-fixed models).

### Changed

- **Fine-tune parameter preflight**: `bl finetune params` and `bl finetune text create` now check the model's dynamic training options once via the Console when a Console session is available — auto-filling option defaults and rejecting unsupported values or combinations locally before submission. Without a Console session they degrade to a warning and pass through to the server. `finetune params` JSON output adds a `precheck` field describing whether the check ran.

## [2.11.1] - 2026-11-24

### Fixed

- **Symlink download destinations**: File downloads now write through a symlink to the real file and leave the symlink itself intact, instead of replacing the link with a regular file.
- **Speech generate download recovery**: When `bl speech generate` creates audio successfully but fails to save the file, the error includes a recovery hint with the download URL so you can re-download without regenerating.

## [2.11.0] - 2026-11-24

### Added

- **Speech voice command group**: New `bl speech voice` group for custom voice enrollment.
  - `bl speech voice clone` clones a voice from reference audio. CosyVoice / Qwen-Audio targets enroll via `voice-enrollment` and are used with `bl speech synthesize --model <same-target-model> --voice <id>`. Omni targets (`qwen3.5-omni-flash` / `qwen3.5-omni-plus`, dated suffixes allowed) enroll via `qwen-voice-enrollment` and are used with `bl omni --model <same-target-model> --voice <id>`; Realtime `*-realtime` targets are rejected at create.
  - `bl speech voice design` creates a CosyVoice / Qwen-Audio voice from a text description and saves a one-shot preview locally; formal listen still uses `bl speech synthesize`. Not available for Omni targets.
  - `bl speech voice list` / `get` / `update` / `delete` / `preview` manage enrolled voices (`update` / `preview` / `get` apply to CosyVoice / Qwen-Audio; Omni supports clone / list / delete).
- **Speech generate**: New `bl speech generate` creates podcast/dialogue audio from `--text-prompt` and optional `@voice1`…`@voice3` reference audio (`--audio`, WAV/MP3/OGG Opus). The default Beijing MaaS endpoint requires a Workspace ID. It does not take system or cloned voice IDs.
- **Qwen-MT translate commands**: New translation entries for text, image layout, and multimodal files.
  - `bl text translate` translates text with Qwen-MT (`qwen-mt-flash` / `plus` / `lite`), including `--term` glossary pairs and optional streaming.
  - `bl image translate` translates text in an image while preserving layout (default `qwen-mt-image`; optional `qwen-mt-image-2.0`), with async wait or `--async`.
  - `bl omni translate` translates a document, image or audio file with Qwen-MT-Uni (`qwen-mt-uni`), including glossary / sensitive-term options and async wait or `--async`.
- **Global `--biz-from` flag**: All commands accept `--biz-from <source>` so callers (skills/agents/products) can declare their business source, enabling per-source usage analysis (PV/UV) of command calls (e.g. `flow-agent`).

### Fixed

- **CLI update via npm**: `bl update` and automatic updates install from the official npm registry, consistent with version detection, so a delayed user-configured mirror cannot report a successful update while leaving the previously installed version unchanged.

## [2.10.5] - 2026-11-23

### Added

- **Model router command group**: New `bl deploy router` group for postpaid model routing (`plan=mr`).
  - `bl deploy router versions` lists available routing versions, supported strategies and candidate models with pagination.
  - `bl deploy router create` creates a router from `--name`, `--route-version`, `--strategy` (`EFFECT_FIRST` / `COST_FIRST`) and `--candidates`; it starts RUNNING immediately and is gated by dry-run → confirmation → `--yes`.
  - `bl deploy router list` / `get` query routers; `get` verifies the deployment is `plan=mr`.
  - `bl deploy router update` updates selected fields of a RUNNING router while preserving unspecified fields; `--candidates` replaces the entire candidate list.
  - `bl deploy router delete` permanently deletes a router after confirmation; a RUNNING router does not need to be stopped first.
- **Capacity automatic renewal**: New `bl deploy capacity auto-renew enable` / `disable` toggle automatic renewal for one prepaid capacity instance using `--cycle Day` and `--auto-renewal-duration`. Both are high-risk billing operations with dry-run preview and instance capability prechecks; 8-hour off-peak instances are not supported.
- **8-hour off-peak capacity**: `bl deploy capacity create` and `bl deploy text create --plan ptu` support the prepaid 8-hour off-peak window via `--pricing-cycle Hour --duration 8 --auto-renewal false`; PTU also requires `--service-tier ptu_default`. The selling window (22:00–24:00 Beijing time) and model support are validated server-side. Off-peak instances cannot be scaled, renewed, auto-renewed, released or unsubscribed and expire automatically.

### Changed

- **PTU thinking-output capacity**: `bl deploy text create --thinking-output-tpm` is no longer rejected locally for PTU; support is model-specific and validated server-side.
- **Deployment deletion**: `bl deploy delete` recognizes model routers (`plan=mr`) and allows deleting a RUNNING router without stopping it first.

## [2.10.4] - 2026-11-20

### Added

- **RL training command group**: New `bl finetune rl` group for end-to-end reinforcement learning on Bailian.
  - `bl finetune rl authorize` checks the admission whitelist, service-linked roles and service activation. Roles are never created automatically; a missing role stops with bilingual manual-authorization guidance. `--authorize` enables the RL training mode (high-risk, requires `--yes`).
  - `bl finetune rl run` submits jobs from flags or a YAML spec and packages Rollout/Reward function code. Submission executes inside a managed, OS-sandboxed Python runtime (macOS/Linux only). Creating a job consumes billed MTU capacity and is gated by dry-run → explicit confirmation → `--yes`; `--watch` polls to a terminal state and a timeout does not cancel the cloud job.
  - `bl finetune rl get` / `list` / `watch` / `logs` / `cancel` / `delete` manage jobs through the shared fine-tunes backend; `get` returns the full OpenAPI response including datasets and MTU spec/capacity.
- **OPD distillation command group**: New `bl finetune opd` group for pure-model online distillation (`pg_opd`) from a platform-registered teacher model.
  - `bl finetune opd authorize` / `run` / `params` / `get` / `watch` / `logs` / `cancel` / `delete`; `run` previews the job spec with `--dry-run` before the billed submit, and `params` queries supported hyper-parameters for a student base model.
- **Managed runtime commands**: New `bl finetune runtime prepare` / `doctor` / `clean` for the RL/OPD sandbox runtime.
  - `prepare` downloads a pinned CPython + dashscope runtime from reviewed multi-source manifests with SHA256 verification and mirror fallback, then caches it for reuse; `BAILIAN_RL_PYTHON_MIRROR` / `BAILIAN_RL_PIP_INDEX_URL` cover restricted regions and `BAILIAN_RL_RUNTIME` reuses a local development runtime.
  - `doctor` verifies sandbox isolation (credential read denial, home redirection, SDK import, proxy egress control) and probes host outbound network reachability as an advisory check, so agent sandboxes that block network are reported with guidance instead of failing mid-submission.
  - `clean` reclaims orphaned task directories and superseded runtime versions with a `--dry-run` preview; the active baseline runtime is never touched.
- **Sandbox network-denial hints**: Connect-level network denials (`EPERM` / `EACCES` / `ENETUNREACH` / `EHOSTUNREACH`) now produce bilingual hints explaining that the execution environment (for example an AI agent sandbox) may be blocking outbound network, with guidance to enable network access, run in a regular terminal, or set `HTTPS_PROXY`. Runtime download failures also carry the underlying errno.

### Changed

- **Proxy environment variables**: Lowercase `http_proxy` / `https_proxy` / `no_proxy` are now honored as a fallback when the uppercase variants are unset; uppercase still takes precedence.

## [2.10.3] - 2026-11-18

### Fixed

- **Workspace list**: `bl workspace list` now returns every accessible workspace instead of only the gateway's default first page (10). Console workspace resolution used by telemetry, alert, log, dataset, file and deploy commands also covers workspaces beyond the first page.

## [2.10.2] - 2026-11-17

### Changed

- **Telemetry service-linked role**: `bl monitor delivery enable` and `bl log audit/inference enable` no longer create the service-linked role automatically. They check the role status and stop with bilingual guidance to the model-telemetry documentation when it is missing, so cross-service permissions are never granted silently.

## [2.10.1] - 2026-11-13

### Fixed

- **Output format**: `--output` accepts only `text` or `json`. Any other value is rejected before the command runs.
- **Free-tier dry run**: A dry run of `bl usage free` or `bl usage freetier` that targets every model without resolving the model list now marks the preview as covering all models and not yet resolved, so it is not mistaken for a concrete model set.
- **API key login**: Key validation follows the configured request timeout instead of stopping at a fixed short limit.

## [2.10.0] - 2026-11-13

### Added

- **Flow-agent command group**: New `bl flow-agent` group for managing Bailian applications via the console gateway.
  - `bl flow-agent create` / `get` / `update` / `publish` / `delete` / `copy` / `versions` for agents (app-control 2.0) and workflows; `delete` is high-risk and requires `--yes`.
  - `bl flow-agent workflow get` / `save` / `publish` / `export` for workflow canvases; `save` replaces the whole draft with optimistic-lock versioning, `publish` normalizes triggers like the console editor.
  - Agent config updates read the current draft and merge `--model` / `--instructions` / `--config-json` / `--config-file`.
  - `bl flow-agent list --type workflow` lists workflows using the console exclusion filter.

### Deprecated

- **App group**: `bl app call` / `bl app list` are deprecated in favor of `bl flow-agent call` / `bl flow-agent list` and will be removed in a future release. The application control-plane commands introduced in 2.9.0 now live only under `bl flow-agent`.

## [2.9.0] - 2026-11-12

### Added

- **App control-plane commands**: Manage Bailian applications from the CLI via the console gateway.
  - `bl app create` / `get` / `update` / `publish` / `delete` / `copy` / `versions` for agents (app-control 2.0) and workflows; `delete` is high-risk and requires `--yes`.
  - `bl app workflow get` / `save` / `publish` / `export` for workflow canvases; `save` replaces the whole draft with optimistic-lock versioning, `publish` normalizes triggers like the console editor.
  - Agent config updates read the current draft and merge `--model` / `--instructions` / `--config-json` / `--config-file`.
- **App list filtering**: `bl app list --type workflow` lists workflows using the console exclusion filter.

### Changed

- **Omni default model**: `bl omni` now defaults to `qwen3.8-omni-flash` (was `qwen3.5-omni-plus`).

### Fixed

- **Free-tier model operations**: Tighten confirmation gating and error handling; recovery stays behind the confirmation gate.
- **Recovery hints**: Preserve the explicit `--config` profile after API Key fallback, and append `--config` for named profiles.

### Internal

- **Telemetry identity**: Replace the anonymous device_id with a persisted anonymous uid, published atomically (temp+rename) to avoid short-writes and stale-lock races.

## [2.8.6] - 2026-11-12

### Added

- **Console dataset queries**: Add `bl dataset groups` with pagination and name filtering, and `bl dataset version` to list versions by `--dataset-group-id` or query one version by `--dataset-id`, with optional `--include-status`.
- **Console file URLs**: Add `bl file url --file-key` to resolve a Console file key to a download URL without downloading the file.
- **Console deployment queries**: Add `bl deploy instances` with pagination, keyword and model-service-ID filters. Existing API-key `dataset list/get` and `deploy list` commands remain unchanged.

### Fixed

- **Console response handling**: Correctly parse nested success and failure responses, preserve service error messages, codes and request IDs, and avoid treating valid workspace lists as empty.
- **Workspace validation**: Reject an explicitly blank `--workspace-id` instead of silently falling back to another configured workspace.

## [2.8.5] - 2026-11-10

### Fixed

- **Fine-tune creation**: Query the authoritative hyper-parameter schema before uploads, validate only explicit constrained overrides, and stop before uploading or submitting when the schema lookup or validation fails. Unspecified parameters are no longer filled or clamped locally.
- **Deployment deletion**: Prefer the explicit deployment plan over stale PTU-shaped fields and refuse deletion when the plan cannot be determined safely.
- **Thinking control**: Allow `bl text chat --enable-thinking=false` while preserving the existing omitted and bare-flag behavior; a disabled request no longer sends `thinking_budget`.
- **Model sample code**: Require an exact model match instead of returning sample code from another model in the same family.
- **Dataset upload help**: Remove the unsupported `evaluation` purpose example while keeping `fine-tune` as the default.

## [2.8.4] - 2026-11-06

### Added

- **Fine-tune training params**: New `bl finetune params` command queries the training hyper-parameter configuration for a base model, with `--training-type`, `--param-type`, `--mtu-spec-code` filters and `--modality` / `--reasoning-mode` dynamic train options.
- **Fine-tune training metrics**: New `bl finetune metrics` command queries the training metrics of a fine-tune job, with explicit paging via `--page` / `--page-size`.

## [2.8.3] - 2026-11-06

### Added

- **Model-based web search**: `bl search web` adds a model search mode and now uses it as the default implementation.
- **Web search in chat**: `bl text chat` supports built-in web search via the `enable_search` parameter.

### Changed

- **Profile credentials**: Profiles can now declare credentials per search mode (`model` / `mcp`), and the CLI picks the matching profile credential when switching search modes.

## [2.8.2] - 2026-11-04

### Internal

- Improve CLI usage statistics.

## [2.8.1] - 2026-11-04

### Added

- **Linux ARM64 binaries**: Add Linux ARM64 packages (glibc), supporting standalone installation and binary updates.

### Fixed

- **Image results**: Preserve all images returned by concurrent asynchronous image generation and editing tasks, including tasks with different response formats.
- **Streaming chat**: Detect prematurely closed Chat Completions streams, preserve complete `tool_calls`, and return `finish_reason` in structured output.
- **CLI shutdown**: Prevent pending telemetry requests from delaying exit and preserve queued events when telemetry initialization fails.

## [2.8.0] - 2026-11-03

### Added

- **Aliyun CLI integration**: Support invocation through `aliyun bl`, with host-aware help, examples, recovery hints, and structured commands.
- **AK/SK authentication**: Support `BAILIAN_ACCESS_KEY_ID`, `BAILIAN_ACCESS_KEY_SECRET`, and optional `BAILIAN_SECURITY_TOKEN`. Automatically obtain Console tokens with AK/SK when missing or expired.
- **Custom model import**: Add `bl cmodel base-models/import/get/list/watch/delete` to import custom models from OSS, list supported base models, track import jobs, and query or delete imported models. The import API is currently available in the Beijing region only.

### Changed

- **Command output**: JSON mode returns complete business results, with warnings, diagnostics, and errors written separately to stderr as JSONL for scripts and Agents.
- **Quiet mode**: Hide only progress and informational messages while preserving complete results, warnings, and errors. Support `DASHSCOPE_QUIET=1`. Scripts extracting IDs, paths, or answers through quiet mode should explicitly read fields from JSON output.
- **Credential precedence**: Resolve AK/SK in this order: command parameters, Bailian environment variables, Bailian configuration, then Alibaba Cloud environment variables.
- **Model recommendations**: Disable thinking for recommendation LLM calls; keep `--no-thinking` accepted for compatibility.
- **Output mode validation**: Explicitly validate supported formats for interactive login, local UI, Pipeline event streams, and streaming speech synthesis to avoid mixed output. Use text output for native interactive modes and Pipeline JSONL events, and specify `--out` for streaming speech synthesis in JSON mode.

### Fixed

- **Speech recognition**: Preserve complete responses and transcriptions in JSON output, including task information when no transcriptions are returned.
- **Managed Agent warnings**: Preserve SDK warnings in quiet and JSON modes.
- **Update notices**: Display available updates even when using cached version results.
- **Error diagnostics**: Avoid duplicate error messages and improve request diagnostics for model recommendations and fine-tuning fee queries.

## [2.7.2] - 2026-10-30

### Added

- **AIGC auto mode**: `bl image generate` / `bl image edit` / `bl video generate` / `bl speech synthesize` / `bl speech recognize` add `--model auto`, routing AIGC models automatically via Bailian's self-developed MCP.

### Changed

- **MCP client migration**: Replace the hand-rolled SSE MCP client with the official MCP SDK.

## [2.7.1] - 2026-10-29

### Fixed

- **Token Plan quota queries**: Display all quota windows returned by the API, and add `hasQuotaData` to JSON output to distinguish missing quota data from a normal result.

## [2.7.0] - 2026-10-29

### Added

- **ParseX parsing**: Add `bl parsex parse submit/result` for document and audio/video parsing, result queries, and Markdown output.
- **ParseX field extraction**: Add `bl parsex extract submit/result` to extract fields with a JSON Schema from documents or existing parsing results, including source citations.
- **Configuration source diagnostics**: Show API key and Base URL sources in `bl config show`, and warn when requests use values from different configuration sources.

### Fixed

- **Workspace API key login**: Fix `bl auth login` rejecting valid workspace API keys on MaaS endpoints.
- **Login validation errors**: Preserve service and network errors during API key validation instead of reporting every failure as an invalid key.

## [2.6.2] - 2026-10-28

### Changed

- **Default telemetry output (BREAKING)**: Business results from `bl alert`, `bl monitor`, and `bl log` now default to JSON, even when the Profile specifies text. Scripts relying on text must pass `--output text` or set `DASHSCOPE_OUTPUT=text`.

### Fixed

- **Workspace identity**: Resolve the selected workspace's Console identity automatically and share it across preflight, business requests, asynchronous polling, and follow-up requests, fixing ineffective `--workspace-id` filtering and incorrect cross-workspace results without changing saved configuration.
- **Audit log parsing**: Normalize timestamps, models, request IDs, workspace IDs, and usage; fix missing fields, NaN timestamps, and malformed count displays, and reject audit results from a mismatched workspace.
- **Log counts**: Use each corresponding list API's `totalCount` for `log audit count` and `log inference count`, fixing zero counts for non-empty lists without paginating or fetching full log content.
- **Inference count filters and completion**: Preserve multiple-model and multiple-API-key filters by deduplicating and querying single-value combinations. Support asynchronous polling and emit totals only after every query succeeds; reject empty filters, invalid counts, and aggregate overflow.
- **Dry-run previews**: Show the workspace identity resolution plan and actual count request combinations without sending business requests.

## [2.6.1] - 2026-10-28

### Added

- **Asynchronous Batch inference**: Add `bl batch convert/create/list/get/cancel/download` for CSV-to-JSONL conversion, Chat/Embedding task creation, progress tracking, cancellation, and result/error downloads with optional CSV export.
- **Synchronous Batch Chat**: Add `bl text chat --batch` for one non-streaming request, separate from asynchronous file-based Batch tasks, with request timeouts of 60–3600 seconds.
- **Model recommendation options**: Add `--top`, `--model`, `--no-agent`, `--trace`, `--think`, and `--no-thinking` to `bl advisor recommend`.

### Changed

- **Model recommendations**: Upgrade intent analysis, routing, recall, scoring, and ranking; support Agent clarification in interactive terminals and multi-step recommendations while preserving the existing recommendation JSON envelope.

### Removed

- **Advisor library interfaces (BREAKING)**: Remove legacy recommendation exports, including `getModels`, `recallCandidates`, `recallSemantic`, and `rankModels`. Library consumers must adapt to the new recommendation engine; legacy types are exported as `LegacyIntentProfile`, `LegacyModelProfile`, and `LegacyRecommendResult`.

### Fixed

- **Temporary file uploads**: Select the upload service from the active model endpoint, fixing Singapore and Prime video uploads incorrectly using Beijing. Official temporary uploads support only Beijing and Singapore; unsupported regions and Token Plan fail explicitly, while explicit custom upload proxies are no longer rejected based on key type.
- **Node 26 compatibility**: Fix fetch/dispatcher incompatibility and proxy initialization across model requests, console requests, uploads, and downloads.
- **API error passthrough**: Recognize nested business errors and preserve non-JSON error bodies and request IDs instead of treating error responses as successful results.

## [2.6.0] - 2026-10-27

### Added

- **Knowledge initialization**: Add `knowledge init` to upload a sample, create a knowledge base and retrieval service, and verify retrieval, with recovery and resource reuse.
- **Directory sync and file import**: Add `knowledge doc sync` and `knowledge doc import` for local directories and existing files.
- **Multimedia knowledge bases**: Support audio/video knowledge bases, parser configuration, streaming uploads, image-only search, and online search filters.
- **Agent capability discovery**: Add `--introspect` and the `bailian-knowledge` skill, with corresponding capabilities in Knowledge Studio CLI.

### Changed

- **Chat output**: Separate answers, phases, tools, sources, and usage in structured output; quiet mode emits only the final answer.
- **Knowledge-base creation**: Add billing notices, resource records, and cleanup guidance.

### Fixed

- Reject blank required inputs in knowledge commands.
- Report completed, unconfirmed, and unexecuted batches when chunk deletion fails.

## [2.5.1] - 2026-10-23

### Added

- **Console login**: Support `--no-browser` for manually opening the login URL and `--token-stdin` for importing and validating console credentials from standard input.
- **Agent attribution**: Support declaring the calling Agent, Skill name and version; undeclared callers remain unknown.

### Fixed

- **Login completion**: Handle fast browser callbacks reliably and report a timeout when no credentials are received.
- **Credential refresh**: Correct region selection and validate the retried request before saving refreshed credentials.

## [2.5.0] - 2026-10-20

### Added

- **Memory management** — Add node details, Skill memory export, and profile schema listing, inspection, updates and deletion; support rule-scoped recall, pro/lite search, skill metadata and profile-only extraction.
- **Personal memory Skill** — Add `bailian-memory` for consent-based personal memory, recall and user profile workflows.
- **DeepSeek Harness integrations** — Add the personal memory plugin with automatic recall, asynchronous curation and remember/forget tools; update the knowledge plugin for dsh 0.2.1 settings and isolated management credentials.

### Changed

- **Memory CLI migration (BREAKING)** — Memory commands now use a Workspace-specific endpoint. Configure `--workspace-id`, `BAILIAN_WORKSPACE_ID` or `workspace_id`; replace `--memory-library-id` with `--library-id` on commands that support it. Remove `--user-id` from `memory update` and `memory delete`; confirmed node deletion now requires `--yes`.
- **Memory writes (BREAKING)** — `memory add` now submits asynchronous extraction and waits up to 120 seconds by default. Use `--wait 0` for submission-only behavior. JSON consumers must handle `event_id` and `events`; a submission receipt is not proof of completed extraction.
- **Unified releases** — CLI, Knowledge Studio CLI and both dsh plugins now share one version and release workflow. The dsh knowledge plugin moves from its independent 0.1.x series to 2.5.0.

### Removed

- **Legacy knowledge retrieval (BREAKING)** — Remove `bl knowledge retrieve`, `kscli retrieve` and the `knowledgeRetrieve` command export. Migrate to `bl knowledge search` or `kscli search` using a retrieval service's `--agent-id`; old index-based arguments are not interchangeable.
- **Legacy Memory library API (BREAKING)** — Replace the exported `MemoryAddResponse` type with `MemoryAddAsyncResponse`; library consumers must adapt to the updated asynchronous request/response contracts.

### Fixed

- **Memory completion and input validation** — Empty event lists and missing event IDs no longer falsely confirm completion; polling obeys its deadline, partial failures return a non-zero exit code, and malformed JSON elements and attribute types are rejected before requests.
- **Search documentation** — Clarify that `--min-score` defaults to 0.3 and only applies to pro search; lite does not filter by this threshold.

### Security

- **Workspace endpoints** — Reject Workspace identifiers that could alter the destination host, preventing credentials from being sent to an unintended host.

## [2.4.0] - 2026-10-19

### Added

- **Managed Agent memory** — Manage Memory Stores, memory contents and historical versions, and mount memory into Sessions.
- **Workspace Webhooks** — Manage and test Webhooks, rotate signing secrets, and inspect delivery events.
- **Agent resource bindings** — Agent creation supports default Environment and Vault bindings and MCP market servers through `--environment`, `--vault` and `--mcp`.
- **Runtime environment variables** — Session creation, Session runs and Deployment creation accept repeatable `--environment_variables KEY=VALUE`.

## [2.3.3] - 2026-10-19

### Fixed

- **Binary CLI requests** — Fix model API requests failing in the binary CLI, including speech and video generation.
- **Request timeouts** — Fix long-running core API requests timing out before the configured `--timeout`; add streaming idle protection and release connections when streams end.
- **Windows console login** — Fix console login URLs losing query parameters when opening the browser on Windows.
- **Login guidance** — After console login or when running `bl auth status`, clearly indicate when a model API key is missing and show the commands needed to configure it.

## [2.3.2] - 2026-10-16

### Fixed

- **CLI update** — `bl update` now exits with a non-zero status when an upgrade fails or the latest version cannot be determined, allowing scripts and agents to detect the failure.

## [2.3.1] - 2026-10-16

### Fixed

- **Request timeout** — Requests configured with a timeout longer than 300 seconds are no longer interrupted by the default response-header timeout.

## [2.3.0] - 2026-10-14

### Added

- **Pi Agent integration** — Added support for Pi:
  - `bl config agent` adds `--agent pi` to configure Pi to use Bailian models.
  - `bl mcp connect` / `bl mcp disconnect` add `--agent pi` to register or remove Bailian MCP servers.

### Fixed

- **Global flag placement** — Use global flags before the complete command path, for example `bl --config token-plan auth status`; command-specific and credential flags must follow the path.
- **Parameter validation and messages** — Help and version queries validate supplied flags. Only explicitly declared flag names are accepted, and parsing errors support English and Chinese messages based on the configured language.
- **File upload timeout** — Use `--timeout` to set the transfer timeout when uploading local files to temporary OSS storage.

## [2.2.2] - 2026-10-14

### Added

- **Model compression lifecycle** — Added `bl finetune compress templates/create/list/get/watch/logs/cancel/delete` for quantizing supported full-parameter fine-tuned models, including dry-run previews, status polling, log retrieval, and safe deletion confirmation.
- **Pi agent support** — `bl config agent` and `bl mcp connect` / `bl mcp disconnect` now support Pi, writing its native configuration while preserving existing settings and redacting credentials in output.
- **Global flags before the command path** — Global flags such as `--config` can now precede the command (`bl --config token-plan auth status`) as well as follow it; both select the Profile for that invocation only, without changing `active_config`. Command-specific and credential flags must still follow the command path.
- **Decision model inference** — Added `bl decision` for TypeSafe System One requests against workspace-scoped endpoints, including `choice` / `noul` / `score` validation, JSON and text output, training-sample reuse, Beijing/Singapore routing, and dry-run previews.

### Changed

- **Decision dataset validation** — Aligned the `decision` schema with the current API: `state` may be a string, object, or array; `instructions` is optional; and question criteria now enforce API limits.
- **Stricter flag validation** — Only flags defined for a command are accepted. Unknown flags, missing values, and invalid values now return usage exit code 2 even when the invocation would otherwise show help, and parser errors follow the Profile language. A bare root or command-group invocation still shows help and returns 0. `--timeout` uses the same positive-finite rule on the command line and in resolved settings.

### Fixed

- **Temporary file upload timeout** — Uploads of local files to temporary OSS storage now honor `--timeout` instead of a fixed 120-second limit.

## [2.2.1] - 2026-10-12

### Fixed

- **Hermes agent config path** — `bl config agent --agent hermes` now writes to the location Hermes actually reads (`$HERMES_HOME/config.yaml`, or the platform-native default: `%LOCALAPPDATA%\hermes` on Windows, `~/.hermes` elsewhere) instead of always `~/.hermes/config.yaml`. Previously on Windows or with a custom `HERMES_HOME`, config landed where Hermes never read it and the change silently took no effect; agent detection could also falsely report Hermes as unconfigured.

## [2.2.0] - 2026-10-12

### Changed

- **Token Plan usage window** — `bl usage token-plan` now reports a single monthly quota (usage percentage and reset time) instead of the previous 5-hour and 1-week windows.

## [2.1.0] - 2026-09-28

### Added

- **Text fine-tuning parameters** — `bl finetune text create` now accepts job name, priority, LoRA, evaluation, checkpoint, dataset-split, and data-augmentation parameters. `bl finetune get` returns expanded job metadata and hyperparameters.

### Fixed

- **Windows Skill installation** — Handle legacy path limits and update installed Skills in place when running agents keep directories open.

### Internal

- Publish binaries before npm `latest` and ad-hoc sign macOS release binaries.

## [2.0.0] - 2026-09-22

### Added

- **Native MCP registration** — Added `bl mcp connect` and `bl mcp disconnect` to add or remove Bailian MCP servers in Agent-native configurations:
  - Supports `streamable-http` and SSE, targeting an individual Agent or all installed Agents with `--agent all`.
  - Supports Codex, Claude Code, Cursor, Qoder, Qoder Work, QwenWork, Qwen Code, Gemini, OpenCode, OpenClaw, DeepSeek Harness, ZCode, and WorkBuddy.
  - Never overwrites unmanaged entries and preserves registrations modified by users during removal.
- **Broader Skill delivery** — Skill installation and updates now support WorkBuddy, Trae CLI, and DeepSeek DSH through their global Skill directories.

### Fixed

- **Skill operation previews** — `bl skill init`, `add`, `update`, and `remove` now honor `--dry-run`, showing the planned Skills, Agents, and target paths without writing. Invalid requests retain the same failure status as real execution.
- **Safer Skill cleanup** — `bl skill remove` previews and executions now use the same managed-link discovery scope, recognize historical managed links, and recheck targets immediately before deletion to avoid removing changed or unmanaged content.

## [1.28.0] - 2026-09-20

### Added

- **Agent security commands** — `bl agents security overview` (protection overview for the last 24 hours) and `bl agents security alerts` (alert list with risk-level, asset-type, status, vendor, pagination and sorting filters). Both call the per-workspace AgentStudio host and honor the shared `text` / `json` / `--quiet` / `--dry-run` contract. The host is derived from `--workspace-id`, or overridden by `--base-url` / `DASHSCOPE_BASE_URL` / `auth login --base-url` pointed at a workspace or pre-release origin (e.g. `https://<workspace-id>.cn-beijing.maas.aliyuncs.com/api/v1/agentstudio`).

### Internal

- Add Agent security E2E coverage (help, missing-workspace usage error, dry-run host derivation and `--base-url` override, query-string filters, enum fast-fail) and generate the `bailian-cli` skill reference for the new `agents` group.

## [1.27.0] - 2026-09-18

### Added

- **Monitoring, logs, and alerts** — Added `bl monitor`, `bl log`, and `bl alert` command groups for model call statistics, failures, latency, token usage, audit and inference logs, traces, delivery configuration, and alert management.
- **Model discovery and code samples** — Added `bl model search` for relevance-ranked catalog search and `bl model code` for ready-to-run SDK examples.

### Changed

- **Model catalog** — `bl model list` now supports input/output modality filters, hides offline models by default, and can include them with `--include-deprecated`.

### Fixed

- **Speech voices** — `bl speech synthesize --list-voices` now supports the built-in voices and documentation links for `qwen-audio-3.0-tts-plus` and `qwen-audio-3.0-tts-flash`.
- **Unix binary distribution** — Added `.tar.gz` release assets and checksums for macOS and Linux, enabling installation without an `unzip` dependency while retaining `.zip` assets for compatibility.

## [1.26.0] - 2026-09-17

### Changed

- **Simplified authentication** — Console login is now the recommended default and can create an ordinary API key when needed. Existing ordinary API keys and Token Plan subscription keys use the same `bl auth login --api-key <API_KEY>` command.
- **Automatic API key validation and endpoint selection** — API keys are validated before being saved. The CLI automatically selects an available regional endpoint and applies the appropriate Token Plan configuration when applicable.

## [1.25.0] - 2026-09-14

### Added

- **Token Plan harness quota** — `bl token-plan harness-quota` shows Token Plan harness entitlement quota usage (Console auth), joining the harness list with issued entitlements to display used/total quota, usage ratio, and reset time; harnesses with a pending entitlement are listed as issuing.
- Filter the harness list with `--type official_tool|infrastructure`; render as a quota box or `--output json`.

## [1.24.0] - 2026-09-11

### Added

- Sandbox instance and template lifecycle commands, with automatic build polling and `--async` submission.
- `bl sandbox official-images` and template `--image` presets for Code Interpreter, Browser, and All-in-One.
- `bl sandbox file upload` uploads template mount files with `source=sandbox_template`; use the returned File ID in `mntConfig`.
- Sandbox supports shared `--base-url`, environment and Profile configuration, with workspace-based endpoint fallback.
- Dedicated `bailian-sandbox` Skill with command references and instance connection guidance.

### Fixed

- Preserve submitted `templateID` and `buildID` when template-build polling fails, so users can check the existing build before resubmitting.

### Security

- Sandbox REST calls use Bailian Bearer authentication without an E2B SDK or E2B API key. Connection credentials and dry-run environment values are redacted by default.

## [1.23.0] - 2026-09-10

### Added

- **Profile-level watermark control** — configure `watermark` with `bl config set --key watermark --value true|false` to control the default watermark behavior for image generation and editing, video generation and editing, and reference-to-video commands.
- **ASR accuracy controls** — `bl speech recognize` now supports instant hot words with `--vocabulary`, contextual word enhancement with `--context`, and reusable pre-built vocabularies with `--vocabulary-id` for supported ASR models.
- **Speech vocabulary management** — added `bl speech vocabulary create|list|get|update|delete` to manage reusable pre-built hot-word vocabularies.

## [1.22.0] - 2026-09-08

### Changed

- **Project initialization** — `managed-agent project init` now creates `./managed-agent` by default. Use `--project .` to initialize in place. **(BREAKING)**
- **Build confirmation** — `managed-agent project build` no longer requires confirmation and rejects `--yes`. Use `--dry-run` for a read-only preview; Publish still requires confirmation. **(BREAKING)**
- **Managed Agent SDK** — upgrade to `0.7.1`. Build automatically associates active Agent-local resources while preserving explicit bindings, Skill versions, and File mount paths. Ambiguous Environment or Vault selections are rejected before writing.

### Fixed

- **Project diagnostics** — provide actionable project-root guidance and surface the underlying Build validation error.
- **YAML initialization paths** — show the absolute YAML path in creation messages and existing-file errors.

### Internal

- Expand project initialization and Build regression coverage, and remove the obsolete Build confirmation flag from the local lifecycle E2E test.

## [1.21.0] - 2026-09-07

### Added

- **Managed Agent directory projects** — initialize, validate, build, and publish local projects with Agent-scoped resource configuration and resource examples.
- **Local project versions** — enable or disable snapshot versioning, list and preview history, and restore project files without Git.
- **Project Workbench** — edit resources, review changes, publish updates, and manage local versions in a browser.

### Changed

- **Playground version resolution** — check npm before launch, reuse matching local versions, and fetch the latest version when needed; retain explicit version and binary overrides.
- **Managed Agent SDK** — upgrade to `0.7.0` and consume project workspace and version services through SDK subpath exports.

## [1.20.0] - 2026-09-03

> Managed Agents now combines YAML-first infrastructure management with direct Bailian AgentStudio resource and runtime operations.

### Added

- **Managed Agent API commands** — added direct list, get, search, version, upload, download, run, pause, archive, event, and diagnostic operations for Agents, Environments, Skills, Vaults, Deployments, Sessions, and Files.
- **Scoped YAML-backed resource creation** — `agent create`, `environment create`, `skill create`, `vault create`, `vault credential create`, and `deployment create` update `agents.yaml` and apply only the target resource without unrelated drift blocking the operation.
- **Agent Skill attachment** — Agent creation supports existing custom or official Skill IDs as well as local Skill directories and ZIP archives.

### Changed

- **Bailian-only Managed Agent CLI** — `bl managed-agent` now targets the Bailian provider exclusively; provider-selection flags were removed and configurations containing other providers are rejected.
- **Runtime mutation confirmation** — Deployment run/pause/unpause, Session archive/delete, and File delete operations require explicit high-risk confirmation.

### Fixed

- **Managed Agent error reporting** — Apply and scoped-create failures preserve the underlying provider diagnostic instead of ending with only `Apply failed.`.

### Security

- Credentials are resolved in memory and removed from the process environment; Vault credential declarations reference environment variables without persisting plaintext secrets.

## [1.19.0] - 2026-09-01

### Added

- **`bl quota delete`** — clears all custom QPM/TPM rate limits for a model.

### Changed

- **High-risk operation confirmation** — high-risk commands show risk details in `--help` and Skill command references. Without `--yes`, the high-risk operation is not executed; JSON output returns exit code `7` with `error.type: "requires_confirmation"`. After confirmation, re-run with `--yes`; `--dry-run` does not require confirmation.

## [1.18.2] - 2026-09-01

### Changed

- **Confirmation before deleting or clearing resources** — `bl finetune delete`, `bl deploy delete`, `bl dataset delete`, and `bl quota update --delete` now ask for confirmation; pass `--yes` for non-interactive use.

### Fixed

- **Skill installation reliability** — `bl skill init` now retries transient network failures, and completed Skill updates are no longer reported as failed when backup cleanup is blocked.

## [1.18.1] - 2026-08-28

### Removed

- Removed API Key validation from `bl auth login`.

## [1.18.0] - 2026-08-27

### Added

- **Automatic Profile API Key fallback** — unsupported commands use the API Key and endpoint from `default` without requiring a Profile switch; explicit credentials still take priority.
- **Independent speech defaults** — Profiles support separate default models for TTS and ASR.
- **Wan3.0 file-to-video** — `bl video generate --file` accepts local files or URLs and validates incompatible inputs.

### Changed

- **Wan3.0 is now the default video model** — regular API Key text, image, and reference video tasks default to `wan3.0-video`, with first/last-frame and reference-audio support. Token Plan defaults remain unchanged.
- **Expanded Token Plan preset** — login adds speech defaults and missing capabilities while preserving existing user configuration.
- **Improved speech and Skill installation experience** — streaming synthesis defaults to PCM; installation docs add a Node 18-compatible fallback and clarify the Node.js and Git prerequisites.

## [1.17.1] - 2026-08-22

### Fixed

- **`knowledge create` now requires `--description`** — aligns with the server's required-description validation: the new `--description` flag is mandatory and its 1-500 character limit is checked locally before the request goes out. `bl knowledge create` / `kscli kb create` calls need to pass it.
- **`knowledge service update` warned about config fields the server itself returned** — updating the draft config through scalar flags such as `--policy` reads the full draft and merges before writing back; the draft's `user_system_prompt`, `anti_leak_prompt`, `refusal_prompt`, `credibility_prompt`, `session_file_parse_mode`, and `enable_thinking` / `enable_temperature` / `enable_credibility` / `enable_max_completion_tokens` were not recognized by the CLI, so every update printed a run of `unknown agent_config field passed through` warnings. The config itself was always written correctly; the spurious warnings are gone.

### Added

- **`bailian-web-search` routing skill** — `bl skill init` now also installs a dedicated web-search routing skill, so agents pick the right search entry point instead of guessing.
- **Knowledge Studio CLI command manual** — full `kscli` reference docs covering knowledge bases, documents, chunks, collections/categories, files, retrieval/Q&A services, and search/chat, with runnable examples for every command.

### Changed

- **Description flags explain what to write** — help text for the collection and service `--description` flags now states what the field is for (telling similar items apart in lists; for services, agents read it to pick the right one) rather than just repeating "required".
- **`knowledge retrieve --rerank-model` documents its precondition** — help now states that the target knowledge base must already have a rerank model configured, otherwise every value is rejected.

## [1.17.0] - 2026-08-18

### Added

- **Native Bailian Managed Agent Deployments** — `deployments` declared in `agents.yaml` now materialize as native AgentStudio resources, with server-side cron schedules, local file resource uploads, archival through `destroy`, and migration of legacy emulated state on the next `apply`.
- **Bilingual CLI experience** — Set `language` to `en-US` or `zh-CN` through `bl config set` or Config UI to switch CLI Help, Quick Start, command examples, and Config UI between English and Chinese. The selected language follows the active config.

### Fixed

- **Free Tier Auto-Stop controls** — `bl usage freetier --off` can now disable Auto-Stop even when free quota remains; status rendering reflects the actual switch state, and filtered model queries avoid server-side batch-limit failures.

## [1.16.0] - 2026-08-17

> Full knowledge-base lifecycle management arrives in the CLI: create and configure knowledge bases, upload documents, tune chunks, and deploy retrieval/Q&A services — all from `bl knowledge` and `kscli`.

### Added

- **Knowledge base management** — `bl knowledge create` / `list` / `info` / `update` / `delete` manage knowledge bases end to end; `bl knowledge stats` reports document counts and usage over a past time range.
- **Document management** — `bl knowledge doc upload` uploads local files or whole directories (recursive scan, skips unsupported formats and tool directories like `node_modules`); `doc list` / `status` / `tag` / `delete` cover the rest of the document lifecycle, and `doc import-oss` imports documents from OSS.
- **Retrieval / Q&A service management** — `bl knowledge service list` / `get` / `create` / `update` / `deploy` / `delete` / `copy` manage retrieval and Q&A service configurations, including deploying a draft to a published version.
- **Chunk management** — `bl knowledge chunk add` / `list` / `update` / `delete` inspect and fine-tune document chunks.
- **Data-center management** — `bl knowledge category list` / `add` / `delete`, `bl knowledge file list` / `get` / `delete`, and `bl knowledge collection create` / `get` manage categories, raw files, and data collections.
- **Service version selection for retrieval and chat** — `bl knowledge search` and `bl knowledge chat` accept `--agent-version` to call the beta (draft) config for debugging or a specific published version.
- **`kscli` parity** — all new knowledge commands are also available in Knowledge Studio CLI under shorter paths, e.g. `kscli kb list`, `kscli doc upload`, `kscli service deploy`.

### Removed

- **`bl knowledge search --query-history` removed** — the parameter never took effect; use `bl knowledge chat` with `--message` history for multi-turn scenarios.

### Internal

- Requests now carry a static OpenAPI source identification header for backend channel attribution.
- Added knowledge-base E2E suites, including five user-journey scenarios covering cold start, content ops, chunk tuning, service tuning, and the data plane.

## [1.15.1] - 2026-08-17

### Added

- **Model permission management** — `bl permission list` shows per-model inference / fine-tune / deploy grants; `bl permission grant` and `bl permission revoke` manage them, with `--all` to one-key grant inference for every model in the workspace (including future ones).

### Changed

- **`bl quota request` renamed to `bl quota update`** — set per-model QPM/TPM via `--rpm`/`--tpm` and clear custom limits with the new `--delete`; omitted fields keep their current values, and the old `quota request` path keeps working as an alias.
- **`bl quota list` reworked** — now reads the model-limits API and shows per-model and workspace-level request/usage limits plus async queue/concurrency limits in a single table.
- **`bl model list` no longer requires Console login** — the model catalog and `--enrich` parameter-schema endpoints are public.
- **`bl skill init` output simplified** — per-skill status is now `success`/`failed` (previously `installed`) with an aggregate `success`/`partial`/`failed` result; the `publishedAt` and `agents` fields were removed.

## [1.15.0] - 2026-08-14

### Added

- **Responses API for `bl text chat`** — Use `--api responses` to call the DashScope Responses API with streaming, tool definitions, and structured JSON output; Chat Completions remains the default.
- **Subscription plan usage views** — `bl usage token-plan` displays 5-hour and weekly quota usage, while `bl usage coding-plan` displays 5-hour, weekly, and monthly usage; both support text and JSON output.
- **Authentication requirements in command help** — Help output now states whether a command requires an API Key, Console login, or Alibaba Cloud OpenAPI credentials.

### Changed

- **Broader speech-recognition model support** — `bl speech recognize` now routes asynchronous file-transcription and synchronous Flash ASR models to the appropriate DashScope APIs, with clear guidance for unsupported realtime models.
- **MCP transport compatibility** — MCP commands now fall back from Streamable HTTP to classic SSE for compatible Bailian and custom endpoints.

### Fixed

- Binary updates now refresh installed Agent Skills after a successful CLI upgrade.
- Fixed unavailable Token Plan quota values and missing reset times.
- Fixed Qwen3 file-transcription result handling so waiting mode and `--out` work correctly.
- Fixed MCP SSE chunk parsing, header timeouts, abort cleanup, and fallback status matching.
- Network failures in JSON output now preserve the errno value in `cause.code`.

## [1.14.3] - 2026-08-12

### Fixed

- **Free-tier quota compatibility** — `bl usage free` and `bl usage freetier` now use the current Bailian Commerce console APIs for quota queries, activation, and deactivation, with consistent asynchronous-task polling.

## [1.14.2] - 2026-08-07

### Added

- **`bl skill init`** — Install all first-party `bailian-*` skills into detected local AI Agents in one step.

### Changed

- **Skill command interface** — Skill management commands now default to JSON output for Agent workflows; `bl skill add` and `bl skill update` use explicit `--all` and `--name` selectors.

## [1.14.1] - 2026-08-05

### Added

- **Focused Bailian Skills** — `npx skills add modelstudioai/cli --all -g` now installs dedicated skills for media generation, fine-tuning, Managed Agent, and shared execution rules, improving task routing while reducing irrelevant context.

### Changed

- **Default image model upgraded to Qwen-Image 3.0** — image generation, image editing, pipelines, the config UI, and related documentation now default to `qwen-image-3.0` for API Key users.
- **Broader coding-agent compatibility** — Skill installation and updates now detect more coding agents, preserve existing installation links, and automatically backfill skills into newly detected agents.

## [1.14.0] - 2026-08-04

### Added

- **Standalone installation without Node.js** — binary packages are available for macOS on Apple Silicon and Intel, Linux x64, and Windows x64; npm installation remains supported.
- **Exact-version updates** — binary and npm installations can use `bl update --to <version>` to update or switch to a specified version.

### Changed

- **Binary self-updates** — binary installations now check and download updates through a dedicated release channel. `bl update` no longer replaces the running executable, and the next invocation automatically uses the new version.

## [1.13.1] - 2026-08-03

### Changed

- **Default text model upgraded to Qwen3.8-Max** — `bl text chat`, pipelines, API key validation, the config UI, and Managed Agent init templates now default to `qwen3.8-max`; Token Plan also moves from the preview model to the stable release.

## [1.13.0] - 2026-07-30

### Added

- **`bl config ui` Skills / MCP / Agents / Assets inventory** — browse installed skills, MCP servers, coding agents, and generated assets in the local Web UI with click-to-open detail drawers:
  - Skills: render `SKILL.md` as Markdown (GFM tables supported), show local vs remote origin badges, and install a skill by uploading a `.zip` archive into any supported agent's skills root.
  - MCP: view and edit JSON configuration with secret masking and mask-preserving writes; create, update, and delete MCP entries across Claude Code, Qwen Code, OpenCode, Cursor, Windsurf, Gemini, Qoder Work, OpenClaw, and Claude Desktop.
  - Agents: quick-launch coding agents directly from the UI (gated on the CLI binary being on PATH).
  - Assets: categorized, time-sorted browser with preview, open-locally, and delete.
- **Model catalog suggestion chips** — per-category model names surfaced as click-to-fill chips under each `default_*_model` field in the config UI.
- **Profiles tile grid** — profiles displayed as a tile grid with an add-tile and a design-consistent new-profile modal.

### Changed

- Config UI layout: collapsible grouped sidebar with icons and persistent state, responsive breakpoint, wider main area, sticky view headers, and right-side drawers for editing.

### Fixed

- Symlinked skill directories are now correctly identified as an installed source.
- Config file detection now supports environment-variable-based paths and legacy configuration schemes.

## [1.12.0] - 2026-07-28

### Added

- **`bl config agent --key` / `--region`** — run commands generated by the Model Studio web console as-is: `--key` accepts the console's encoded API key and decodes it locally (use instead of `--api-key`), and `--region` derives the Token Plan endpoint from a region name (use instead of `--base-url`).
- **`bl config agent --context-window`** — set the context window written to the OpenClaw configuration (default 256000).
- **`bl config agent --wire-api`** — choose the wire protocol written to the Codex configuration; `chat` is kept for legacy Codex 0.80.0 and earlier (a warning is shown).

### Changed

- `bl config agent` for Codex now writes `wire_api = "responses"` by default, matching current Codex releases that no longer accept `chat`.
- `bl config agent` for Qwen Code now writes the `DASHSCOPE_API_KEY` environment variable instead of `BAILIAN_CLI_API_KEY`.

### Fixed

- `bl config agent` configurations now match each agent's official format: Claude Code honors `CLAUDE_CONFIG_DIR` and removes a stale `ANTHROPIC_API_KEY`; Qwen Code uses the v3 settings schema and writes credentials so a system-level `OPENAI_API_KEY` no longer takes precedence; OpenCode accepts JSONC config files (comments and trailing commas); OpenClaw registers the primary model in the model allowlist with complete cost metadata; Hermes uses the official flat `model.*` layout; Codex writes the official `env_key` with an `auth.json` fallback.
- `bl config agent` now preserves existing user configuration when writing: it merges instead of overwriting, avoids duplicate provider entries, and keeps custom display names.

## [1.11.2] - 2026-07-28

### Changed

- MCP tools and WebSearch now provide activation guidance and direct marketplace links when Bailian reports that the corresponding service is not activated. WebSearch also guides users with legacy SSE connections to reactivate the service using Streamable HTTP.

### Fixed

- Fixed text chat and API Key validation compatibility failures caused by sending unsupported `enable_thinking` values. Text chat now sends the parameter only when thinking is explicitly enabled, while validation uses a compatible model without sending it.

## [1.11.1] - 2026-07-28

### Added

- `bl image edit` now supports `--function` for specifying edit operations with Wanx image-edit models such as `wanx2.1-imageedit`.

### Fixed

- Fixed image generation and editing failures and incorrect size parameters for some image models, improving compatibility with Qwen-Image, Wan/Wanx, Z-Image, and dated `wanx-v1` variants.

## [1.11.0] - 2026-07-28

### Added

- **`bl managed-agent`** — declaratively manage Managed Agent infrastructure through a unified CLI. The Bailian provider connects to AgentStudio, with Claude, Qoder, and Ark providers also supported:
  - `init` / `validate` / `plan` / `apply` / `destroy` — initialize and validate `agents.yaml`, preview and apply resource changes, and destroy managed resources.
  - `state list` / `state show` / `state rm` / `state import` — inspect and manage local resource state, including adopting an existing remote resource or removing it from local state without destroying it remotely.
  - `session create` / `session list` / `session get` / `session delete` / `session run` / `session send` / `session events` — manage the full session lifecycle with streaming responses and structured `--output json` output.
  - `skill-list` — browse custom and official skills; use `--source all` to return both catalogs in one call.

### Changed

- Model Base URLs are now normalized to the URL origin; paths, query parameters, and fragments supplied in the Base URL are no longer included when constructing API request paths.

### Fixed

- The installation guide no longer recommends the removed `--non-interactive` flag and now documents explicit required arguments, `--output json`, and `NO_COLOR=1` for non-interactive environments.

## [1.10.1] - 2026-07-22

### Changed

- Token Plan defaults now use the current text, image, and dedicated text-to-video, image-to-video, and reference-to-video models.
- The Bailian CLI Skill now distinguishes Bailian-specific tasks from ordinary host-agent work more accurately and avoids repeated consent prompts within an approved workflow.
- Published CLI packages now support Node.js 18.17 and later, lowering the previous minimum requirement from Node.js 22.12.

### Fixed

- Token Plan now handles local images correctly for image editing, image-to-video, reference-to-video, and vision understanding without requiring a separately hosted URL.

## [1.10.0] - 2026-07-19

### Added

- **`bl config agent`** — configure Claude Code, Qwen Code, OpenCode, OpenClaw, Hermes Agent, or Codex to use DashScope in one command.

### Changed

- The Bailian CLI Skill now routes only matching Bailian and multimodal tasks to `bl`, and asks for consent before provider-neutral remote or billable calls.

### Fixed

- Full `bl auth logout` now clears the model Base URL so later logins cannot inherit a stale custom or Token Plan endpoint.

## [1.9.0] - 2026-07-17

### Added

- **Token Plan support** — log in and call supported models directly without manually configuring the endpoint.
- **Named Config Profiles** — create, switch, and manage isolated configurations; logging in to a named Profile activates it automatically.
- **Console Access Token automation** — generate and automatically refresh Console Access Tokens.
- **`bl workspace init`** — initialize a Bailian workspace and activate the required services in one workflow.

### Fixed

- Improved configuration safety and consistency, including secret masking and preservation of custom configuration fields.

## [1.8.3] - 2026-07-16

### Fixed

- Fixed `bl text chat --messages-file -` failing on Windows by treating standard input as a `/dev/stdin` file path; piped JSON messages are now read from standard input correctly. (#103)

## [1.8.2] - 2026-07-15

### Changed

- `bl model list` now defaults to JSON output; pass `--output text` for the table view.

### Fixed

- `bl model list --enrich` now returns each model's input parameter schema (predictConfig); it was previously always empty because the console gateway response envelope was not unwrapped.

## [1.8.1] - 2026-07-14

### Changed

- Expanded the Command Pack allowlist to accept an additional internal command extension.

## [1.8.0] - 2026-07-13

### Added

- **`bl model list`** — browse the Bailian model marketplace: list model families or show full details for a single family (`--model`), with filters for provider, capability, feature, and context-window, pagination (`--page` / `--page-size`), pricing, and `--enrich` for richer metadata.
- **`bl usage summary`** — a unified usage view combining free-tier quota and a recent usage overview; `--days` sets the overview window (default 7).
- **Command Pack host support** — added support for allowlisted internal command extensions.
- **Audio & image fine-tuning** — `bl finetune audio create` (CosyVoice TTS) and `bl finetune image create` (Wan image generation) join the existing text flow. `bl finetune image create` supports `--generation-type t2i|i2i` to select text-to-image or image-to-image training.
- **Audio & image deployment** — `bl deploy audio create` and `bl deploy image create` deploy fine-tuned TTS and image models as endpoints.
- **Multimodal dataset validation** — `bl dataset upload` and `bl dataset validate` now accept `.zip` archives with `tts` and `image` schemas, validate referenced media files, and allow image archives up to 1 GB.

### Changed

- **Fine-tune and deploy commands are now split by modality (BREAKING)**: `bl finetune create` → `bl finetune text create`, and `bl deploy create` → `bl deploy text create`. Update any scripts that use the old paths.
- **Deployment option renamed (BREAKING)**: `--template-id` → `--deploy-spec` on deployment creation commands.
- **Fine-tune status exit behavior changed (BREAKING)**: `bl finetune watch` no longer reserves exit code 3 for running jobs. Running and succeeded jobs return 0; failed and canceled jobs use normal CLI errors.
- `bl deploy audio create` now defaults to `--plan mu` (model-unit billing, per the CosyVoice deployment contract); text and image continue to default to `lora`.
- `bl finetune audio create` now validates CosyVoice training data: audio files must be `.wav`, each `wav_fn` must start with `train/`, and exactly one training file is accepted.
- `bl quota list` and `bl quota check` now report real RPM/TPM usage against limits, adding `RPM Left` / `TPM Left` columns with remaining-quota progress bars sourced from monitoring data.
- `bl usage free` output now shares its rendering with `bl usage summary` for consistent free-tier tables.
- `bl advisor recommend` no longer depends on a dedicated intent-detection model to analyze your request.

### Removed

- **Removed the `tongyi-intent-detect-v3` integration (BREAKING)** used by `bl advisor recommend`, along with the `intent_detect_base_url` config field and the `DASHSCOPE_INTENT_DETECT_BASE_URL` environment variable.

### Fixed

- Skill command-reference generation now reads product command maps directly from source and produces stable formatting during release checks.

## [1.7.0] - 2026-07-09

### Added

- `bl auth login --open-api` now stores Alibaba Cloud OpenAPI AK/SK credentials for Token Plan commands; `bl auth status` reports API key, console, and OpenAPI credential state separately, and `bl auth logout --open-api` clears only OpenAPI credentials.
- `kscli` help and examples now render as Knowledge Studio paths such as `kscli search`, `kscli chat`, and `kscli retrieve`, matching the standalone CLI.

### Changed

- Token Plan commands now use the shared OpenAPI AK/SK credential flow, including persisted credentials and `ALIBABA_CLOUD_ACCESS_KEY_ID` / `ALIBABA_CLOUD_ACCESS_KEY_SECRET` environment variables.
- Auth flags are now scoped to the commands that can use them. Passing model, console, or OpenAPI credential flags to the wrong command now reports an unknown flag instead of being accepted and ignored.
- Help and command reference output now show only the flags that apply to each command's auth mode, making model, console, and OpenAPI credentials easier to distinguish.
- Missing required flags now return usage errors with exit code 2 instead of opening interactive prompts or printing help with exit code 0.
- Image, video, and speech task commands now use `--async` consistently for returning task IDs without waiting; `--concurrent` is shown only on commands that support parallel requests.
- Default command output is text unless `--output json`, `DASHSCOPE_OUTPUT=json`, or config explicitly requests JSON.
- Update checks are throttled to once per day and can surface in non-TTY/agent runs.
- Proxy setup now reads uppercase `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` only; lowercase proxy environment variables are ignored.
- `bl auth login` no longer prints the onboarding quick start block after a successful login.

### Removed

- Deprecated AK/SK authentication for `bl knowledge retrieve`; use DashScope API key auth for knowledge commands.
- Removed `--no-color`, `--non-interactive`, and `--no-wait`. Use `NO_COLOR=1` for plain output and `--async` for task submission without waiting.
- Removed `--yes` and interactive confirmation prompts from delete/logout commands; use `--dry-run` to preview before running destructive operations.

### Fixed

- Credential-gated `--dry-run` paths now skip auth preflight so commands such as Token Plan can print request details without configured credentials.
- `--verbose` model requests again print request method, URL, auth source, and response status details.

## [1.6.1] - 2026-07-03

### Changed

- `bl vision describe` examples and skill reference now use `qwen3-vl-plus` instead of the legacy `qwen-vl-plus` model id, matching the command's default model.

## [1.6.0] - 2026-07-02

### Added

- `bl knowledge search` — semantic search across knowledge bases using the new workspace-based RAG API. Supports `--query`, `--agent-id`, `--workspace-id`, `--image` (multimodal retrieval, repeatable), and `--query-history` (JSON conversation context for multi-turn query rewriting).
- `bl knowledge chat` — knowledge-base Q&A with SSE streaming. Supports `--message` (repeatable, with `role:content` prefix for multi-turn history), `--agent-id`, `--workspace-id`, and `--image` (multimodal). Displays real-time progress with step-change labels (retrieval, planning, generation) in interactive mode.
- `bailian-cli-core` gains new types and endpoints for the workspace-based knowledge API: `KnowledgeSearchRequest` / `KnowledgeSearchResponse`, `KnowledgeChatRequest` / `KnowledgeChatStreamChunk` / `KnowledgeChatMessage` / `KnowledgeChatContentPart`, and `knowledgeSearchEndpoint` / `knowledgeChatEndpoint`.
- `kscli` now ships `search` and `chat` commands alongside the existing `retrieve`.

### Changed

- `bl knowledge retrieve` is now marked as deprecated in its description; use `bl knowledge search` instead.
- `kscli` README (EN + ZH) updated to feature `search` and `chat` as the primary commands, with `retrieve` marked deprecated.

## [1.5.0] - 2026-07-01

### Added

- Model fine-tuning — `bl finetune`: create, list, get, watch, and cancel jobs; fetch training logs; list checkpoints; export a checkpoint as a deployable model; and query training capability (by model or by training type). Supports `sft`, `sft-lora`, `dpo`, `dpo-lora`, and `cpt` training types.
- Model deployment — `bl deploy`: create, list, get, update (rate limits), scale, and delete deployments; list deployable models and plans.
- Dataset management — `bl dataset`: upload, list, get, and delete dataset files, plus `bl dataset validate` to check a local `.jsonl` before uploading (ChatML / DPO / CPT formats).
- Token Plan management — `bl token-plan`: list subscription seats, add members, batch-assign seats, and create a per-seat API key.
- Automatic update check: after a command finishes, the CLI checks npm for a newer release (throttled) and shows an `Update available` hint; a major stable-version gap upgrades itself automatically. Skipped with `--quiet` or when running `bl update`.
- Composable packages: `bailian-cli-runtime` (CLI framework) and `bailian-cli-commands` (command library) are now published alongside `bailian-cli-core`, and a new sibling CLI `knowledge-studio-cli` (`kscli`) ships on top of them. `bl` behavior is unchanged.

### Removed

- `bl config export-schema` (exported CLI commands as Anthropic/OpenAI-compatible JSON tool schemas) has been removed.

### Fixed

- Console gateway commands (`bl console call`, etc.) now surface a readable message when the gateway returns a non-string `errorCode`, instead of `[object Object]`.

## [1.4.2] - 2026-06-24

### Added

- `bl omni --list-voices` prints the built-in output voices (ID, name, description, language) and exits without needing an API key. The built-in voice table is expanded from 6 to 17 voices, including dialect voices such as Dylan, Sunny, and Kiki.

### Changed

- `bl omni` default `--voice` is now `Tina` (previously `Cherry`). The `--voice` help points at `--list-voices` instead of listing every option inline.
- `bl speech synthesize --list-voices` and its missing-`--voice` hint now include a link to the official CosyVoice voice documentation.
- Agent skill setup guidance now covers console site selection (`--console-site domestic` / `international`) for console login and gateway commands.

### Fixed

- `bl speech synthesize` corrects the `cosyvoice-v3-flash` built-in voice ID from `longanhuan` to `longanhuan_v3`.

## [1.4.1] - 2026-06-22

### Changed

- Video generation now defaults to the upgraded HappyHorse 1.1 model for better quality. The 1.0 models are still available via `--model`.
- `bl update` now keeps the agent skill in sync across all your agent apps (Claude Code, Cursor, etc.), and refreshes it even when the CLI is already up to date.

## [1.4.0] - 2026-06-17

### Added

- Console gateway now supports multiple regions and sites: `cn-beijing` and `ap-southeast-1`, each with domestic and international variants, plus `switchAgent` for delegated access.
- New global flags `--console-region`, `--console-site`, and `--console-switch-agent`; `bl console call` also gains `--site` and `--switch-agent`.
- `bl auth login --base-url <url>` to specify the base URL when logging in with an API key.
- `bl omni` gains a `--voice` option (Chelsie, Cherry, Ethan, Serena, Sunny, Tina; default Cherry).

### Changed

- All user-facing CLI text is now standardized to English.
- `bl advisor recommend` internal intent/ranking model upgraded from `qwen-turbo` to `qwen-flash`.
- Cleaner JSON output for `usage`, `quota`, and `workspace` commands.
- `base_url` from the config file now takes priority over the `DASHSCOPE_BASE_URL` environment variable.
- `bl config show` now displays all fields from `config.json`, with sensitive values masked.

### Removed

- The legacy `region` config field and its related options.
- Invalid leftover code for the removed `model list` command.

### Fixed

- When the console session is not logged in or has expired, the CLI now shows a clear sign-in prompt instead of a generic gateway error.
- Corrected `--resolution` / `--ratio` / `--duration` flag descriptions for `bl video` commands.

## [1.3.3] - 2026-06-16

### Changed

- `bl knowledge retrieve --help` now clearly indicates that `--api-key` is the recommended authentication method; AK/SK flags are explicitly marked as deprecated with guidance to use `--api-key` instead.

### Added

- `notes` field for command definitions — commands can now include contextual notes (auth requirements, deprecation notices, etc.) that are displayed in both `--help` output and the generated reference docs.

## [1.3.2] - 2026-06-12

### Fixed

- Fixed `bl omni --audio` always returning HTTP 400 (#54); audio inputs are now understood correctly.

## [1.3.1] - 2026-06-12

### Fixed

- `bl` now honors `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` environment variables (#35). Node's built-in `fetch` (undici) ignores proxy env vars by default, causing `ECONNRESET` for users behind a VPN or corporate proxy. A global proxy dispatcher is now installed at startup when these variables are set, and the `ECONNRESET` error hint points to `export HTTPS_PROXY=http://127.0.0.1:<port>`.

## [1.3.0] - 2026-06-10

### Added

- `bl knowledge retrieve` now supports API-Key authentication (DashScope gateway), in addition to AK/SK. API-Key is auto-detected and preferred when available.
- New retrieval options: `--dense-similarity-top-k`, `--sparse-similarity-top-k`, `--rerank-model`, `--rerank-mode`, `--rerank-instruct` — supported on both API-Key and AK/SK paths.
- `DashScopeKnowledgeRetrieveRequest` / `DashScopeKnowledgeRetrieveResponse` types and `knowledgeRetrieveEndpoint` added to `bailian-cli-core`.
- Comprehensive E2E tests for knowledge retrieve covering both auth paths, dry-run, rerank flags, and error cases.

- `bl usage` command group:
  - `bl usage free` — query free-tier quota for all models (or a specific model with `--model`).
  - `bl usage freetier` — enable (`--on`) or disable (`--off`) auto-stop for free-tier models.
  - `bl usage stats` — query model usage statistics (requires `--workspace-id`).
- `bl quota` command group:
  - `bl quota list` — view model RPM/TPM rate limits (filter with `--model`, show all with `--all`).
  - `bl quota check` — check current RPM/TPM usage against rate limits.
  - `bl quota history` — view quota change history with pagination.
  - `bl quota request` — request a temporary quota increase for a model.
- `bl workspace list` — list all workspaces with region and endpoint details.

### Changed

- Credential resolution priority: explicit API-Key → explicit AK/SK flags → auto-detected API-Key → fallback AK/SK from config/env.
- `--workspace-id` is now only required for AK/SK auth, no longer mandatory for API-Key mode.
- `--top-k` deprecated in favor of `--rerank-top-n`; emits a warning and maps to `--rerank-top-n` when used.
- `--access-key-id` / `--access-key-secret` flags marked as deprecated (API-Key is recommended).
- API Key and console links updated to direct key management pages across all docs.

### Fixed

- `--rerank` flag in AK/SK path now correctly sets `EnableReranking` instead of the non-functional `Rerank: true` boolean.

## [1.2.1] - 2026-06-09

### Changed

- Skill install command updated from `npx skills add modelstudioai/skills` to `npx skills add modelstudioai/cli --all -g` across all READMEs and docs.
- `bl update` now automatically updates the `bailian-cli` agent skill after CLI upgrade.
- Renamed `README_CN.md` to `README.zh.md` (ISO 639 convention) across the entire repo.

### Added

- Official skill (`skills/bailian-cli/`) now ships in this repository with pre-commit auto-generation of reference docs and SKILL.md version sync.
- Bilingual READMEs (EN + CN) for the `bailian-cli` skill.

## [1.2.0] - 2026-06-05

### Added

- `bl mcp` command group: `bl mcp list` to list MCP servers, `bl mcp tools <server>` to inspect available tools, and `bl mcp call <server>.<tool>` to invoke a tool with `--arg k=v` or `--json`.
- `bl advisor recommend` — describe your task in natural language and get intelligent model recommendations ranked by fit, with context-window, pricing, and capability details.

### Fixed

- Image/video watermark was always on regardless of config; now respects `bl config set watermark false`.
- Paired flags (e.g. `--watermark` / `--no-watermark`) are properly mutually exclusive.
- Null-value flag validation no longer crashes on missing optional arguments.
- **Security**: credentials no longer leak to on-disk logs; file permissions tightened.
- **Security**: `base_url` / `console_gateway_url` validated as real HTTP(S) URLs.
- **Security**: script/JS `code` fields require a string literal (blocks untrusted-code RCE).
- **Security**: URL path segments are percent-encoded; SSE buffer is bounded.
- **Security**: pipeline planning, pointer traversal, and concurrency hardened.
- MCP commands now handle auth _after_ arg validation and dry-run checks.

### Changed

- Flag default-value text is now unified and de-duplicated across all commands.
- Illegal/unknown flag names surface a clear error instead of silently ignoring.

## [1.1.3] - 2026-06-02

### Added

- `bl auth login --console` now also obtains and saves a DashScope API key when none is configured, so a single browser login covers both OAuth and API-key setup.

### Changed

- API-key validation is more resilient: retries on transient network / 401 / 5xx errors and caps each attempt at 30s.

## [1.1.2] - 2026-05-29

### Changed

- Default vision model upgraded from `qwen-vl` to `qwen3-vl-plus` for stronger visual reasoning and chart/document parsing.

### Fixed

- TypeScript / lint issues surfaced after the 1.1.0 open-source cut.

## [1.1.1] - 2026-05-29

Documentation-only release. No CLI or SDK behavior changes.

### Added

- `INSTALL.md` with AI-Agent-driven installation instructions.

### Changed

- README cross-links between root and `packages/cli` are now in sync; CN README aligned with EN.
- Removed unpkg links from README in favor of canonical sources.
- `tools/release.mjs` now asserts root and `packages/cli` READMEs stay in sync before publishing.

### Fixed

- `tools/release.mjs check` now builds packages before running type checks, so `bailian-cli-core` resolves correctly from a clean checkout (previously cascaded into ~80 spurious TS errors).

## [1.1.0] - 2026-05-28

Initial public release on GitHub. The CLI was previously developed internally; this is the first version published as open source under Apache-2.0.

### Added

Out-of-the-box capabilities your AI agent can compose across complex tasks:

**Model services**

| Capability           | Default                     | Description                                                                                     |
| -------------------- | --------------------------- | ----------------------------------------------------------------------------------------------- |
| Text generation      | `qwen3.7-max`               | Flagship Max model for the agent era — strong at coding, office work, and long-horizon autonomy |
| Speech synthesis     | `cosyvoice-v3-flash`        | Multi-voice real-time streaming TTS with enhanced naturalness/emotion; clone from 5–20s samples |
| Speech recognition   | `fun-asr`                   | 7 Chinese dialects + 20+ Mandarin accents; covers 30 languages                                  |
| Image generation     | `qwen-image-2.0`            | Fused generation & editing, pro text rendering, photorealism, strong semantic adherence         |
| Image editing        | `qwen-image-2.0`            | Smart editing with multi-image composition                                                      |
| Image-to-video       | `happyhorse-1.0-i2v`        | Faithful text-semantic interpretation, smooth high-quality output                               |
| Text-to-video        | `happyhorse-1.0-t2v`        | Vivid motion reproduction with rich detail                                                      |
| Reference-to-video   | `happyhorse-1.0-r2v`        | Up to 9 reference images; stable subject & scene preservation                                   |
| Video editing        | `happyhorse-1.0-video-edit` | Natural-language video editing, up to 5 reference images                                        |
| Vision understanding | `qwen-vl`                   | Long-form video analysis, chart/document parsing, visual reasoning, multilingual OCR            |

**Application data**

| Capability     | Default                       | Description                                                  |
| -------------- | ----------------------------- | ------------------------------------------------------------ |
| Knowledge base | Aliyun Model Studio Knowledge | Multimodal RAG CRUD and retrieval; requires AccessKey        |
| Memory         | Aliyun Model Studio Memory    | Cross-session persistence for personalized coherent dialogue |

**Application building**

| Capability     | Default          | Description                    |
| -------------- | ---------------- | ------------------------------ |
| Workflow calls | Workflow service | Invoke published workflow apps |
| Agent calls    | Agent service    | Invoke published agent apps    |

**Tools**

| Capability       | Default                                | Description                                                                   |
| ---------------- | -------------------------------------- | ----------------------------------------------------------------------------- |
| Web search       | `bailian_web_search`                   | Real-time internet retrieval for accuracy and freshness                       |
| Temp file upload | Temp upload service                    | Free temp storage; upload local files for URLs (48-hour validity)             |
| Free-quota query | Quota query                            | Check available free-tier quota by model id                                   |
| API reference    | Aliyun Model Studio API reference docs | Auto-integrate Aliyun Model Studio model and app capability APIs during build |
