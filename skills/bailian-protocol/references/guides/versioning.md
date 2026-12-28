# Version alignment & auto-update (agent)

> Hand-maintained guide in `bailian-protocol/references/guides/`.
> Entry point: [SKILL.md → Version & updates](../../SKILL.md#version--updates-after-provider-selection-before-the-first-bl-command).

Agents wrap middleware `bl` commands with [Call attribution](../../SKILL.md#call-attribution-mandatory-for-every-agent-bl-command); `<owning-skill>` here is always `bailian-protocol`. Examples stay bare. `bl --version` / `--help` need no prefix.

## Versioned skills

Only these official skills ship in lockstep with the CLI. Other skills can have independent versions, even with the same prefix. Never compare those versions with the CLI.

- `bailian-cli`, `bailian-eval`, `bailian-finetune`, `bailian-gen`
- `bailian-knowledge`, `bailian-managed-agent`, `bailian-memory`
- `bailian-opd`, `bailian-ops`, `bailian-protocol`
- `bailian-sandbox`, `bailian-usage-and-billing`, `bailian-web-search`

## Agent pre-flight checklist (MANDATORY)

If interaction is unavailable or the user has ruled out changes, skip installation and update prompts. Use the installed CLI and local help within existing permissions.

1. **Once per session**, run `bl --version` (see [Missing `bl`](#missing-bl) if unavailable). Compare `metadata.version` from the active `bailian-protocol/SKILL.md` with the installed CLI. If the protocol is unreadable, stop before business commands and request setup. Check `npm view bailian-cli version` for CLI updates. If npm is unavailable, continue the local checks.
2. **If the required domain skill is missing**, follow the [shared hand-off rules](../../SKILL.md#family-routing--hand-offs). Offer only the skill needed for this task. If skipped or unavailable, continue with local `--help`. Never run a full install or update to fill a missing domain skill.
3. **On first use of each other listed skill**, including after a hand-off or on-demand installation, compare its own `metadata.version` from the loaded `SKILL.md` with the installed CLI, even when the protocol is current. Compare stable `X.Y.Z` versions numerically. Skip unknown and pre-release versions.
4. **Ask before updating.** If the CLI is outdated, offer `bl update` first, which also attempts an OSS skill update. For an outdated skill, show its name and both versions and offer `bl skill update --source oss` for installed OSS skills in the relevant scope. For project installs, run from the project root with `--scope project`.
5. **Verify the result.** After updating, recheck the CLI and reread the active protocol and current skill. Report any remaining mismatch. If the user declines, the update fails or the versions still differ, verify flags with local `--help` before continuing.

---

## Missing `bl`

If `bl --version` fails, verify that the CLI is missing. Only with approval, install the CLI and skills (same order as [setup.md → Install](setup.md#install) / root `INSTALL.md`: **npm first**):

```bash
# Recommended — Node.js ≥ 18.17.0; npm only (do not use pnpm/yarn)
npm install -g bailian-cli
bl skill init

# Fallback — no usable Node/npm:
# curl -fsSL https://bailian.aliyun.com/cli/install.sh | bash
```

First-time setup requires `bailian-protocol`. If it is already available, use [on-demand installation](setup.md#on-demand-installation) for a missing domain skill.

## Mention it in the task summary

If you ran `bl update`, include it in your end-of-task summary (see
[SKILL.md → Summarize what you did](../../SKILL.md#summarize-what-you-did)), e.g.
"After upgrading bl from 1.3.2 to 1.3.3, I continued the task."。
