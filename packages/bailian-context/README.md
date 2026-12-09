# `bailian-context` (`pctx`)

Local-First Personal Agent Context engine in `modelstudioai/cli` (`packages/bailian-context`).

- **CLI command**: `pctx`
- **Local data home**: `~/.bailian-context/` (override with `PCTX_HOME`)
- **Visibility scopes**: `"default"` (normal syncable personal context) vs `"private"` (hidden from coding/external host profiles; strictly local-only by default, with optional opt-in cloud sync via `pctx setup --sync-private true --include-private true`)
- **Design & Spec**: [`docs/context/design.md`](../../docs/context/design.md) · [`docs/context/spec.md`](../../docs/context/spec.md) · [`docs/context/plan.md`](../../docs/context/plan.md)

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

## Optional Pluggable External Sources

Core `bailian-context` has **zero hard dependency on DingTalk or any external office app**.
Enable the built-in `dingtalk-dws` plugin only when local `dws` CLI is installed:

```bash
pctx plugin doctor dingtalk-dws
pctx plugin enable dingtalk-dws
pctx plugin list
pctx plugin disable dingtalk-dws
```

Community plugins can be registered via `pctx plugin add <id> <npm-pkg-or-esm-path> --scope default`.
