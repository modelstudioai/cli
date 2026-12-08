# `bailian-context`（CLI 命令：`pctx`）技术设计文档

> **文档状态**：待评审（Design Review v1.1）  
> **代码归属与命令**：`modelstudioai/cli` Monorepo 下的独立单包 `packages/bailian-context`（CLI 可执行命令 `pctx`，数据目录 `~/.bailian-context/`；开发期 `"private": true`，直接复用 `bailian-cli-core`，不污染 `bailian-cli` 主包体积与现有锁步发布流）  
> **系统定位**：面向个人多 AI 终端（Claude Code / Cursor / Codex / Claude Desktop / 办公侧 Agent）的 **Local-First、文件原生、插件化接入外部办公流、融合百炼云端底座的个人上下文基础设施**。  
> **核心哲学**：**Local-First（本地 Markdown 为真相源）· Code-Driven（确定性代码控骨架，LLM 作受控纯函数）· 渐进披露（BFF 层裁剪保护上下文窗口）· 外部源可插拔（核心零办公依赖）**。

---

## 1. 背景与设计目标

### 1.1 核心痛点

1. **多 Agent 终端上下文割裂**：日常同时使用 Claude Code、Cursor、Codex、办公端 Agent，规则与历史认知分散在不同工具私有文件里，无法互通。
2. **长会话与跨会话失忆**：新开会话或窗口触发 Compaction 后，历史架构决策、踩坑结论与个人偏好流失，不得不反复解释。
3. **研发流与办公流断层**：大量关键决策与动态发生在群聊、会议听记、日程与文档中，写代码时 Coding Agent 对此一无所知。
4. **纯向量/纯云端方案黑盒且难治理**：无法像代码一样直接审阅、手改和回滚记忆；新旧矛盾事实同时召回导致幻觉；跨场景（研发/工作/私密）缺乏防泄密硬边界。

### 1.2 核心设计原则

- **唯一真相源在本地纯文本**：核心个人记忆全部存为 `~/.bailian-context/` 下的可读 Markdown（原生 `git` 管理），索引与缓存均为可随时重建的派生状态。
- **MVP 零 SQLite、零原生编译依赖**：纯 TypeScript + 纯文件系统 + 内存索引（`MiniSearch`），靠常驻单进程守护（`pctx serve`）的顺序队列保证多端并发写安全（仓库已要求 `Node >= 22.18`，未来超大规模可平滑升级内置 `node:sqlite` FTS5）。
- **不改造后端接口实现渐进读取**：利用本地 BFF 层裁剪、内存暂存（TTL 10min）与百炼 Memory 现有 `meta_data` 字段，在不改动服务端接口的前提下实现 100% 渐进式披露。
- **面向开源的插件化边界**：核心引擎不强依赖任何特定办公软件；钉钉 `dws` 以内置可选插件（`builtin:dingtalk-dws`）接入，社区可按同一接口扩展飞书、Slack、GitHub、Linear 等外部源。
- **宁漏勿脏（人工审批闸门）**：任何外部不可信输入（群聊外链、他人附件）及 AI 归纳的高阶画像/规范变更，严禁静默落盘，必须经 `inbox.json` Diff 确认。

### 1.3 竞品吸收矩阵与 Non-Goals

| 参考对象              | 吸收的核心设计                                                                                                                                                            | 明确不抄（Non-Goals）                             |
| :-------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------ |
| **ReMe**              | `daily → digest/{personal,procedure,wiki}` 漏斗、Checkpoint 增量 `Auto Dream`、`interests.yaml`、`[[wikilink]]` 双链遍历                                                  | 不做 Python 栈、不放任 LLM 无确认直接改写核心画像 |
| **ByteRover (`brv`)** | Coding Agent 默认走 `SKILL.md + CLI (--detach) + Hook`（含 `PreCompact` 刷盘）；单进程顺序队列；渐进短路检索 + RRF；热度 Sidecar 隔离防脏 Git diff                        | 不自研独立版控 `vc` 命令（直接复用原生 `git`）    |
| **Zep (`Graphiti`)**  | **双时态软失效**（`valid_from / valid_until / superseded_by`）与不可变证据溯源（`source`），解决新旧结论打架                                                              | 不引入重型图数据库（Neo4j / FalkorDB）            |
| **Supermemory**       | 写入双轨（`mode: memory / rag`）、检索三模合一（`memories / chunks / hybrid`）、统一 `/profile` 端点、`updates / extends / derives` 演化动作、语义软删 `forget --dry-run` | 不走纯云端 SaaS 黑盒托管                          |

---

## 2. 整体技术框架与模块分层

### 2.1 六层技术架构与双贯穿切面

```mermaid
flowchart TB
    subgraph L1["L1 · 宿主接入与交互层 (Clients & Connectors)"]
        CLI["pctx CLI\nprofile / query / curate --detach\nexpand / forget / kb sync / plugin"]
        CONN["Agent Connectors\n一键注入 SKILL.md / Rules\nPreCompact & Stop Hook"]
        MCP["MCP Server 通道\nStreamable HTTP / stdio\n服务无 Shell 宿主"]
        UI["Local Web UI\nInbox Diff 审批 / Context Trace\n插件与白名单管理"]
    end

    subgraph L2["L2 · 常驻守护进程与协议网关 (Daemon BFF — serve)"]
        GW["HTTP + MCP 统一网关\n127.0.0.1 单例常驻 + 本地 Token/CSRF 防护"]
        SCOPE["Scope 权限隔离中间件\ndefault / private 硬边界"]
        BFF["BFF 渐进裁剪 & 内存缓存\nSkill/长切片暂存 TTL 10m"]
    end

    subgraph L3["L3 · 核心编排与任务调度层 (Core Engine & Pipelines)"]
        QUEUE["顺序任务队列\nSequential Queue (并发=1)\n零 SQLite 消除写冲突"]
        RET["4 级渐进检索引擎\nCache → BM25 → RRF → Expand\n常规查询 0 LLM"]
        ING["双轨写入分流器\nmemory / rag · 统一防抖攒批\n附件三级漏斗"]
        DREAM["Auto Dream 调度器\nCron 增量蒸馏 updates/extends/derives\n刷新 interests.yaml"]
        GATE["Inbox 审批 & 语义软删\nDiff Gatekeeper\nforget --dry-run"]
    end

    subgraph L4["L4 · 插件宿主与适配器层 (PluginHost & Adapters)"]
        PHOST["PluginHost (热插拔管理)\n注册/自检/故障隔离/Pointer 路由"]
        PDD["可选插件: builtin:dingtalk-dws\ndws event 脏标记 + chat/minutes/doc\n(社区可扩展 Slack/Feishu/GitHub)"]
        WATCH["文件系统监听器\nchokidar 监听 ~/.bailian-context/\n毫秒刷新内存索引"]
        LLM["LLM & ParseX 适配器\n3 个受控 JSON 纯函数\n临时复杂附件 ParseX"]
    end

    subgraph L5["L5 · 本地纯文本存储与索引 (~/.bailian-context/)"]
        MD["Git 受控真相源\nprofile.md / skills/\ndigest/{personal,procedure,wiki}"]
        HOT["本地热层与原子状态\nactive.md / daily/*.md\nstate.json / inbox.json"]
        IDX["零原生依赖内存索引\nMiniSearch (BM25)\n[[wikilink]] 内存双链图"]
    end

    subgraph L6["L6 · 云端百炼底座 (复用 bailian-cli-core)"]
        BMEM["百炼 Memory v2\n跨端共享 observation & skill\nmeta_data 存 summary/时态"]
        BRAG["百炼知识库 (RAG)\n正式长文档 / 重点听记全文\ncontent_hash 覆盖更新"]
    end

    subgraph CROSS["贯穿切面 (Cross-Cutting)"]
        SEC["安全与隐私切面\nScope 隔离 / 不可信输入防护\n本地零聊天原文残留"]
        OBS["可观测与 Sidecar 切面\ncache/trace-*.jsonl\ncache/stats.json (不进 Git)"]
    end

    CLI --> GW
    CONN --> CLI
    MCP --> GW
    UI --> GW

    GW --> SCOPE --> BFF
    BFF --> RET
    BFF --> QUEUE
    BFF --> GATE

    QUEUE --> ING
    DREAM --> QUEUE
    DREAM --> GATE

    PDD <--> PHOST
    PHOST --> QUEUE
    PHOST --> ING
    WATCH --> IDX
    ING --> LLM
    DREAM --> LLM

    ING --> HOT
    ING --> BRAG
    QUEUE --> MD
    QUEUE --> BMEM
    RET --> IDX
    RET --> BMEM
    RET --> BRAG
    RET --> PHOST
```

### 2.2 分层依赖原则

1. **严格单向依赖**：`L1 Clients` → `L2 Daemon BFF` → `L3 Core Engine` → `L4 PluginHost & Adapters` / `L5 Local Store` / `L6 Cloud Bailian`。
2. **状态收口到单进程**：`pctx serve` 是全系统唯一的写入者，统一持有内存队列、BM25 索引、BFF 缓存和插件宿主 `PluginHost`。
3. **存储与派生解耦**：磁盘 `.md` 是唯一真相源，内存索引可随时 `pctx reindex` 重建；所有运行期观测与热度写入 `cache/` Sidecar，不污染 Git。

### 2.3 仓库内单包目录划分与技术选型

为了遵循 `modelstudioai/cli` 现有架构规范（不把 monorepo 拆碎、不拖慢 `bl` 主包启动），收敛为 **1 个高内聚独立包 `packages/bailian-context`**，内部按目录分层：

```text
packages/bailian-context/           # 独立产品包，workspace:* 依赖 bailian-cli-core
├── package.json                    # 开发期 "private": true；不侵入现有 7 包锁步发布
├── src/
│   ├── shared/                     # 领域类型、Zod Schema、双时态 Frontmatter、Scope 策略
│   ├── store/                      # ~/.bailian-context/ 读写、原子 state.json、MiniSearch + 双链图
│   ├── engine/                     # SequentialQueue、4 级检索(RRF)、双轨写入、Auto Dream、Inbox
│   ├── plugins/
│   │   ├── host.ts                 # PluginHost：动态加载、热启停、命名空间、故障隔离、URI 路由
│   │   ├── contract.ts             # ContextSourcePlugin / PluginHostContext 标准接口
│   │   └── dingtalk-dws/           # 内置可选插件（默认关闭，动态 import 懒加载）
│   ├── adapters/
│   │   ├── bailian/                # 复用 bailian-cli-core（Memory v2 / Knowledge / ParseX）
│   │   └── llm/                    # 3 个受控 JSON 纯函数 + Eval Fixture
│   ├── daemon/                     # Hono HTTP + /mcp 网关 + chokidar + Cron + BFF 内存缓存
│   ├── cli/                        # CLI 命令集 + connectors install 模板生成器
│   └── web-ui/                     # 轻量管理台 SPA（v0.3，构建为静态产物由 daemon 托管）
└── tests/                          # 纯本地单测（Vitest）+ LLM 样本回归集
```

| 能力维度        | 技术选型                                     | 选型理由                                                                |
| :-------------- | :------------------------------------------- | :---------------------------------------------------------------------- |
| 运行时与工具链  | Node.js `>=22.18` / TypeScript / `vite-plus` | 直接复用 `modelstudioai/cli` 仓库工具链与 `bailian-cli-core`            |
| HTTP & MCP 网关 | `Hono` + `@modelcontextprotocol/sdk`         | 极轻量，同时支持 Streamable HTTP `/mcp` 与 Web UI 静态托管              |
| 本地全文检索    | `minisearch` + 内存双链邻接表                | 100% 纯 JS、零 `node-gyp` 编译坑；个人千篇 MD 检索 `< 10ms`             |
| 文件监听与定时  | `chokidar` + `croner`                        | 跨平台稳定防抖；轻量 Cron 驱动夜间蒸馏                                  |
| Markdown 元数据 | `gray-matter` + `zod`                        | 稳定读写与校验 YAML Frontmatter（双时态、`source`、`scope`）            |
| 持久化与版本    | 纯文件 + 原生 `git`                          | 零 SQLite 运维；未来超 3000 篇 MD 可平滑切 Node 原生 `node:sqlite` FTS5 |

---

## 3. 三层存储分工与数据模型

### 3.1 本地目录布局（`~/.bailian-context/`）

```text
~/.bailian-context/
├── config.json                     # 宿主 Scope 映射、插件声明配置、LLM/百炼配置
├── state.json                      # 原子状态：plugins[id] 脏群水位线、KB hash、Dream ckpt
├── inbox.json                      # 待人工 Diff 审批队列（画像/Skill 变更、kb_candidate）
├── profile.md                      # L0 个人静态画像（Git 管理）
├── active.md                       # L1 今日活跃态势（日程/待办/@我/最新会议行动项）
├── interests.yaml                  # 近期关注主题焦点（由 Auto Dream 刷新）
├── skills/                         # 个人方法论与 SOP（整篇加载，Git 管理）
├── daily/                          # 按天记录的摘要卡与原始指针（YYYY-MM-DD.md）
├── digest/                         # 长期精炼记忆（Git 管理，含双时态与 [[wikilink]]）
│   ├── personal/                   # 个人事实与协作偏好
│   ├── procedure/                  # 稳定规范与工程约定
│   └── wiki/                       # 项目/主题架构与决策知识
└── cache/                          # 易失旁路数据（全量 .gitignore，7 天滚动清理）
    ├── trace-YYYY-MM-DD.jsonl      # 每次召回的 query / Tier / 来源 / 耗时 / Token
    └── stats.json                  # 条目访问频次与时间衰减热度 Sidecar
```

### 3.2 三层存储边界清单

| 存储层                            | 定位                  | 明确存什么                                                                                                       | 明确不存什么                                             | 写入触发 & 闸门                                                       |
| :-------------------------------- | :-------------------- | :--------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------- | :-------------------------------------------------------------------- |
| **1. 本地 `~/.bailian-context/`** | 热工作台 & 私密真相源 | `profile.md`、`active.md`、私有 `skills/`、`daily/`、`digest/`、`private` 隐私域记忆、`state.json`、`inbox.json` | 原始聊天流水、大体积二进制附件副本                       | 顺序队列实时落热层；高风险变更须过 `inbox.json`                       |
| **2. 云端百炼 Memory v2**         | 跨端共享短语义记忆    | 跨周有效的项目决策/踩坑结论（`observation`）、非敏感工作偏好、跨端/团队共享 `skill`                              | `private` 域信息、每日碎动态、长文档全文                 | 夜间 `Auto Dream` 同步；听记关键决策直写；画像/Skill 需人工确认       |
| **3. 云端百炼知识库 (RAG)**       | 长成品深度档案馆      | 正式设计稿/Spec/调研报告、重点会议完整听记纪要、API 手册/PDF/PPT、按月合并总结                                   | 碎聊天流水、活跃态势、Skill（防切片漏步）、临时截图/草稿 | `kb sync`、重点听记自动传；群内 `kb_candidate` 须过 `inbox.json` 确认 |

### 3.3 双时态软失效与溯源 Schema

在本地 `digest/*.md` Frontmatter 与百炼 Memory 现有的 `meta_data` 字段中统一遵循如下契约，解决事实演进打架且不引入重型图库：

```yaml
---
id: "mem_20261208_01"
scope: "default" # default (常规可同步域) | private (严格本地私密域，历史 dev/work 自动兼容归一为 default)
summary: "Memory 删除接口强制校验项目白名单" # <= 30 字紧凑预览，供 BFF 渐进披露
valid_from: "2026-12-08T14:00:00+08:00" # 现实生效时间（会议/消息发生时间）
valid_until: null # 被新结论推翻时填失效时间（不物理删除）
superseded_by: null # 指向替代它的新条目 ID
ingested_at: "2026-12-08T23:05:12+08:00" # 系统写入时间
source: "dingtalk://minutes/min_88412" # 不可变证据指针（带插件协议前缀或本地路径）
cloud_node_id: "node_99123" # 云端百炼 Memory 节点 ID（用于后续软失效同步）
links: ["[[digest/wiki/bailian-cli]]"] # 关联主题双链
---
```

> 写入百炼 Memory v2 时，直接将 `summary / scope / valid_from / valid_until / superseded_by / source` 写入现有接口已支持的 `meta_data?: Record<string, unknown>` 中，后端无需任何改动。

---

## 4. 记忆写入链路设计

### 4.1 写入全链路流程图

```mermaid
flowchart LR
    subgraph SRC["1. 五大采集源"]
        S1["Coding Agent\nSKILL → curate --detach\nPreCompact / Stop Hook"]
        S2["无 Shell 宿主\nMCP context_curate"]
        S3["可插拔外部源\n如 dingtalk-dws 插件"]
        S4["文档与附件\n项目文档 / 链接 / 文件"]
        S5["人工介入\n手改 MD / forget --dry-run"]
    end

    subgraph PROC["2. serve 核心汇流与分流"]
        Q["单进程顺序队列\nSequential Queue (并发=1)"]
        PH["PluginHost 信号汇聚\n结构化事件规则直写\n群聊仅标 dirty → 统一 4m/20条防抖\n反向 pullMessages 双向拉取"]
        ROUTE["双轨分流器 (memory vs rag)\n临时复杂附件按需 ParseX\n归档长文档按 hash 直传"]
        W["chokidar 监听\n毫秒刷新内存索引"]
    end

    subgraph HOT["3. 热层与夜间蒸馏"]
        H1["本地热层\nactive.md + daily/*.md\nstate.json 水位线"]
        DR["夜间 Auto Dream (Cron)\n扫近 2 天增量 (max 5 units)\nupdates / extends / derives"]
        INB["人工确认闸门\ninbox.json (Diff 审批)"]
    end

    subgraph STORE["4. 长期存储"]
        LD["本地长期 MD (Git)\nprofile / skills / digest\n含双时态与溯源"]
        CM["云端百炼 Memory v2\n跨端 observation & skill"]
        CR["云端百炼知识库 RAG\n长文档 / 重点听记全文"]
    end

    S1 --> Q
    S2 --> Q
    S3 --> PH --> Q
    S4 --> ROUTE --> Q
    S5 --> W

    Q --> H1
    ROUTE -- "明确归档 / 重点听记 / kb sync" --> CR
    ROUTE -- "群聊 kb_candidate" --> INB

    H1 --> DR
    DR -- "updates(软失效) / extends" --> LD
    DR -- "dev/work 跨端结论" --> CM
    DR -- "derives / 画像与 Skill 变更" --> INB

    INB -- "人工批准" --> LD
    INB -- "人工批准" --> CR
    W -. "增量重建 BM25/双链" .-> LD
```

### 4.2 多终端采集策略（为什么不默认走 MCP）

- **Coding Agent（Claude Code / Cursor / Codex）默认走 `Skill + CLI + Hook`**：
  - `pctx connectors install <agent>` 写入 `SKILL.md` 与 Rules，引导 Agent 调 `pctx curate --detach [-f src/auth.ts]`——免去 MCP Tool Schema 常驻消耗 Token，且 `--detach` 后台异步脱钩不阻塞编码；
  - 配合 `PreCompact`（上下文压缩前刷盘）与 `Stop` Hook，解决长会话遗忘和模型偷懒漏记。
- **无 Shell 客户端（Claude Desktop / 远端 Agent）**：走 MCP Connector（Streamable HTTP `/mcp`）。

### 4.3 群聊、链接、文件与会议听记处理（三级漏斗 + ParseX 边界）

- **聊天对话（四档混合策略，由核心引擎统一调度插件）**：
  1. 结构化强时效事件（日程/待办/审批）：**0 LLM 规则直写 `active.md`**；
  2. 高信噪比成品事件（AI 听记纪要生成完成）：自动拉取结构化摘要与行动项（行动项 → `active.md`，核心决策 → 百炼 Memory，重点会议全文 → 百炼知识库）；
  3. 群聊/私聊消息（3 级白名单）：**本地不存聊天原文**，仅标 `dirty` 脏标记；满足静默 3~5 分钟或满 20 条，反向调插件拉取含自身回复的双向完整对话，1 次 LLM 提炼摘要进 `daily/` 后推进水位线；
  4. 长期蒸馏：每日 1~2 次 Cron 执行 `Auto Dream`。
- **项目正式文档**：原文留原地（Git 仓库或钉钉文档，不复制副本），记忆存「摘要卡 + 路径/URI 指针 + `content_hash`」；定稿同步知识库按 `content_hash` 先删旧 `docId` 再传新版。
- **群分享链接与文件三级漏斗**：
  1. **规则过滤（0 成本不下载）**：过滤非白名单/二进制/超大文件，锁定纯文本 vs 复杂格式（PDF/PPT/Docx/截图）；
  2. **借群聊语境分级（0 额外 LLM）**：在整理群聊摘要的同一次 LLM 调用里顺手打标 `ignore` / `temp_review` / `kb_candidate`；
  3. **按标执行**：
     - **`kb_candidate`** → 默认进 `inbox.json` 确认，确认后下载 **直传百炼知识库**（用百炼内置解析，**不绕道 ParseX**）；
     - **`temp_review`** → 默认只留指针；仅 `@我` 评审或提问按需下载，复杂格式临时走 **ParseX** 转 Markdown 抽 3 行结论进 `daily/` 后即删临时文件。

### 4.4 夜间 `Auto Dream` 与人工审批闸门

- 按 `state.json` Checkpoint 仅扫近 2 天有变动的 `daily/*.md`，单次上限 5 条防膨胀；
- 要求 LLM 输出三类结构化演化操作：`updates`（旧条打 `valid_until` + `superseded_by` 软失效）、`extends`（合并并挂 `[[wikilink]]` 溯源）、`derives`（高阶规律/画像/Skill 修改 → **代码硬拦截进 `inbox.json`**，严禁静默修改）。

---

## 5. 记忆读取链路设计

### 5.1 读取全链路时序图

```mermaid
sequenceDiagram
    autonumber
    participant Agent as 宿主 Agent (CLI / MCP)
    participant BFF as serve (BFF & Scope)
    participant Local as 本地索引 & state.json
    participant Cloud as 百炼 Memory v2 / RAG
    participant Plugin as Source Plugin (按需懒读)

    Note over Agent,BFF: 阶段 A：会话冷启动预热 (~400 tokens)
    Agent->>BFF: profile (绑定宿主 Scope)
    BFF->>Local: 检查已启用插件的脏群表 (dirty == true)
    opt 有刚动过且未防抖的白名单群 (超时 2s 降级)
        BFF->>Plugin: 仅定向 pullMessages 1~2 个脏群补齐 active.md
    end
    BFF-->>Agent: 返回 profile.md + active.md + interests.yaml + 极薄目录

    Note over Agent,BFF: 阶段 B：任务中按需查询 (mode: memories / chunks / hybrid)
    Agent->>BFF: query "..." (默认过滤 valid_until != null)
    BFF->>BFF: Tier 0: 查内存 LRU 缓存 (~0ms)
    alt Tier 0 未命中
        BFF->>Local: Tier 1: 本地 MiniSearch BM25 (<50ms)
        alt 高置信度且分差明显 (非 chunks 模式)
            BFF-->>Agent: 短路直出本地结果 (0 LLM / 0 远端)
        else 进入 Tier 2 多源并行
            par 并行查询 (按 mode 与 Scope 路由)
                BFF->>Local: 本地 BM25 + 双链
                BFF->>Cloud: 百炼 Memory v2 / 百炼知识库
            end
            BFF->>BFF: 算法 RRF 融合 + BFF 裁剪 (正文暂存内存 TTL 10m)
            BFF-->>Agent: 返回短事实正文 + Skill 目录 + 长切片摘要/ID + 指针
        end
    end
    BFF--)Local: 异步旁路记录 cache/trace-*.jsonl & stats.json

    Note over Agent,BFF: 阶段 C：按需精准懒展开 (Tier 3)
    Agent->>BFF: expand <id> / skill use <id> / traverse <path>
    alt 命中 BFF 内存缓存或本地文件
        BFF-->>Agent: 毫秒秒返完整正文 (零远端开销)
    else 命中带协议前缀的外部指针 (如 dingtalk://...)
        BFF->>Plugin: 按 scheme 路由 resolvePointer(uri)
        BFF-->>Agent: 返回原文或 ParseX 结论 (插件未启用则优雅降级)
    end
```

### 5.2 不改后端接口的 BFF 渐进披露策略

- **短 `observation`（30~80 tokens）**：控好 `top_k` 与 `min_score` 一步直接返回精简正文，不画蛇添足增加 Tool Call 延迟；
- **目录与 `skill` 节点**：BFF 截留百炼接口返回的完整 `content`，只吐 `id + skill_name + skill_description + skill_tags` 给 LLM，正文暂存内存；模型选中后调 `skill use <id>` 秒返；
- **长文档切片 / 会议听记**：BFF 优先读取 `meta_data.summary`（或前 100 字预览）+ `id` 返回，完整正文暂存内存 10 分钟，按需 `expand(ids)` 展开。

---

## 6. 核心代码控制流设计

### 6.1 确定性代码与 LLM 的职责边界

路由、并发、防抖、过滤、权限隔离、水位线推进、缓存短路、原子落盘与审批闸门 **100% 由确定性 TypeScript 代码控制**。系统内**只有 3 个受控节点允许调用 LLM**（均封装为严格 Zod 校验的 JSON 纯函数，无权直接操作磁盘）：

1. `summarizeBatch(messages)`：群聊/会话防抖攒批后输出 `{ summary, actionItems, attachments[] }`；
2. `distillDream(dailyDelta, digestIndex)`：夜间蒸馏输出受限条数的 `updates / extends / derives` 操作数组；
3. `synthesizeMultiHop(query, hits)`：仅在 Tier 3 显式多跳难题兜底时触发（常规查询全程 **0 LLM**）。

### 6.2 单进程守护、并发安全与优雅退出

- **单例懒启动**：CLI 探活 `127.0.0.1:<port>/health`，未启动则 `detached` 后台拉起 `pctx serve`。
- **无锁写并发**：所有写路径统一进入 `SequentialQueue`（并发度 `= 1`，按 `jobKey` 幂等去重）；`state.json` 与 `inbox.json` 全部通过 `write(tmp) + rename` 原子替换。
- **优雅退出（`SIGTERM / SIGINT`）**：停接新请求 → 依次调用所有已启用插件的 `plugin.stop()`（如向 `dws event` 发 `SIGTERM` 干净退订，严禁 `kill -9`）→ 排空队列当前写任务 → 原子落盘 `state.json`。

---

## 7. 可插拔 Source Plugin 架构（以 `dingtalk-dws` 为首个官方插件）

### 7.1 核心解耦原则

**防抖定时器、顺序队列、`state.json` 水位线、LLM 摘要、附件三级漏斗、`inbox.json` 审批、百炼同步全部留在核心引擎**；插件只实现外部系统的信号监听、定向拉取与指针懒展开（写一个新办公源插件仅需约 200~400 行薄适配代码）。

```mermaid
flowchart LR
    subgraph CORE["bailian-context 核心引擎 (零外部办公依赖)"]
        HOST["PluginHost\n注册 / 热启停 / 故障隔离\n命名空间 state.plugins[id]"]
        SM["统一引擎能力\n4m/20条防抖 / 顺序队列\nLLM 摘要 & 附件分级 / Inbox 闸门"]
        RES["Pointer Router\n按 URI scheme 路由懒展开\ndingtalk:// · slack:// · github://"]
    end

    subgraph PLUGINS["可插拔 Source Plugins (动态 import 懒加载)"]
        P1["builtin:dingtalk-dws\nscheme: dingtalk\ndws event + chat + minutes + doc"]
        P2["社区插件 (npm / 本地 ESM)\nfeishu / slack / github / linear"]
    end

    P1 -- "emitActive / markDirty / emitArtifactReady" --> HOST
    P2 -. "同一标准接口" .-> HOST
    HOST --> SM
    SM -- "pullMessages / pullArtifact / listActiveBuckets" --> HOST
    HOST --> P1
    RES -- "resolvePointer(uri)" --> HOST
```

### 7.2 标准插件接口契约（`src/plugins/contract.ts`）

```ts
export interface ContextSourcePlugin {
  readonly id: string; // 如 "dingtalk-dws"
  readonly version: string;
  readonly schemes?: string[]; // 认领的指针协议前缀，如 ["dingtalk"]

  /** 1. 环境自检（enable 前或 plugin doctor 时调用） */
  doctor(cfg: unknown): Promise<{ ok: boolean; details: string[] }>;

  /** 2. 生命周期：挂起/优雅停止监听（如 dws event 子进程） */
  start?(host: PluginHostContext, cfg: unknown): Promise<void>;
  stop?(): Promise<void>;

  /** 3. 增量拉取（由核心引擎在防抖/满20条/查询补齐/重连补漏时反向调用） */
  listActiveBuckets?(sinceIso: string): Promise<string[]>;
  pullMessages?(bucketId: string, sinceIso: string, untilIso: string): Promise<StandardMessage[]>;
  pullArtifact?(ref: ArtifactRef): Promise<StandardArtifact>;

  /** 4. 读链路懒展开（遇到 dingtalk://doc/xxx 或 dingtalk://file/xxx 时调用） */
  resolvePointer?(uri: string): Promise<{ text?: string; tempFilePath?: string; mime?: string }>;
}

/** 核心引擎注入给插件的受限能力句柄（插件绝不直接读写 ~/.bailian-context/） */
export interface PluginHostContext {
  readonly pluginId: string;
  readonly scope: "dev" | "work" | "private";
  getState<T>(): T; // 仅读写 state.plugins[pluginId]
  setState<T>(patch: Partial<T>): void;
  emitActiveSignal(item: ActiveSignal): void; // 0 LLM 规则直写 active.md
  markDirty(bucketId: string, meta?: { atMe?: boolean }): void;
  emitArtifactReady(ref: ArtifactRef): void;
  reportHealth(status: "running" | "degraded", reason?: string): void;
}
```

### 7.3 发现、配置与热插拔机制

1. **两种插件来源**：
   - **内置可选插件**（`builtin:dingtalk-dws`）：位于 `src/plugins/dingtalk-dws/`，默认关闭且仅在启用时动态 `import()`；未安装 `dws` 的开源用户零报错、零感知。
   - **外部社区插件**：支持在配置中指定 npm 包名或本地 ESM 路径，核心加载并校验导出契约。
2. **声明式配置（`~/.bailian-context/config.json`）**：
   ```json
   {
     "plugins": {
       "dingtalk-dws": {
         "enabled": true,
         "source": "builtin:dingtalk-dws",
         "scope": "work",
         "config": {
           "profile": "default",
           "subscriptions": ["at-me", "all-direct", "calendar", "todo", "minutes"],
           "tiers": {
             "tier1": ["cid_project_a"],
             "tier2Keywords": ["百炼", "memory"],
             "tier3Ignore": ["cid_alert_bot"]
           },
           "minutesAutoKb": ["cid_project_a"]
         }
       }
     }
   }
   ```
3. **热插与热拔行为**：
   - **插（`pctx plugin enable dingtalk-dws`）**：先跑 `doctor()` 校验本机 `dws` 与登录态 → 写 `config.json` → 调 `POST /v1/plugins/reload` 热启动，无需重启整个 daemon。
   - **拔（`pctx plugin disable dingtalk-dws`）**：调用 `plugin.stop()`（`SIGTERM` 优雅退订 `dws event`）→ 清理该插件内存防抖定时器与 `dingtalk://` 路由；**已沉淀的历史记忆 100% 保留**，未来命中历史 `dingtalk://` 指针展开时优雅降级提示插件未启用。

### 7.4 `dingtalk-dws` 插件内部状态机

```mermaid
stateDiagram-v2
    [*] --> Idle: PluginHost 启动插件
    Idle --> Connecting: spawn dws event 子进程
    Connecting --> CatchUp: 连接就绪 (ready)
    CatchUp --> Listening: 调用 listActiveBuckets 补标休眠期脏群

    Listening --> RuleDirectWrite: 收到日程/待办/审批事件
    RuleDirectWrite --> Listening: host.emitActiveSignal (0 LLM 直写 active.md)

    Listening --> MinutesReady: 收到听记纪要生成完成
    MinutesReady --> Listening: host.emitArtifactReady (核心拉取并三路落盘)

    Listening --> DirtySignal: 收到白名单群或 @我 消息
    DirtySignal --> Listening: host.markDirty (交核心 4m/20条防抖后反向 pullMessages)

    Listening --> BackoffRetry: 子进程断线 / 异常
    BackoffRetry --> Connecting: 遵循 retry_after_seconds 退避重连 + reportHealth(degraded)

    Listening --> Stopping: plugin.stop()
    Stopping --> [*]: 发送 SIGTERM 优雅退订并清理资源
```

### 7.5 三条隔离保障

- **故障域隔离**：插件异常、断线或超时仅将其标为 `degraded` 并退避重试，绝不拖垮 `serve` 主进程或影响 Coding Agent 查本地/百炼记忆。
- **状态命名空间隔离**：插件仅能读写 `state.json` 下 `plugins[pluginId]` 切片。
- **安全域隔离**：强制绑定配置里的 `scope` 且产出自动带 `trust: "external_untrusted"`，核心硬拦截插件直接修改 `profile.md` 与 `skills/`。

---

## 8. 核心接口契约（CLI / HTTP / MCP）

| 能力           | CLI 命令（`pctx ...`）                                   | HTTP 端点（Daemon BFF）  | MCP Tool（无 Shell 宿主） | 核心参数与说明                                                                                                |
| :------------- | :------------------------------------------------------- | :----------------------- | :------------------------ | :------------------------------------------------------------------------------------------------------------ |
| **初始化**     | `init`                                                   | —                        | —                         | 创建 `~/.bailian-context/` 目录、默认配置与 `.gitignore`                                                      |
| **鉴权与配置** | `setup [--show] [--import-bl] [--api-key ...]`           | `GET/POST /v1/setup`     | —                         | 3 级鉴权回退（`pctx config` > `env` > `bl config`），支持手动覆盖各资源 ID（密钥自动 `0o600`）                |
| **云端初始化** | `cloud init [--type all\|memory\|knowledge] [--dry-run]` | `POST /v1/cloud/init`    | —                         | 幂等发现或自动创建云端记忆库套件与知识库+检索服务套件，不绑定 DSH                                             |
| **守护进程**   | `serve [--foreground]` / `stop` / `restart` / `status`   | `GET /health`            | —                         | `serve` 默认后台守护常驻（日志入 `cache/daemon.log`，`--foreground` 前台）；`stop` 校验身份并等待队列优雅排空 |
| **冷启动预热** | `profile [--scope]`                                      | `GET /v1/profile`        | `context_bootstrap`       | 返回 L0 画像 + L1 态势 + 关注焦点 + 极薄目录（先补齐脏群）                                                    |
| **渐进检索**   | `query "<q>" [--mode] [--as-of]`                         | `POST /v1/query`         | `context_recall`          | `mode`: `memories \| chunks \| hybrid`；`asOf`: 时间点回溯                                                    |
| **精准展开**   | `expand <id...>` / `traverse <path>`                     | `POST /v1/expand`        | `context_expand`          | 优先命中 BFF 10m 内存缓存；支持双链与插件 `resolvePointer`                                                    |
| **加载 Skill** | `skill use <id>`                                         | `GET /v1/skills/:id`     | `context_skill_use`       | 整篇加载 Skill 正文（绝不切片）                                                                               |
| **沉淀写入**   | `curate "<text>" [-f file] [--detach]`                   | `POST /v1/curate`        | `context_curate`          | 支持 `--detach` 异步脱钩入队与源码路径绑定                                                                    |
| **知识库同步** | `kb sync [path]`                                         | `POST /v1/kb/sync`       | —                         | 按 `content_hash` 覆盖更新长文档至百炼知识库                                                                  |
| **语义软清理** | `forget "<desc>" [--dry-run]`                            | `POST /v1/forget`        | —                         | 先预览命中的本地 MD 与百炼 Memory ID，确认后批量软失效                                                        |
| **审批管理**   | `inbox list / approve <id> / reject <id>`                | `GET/POST /v1/inbox`     | —                         | 审批 `profile/skills` 变更与群内 `kb_candidate` 入库                                                          |
| **插件热插拔** | `plugin list / enable / disable / add / remove / doctor` | `GET/POST /v1/plugins/*` | —                         | 管理内置与第三方 Source Plugin 及热重载                                                                       |
| **宿主接入**   | `connectors install <agent>`                             | —                        | —                         | 一键注入 Claude Code / Cursor / Codex / Desktop 对应连接器                                                    |

---

## 9. 安全隐私边界与可观测性

### 9.1 四道安全与隐私防线

1. **Scope 硬隔离**：每个接入宿主绑定允许的 Scope 集合（如对外协作 Agent 禁止读 `private` 与内部 `dev` 域），在 L2 中间件强制注入过滤条件。
2. **不可信输入隔离**：所有外部插件产出（群聊、外链、他人附件）自动带 `external_untrusted` 标记，Prompt 隔离且代码层严禁自动改写 `profile.md` 与 `skills/`。
3. **本地零聊天原文残留**：聊天原文仅在内存完成摘要即丢弃，磁盘只留水位线与精炼摘要卡。
4. **凭证不落记忆**：复用本机 `~/.bailian/config.json` 与插件自身凭据（如 `dws`），严禁在 Markdown、Trace 或 `state.json` 记录明文密钥。

### 9.2 可观测性与防污染 Sidecar

- **Context Trace（`cache/trace-YYYY-MM-DD.jsonl`）**：旁路异步记录每次查询的 `query / scope / mode / hitTier(T0~T3) / sources / latencyMs / tokens`，在 Local Web UI 中直接可视化排查。
- **热度统计 Sidecar（`cache/stats.json`）**：独立记录各条目命中频次与时间衰减分，全量 `.gitignore` 且 7 天滚动清理，保持 `git diff` 永远干净。

---

## 10. 研发流程与分阶段开发计划

### 10.1 五条工程纪律

1. **契约先行**：先用 Zod 冻结 `Frontmatter`、`state.json`、`inbox.json`、`ContextSourcePlugin` 及 3 个受控 LLM 纯函数的 Schema。
2. **核心引擎纯本地 TDD**：顺序队列、原子写、BM25 + RRF、双时态过滤、防抖状态机全部走 Vitest + Mock Adapter 单测。
3. **LLM 独立微型回归集**：给 `summarizeBatch` 和 `distillDream` 留存 5~8 条脱敏样本，独立回归 Prompt 质量。
4. **早狗食（Dogfooding）**：v0.1 结束立刻接入自己的 Claude Code 与 Cursor 日常使用（用 `pctx` 记录自身开发决策），凭真实 Trace 驱动 v0.2。
5. **云端与插件灰度上量**：联调百炼先走测试隔离空间；`Auto Dream` 与 `dingtalk-dws` 首周先 `--dry-run` 或只挂 1 个核心群 + AI 听记。

### 10.2 分阶段排期与验收标准（约 7~9 个有效工作日）

| 阶段                                                     | 周期建议 | 核心交付范围                                                                                                                                                                                                                                                                    | 验收标准（DoD）                                                                                      |
| :------------------------------------------------------- | :------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------- |
| **Phase 0**<br>骨架与契约冻结                            | 0.5 天   | • 建分支与 `packages/bailian-context` 骨架（`"private": true`，bin 为 `pctx`）<br>• 完成 `src/shared/` 与 `src/plugins/contract.ts` Schema<br>• 实现 `pctx init`                                                                                                                | `vp check && vp test` 绿灯；`pctx init` 生成干净的 `~/.bailian-context/` 与 `.gitignore`             |
| **Phase 1 (v0.1)**<br>本地极简闭环<br>_(自用起点)_       | 2~3 天   | • `store`（MD 读写、原子 `state.json`、`MiniSearch` + 双链）<br>• `engine`（`SequentialQueue`、T0/T1 检索、`profile`）<br>• `daemon`（Hono HTTP + `/mcp` + `chokidar` + `trace/stats`）<br>• `cli`（`serve / profile / query / expand / curate --detach / connectors install`） | Claude Code 与 Cursor 跨终端共享本地记忆；`PreCompact` 刷盘可用；本地检索 `< 50ms`；**开始日常自用** |
| **Phase 2 (v0.2)**<br>百炼双底座 +<br>夜间蒸馏治理       | 2~3 天   | • `adapters/bailian`（复用 `bailian-cli-core` 对接 Memory v2 / RAG / LLM）<br>• `engine`（T2 并行 + RRF + BFF 10m 缓存裁剪 + Scope 隔离）<br>• `Auto Dream`（双时态软失效、`updates/extends/derives`）<br>• `cli`（`inbox approve/reject`、`kb sync`、`forget --dry-run`）      | 跨端同步短记忆；设计文档多版同步知识库不重复；冲突事实不打架；高风险变更 100% 进审批                 |
| **Phase 3 (v0.3)**<br>插件宿主 + `dingtalk-dws` + Web UI | 2~3 天   | • `plugins/host.ts`（动态加载、热启停、`plugin` CLI、URI 路由）<br>• `plugins/dingtalk-dws`（`dws event` 监管 + `chat/minutes/doc` + 重连补漏 + 附件三级漏斗/ParseX）<br>• `web-ui`（Inbox Diff 审批台、Context Trace 排查页、插件与白名单面板）                                | `plugin enable/disable` 热插拔零报错；未装 `dws` 零影响；合盖重连零漏消息；听记自动三路落盘          |

---

## 11. 已决议设计收敛项（Resolved Decisions）

1. **可见域极简收敛（移除 `dev / work` + `private` 可选上云开关）**：个人单用户场景无需拆分 `dev / work`，统一收敛为两级 Scope：`default`（常规可上云同步上下文）与 `private`（默认对 Coding/外部宿主隐藏，且默认 `bailian.syncPrivate: false`、`dream.includePrivate: false` 做到 100% 纯本地不出网；当用户有跨端同步私密笔记的强需求时，可通过 `pctx setup --sync-private true --include-private true` 显式开启，上云后 Memory 借 `meta_data.scope: "private"`、知识库借 `[private] ` 文档名前缀在 BFF 层继续按 `hostProfile` 强隔离，绝不向 `default` 宿主泄漏）；历史 `dev / work` Frontmatter 自动无损归一为 `default`。
2. **百炼鉴权与云端资源自动化（零 DSH 绑定）**：完全不与 DSH（`~/.bailian/personal-memory/config.json`）耦合；鉴权按 `~/.bailian-context/config.json` → 环境变量 → `~/.bailian/config.json`（遵循 `active_config`）三级回退；通过 `pctx setup` 支持手动覆写任意凭证与资源 ID，通过 `pctx cloud init --type <all|memory|knowledge>` 一键幂等开通或复用单套记忆库（`userId / libraryId / obsProjectId / skillProjectId`）与知识库套件（`categoryId / indexId / agentId`）。
3. **本机 Daemon 安全与缓存一致性**：`pctx serve` 强制校验 `Host`、`Origin`、`Sec-Fetch-Site` 与 `daemon.pid`（`0o600`）中的 `x-pctx-token`；当本机同 `home` 的 Daemon 在线时，CLI 自动经由 Daemon 路由以共享 10 分钟 `expandCache`、T0 查询缓存与单进程 `SequentialQueue`。
4. **笔记本合盖休眠与冷启动 Dream 自动补跑**：`pctx serve` 启动 2 秒后及每 30 秒通过 `DreamEngine.maybeCatchUp` 回溯上次 `dreamCheckpoint` 与未蒸馏 `daily/*.md` 之间是否跨过 Cron 调度点（如夜间合盖休眠错过 `23:00`），唤醒后自动补跑；针对开盖瞬间 Wi-Fi 尚未重连的网络抖动内置 `1m → 5m → 15m` 退避重试，同时确保空周末后新建下午笔记绝不误触发；CLI 亦提供 `pctx dream --if-due` 供无守护场景幂等调用。
