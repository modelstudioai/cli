# Version alignment & auto-update (agent)

> Hand-maintained guide in `bailian-protocol/references/guides/`.
> Entry point: [SKILL.md → Version & updates](../../SKILL.md#version--updates-after-provider-selection-before-the-first-bl-command).

Agents wrap middleware `bl` commands with [Call attribution](../../SKILL.md#call-attribution-mandatory-for-every-agent-bl-command); `<owning-skill>` here is always `bailian-protocol`. Examples stay bare. `bl --version` / `--help` need no prefix.

## Versioned skills

Only these official skills ship in lockstep with the CLI. Other skills can have independent versions, even with the same prefix. Never compare those versions with the CLI.

- `bailian-cli`, `bailian-protocol`, `bailian-gen`, `bailian-finetune`
- `bailian-knowledge`, `bailian-managed-agent`, `bailian-memory`, `bailian-opd`
- `bailian-sandbox`, `bailian-usage-and-billing`, `bailian-web-search`

## Agent pre-flight checklist (MANDATORY)

1. **Once per session**, run `bl --version` (see [Missing `bl`](#missing-bl) if unavailable). Compare `metadata.version` from the active `bailian-protocol/SKILL.md` with the installed CLI. Check `npm view bailian-cli version` for CLI updates. If npm is unavailable, continue the local checks.
2. **On first use of each listed skill**, including after a hand-off, compare its own `metadata.version` from the loaded `SKILL.md` with the installed CLI, even when the protocol is current. Compare stable `X.Y.Z` versions numerically. Skip unknown and pre-release versions.
3. **Ask before updating.** For any outdated skill, show its name and both versions and offer `bl skill update --source oss` (updates all installed OSS skills). If the CLI is outdated, offer `bl update` first, which also attempts the skill update. Use `bl skill init` only for missing skills.
4. After updating, recheck the CLI, protocol and current skill. Report any remaining mismatch. If the user declines or the update fails, continue with the installed versions and verify flags with `--help`.

---

## Missing `bl`

If `bl --version` fails, install the CLI and skills (same order as [setup.md → Install](setup.md#install) / root `INSTALL.md`: **npm first**):

```bash
# Recommended — Node.js ≥ 18.17.0; npm only (do not use pnpm/yarn)
npm install -g bailian-cli
bl skill init

# Fallback — no usable Node/npm:
# curl -fsSL https://bailian.aliyun.com/cli/install.sh | bash
```

Do not install a single business skill alone — use `bl skill init` so `bailian-protocol` is present.

## Mention it in the task summary

If you ran `bl update`, include it in your end-of-task summary (see
[SKILL.md → Summarize what you did](../../SKILL.md#summarize-what-you-did)), e.g.
"After upgrading bl from 1.3.2 to 1.3.3, I continued the task."。
