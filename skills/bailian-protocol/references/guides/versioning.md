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

1. **Once per session**, before the first business command, run `bl --version` (see [Missing `bl`](#missing-bl) if unavailable). Read the active `bailian-protocol/SKILL.md` frontmatter. Check `npm view bailian-cli version` once for the latest CLI release. A failed npm lookup must not prevent the local checks.
2. **On first use of each listed skill**, including a hand-off within the same session, read `metadata.version` from the actual `SKILL.md` loaded by the agent. Check this even when the protocol is current. A missing required skill calls for `bl skill init` with user approval. A missing version is unknown. Never infer it from a sibling or the central installation.
3. Compare the protocol and each active listed skill **separately** with the installed CLI. Compare stable `X.Y.Z` numerically, ignoring build metadata. Skip pre-release comparisons. A skill ahead of the CLI does not need a downgrade. Cache checks and decisions per skill, active path and version pair for this session.

## Update and verify

- **Ask before updating.** If a checked skill is older than the CLI, name it, show both versions and offer `bl skill update --source oss`. Explain that this refreshes all installed OSS skills. For example, “当前使用的 bailian-gen 为 2.13.0，本机 CLI 为 2.27.0。是否先更新已安装的 OSS Skill？”
- If the CLI is behind npm, show the installed and latest CLI versions and ask about `bl update` in the same prompt. This also attempts OSS skill synchronization. Do not run a second update automatically. Use `bl skill init` only for missing skills.
- After an approved update, invalidate the cached checks. Re-read `bl --version`, the active protocol and the active skill files, including any updated command guides. Check the nested `skill_update` result when available. Report failed or skipped updates and any remaining mismatch even if the CLI upgrade succeeded.
- Treat a `SKILL_VERSION_BEHIND` warning on stderr as a reason to check the named active skill. Surface it once per version pair. Never replay a completed business command to refresh a skill.
- If the user declines or an update or lookup fails, explain what remains unchanged or unverified. Use the installed command's `--help` to verify flags before continuing with potentially stale guidance.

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
