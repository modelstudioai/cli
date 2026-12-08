# `bailian-context`（`pctx`）开发实施计划（Plan）

> **分支**：`feat/bailian-context`（基于 `origin/main` 创建）  
> **提交纪律**：每个 Phase 完成后运行 `vp check`、`vp test`、`vp pack`（构建），全部绿灯后提交一个清晰的 Commit 并推送远端 `origin feat/bailian-context`。

---

## Phase 0：仓库骨架、核心契约与 `pctx init`

### 交付清单

1. **文档**：`docs/context/design.md`、`docs/context/spec.md`、`docs/context/plan.md`
2. **包配置**：
   - `packages/bailian-context/package.json`（`name: "bailian-context"`, `private: true`, `bin: { "pctx": "dist/pctx.mjs" }`, 依赖 `bailian-cli-core: workspace:*`, `zod`, `yaml`, `chalk`, `cross-spawn`）
   - `packages/bailian-context/tsconfig.json` & `vite.config.ts`（对齐 `packages/kscli` 规范）
3. **核心契约 (`src/shared/`)**：
   - `types.ts` & `schemas.ts`（Config / State / Inbox / Frontmatter / Query / Curate / LLM 3 纯函数 Zod Schema）
   - `scope.ts`（Scope 权限校验与过滤策略）
   - `frontmatter.ts`（基于 `yaml` 的 Markdown Frontmatter 解析/序列化 + `[[wikilink]]` 提取）
   - `paths.ts`（`PCTX_HOME` 解析与原子文件读写 `writeJsonAtomic`）
   - `errors.ts`（结构化错误定义）
4. **插件标准契约 (`src/plugins/contract.ts`)**：`ContextSourcePlugin` & `PluginHostContext`
5. **初始化命令 (`src/store/init.ts` + 最小 CLI 入口)**：`pctx init` 幂等生成 `~/.bailian-context/` 目录结构、默认模板与 `.gitignore`
6. **单测**：`tests/shared.test.ts`、`tests/init.test.ts`

### 验收与推送

- `pnpm --filter bailian-context run check && pnpm --filter bailian-context run test && pnpm --filter bailian-context run build`
- `git commit -m "feat(context): add design/spec/plan docs and Phase 0 bailian-context skeleton"` + `git push -u origin feat/bailian-context`

---

## Phase 1 (v0.1)：本地极简闭环 + Daemon BFF + Connectors

### 交付清单

1. **本地存储与派生索引 (`src/store/`)**：
   - `markdown-store.ts`（读写 `profile.md` / `active.md` / `interests.yaml` / `daily/` / `digest/` / `skills/`，含软失效更新）
   - `state-store.ts`（原子读写 `state.json` 与 `inbox.json`）
   - `bm25-index.ts`（中英文+代码标识符分词的 Okapi BM25 索引 + `[[wikilink]]` 双向图 `inlinks/outlinks` + `traverse`）
   - `sidecar.ts`（`cache/trace-YYYY-MM-DD.jsonl` 追加与读取、`cache/stats.json` 热度记录、7 天过期自动清理）
2. **核心引擎 (`src/engine/`)**：
   - `queue.ts`（`SequentialQueue` 并发度 1 + `jobKey` 幂等去重 + `drain()`）
   - `lru-cache.ts`（通用 TTL LRU 缓存，服务 T0 Query Cache 与 BFF 10m Expand Cache）
   - `rrf.ts`（无 LLM RRF 算法融合与双时态过滤）
   - `context-engine.ts`（`profile` 拼装、T0/T1/T2 检索引擎、BFF 渐进裁剪与暂存、`expand` / `traverse` / `skillUse`、`curate`）
3. **常驻守护进程 (`src/daemon/`)**：
   - `server.ts`（Node HTTP 服务器：REST `/v1/*` + `/health` + `/mcp` + 静态页面托管）
   - `mcp.ts`（MCP 2025-03-26 JSON-RPC 2.0 处理器，同时支持 Streamable HTTP 与 `stdio`）
   - `watcher.ts`（递归防抖监听 `~/.bailian-context/` 增量刷新内存索引）
   - `lifecycle.ts`（单例 PID 探活、懒启动、优雅 `SIGTERM` 退订与排空队列）
4. **CLI 与多终端连接器 (`src/cli/`)**：
   - 完整命令：`init / serve / stop / status / profile / query / expand / traverse / skill use / curate (--detach) / reindex / mcp-stdio / connectors install <claude|cursor|codex|desktop>`
   - `connectors.ts`（一键生成 `SKILL.md`、`Rules`、`PreCompact` & `Stop` Hook 配置、`.mcp.json`）
5. **测试**：`tests/store.test.ts`、`tests/engine-local.test.ts`、`tests/daemon-mcp.test.ts`、`tests/connectors.test.ts`

### 验收与推送

- 全量 check + test + build 通过
- `git commit -m "feat(context): implement Phase 1 local store, daemon BFF, MCP, and CLI connectors"` + `git push`

---

## Phase 2 (v0.2)：百炼双底座 + 夜间 Auto Dream + 治理闸门

### 交付清单

1. **百炼双底座适配器 (`src/adapters/bailian/`)**：
   - `client.ts`（基于 `bailian-cli-core` 解析 `~/.bailian/config.json` 与 `DASHSCOPE_API_KEY`，构造 `Client`）
   - `memory-adapter.ts`（百炼 Memory v2 检索、写入携带双时态 `meta_data`、PATCH 软失效、`skill-export` 按需展开）
   - `knowledge-adapter.ts`（百炼 Knowledge RAG 检索、按 `content_hash` 先删旧 docId 再 OSS lease 上传覆盖同步）
   - `parsex-adapter.ts`（调用 `bailian-cli-core` ParseX 能力解析临时复杂附件为 Markdown）
2. **受控 LLM 3 纯函数 (`src/adapters/llm/`)**：
   - `provider.ts`（基于百炼 OpenAI-compatible Chat API 的结构化 JSON 调用 + Zod 严格解析 + 可注入 Mock 接口）
   - `prompts.ts`（`summarizeBatch`、`distillDream`、`synthesizeMultiHop` 专用提示词，含不可信输入隔离边界）
3. **引擎升级 (`src/engine/`)**：
   - T2 多源并行检索（Local + 百炼 Memory v2 + 百炼 Knowledge RAG）+ 算法 RRF 融合 + BFF 渐进裁剪
   - `dream.ts`（增量扫描近 2 天 `daily/`，硬限 `maxUnits`，`updates` 双时态软失效并同步百炼、`extends` 双链合并、`derives` 硬拦截进 `inbox.json`、刷新 `interests.yaml`）
   - `scheduler.ts`（5 字段标准 Cron 调度器驱动夜间 `Auto Dream`）
   - `governance.ts`（`inbox list/approve/reject`、`kb sync`、`forget --dry-run` 跨本地+百炼语义软删除）
4. **CLI & HTTP 补齐**：`pctx dream [--dry-run]`、`pctx inbox list/approve/reject`、`pctx kb sync`、`pctx forget "<desc>" [--dry-run]`
5. **测试**：`tests/bailian-adapters.test.ts`、`tests/dream-governance.test.ts`、`tests/llm-eval-fixtures.test.ts`

### 验收与推送

- 全量 check + test + build 通过
- `git commit -m "feat(context): implement Phase 2 Bailian adapters, Auto Dream, and Inbox governance"` + `git push`

---

## Phase 3 (v0.3)：可插拔 `PluginHost` + `builtin:dingtalk-dws` + Local Web UI

### 交付清单

1. **可插拔宿主 (`src/plugins/host.ts`)**：
   - 内置插件动态 `import()` 懒加载 + 外部 npm/本地 ESM 插件加载与契约校验
   - 统一托管 `4min` 静默防抖 + `20` 条封顶触发、查询前脏表即时补齐、附件三级漏斗（`ignore / temp_review / kb_candidate`）
   - 独立状态命名空间 `state.plugins[id]`、故障隔离（`degraded` 标记不崩主进程）、URI `scheme` 懒展开路由与优雅降级
   - 热重载接口 `POST /v1/plugins/reload`
2. **官方内置插件 (`src/plugins/dingtalk-dws/`)**：
   - `doctor` 检查本机 `dws` CLI 与登录态
   - `dws event` 子进程监管（`SIGTERM` 优雅退订、`retry_after_seconds` 退避重连、重连后 `listActiveBuckets` 补漏）
   - 4 档分流：日程/待办/审批规则直写 `active.md`、3 级群白名单过滤 + `markDirty`、听记纪要生成完成三路落盘
   - `pullMessages`（`dws chat` 双向拉取）、`pullArtifact`（`dws minutes`）、`resolvePointer`（`dingtalk://doc|chat|file/...` + 临时复杂附件 ParseX）
3. **CLI 插件管理**：`pctx plugin list / enable / disable / add / remove / doctor`
4. **Local Web UI (`src/web-ui/`)**：
   - 零外网依赖、亮暗自适应的内嵌单页管理台，挂在 `http://127.0.0.1:<port>/`
   - 三大视图：**Inbox Diff 审批台**、**Context Trace 排查台**、**插件与钉钉白名单/脏群面板**
5. **测试与收尾**：
   - `tests/plugin-host.test.ts`、`tests/dingtalk-dws.test.ts`、`tests/web-ui.test.ts`
   - 编写 `packages/bailian-context/README.md`
   - 全仓库运行 `vp check` + `vp test` + `vp build`（含公开内容敏感信息自检）

### 验收与推送

- 全量 check + test + build 通过
- `git commit -m "feat(context): implement Phase 3 PluginHost, dingtalk-dws plugin, and Local Web UI"` + `git push`

---

## Phase 4 (Review Hardening & Cloud Init)：代码审查收敛、Scope 极简化与云端一键初始化

### 交付清单

1. **Scope 收敛**：移除 `dev / work` 拆分，统一为 `default | private` 两级可见域（兼容旧版 `dev / work` 自动归一为 `default`）。
2. **鉴权解耦与 `pctx setup` / `pctx cloud init`**：
   - 完全不绑定 DSH（`~/.bailian/personal-memory/config.json`），按 `~/.bailian-context/config.json` → 环境变量 → `~/.bailian/config.json`（`active_config`）三级回退。
   - 新增 `pctx setup` 支持写入/覆写基础鉴权与各云端资源 ID（存储 `apiKey` 时强制 `0o600` 权限，展示自动脱敏）。
   - 新增 `pctx cloud init --type <all|memory|knowledge> [--prefix pctx] [--dry-run]`，幂等复用或自动创建百炼 Memory 库/提取规则与百炼知识库类目/索引/检索服务。
3. **全量 Review 问题修复**：
   - 修复 `readConfigFile(profileName, blConfigPath)` 参数顺序；
   - 修复知识库同步补齐 `RAG_PATHS.indexJobCreate` 导入索引与 `RAG_PATHS.indexDeleteFile` 旧文档删索引，以及临时产物采用稳定 `logicalKey`（URI）；
   - 修复 `BailianParsexAdapter` 为真实两步异步 `parse/submit` + `parse/result` 轮询协议；
   - 修复 `BailianMemoryAdapter` Skill 节点软失效补齐 `skill_name / skill_description / skill_tags` 及 `addMemory` 事件轮询持久化 `cloud_node_id`；
   - 修复 `dingtalk-dws` 官方 `dws` CLI 契约（`--flatten -f ndjson`、`stderr` `[event] ready`、`--group` / `--open-dingtalk-id`、整秒 ISO 时间戳、`0/2/1` 重试预算与仅 Tier1+`@me` 精准重连补漏）；
   - 修复 `PluginHost.flushBucket` 并发新事件竞态、路径穿越防护（`assertPathWithinDir`）、Watcher 过滤非 `.md` 与内部写回声、Daemon 本地 Token + CSRF 防护，以及 CLI 自动经由在线同 `home` Daemon 路由。
