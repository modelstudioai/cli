# Related capability domains (T2 search scope)

Maintained with feature changes and reconciled by the stable release Agent. Pair with [`capability-list.md`](capability-list.md) and [`reach.md`](reach.md).
Domain-level **prefer pools** of list `id`s so host agents do not scan the full capability list when picking T2 next steps or looking up workflow-adjacent Bailian abilities.

- Keys are domain skill names (`bailian-*`).
- `prefer` values are **only** `capability-list.md` row `id`s (ordered by priority).
- Follow the [shared hand-off rules](../../SKILL.md#family-routing--hand-offs) only when the user chooses a task. Recommendations alone never trigger installation.
- Hub `bailian-cli` has **no** row this round — for hub-owned `id`s, use **same-domain fallback** (other hub-owned `id`s); cross-domain stays on existing soft hand-offs.
- Missing / unreadable this file → same-domain fallback only (other `id`s in the same 能力域 column); never pad from unrelated rows.
- When a domain **has** a readable prefer row: T2 picks **only** inside that prefer list (plus any same-domain exception noted on that row, e.g. `bailian-gen`). Do **not** also fall back to other same-domain `id`s outside prefer.

| domain skill          | prefer (ordered list `id`s)                                         | notes                                                                                          |
| --------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| bailian-eval          | dataset, finetune-sft, deploy                                       | evaluation → refine dataset or deploy                                                          |
| bailian-ops           | observability, quota, doctor, doctor-checkup, ticket                | diagnose → inspect limits or escalate                                                          |
| bailian-finetune      | deploy, deploy-router, finetune-opd, observability                  | training → serve / distill / observe                                                           |
| bailian-gen           | video-generate, image-edit, speech-synthesize, batch, managed-agent | also may pick other same-domain gen `id`s when workflow-adjacent; do not pad outside this pool |
| bailian-knowledge     | search-web, managed-agent, memory                                   | RAG / corpus → search, agent, personal memory                                                  |
| bailian-managed-agent | sandbox, memory, knowledge-search, knowledge-manage                 | agents.yaml → runtime sandbox, memory, knowledge                                               |
| bailian-memory        | managed-agent, knowledge-search, knowledge-manage                   | personal memory → agent / knowledge                                                            |
| bailian-opd           | finetune-sft, finetune-rl, deploy, deploy-router, observability     | OPD → other train paths / serve / observe                                                      |
| bailian-sandbox       | managed-agent, memory                                               | sandbox ↔ managed agent / memory                                                               |
| bailian-web-search    | knowledge-search, knowledge-manage, text-chat, managed-agent        | web search → knowledge, chat, agent                                                            |
