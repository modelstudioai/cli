# `bailian-context` (`pctx`)

Local-First Personal Agent Context engine in `modelstudioai/cli` (`packages/bailian-context`).

- **CLI command**: `pctx`
- **Local data home**: `~/.bailian-context/` (override with `PCTX_HOME`)
- **Design & Spec**: [`docs/context/design.md`](../../docs/context/design.md) · [`docs/context/spec.md`](../../docs/context/spec.md) · [`docs/context/plan.md`](../../docs/context/plan.md)

## Quick Start

```bash
# 1. Initialize ~/.bailian-context/
pctx init

# 2. Install connectors for your coding agents
pctx connectors install claude --dir /path/to/repo
pctx connectors install cursor --dir /path/to/repo

# 3. Start the local BFF daemon (HTTP + /mcp + Local Web UI)
pctx serve

# 4. Recall, expand, and curate
pctx profile --json
pctx query "gateway whitelist" --mode memories --json
pctx expand <id> --json
pctx curate "Memory delete requires project whitelist check" -f src/memory.ts --detach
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

Community plugins can be registered via `pctx plugin add <id> <npm-pkg-or-esm-path> --scope work`.
