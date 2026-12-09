# Capability reach contract

Hand-maintained. Lives in `bailian-protocol/assets/` (not generated from command metadata).
Entry point: [SKILL.md → Capability reach](../SKILL.md#capability-reach-after-install--capability-type-first-use--upgrade).

Scope: **host-agent sessions only.** Terminal fallback printing is CLI code's path and is not governed
here. Behavior source of truth is the product spec 《CLI 能力触达层设计》; this file is the executable
contract. **Capability list data is never copied into this file** — read it from the installed CLI.

## 1. Read source (hard)

- The capability list and the upgrade delta ship inside the installed CLI package, are hard-locked to
  the installed version, and are readable offline.
- Read them only through the CLI's local reach read entry — a runnable command. Discover its name from
  the installed CLI's help / `--introspect` schema; this contract does not fix syntax. Never guess it.
- Never lay out capabilities from memory or impression; always lay out what you actually read.
- Entry absent (older CLI without reach) or read fails → skip reach silently. Do not retry-loop; do not
  block install / upgrade / the user's main path.

## 2. Triggers and dedup (hard)

- **T1** = first successful install on this machine. **T2** = first successful use of each capability
  type (a host-run counts), once per machine per type, same type again silent; the first task after
  install is its first instance. **T3** = successful upgrade where `from` and `to` differ, once per
  target version.
- Capability type = the capability list entry itself (one entry = one type). No separate taxonomy is
  maintained and you do not invent types. The CLI maps successful calls to entries by the command that
  actually ran and records first use per entry.
- **The CLI owns trigger facts and dedup records.** It emits each trigger signal / undelivered delta
  once, per its dedup rules, and marks it delivered. Do not keep your own ledger, do not re-lay a
  trigger already recorded as delivered, and do not infer a trigger from conversation memory.
- **T1 is claimed when it is delivered, not when it is attempted.** npm hides lifecycle-script
  output by default, so an install-time block or marker often reaches nobody; the CLI then parks
  the opportunity and delivers it on the first _real_ command a human or a host can actually read.
  Introspection runs (`--version`, help, the read entries themselves) neither deliver nor consume.
  A reinstall never re-arms a parked or already-delivered T1.
- Consequence for you: **never infer "first install" from this session's install success.** React to
  the `t1` signal only. Silence at install time is the expected shape of that path, not a gap you
  compensate for by laying out the list from memory or from this document.
- One command delivers at most one trigger: a parked T1 wins that occasion, and the capability-type
  first use it displaces stays **unconsumed** for the next successful command.
- The CLI also keeps the **diff baseline**: it is written when an install is confirmed and refreshed
  on any successful command, so a later upgrade always has an older snapshot to compare against.
  That is why the first upgrade after installing can already produce a real T3 delta.
- In session: react when you see the success result, or a reach marker on **stderr**. Its shape follows
  the output contract: with `--output json` it is a single JSONL record whose `warning.code` is
  `CAPABILITY_REACH`; in plain text mode it is a `Warning: Capability reach (t1|t2|t3) …` line. Either
  way the details name the trigger and the read entry — never parse stdout for it, and never treat a
  missing marker as "already shown".
- The CLI only sends that marker when the call declares an agent caller (`BAILIAN_CALLER_TYPE=agent`,
  per Call attribution). **A call without attribution is treated as a plain script: nothing is sent and
  nothing is consumed**, so the opportunity is still open for the next host session. This is one more
  reason attribution is mandatory: skipping it silently turns off capability reach for the user.
- The marker is a **pointer, not the payload**: it carries the trigger, the capability ids and the read
  command, never the list text. Fetch the content with the read entry before laying anything out.
- For **T2** the marker carries only `focus_capability_id` (the type just used) and the read command.
  It deliberately does **not** hand you a pick list: adjacency is yours to judge over the list you
  read, and any list the CLI pre-picked would only be its terminal-fallback ordering.
- At session start: query the read entry once for undelivered delta (this covers silent upgrades
  completed outside any session); non-empty → treat as T3.

## 3. What to lay out (hard)

- **T1** — answers "what can this do for me": numbered ladder; each item = capability name + one
  plain-language purpose + executable entry; **at most 5 items**; append the full-list read entry.
- **T2** — answers "what is the next step": centered on the capability type just used, pick 2–3
  _workflow-adjacent_ **other** entries from the read list (e.g. image generation done → video
  generation, batch jobs); each with purpose + entry; append the full-list read entry; do not repeat
  the full list. Adjacency is your judgment over the list you read — there is no fixed adjacency table.
  2–3 is a suggestion cap, **not a quota**: if fewer entries qualify, lay fewer; never pad with
  unrelated ones.
- **Other entries only.** Never pick subcommands under the same entry: within-capability navigation
  (submit training → check progress) belongs to command output, help and docs. This slot is for
  cross-capability discovery, otherwise every first use just re-teaches the same command group.
- **T3** — delta only: `from`/`to` versions, the new or purpose-changed entries, one-sentence change
  note each; append the full-list read entry. Empty delta → stay silent.
- **Full list on request:** run the read entry and show its full output. The ≤5 cap governs proactive
  lay-out (push), not this explicit pull.
- **Pull returns everything.** The delta read entry yields the complete change set even when it exceeds
  5 items; the cap is applied only where the terminal prints its proactive block. Decide which items to
  lay out yourself — never assume the CLI already dropped something you would have shown.

## 4. Tier (hard, T3 only)

- T1 and T2 lay out at any tier: they respond to an explicit user action, not to an update notice.
- T3 `disabled` → do not lay out. `automatic` / `notify` → the host session may consume and lay out the
  delta. Terminal proactive printing belongs to CLI code, not here.

## 5. Content discipline (hard)

- Proactive lay-out ≤5 items; excess is not laid out; do not fill the screen.
- Keep each one-sentence purpose plain and self-explanatory.
- Never put credentials, keys or real resource ids into laid-out content.
- A suggestion is **not** an authorization: never run a recommended command, spend quota, create a
  resource or add `--yes` because it appeared in this block.

## 6. Discretion

- Whether to lay out at all in this session, and the wording inside the rules above, is yours.
- Everything marked hard is not discretionary.
