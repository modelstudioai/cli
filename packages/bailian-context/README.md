# `bailian-context` (`pctx`)

Local-First Personal Agent Context engine in `modelstudioai/cli` (`packages/bailian-context`).

- **CLI command**: `pctx`
- **Local data home**: `~/.bailian-context/` (override with `PCTX_HOME`)
- **Visibility scopes**: `"default"` (normal syncable personal context) vs `"private"` (hidden from coding/external host profiles; strictly local-only by default, with optional opt-in cloud sync via `pctx setup --sync-private true --include-private true`)
- **Design & Spec**: [`docs/context/design.md`](../../docs/context/design.md) · [`docs/context/spec.md`](../../docs/context/spec.md) · [`docs/context/plan.md`](../../docs/context/plan.md)

## pctx usage · 用量查询

Only pctx-initiated operations appear in the local ledger. Independent CLI tools, external SDKs and host model calls are outside its scope.

只统计 pctx 发起的操作及其后台任务。独立运行的 bl、kscli、外部 SDK 和宿主模型不采集，无须安装采集器。代理只在执行端记一次，重试、轮询和实际发送分别显示。查询用量本身不增加调用数。服务未返回的 token 显示未知。历史日志不回填为用量。

```bash
pctx usage summary --kind all --tz Asia/Shanghai
pctx usage list --kind model --model qwen-plus --purpose split --limit 20 --json
pctx usage list --kind memory --operation search --view attempt --json
pctx usage list --kind knowledge --view command --command pctx.kb.sync --json
```

日期窗口使用 `--from`（含）和 `--to`（不含）。用 `--cursor` 继续翻页，用 `pctx usage show <id> --snapshot <snapshot>` 查看同一快照的逻辑操作。查询发送或命令详情时带上原 `--view`。参见 [V3 隔离验收与统计口径](docs/v3-acceptance.md)。

## Quick Start

```bash
# 1. Initialize ~/.bailian-context/
pctx init

# 2. (Optional) Configure Bailian credentials & provision cloud Memory + Knowledge suites
# Auth fallback priority: ~/.bailian-context/config.json -> env -> ~/.bailian/config.json (active_config)
pctx setup --import-bl --show
pctx cloud init --type all

# Manual credential or cloud resource ID overrides are also supported:
pctx setup --api-key <key> --workspace-id <ws> --library-id <lib> --index-id <idx> --agent-id <agent>

# 3. Install connectors (Skill + Lifecycle Hooks) for your agents (use --global or --dir <repo>)
pctx connectors install codex --global
pctx connectors install agy --global
pctx connectors install claude --dir /path/to/repo
pctx connectors install cursor --dir /path/to/repo

# 4. Start the local BFF daemon in background (logs -> ~/.bailian-context/cache/daemon.log; pass --foreground to stay attached)
pctx serve
pctx status
# Stop or restart anytime:
# pctx restart
# pctx stop

# 5. Recall, expand, and curate (automatically routes via the running daemon when available)
pctx profile --json
pctx query "gateway whitelist" --mode memories --json
pctx expand <id> --json
pctx curate "Memory delete requires project whitelist check" -f src/memory.ts --detach

# 6. Inspect diagnostic logs, check size stats, clean logs, or run a single command with --debug
pctx logs
pctx logs -f --level warn
pctx logs --stats
pctx logs clean
pctx query "gateway whitelist" --mode hybrid --debug
```

The global Codex connector supplies the article-learning rule on session startup and resume, and in its bundled skill. Ask “学习一下这篇文章” with a source: Codex reads it, saves its title, source and conclusions as a local wiki card, and verifies the card with `pctx expand` before reporting success. A request to summarize alone does not request a write. Re-run the connector installer when upgrading an existing installation to refresh its skill and hooks. Codex may ask you to review a new hook in `/hooks`; the bundled skill also supplies the workflow in hosts where a hook is not running.

## Optional Pluggable External Sources

Core `bailian-context` has **zero hard dependency on DingTalk or any external office app**.
Enable the built-in `dingtalk-dws` plugin only when local `dws` CLI is installed:

```bash
pctx plugin doctor dingtalk-dws
pctx plugin mode dingtalk-dws poll
pctx plugin enable dingtalk-dws
pctx plugin list
pctx plugin disable dingtalk-dws
```

`poll` reads paginated chat history every 60 seconds without opening a DingTalk Stream. It starts at enable time, persists the account checkpoint, and rereads a 30-second overlap with message-ID deduplication. `live` uses the configured event subscriptions. With the daemon running, `pctx plugin mode dingtalk-dws live` and `pctx plugin mode dingtalk-dws poll` switch the active collector. When disabled, the command only saves the selection. Use `pctx plugin list --json` to inspect the mode, health, and last successful poll.

In poll mode, DingTalk meeting notices with a minutes ID or a Shanji link queue the corresponding summary. For the `minutes` or `all-messages` subscription, pctx also checks the current account's own and shared minutes every five minutes, with a seven-day lookback and catch-up from the last successful scan. A connector restricted to one direct chat uses notices in that chat only. Meeting invitations alone do not supply a summary.

With Bailian enabled and Memory configured, pctx submits new DingTalk messages to Memory `add-async` in batches of at most 50. Only identified self messages use the user role. Other speakers are labeled as context. The account hash, conversation, sender, message ID and time accompany each batch. Private chats marked with scope `private` stay local unless `syncPrivate` is enabled. The checkpoint advances on acceptance. pctx does not poll for completion or replay previously processed history.

Batch summaries, Dream and multi-hop synthesis use local rules, including after an upgrade with existing model names and API keys. Dream excludes DingTalk chat, document and minutes entries. Chat Completions requires explicit SDK use of `BailianLlmProvider` (directly or via the runtime's `llm` option).

Collected Markdown is stored under `sources/plugin-dingtalk-dws/<account hash>/minutes/` in the pctx home. Each meeting has one local file with its source link, summary and available decisions and action items. Delayed results retry with backoff across daemon restarts. When Knowledge sync is configured, only minutes from conversations in `minutesAutoKb` upload automatically. Other polled minutes require Inbox approval. Private plugin archives stay local. To check collection counts, run `pctx logs --module plugin` and look for `dws.minutes_polled`.

Poll also checks links and cards in confirmed group messages for DingTalk text documents. It resolves AliDocs node links (including document shortcuts) and edit/preview links under the same DWS profile. Each accessible document has one local JSON summary in `sources/plugin-dingtalk-dws/<account hash>/documents/`, with its title, revision when available, content hash and originating messages. Sharing it again refreshes the summary and adds the source. The local summary is never used for Knowledge ingestion. With Knowledge sync configured, approve the Inbox candidate to recheck access and send the complete, unchanged document. A changed version requires a new candidate. Access denials are skipped for that message; transient failures retry up to five attempts. External share short links (`/i/p/`), ordinary files and spreadsheets are outside this collector. Logs report `newDocumentRefs` and `dws.documents_polled` counts.

To explicitly backfill older messages when enabling a disabled plugin in poll mode, pass `--since` with an ISO timestamp to `pctx plugin enable dingtalk-dws`.

Community plugins can be registered via `pctx plugin add <id> <npm-pkg-or-esm-path> --scope default`.
