# Capability reach contract

Hand-maintained. Lives in `bailian-protocol/references/guides/` (not generated from command metadata).
Entry point: [SKILL.md → Capability reach](../../SKILL.md#capability-reach-after-install--capability-type-first-use--upgrade).

Scope: **host-agent sessions only.** This file is the executable reach contract for agents; pair it with [`capability-list.md`](capability-list.md) for list content.

## 1. Read source (hard)

- Capability entries live in [`capability-list.md`](capability-list.md) in this skill. That file is the single list source — never invent capabilities from memory or impression.
- Always Read the list before laying out T2 / T3 suggestions. If the file is missing or unreadable, skip reach silently; do not retry-loop; do not block install / upgrade / the user's main path.
- For T2 adjacency / discovery scope, also Read [`related-domains.md`](related-domains.md) (domain → ordered prefer `id`s). Content for each suggested item still comes only from `capability-list.md`.

## 2. Triggers (hard)

- **T1** = after a successful first-time install path in this session (npm, binary, or host-driven). Content and timing for the fixed install tip follow the existing install docs — see §3 T1. Do not invent a second T1 ladder.
- **T2** = first **real business success** of a **capability type** in this host session (host-run counts). A capability type is exactly one row `id` in [`capability-list.md`](capability-list.md) (e.g. `image-generate`, not “all image commands”). Exit code 0 alone is not enough: do **not** count `--dry-run` / request preview, `--help` / `--version`, `--list-*` / other discovery-only flags, or commands that do not map to a list `id`.
- **T3** = this session observed a successful upgrade with a **confirmed `from→to`** version change (e.g. host-run `bl update` that printed `A → B`). Out-of-session upgrades (user upgraded elsewhere; this session only sees the current version) are **out of scope this round** — do not invent a from version or replay the cumulative changelog. Empty incremental story → stay silent. `bl update` has **no** capability-list `id`; T3 must still run on a bare successful upgrade turn.
- **First success of an `id` is the exception and must lay out** (when not already deduped). “Do not push next step after every task by default” means: do **not** re-lay the same `id` after it was already shown in this conversation — it does **not** mean “prefer silence on first success.”
- Reach is **post-success**, never a pre-flight gate: do not block or delay the user's main `bl` path to lay out T1/T2/T3.
- **End-of-turn check order (hard):** (0) **T1** — if this turn is a successful first-time install, lay out the fixed install tip and **stop** (defer T2 and T3 per §3.3). (1) **T3** — else if this session confirmed `from→to`, evaluate T3 when not already deduped (even when no list `id` maps). (2) **T2** — only when a real business success maps to a list `id` and T3 did not defer it. Never gate T3 behind a mappable business `id`.
- When a trigger fires **and** dedup does not apply → **you must lay out** (see §5), except when §3.2 defers T2, §3.3 defers T2/T3, T2 has an empty candidate pool under §3 T2 search/fallback rules, or the T2/T3 proactive budget defers some source `id`s (Caps). Silence is allowed only for the reasons in §5 / §3.2 / §3.3 / Caps.

## 3. What to lay out (hard)

### T1 — first install

- Use the existing install tip channel only:
  - Repo / published install doc §「安装成功后向用户说明」→ 能力 tip / Quick Start (five bilingual task prompts).
  - Same five strings also ship as CLI `quickStartTasks` on root `bl` help when logged in.
- **Do not** redefine those five prompts here, and **do not** mark a competing T1 set inside `capability-list.md`.
- If install docs or root help are unavailable, skip T1 tip content rather than inventing substitutes.

### T2 — after a capability-type first use

- Map the successful **business** command to exactly one list `id` (capability type). If it does not map, skip T2 for that command. Dedup and silence are keyed by that `id`.
- Answer "what is a useful next step": centered on that `id`, pick **2–3 workflow-adjacent other `id`s** whose list rows exist in [`capability-list.md`](capability-list.md) (e.g. `image-generate` done → `video-generate` / `image-edit` / `vision`).
- **Block shape (hard):** (1) one plain-language lead-in that names the **source** capability (use the list **name**, not a bare `id` / protocol jargon — e.g.「基于刚成功的知识库搭建，下一步可以试：」/ “After knowledge-base setup succeeded, you could try:”), then (2) each adjacent item = capability name + one plain-language purpose + executable entry from the list. The lead-in is required so conversation dedup can tell which source `id` that block belongs to when several sources share the same adjacent candidates.
- **Search scope (hard):** resolve the successful `id`’s 能力域 (owning domain skill) in the list, then Read that skill’s row in [`related-domains.md`](related-domains.md). **When that row exists and the file is readable:** pick **only** from that row’s ordered `prefer` `id`s (plus, when the row notes it, other same-domain gen `id`s for `bailian-gen`). Do **not** widen to other same-domain `id`s merely because the pool “has no suitable” pick — prefer is the whole search scope. Do **not** scan the full capability list for filler. There is **no** fixed `id`→`id` adjacency table — judgment is only **inside** the prefer pool (and the gen notes exception). 2–3 is a cap, not a quota — fewer is fine; never pad with unrelated entries.
- **Fallback (hard — only when prefer is unavailable):** if `related-domains.md` is missing/unreadable, **or** the owning domain has **no** prefer row (e.g. hub `bailian-cli` this round), then pick other `id`s whose 能力域 is the same owning skill. Cross-domain stays on existing soft hand-offs — still do not pad from unrelated domains. **Do not** run this same-domain fallback when a prefer row is present and readable.
- **Empty candidate pool (hard):** skip T2 silently when the **active** search set yields **no** other qualified list `id` (exclude the source `id` itself). Active set = prefer pool (+ gen notes, if any) when a prefer row is readable; otherwise = same-domain fallback only. Examples: prefer row exists but every other prefer `id` is missing from the list / equals the source; hub `bailian-cli` has no prefer row and same-domain also has no other `id`; file unreadable and same-domain empty. Do **not** pad, and do **not** write `bailian-reach T2 id=…` (keep the source `id` unreached so a later successful use can still lay out when candidates exist).
- **Other `id`s only.** Never pick subcommands under the same list `id`; within-capability navigation belongs to command output, help, and docs.
- **Dedup key (hard):** T2 dedup / memory is keyed by the **source** capability `id` (the one that just succeeded and whose recommendation block you laid out) — **not** by the adjacent `id`s listed inside that block. Seeing `video-generate` as a suggestion after `image-generate` must **not** mark `video-generate` as T2-reached.
- **Dedup:** stay silent for this **source** `id` if (a) a T2 reach block whose lead-in names the same source capability is already visible earlier in **this conversation**, or (b) host / Bailian memory already records that this source `id` was reached (see §3.1). Do not invent “I already guided” from vague recall, from adjacent-item overlap alone, or from a normal task summary that was not a reach block / memory record.

### T3 — after upgrade / new capabilities

- **Trigger scope (hard):** only in-session confirmed `from→to` upgrades (§2). Do not fire T3 only because the installed version “looks new.”
- Delta only: mention new or purpose-changed items for that upgrade interval using the list's purpose / changelog notes when helpful; append that the full list is in [`capability-list.md`](capability-list.md). Prefer silence over dumping cumulative notes from older versions outside the confirmed interval.
- Empty delta → stay silent.
- **Dedup:** stay silent if a T3 reach block for the same upgrade / delta story is already visible earlier in this conversation, or if host / Bailian memory already records that same T3 story (see §3.1). Do not rely on vague recall. Suggested story key: `bailian-reach T3 story=<from>-><to>`.

### 3.1 Cross-session memory (soft)

- **Before laying out** T2 / T3: silently check durable memory for a prior reach record — prefer the **host agent memory** when available; if Bailian personal memory (`bailian-memory`) is already enabled/active, you may also **read** it for prior `bailian-reach` facts. Missing memory tools, disabled Bailian memory, or a failed lookup → treat as no hit (still apply conversation dedup).
- **After you actually lay out** a T2 block for a **source** `id` (or a T3 block for an upgrade/delta story): silently persist a short structured fact so later sessions can skip.
  - **What to record (hard):** for T2, write **only** `bailian-reach T2 id=<source-id>` for the source capability whose recommendation block was shown. Do **not** write reach records for adjacent `id`s that merely appeared inside that block.
  - **Write channel (hard):** prefer **host agent memory**. If Bailian personal memory is already enabled/active, you may also write **only** that same structured `bailian-reach …` key there under that skill’s normal write path — no new consent prompt, no conversation content, no other payload. If host memory is unavailable and Bailian memory is not already active, skip the write (conversation dedup only).
  - Do **not** enable Bailian memory, prompt consent, or upload any non-reach content solely for reach tracking.
  - If §3.2 / §3.3 / Caps budget deferred T2 this turn, or T2 was skipped for an empty candidate pool, do **not** write `bailian-reach T2 id=…` for that source `id`. If §3.3 deferred T3, do **not** write `bailian-reach T3 story=…` until T3 is actually shown.
- Suggested fact shape (keep stable and searchable): `bailian-reach T2 id=<source-list-id>` or `bailian-reach T3 story=<from>-><to>`. Store only source ids / story keys — never credentials, paths, resource ids, or adjacent suggestion ids.
- Memory miss or write failure must **never** block the main path or the recommendation block. This layer is soft cross-session dedup; conversation-visible reach blocks remain the hard in-session floor.
- Never narrate memory check/write to the user (same meta-talk ban as §4).

### 3.2 Same-turn T2 + T3 (hard)

When **both** T2 and T3 would lay out in the **same turn** (upgrade/delta succeeded **and** a capability-type first use succeeded):

1. **Lay out T3 only** (delta recommendations). Do **not** lay out a T2 block in this turn.
2. Treat that capability-type `id` as **not yet T2-reached**: do **not** write host / Bailian memory `bailian-reach T2 id=<id>`, and do **not** count this turn’s task summary as a T2 reach block for dedup.
3. On a **later** successful use of the same `id` (when T3 is not also winning that turn under this rule), T2 must fire normally if still not deduped.
4. T3 memory write still applies when you actually laid out T3 (`bailian-reach T3 story=<from>-><to>`).
5. Empty T3 delta → T3 stays silent; then T2 is **not** deferred and follows normal T2 rules.

### 3.3 Same-turn first-install T1 wins (hard)

T1 content is the **fixed** five install tips (INSTALL / `quickStartTasks`) — do not invent substitutes.

When this turn is a **successful first-time install** that should show T1, **T1 takes the turn**:

1. **Lay out T1 only** for proactive reach (the fixed five tips). Do **not** lay out T2 or T3 in this turn — even if a capability-type first use and/or an in-session `from→to` upgrade would otherwise fire. An explicit **full pull** (user asks for the complete capability picture) is **not** gated by this rule — see Caps and pull.
2. If a capability-type first use also happened: treat that `id` as **not yet T2-reached** (no T2 block, no `bailian-reach T2 id=<id>`).
3. If a T3 story would also fire: treat it as **not yet T3-reached** (no T3 block, no `bailian-reach T3 story=…` until actually shown on a later turn).
4. On a **later** turn without T1 winning, T2 / T3 follow normal rules if still not deduped.

### Caps and pull

- **T1 channel:** exactly the fixed five install tips. It does **not** share the T2/T3 item budget, and when §3.3 applies it **replaces** T2/T3 for that turn (no stacking — never 5 T1 tips + extra T2/T3 items).
- **T2 / T3 proactive budget:** ≤ **5** recommendation items (hard) in a turn where T1 is **not** winning. When T2 and T3 would both fire, **T3 replaces T2** for the whole turn (§3.2) — do **not** fill leftover budget slots with T2.
- **Multi-id / budget deferral (hard):** applies **among multiple T2 source `id`s** in one turn (not as a way to mix T2 under a winning T3). If several capability-type first successes would each fire T2, pick adjacent items under the ≤5 budget (prefer the primary user-facing success). **Budget shortage is a valid silence exception** for the excess source `id`s: do **not** lay out their T2 blocks, do **not** write `bailian-reach T2` for them, and leave them **unreached**. On a **later successful use** of such a deferred source `id` (when budget and other rules allow), re-evaluate T2 normally — do not treat the earlier deferral as “already reached.” When §3.2 applies, **all** T2 sources that turn are deferred by §3.2 (not by budget mixing).
- Persist reach memory **only** for blocks actually shown: T2 → source `id` of the shown block; T3 → story key. Deferred or skipped triggers write nothing.
- **Full pull (hard):** when the user explicitly asks for the full capability picture / complete list, Read [`capability-list.md`](capability-list.md) and lay out **every** list `id` (row count must match the file — currently 47). The ≤5 cap does **not** apply. Full pull is demand-driven and is **not** deferred or replaced by §3.3 T1 exclusivity (it may appear in the same turn as T1 tips).
  - **Grouping (hard):** group **only** by each row’s 能力域. Section order and headings **must** follow [`capability-list.md` → Full-pull section titles](capability-list.md#full-pull-section-titles-hard) (固定展示名). One section per 能力域 — even if that domain has a single `id`. **Do not** invent titles, merge domains (e.g. putting `managed-agent` + `sandbox` under「Agent 基础设施」), or add product-style categories outside that map.
  - **Completeness (hard):** do **not** omit, summarize away, or invent a shorter subset. If one message cannot hold the full table, continue in follow-up messages until all rows are shown, and state progress as `shown x/<total>` after each chunk. Never stop after a partial section while claiming a larger total.

## 4. Content discipline (hard)

- Keep each one-sentence purpose plain and self-explanatory (prefer the list text).
- Never put credentials, keys, or real resource ids into laid-out content.
- A suggestion is **not** an authorization: never run a recommended command, spend quota, create a resource, or add `--yes` because it appeared in a reach block.
- Reach failure must never change install / upgrade / business command outcomes.
- **User-facing output (hard ban on reach meta-talk):** Reach work is **silent internal** work. Never speak, status, or plan it to the user — including **between tool calls** and before the final answer. Do **not** emit lines that mention 协议 / 能力触达 / 能力推荐 / reach / capability list as something you are about to do. Banned patterns (non-exhaustive):「按协议检查能力触达」「查一下能力触达清单」「按协议准备能力推荐」「我看一下效果并按协议…」「先按协议触达一下」. Allowed user-facing text after success: (1) normal task summary / result, then optionally (2) the recommendation block itself. No preamble that you will prepare or check recommendations.

## 5. Discretion

- Discretion covers **wording** (including how the source lead-in is phrased) and **which adjacent `id`s to pick** inside the **active** §3 T2 search set — prefer pool when present, otherwise same-domain fallback only (within §3 caps). Wording discretion does **not** authorize skipping the source lead-in or widening beyond the active set.
- **Whether to lay out is rule-bound:** trigger fired (T1 / T2 / T3) **and** no dedup hit → **lay out**, except §3.2 (same-turn T3 wins; T2 deferred), §3.3 (first-install T1 wins; T2 and T3 deferred), an empty T2 candidate pool under §3 T2 search/fallback rules, or Caps budget deferral for excess source `id`s. Silence requires a conversation or memory dedup hit (§3 / §3.1), §3.2 T2 deferral, §3.3 T2/T3 deferral, Caps budget deferral, an empty T2 candidate pool (active set empty), an empty T3 delta, missing/unreadable list (§1), or the T1 tip channel being unavailable (§3 T1).
- Everything marked hard is not discretionary.
