# `bailian-context`（`pctx`）工程规格说明书（Spec）

> **关联文档**：[设计文档](./design.md) · [开发实施计划](./plan.md)  
> **包路径**：`packages/bailian-context` · **CLI 命令**：`pctx` · **本地数据目录**：`~/.bailian-context/`（支持 `PCTX_HOME` 环境变量覆盖以实现测试完全隔离）

---

## 1. 本地文件系统与配置契约

### 1.1 根目录定位

1. 环境变量 `PCTX_HOME` 若非空，作为数据根目录；
2. 否则默认为 `path.join(os.homedir(), ".bailian-context")`。

### 1.2 目录与默认文件（`pctx init` 幂等生成）

```text
<PCTX_HOME>/
├── .gitignore                  # 忽略 cache/、daemon.pid、*.tmp
├── config.json                 # 配置与 Scope/插件声明
├── state.json                  # 原子状态（水位线、KB hash、Dream checkpoint、plugins[id]）
├── inbox.json                  # 人工审批提案队列
├── profile.md                  # L0 静态个人画像
├── active.md                   # L1 今日活跃态势
├── interests.yaml              # 近期关注主题焦点
├── skills/                     # 个人 SOP 方法论（整篇加载）
├── daily/                      # 按天记录的摘要卡 YYYY-MM-DD.md
├── digest/
│   ├── personal/               # 个人偏好与事实
│   ├── procedure/              # 规范与工程约定
│   └── wiki/                   # 项目架构与决策
└── cache/                      # 易失旁路（7 天自动清理，不进 Git）
    ├── trace-YYYY-MM-DD.jsonl
    └── stats.json
```

### 1.3 `config.json` Schema

```ts
{
  version: 1,
  daemon: {
    host: "127.0.0.1",
    port: 4321,
    cacheTtlMs: 600_000,          // BFF expand 缓存 TTL（10 分钟）
    traceRetentionDays: 7
  },
  scopes: {
    default: "default",
    profiles: {
      "claude-code": ["default"],
      "cursor": ["default"],
      "codex": ["default"],
      "desktop": ["default", "private"],
      "external": ["default"]
    }
  },
  retrieval: {
    // 旧 t1MinScore 和 t1ScoreGap 兼容读取，不影响云端检索。
    rrfK: 60,
    defaultTopK: 8,
    shortContentMaxChars: 240
  },
  dream: {
    enabled: true,
    cron: "0 23 * * *",
    scanDays: 2,
    maxUnits: 5,
    includePrivate: false         // 默认 false：夜间蒸馏不将 private 条目/片段发往云端大模型
  },
  bailian: {
    enabled: false,               // 执行 pctx cloud init 或 pctx setup --enable-cloud 后启用
    syncPrivate: false,           // 默认 false：是否允许 private 域同步至百炼记忆库与知识库（[private] 前缀隔离）
    apiKey?: string,              // 存在时 config.json 强制 0o600 权限
    workspaceId?: string,
    baseUrl?: string,
    memory: {
      userId?: string,
      libraryId?: string,
      obsProjectId?: string,
      skillProjectId?: string,
      planVersion: "pro" | "lite"
    },
    knowledge: {
      categoryId?: string,
      indexId?: string,
      agentId?: string
    },
    llm: {
      summaryModel: "qwen-turbo",
      dreamModel: "qwen-plus"
    }
  },
  plugins: Record<string, {
    enabled: boolean,
    source: string,               // "builtin:dingtalk-dws" 或 npm/本地路径
    scope: "default" | "private",
    config: Record<string, unknown>
  }>
}
```

### 1.4 Markdown Frontmatter 与双时态契约

所有 `digest/**/*.md`、`skills/**/*.md` 可选携带 YAML Frontmatter（`--- ... ---`）：

- `id`: 唯一稳定 ID（缺省按相对路径生成）
- `scope`: `"default" | "private"`（缺省 `"default"`；旧版 `"dev" | "work"` 读取时自动归一为 `"default"`）
- `kind`: `"personal" | "procedure" | "wiki" | "skill" | "daily"`
- `summary`: 紧凑摘要（推荐 <= 80 字符），供 BFF 渐进披露
- `valid_from`: ISO 8601 生效时间
- `valid_until`: `string | null`（非 `null` 表示已被推翻/软失效，默认查询过滤）
- `superseded_by`: `string | null`（指向替代条目 ID）
- `ingested_at`: ISO 8601 写入时间
- `source`: 不可变证据指针（如 `local:src/auth.ts`、`dingtalk://minutes/min_123`）
- `tags`: `string[]`
- `links`: `string[]`（同时自动解析正文中的 `[[...]]` 双链）
- `skill_name` / `skill_description` / `skill_tags`: `kind === "skill"` 时必填/自动补齐

### 1.5 `state.json` 与原子写入契约

- 所有对 `state.json` 和 `inbox.json` 的落盘必须执行：`writeFileSync(tmpPath)` → `renameSync(tmpPath, targetPath)`。
- 结构：

```ts
{
  version: 1,
  dreamCheckpoint: string | null,
  kbDocs: Record<string, {
    docId: string,
    fileId?: string,
    indexId?: string,
    contentHash: string,
    scope: Scope,
    categoryId: string,
    updatedAt: string
  }>,
  plugins: Record<string, Record<string, unknown>>
}
```

### 1.6 `inbox.json` 审批提案契约

```ts
{
  version: 1,
  items: Array<{
    id: string,
    createdAt: string,
    status: "pending" | "approved" | "rejected",
    decidedAt?: string,
    kind: "profile_update" | "skill_update" | "digest_derive" | "kb_candidate",
    scope: Scope,
    title: string,
    reason: string,
    source?: string,
    trust: "agent" | "dream" | "external_untrusted",
    payload: {
      targetPath?: string,
      before?: string,
      after?: string,
      filePath?: string,
      uri?: string,
      categoryId?: string,
      metadata?: Record<string, unknown>
    }
  }>
}
```

---

## 2. 检索与写入引擎规格

### 2.1 顺序任务队列（`SequentialQueue`）

- 单进程内存队列，严格并发度 `1`。
- 支持 `jobKey` 幂等去重：同 `jobKey` 仍在排队或执行时直接复用结果，避免重复落盘。
- 单任务抛错不影响后续任务推进；支持 `drain()` 供 `SIGTERM` 优雅关闭等待当前任务完成。

### 2.2 本地 BM25 + 双链索引

- 分词器同时支持 **英文/代码标识符（含 camelCase / snake_case 拆分）** 与 **中文 CJK 连续 bigram + unigram**，确保中英文混合与代码符号（如 `memory_library_id`、`SIGTERM`）均可高精度命中。
- Okapi BM25 参数：`k1 = 1.5, b = 0.75`，字段加权：`title/skill_name (3.0) > summary/tags (2.0) > body (1.0)`。
- 双链图维护 `outlinks: Map<path, Set<target>>` 与 `inlinks: Map<path, Set<source>>`，支持 `traverse(path, depth=1)`。

### 2.3 4 级渐进检索漏斗（`handleQuery`）

1. **Scope 硬校验**：按 `hostProfile` 计算允许的 `Scope[]`，请求越权直接裁剪或拒绝。
2. 主动查询默认发送简短检索词到授权云库，`cloud: false` 或 CLI `--no-cloud`（兼容 `--local`）只查本地，不补拉插件数据。自动 Hook 的 smart 模式先本机后云端，parallel 同时检索，均在授权范围内发送从当前问题提取的精简主题词，可复用有效结果。local 仅本机，off 关闭自动召回。
3. **Tier 0（内存 LRU 缓存）** 仅复用本地结果，主动查询不复用已完成的云结果。
4. **Tier 1（本地 BM25）** 高分命中也保留当次授权的云查询。
5. **Tier 2（多源并行 + 算法 RRF 融合）**：
   - `memories` 模式：Local + 百炼 Memory v2
   - `chunks` 模式：Local 文档卡 + 百炼 Knowledge RAG
   - `hybrid` 模式：三路并行
   - RRF 公式：`score = Σ 1 / (k + rank_i)`（默认 `k = 60`）。
   - 双时态过滤：无 `asOf` 时过滤 `valid_until != null`；有 `asOf` 时保留 `valid_from <= asOf && (!valid_until || valid_until > asOf)`。
   - BFF 裁剪规则：
     - 短 `observation`（`<= 240` 字符）：直接返回精简正文；
     - `skill` 节点：仅返回 `id + skill_name + skill_description + skill_tags`，正文暂存 10m 内存缓存；
     - 长文档切片 / 长节点（`> 240` 字符）：仅返回 `summary`（或前 120 字符预览）+ `id` + `source` + 有限 `inlinks/outlinks`，完整正文暂存内存缓存。
6. **Tier 3（按需展开 `expand / skill use / traverse`）**：优先命中 BFF 内存缓存；未命中则读本地文件、调用百炼 `skill-export` 或按 URI `scheme` 路由插件 `resolvePointer(uri)`。
7. **旁路观测**：每次查询异步写入 `cache/trace-YYYY-MM-DD.jsonl` 与更新 `cache/stats.json`。

### 2.4 受控 LLM 3 纯函数契约

所有 LLM 调用均要求返回严格 JSON 并通过 Zod 校验，绝不授予工具/写磁盘权限：

1. `summarizeBatch(messages)` → `{ summary: string, actionItems: string[], decisions: string[], attachments: Array<{ name: string, uri?: string, disposition: "ignore" | "temp_review" | "kb_candidate", scope: Scope, reason: string }> }`
2. `distillDream(dailyDelta, existingIndex)` → `{ operations: Array<{ type: "updates" | "extends" | "derives", targetKind: "personal" | "procedure" | "wiki" | "profile" | "skill", targetId?: string, title: string, summary: string, content: string, scope: Scope, source: string, links?: string[] }>, interests: string[] }`（代码硬截断 `operations.length <= maxUnits`）
3. `synthesizeMultiHop(query, hits)` → `{ answer: string, citations: string[] }`

---

## 3. HTTP REST & MCP 协议契约

### 3.1 HTTP REST（默认 `http://127.0.0.1:4321`）

| 方法与路径                   | 说明                                                                                                            |
| :--------------------------- | :-------------------------------------------------------------------------------------------------------------- |
| `GET /health`                | 返回 `{ ok: true, pid, version, homeHash, uptimeMs, indexVersion, plugins }`                                    |
| `GET/POST /v1/setup`         | 查看脱敏配置状态或更新鉴权与云端资源 ID（需 `x-pctx-token`）                                                    |
| `POST /v1/cloud/init`        | Body: `{ type?: "all" \| "memory" \| "knowledge", prefix?, dryRun? }`（需 `x-pctx-token`）                      |
| `GET /v1/profile`            | Query: `scope`, `host` → 返回 L0 + L1 + `interests` + 极薄能力/Skill 目录                                       |
| `POST /v1/query`             | Body: `{ query, cloud?: boolean, mode?, scope?, host?, topK?, asOf? }` → 返回 `{ tier, items, traceId, cloud }` |
| `POST /v1/expand`            | Body: `{ ids: string[], host? }` → 返回完整展开内容                                                             |
| `GET /v1/traverse`           | Query: `path`, `depth?` → 返回双链邻域                                                                          |
| `GET /v1/skills/:id`         | 返回整篇 Skill 正文                                                                                             |
| `POST /v1/curate`            | Body: `{ text, scope?, files?, kind?, mode?, detach? }` → 串行入队写入                                          |
| `POST /v1/kb/sync`           | Body: `{ path, scope?, categoryId?, dryRun? }` → 按 `content_hash` 覆盖同步知识库                               |
| `POST /v1/forget`            | Body: `{ query, scope?, dryRun? }` → 预览或执行本地+百炼软失效                                                  |
| `POST /v1/dream`             | Body: `{ dryRun?, ifDue? }` → 手动触发或按错过 Cron 窗口补跑增量 Auto Dream                                     |
| `GET /v1/inbox`              | 列出审批提案                                                                                                    |
| `POST /v1/inbox/:id/approve` | 批准提案并入顺序队列应用                                                                                        |
| `POST /v1/inbox/:id/reject`  | 拒绝提案                                                                                                        |
| `GET /v1/traces`             | Query: `date?`, `limit?` → 返回最近 Context Trace                                                               |
| `GET /v1/plugins`            | 列出插件状态与配置                                                                                              |
| `POST /v1/plugins/reload`    | 热重载插件启停配置                                                                                              |
| `POST /mcp`                  | MCP Streamable HTTP JSON-RPC 2.0 端点                                                                           |
| `GET /`                      | 托管 Local Web UI 静态页面                                                                                      |

### 3.2 MCP Tool 清单（`/mcp` & `pctx mcp-stdio`）

- `context_bootstrap` → 映射 `GET /v1/profile`
- `context_recall` → 映射 `POST /v1/query`
- `context_expand` → 映射 `POST /v1/expand`
- `context_skill_use` → 映射 `GET /v1/skills/:id`
- `context_curate` → 映射 `POST /v1/curate`

---

## 4. 可插拔 Source Plugin 规格

### 4.1 统一托管机制（`PluginHost`）

- 插件只通过 `PluginHostContext` 发出 `emitActiveSignal` / `markDirty` / `emitArtifactReady`，严禁直接写磁盘。
- 核心 `PluginHost` 统一管理每个 `(pluginId, bucketId)` 的 **4 分钟静默防抖定时器** 与 **满 20 条即时触发**，以及状态切片 `state.plugins[pluginId]`。
- 当 `resolvePointer(uri)` 命中未启用插件的 `scheme` 时，返回 `{ unavailable: true, message: "Plugin <id> is not enabled..." }` 优雅降级。

### 4.2 内置插件 `builtin:dingtalk-dws`

- **默认状态**：`enabled: false`，动态 `import()` 懒加载。
- **支持订阅**：`at-me`、`all-direct`、`calendar`、`todo`、`minutes`（遵循 3 级群白名单 `tier1 / tier2Keywords / tier3Ignore`）。
- **子进程监管**：启动 `dws event`，退出时发 `SIGTERM` 等待干净退订；异常断开遵循 `retry_after_seconds` 指数退避，重连成功立刻调用 `listActiveBuckets`（`dws chat +recent-conversations`）补漏。
- **定向拉取**：`pullMessages` 调 `dws chat +chat-messages` 拉取双向完整对话；`pullArtifact` 调 `dws minutes` 拉结构化摘要与行动项；`resolvePointer` 识别 `dingtalk://doc/...`、`dingtalk://chat/...`、`dingtalk://file/...`。

---

## 5. 验收测试矩阵

| 模块      | 必须覆盖的自动化测试                                                                                                                                                                   |
| :-------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared`  | Zod Schema 正反例、Frontmatter 读写保真、Scope 权限边界矩阵                                                                                                                            |
| `store`   | 原子写不损坏、CJK+英文+代码标识符 BM25 排序、`[[wikilink]]` 双向图、`valid_until` 双时态过滤、`asOf` 回溯、Sidecar 7 天清理                                                            |
| `engine`  | `SequentialQueue` 并发写串行无冲突 + jobKey 幂等、T0/T1 短路、T2 RRF 融合 + BFF 截断暂存展开、Auto Dream `updates/extends/derives` 硬拦截审批、`kb sync` hash 防重、`forget --dry-run` |
| `daemon`  | HTTP 全端点集成测试、MCP JSON-RPC (`initialize`/`tools/list`/`tools/call`)、chokidar 热改文件秒级刷新索引、Web UI 页面与 API 联调                                                      |
| `cli`     | `init / profile / query / curate / expand / kb sync / forget / inbox / plugin / connectors install`（含生成的 `SKILL.md` / Hook / `.mcp.json` 内容校验）                               |
| `plugins` | 热启停 `enable/disable`、插件故障隔离不崩 daemon、`dingtalk-dws` 模拟子进程事件流（日程直写、群聊 20 条/防抖触发、听记三路分流、重连补漏、`SIGTERM` 退订、`resolvePointer` 降级）      |
