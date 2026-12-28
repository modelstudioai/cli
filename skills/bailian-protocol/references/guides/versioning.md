# Version alignment & auto-update (agent)

> Hand-maintained guide in `bailian-protocol/references/guides/`.
> Entry point: [SKILL.md → Version & updates](../../SKILL.md#version--updates-after-provider-selection-before-the-first-bl-command).

Agents wrap middleware `bl` commands with [Call attribution](../../SKILL.md#call-attribution-mandatory-for-every-agent-bl-command); `<owning-skill>` here is always `bailian-protocol`. Examples stay bare. `bl --version` / `--help` need no prefix.

## Agent pre-flight checklist (MANDATORY)

**Complete this checklist before the first `bl` business command.** The version and setup commands below are part of the checklist itself. Run it **once per session** and cache the result — do not re-check before every command.

If interaction is unavailable or the user has ruled out changes, skip installation and update prompts. Use the installed CLI and local help within existing permissions.

1. Read `metadata.version` from the installed `bailian-protocol/SKILL.md` frontmatter.
2. Check the installed CLI version:
   ```bash
   bl --version
   ```
   If this fails, see [Missing `bl`](#missing-bl) below.
3. Compare the two versions (ignore the `bl` prefix; compare only `X.Y.Z`):
   - If `metadata.version` ≠ `bl --version`, ask before refreshing installed OSS skills. If declined or unavailable, check flags with local `--help`.
     ```bash
     bl skill update --source oss
     ```
   - If the shared protocol is unreadable, stop before business commands and request setup. For a missing domain skill, follow the [shared hand-off rules](../../SKILL.md#family-routing--hand-offs). A missing skill is not a version mismatch.
   - Do not trust a stale `references/commands/` when versions mismatch — flags may be wrong.
4. Check the latest published CLI version:
   ```bash
   npm view bailian-cli version
   ```
5. If the installed `bl` is **older** than the latest npm version and updates are allowed, **ask the user** (report skill version, installed CLI version, and npm latest):
   > A newer version of bl is available (current: X.Y.Z, latest: A.B.C). Upgrade before continuing?
   - **Do NOT auto-upgrade silently** — the user decides.
   - If the user agrees, run `bl update` (same Call attribution), then continue. The CLI uses the detected install channel and runs `bl skill update --source oss` after the upgrade to refresh only installed OSS skills. Use `bl skill init` for first-time installation.
     ```bash
     bl update
     ```
   - If the user declines: continue with the current version and note it in the summary.
   - If `npm view` / `bl update` fails (offline, registry blocked, permission): continue with the current `bl` and tell the user it could not be updated.
6. Continue the task with the available version.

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
