# `bl knowledge` 命令完整用法指南

> `bl knowledge` / `kscli` 知识库 CLI 命令总览，覆盖知识库子命令。按入口查阅自动生成的 [bl 命令手册](../../skills/bailian-knowledge/references/commands/knowledge.md) 和 [kscli 命令手册](../../skills/bailian-knowledge/references/commands/kscli.md)。

首次体验请参阅 [init 初始化完整手册](init.md)：包含样例内容、参数、预览与确认、恢复及清理说明。

新增文档命令：[doc sync 目录增量同步](doc.md#doc-sync) · [doc import 已有文件导入](doc.md#doc-import)。

---

## 目录

1. [概述](#概述)
2. [核心概念与实体关系](#核心概念与实体关系)
3. [通用约定](#通用约定)
4. [典型工作流](#典型工作流)
5. [命令手册](#命令手册)
   - [知识库管理](#知识库管理) → [完整手册](kb.md)
   - [文档管理](#文档管理) → [完整手册](doc.md)
   - [检索服务管理](#检索服务管理) → [完整手册](service.md)
   - [Chunk 管理](#chunk-管理) → [完整手册](chunk.md)
   - [数据中心文件管理](#数据中心文件管理) → [完整手册](file.md)
   - [数据中心数据集与分类](#数据中心数据集与分类) → [完整手册](collection-category.md)
   - [检索与对话](#检索与对话) → [完整手册](search-chat.md)
6. [常见错误与排查](#常见错误与排查)
7. [附录：命令速查表](#附录命令速查表)

---

## 概述

`bl knowledge` 是阿里云百炼 CLI 的知识库命令组，覆盖 RAG（检索增强生成）全链路能力：

- **知识库全生命周期管理**：创建、查看、更新、删除、监控
- **文档管理**：同步目录、上传本地文件、注册 OSS 文件、导入已有文件、查看解析状态、删除、打标签
- **Chunk 级运维**：直接增删改查知识库中的内容切片
- **检索服务管理**：创建/部署/复制/删除 Q&A 和检索服务（agent），管理 draft 与发布版本
- **数据中心管理**：文件、数据集（collection）、分类的增删查
- **检索与对话**：语义检索（search）、多轮对话（chat）

命令按功能域分为 7 组。所有命令均使用 DashScope API Key 鉴权。

---

## 核心概念与实体关系

```
┌─────────────────────────────────────────────────────────────┐
│                     数据中心 (Data Center)                    │
│                                                             │
│  数据集 (Collection) ──┬── 分类 (Category) ── 文件 (File)      │
│                      │                      可多级嵌套       │
│                      └── 默认分类                              │
│                                                             │
│  文件来源：doc upload(本地上传) / doc import-oss(OSS导入)     │
└──────────────────────────┬──────────────────────────────────┘
                           │ 导入 (import job)
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                    知识库 (Knowledge Base)                    │
│                                                             │
│  知识库 (KB / pipeline / index)                              │
│    ├── 文档 (Doc) ── 解析状态: PENDING/RUNNING/COMPLETED     │
│    │     └── Chunk ── 内容切片，可增删改查、排除/恢复检索     │
│    └── 索引设置 (immutable): 向量模型、切片大小等             │
│                                                             │
│  知识库管理命令: create / list / info / update / delete / stats │
└──────────────────────────┬──────────────────────────────────┘
                           │ 绑定 (agent_config.kb_search_configs)
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                  检索服务 (Service / Agent)                   │
│                                                             │
│  Service (agent)                                            │
│    ├── scene: chat (Q&A) 或 search (检索)                    │
│    ├── 版本: beta (草稿) → 1, 2, 3... (已发布)               │
│    ├── 状态: draft → deployed → edited → deleted            │
│    └── 配置: 模型、温度、策略、rerank 等                      │
│                                                             │
│  消费方式: search (语义检索) / chat (多轮对话)               │
│  管理命令: create / update / deploy / copy / delete / list / get │
└─────────────────────────────────────────────────────────────┘
```

**关键关系**：

- **数据中心文件 → 知识库**：用已有文件建库时使用 `knowledge create --doc-id`，向已有库导入时使用 `knowledge doc import`。本地文件可通过 `knowledge doc upload --index-id` 上传并导入
- **知识库 → 检索服务**：一个服务可绑定多个知识库，服务配置中 `kb_search_configs` 指定关联的知识库 ID
- **检索服务 → 检索/对话**：`search` 和 `chat` 命令通过 `--agent-id` 指定服务来执行检索或对话

---

## 通用约定

### 鉴权

`bl knowledge` 业务命令使用 **DashScope API Key**（Bearer token）鉴权；`--help` 和 `--introspect` 无需凭证。获取方式：百炼控制台 API Key 页面。

优先级（高 → 低）：

1. `--api-key <key>` 命令行参数
2. `DASHSCOPE_API_KEY` 环境变量
3. 配置文件中的 `api_key`（`bl auth login --api-key <key>`）

### Workspace ID

知识库 API 使用 workspace 级域名（`{workspaceId}.cn-beijing.maas.aliyuncs.com`），因此 **几乎所有 knowledge 命令都需要 workspace ID**。

优先级（高 → 低）：

1. `--workspace-id <id>` 命令行参数
2. `BAILIAN_WORKSPACE_ID` 环境变量
3. 配置文件中的 `workspace_id`（`bl config set --key workspace_id --value <id>`）

缺失时报错：`Workspace ID is required.`

### 全局通用参数

以下参数在所有 `bl knowledge` 子命令中通用，后续命令手册中不再逐条列出：

| 参数                  | 类型   | 说明                                                         |
| --------------------- | ------ | ------------------------------------------------------------ |
| `--output <format>`   | string | 输出格式：`text`（默认，人类友好）或 `json`（结构化结果）    |
| `--api-key <key>`     | string | DashScope API Key                                            |
| `--base-url <url>`    | string | API 基地址（一般不需要指定）                                 |
| `--timeout <seconds>` | number | 请求超时秒数                                                 |
| `--quiet`             | switch | 隐藏过程提示；已迁移命令保留完整结果                         |
| `--verbose`           | switch | 详细模式，向 stderr 输出诊断摘要                             |
| `--dry-run`           | switch | 预览请求或执行计划，不写入；带只读预检的命令可能读取远端资源 |
| `--introspect`        | switch | 输出当前命令范围的结构化能力说明，无需凭证                   |
| `--config <name>`     | string | 使用指定配置 profile 执行命令                                |

> **注意**：命令手册中每个命令的参数表只列出该命令**特有**的参数。上述全局参数对所有命令有效。

### 输出格式约定

- **text 模式**（默认）：人类友好的表格/结构化文本，适合终端查看。不同命令的输出格式见各命令的「输出」部分。
- **json 模式**（`--output json`）：按命令返回结构化结果。例如 `doc upload` 从 `files[].fileId` 取文件 ID，`doc list` 从 `data.rows[].doc_id` 取库内文档 ID。
- **quiet 模式**（`--quiet`）：已迁移的知识库管理、类目、数据中心文件、数据集合、Service、文档 list/status/upload/delete/tag/import/import-oss 和全部 chunk 命令仅隐藏过程提示，保留完整最终结果。需要 ID 时使用 `--output json` 并读取对应字段；其余及新增命令尚在迁移，行为见各自手册。

### 危险操作确认

删除资源或发布服务的命令（`kb delete`、`doc delete`、`chunk delete`、`file delete`、`category delete`、`service delete`、`service deploy`）属于高风险操作。未带 `--yes` 时 CLI 不会执行，也不会弹出交互式 Y/N，而是返回 exit code 7 和 `requires_confirmation`；确认后在原命令中添加 `--yes` 重新执行。

直接创建知识库（`bl knowledge create` / `kscli kb create`）无需 `--yes`，不会因缺少确认参数返回退出码 7。计费提示展示在 `--help` 和创建结果中；JSON 结果的 `notices` 包含 `KNOWLEDGE_BILLING` 提示，stderr 也保留费用提醒和已创建资源诊断，`--quiet` 不抑制这些提醒。

`doc sync` 仅新增文件时无需确认，涉及替换或删除时先按[目录同步](doc.md#doc-sync)核对范围。

`init` 根据只读预检计划判断是否需要新建，涉及新建时仍需要 `--yes`。已授权且范围未改变时无需重复征询，但不能因为存在免费额度就自动确认。

### Dry-run 模式

普通静态命令的 `--dry-run` 输出请求预览，不发起网络请求，可能执行文件扩展名等本地校验。声明 `preparation: "read-only"` 的命令（如 `init`、`doc sync`）会鉴权并读取已有资源以生成真实计划；不修改云端资源或本地恢复记录，也不运行样例检索。不要把所有 dry-run 都当成离线模式。

### 命令能力发现

```bash
bl --introspect
bl knowledge --introspect
bl knowledge init --introspect
kscli --introspect
```

分别获取根、分组或叶子范围的单份 JSON，包含真实产品命令路径、双语描述、参数、示例、鉴权域、风险和只读预检标识。它无需凭证，不执行业务请求，也不返回凭证值。当前 `schema_version` 为 1，同版本只做兼容性字段增加；消费者应忽略未知字段，遇到不支持的 schema 版本明确报错。跨参数校验不在 schema 中导出，不能从描述推断结构化默认值。Skill 参数参考与此 schema 使用同一数据源。

### 初始化与持续计费

```bash
bl knowledge init --workspace-id <workspace-id> --dry-run
```

查看计划后确认创建及费用，再去掉 `--dry-run` 并添加 `--yes`。初始化会上传样例、创建或复用归属明确的知识库与 beta 检索服务，以检索到样例内容为成功标准；不会自动创建问答服务或发布服务。

知识库从创建成功起持续按时计费。标准版一次性 720 小时额度由多个知识库共享，新用户开通后 30 天内有效，模型调用另计；CLI 不假定账户余额。见[计费规则](https://help.aliyun.com/zh/model-studio/billing-for-knowledge-base)。

初始化成功后，文本输出展示实际样例查询、命中文档名称（服务端提供时）和最多 400 字符的内容摘要。`--output json` 的 `sampleSearch.query` 是实际查询，`sampleSearch.response` 保留该次成功检索的完整响应（包括命中内容、评分和 request_id）；原有 `sampleMatched` 字段保持兼容。展示复用初始化验证中的响应，不额外调用检索接口，也不将检索响应写入恢复记录。

保留返回的 index/agent ID、created/reused 信息和恢复记录。默认记录在 `~/.bailian/knowledge/init/<key>.json`，按 Workspace 和名称自动隔离，可用 `--state-file` 覆盖；在任意目录切回原目标会继续使用对应记录。重复执行先核对已有资源；同名但归属不明或请求结果不确定时不会擅自重建。创建后失败仍会输出已创建资源与计费提醒。按返回的清理动作处理本次新建资源，复用资源不属于默认清理范围；关闭终端不停止计费，成功删除知识库才能停止其规格计费。

---

## 典型工作流

示例中的 ID 替换为上一步实际返回值。带 `--yes` 的步骤只在用户确认对应目标和范围后执行。

### 场景 A：从零搭建知识库并检索

```bash
# 1. 上传本地文件到数据中心，下一步再用返回的文件 ID 建库
bl knowledge doc upload --file ./docs/intro.md --workspace-id ws-xxx
# → 返回 file-id

# 2. 用文件创建知识库（无需 --yes，结果包含计费提示）
bl knowledge create --name my-kb --description '产品文档' --doc-id file-xxx --workspace-id ws-xxx --wait
# → 返回 index-id (pipelineId) 和导入任务状态

# 3. 创建检索服务（search 场景）
bl knowledge service create --name my-search --scene search --index-id idx-xxx --workspace-id ws-xxx
# → 返回 agent-id

# 4. 部署服务
bl knowledge service deploy --agent-id aid-xxx --workspace-id ws-xxx --yes

# 5. 执行检索
bl knowledge search --query "什么是RAG" --agent-id aid-xxx --workspace-id ws-xxx
```

### 场景 B：上传目录并导入到已有知识库

```bash
# 1. 上传整个目录到数据中心并直接导入到知识库（一步到位）
bl knowledge doc upload --file ./docs/ --index-id idx-xxx --workspace-id ws-xxx --wait
# → 文件逐个上传到 OSS → 注册到数据中心 → 创建合并导入任务 → 轮询到完成

# 2. 检查文档状态
bl knowledge doc list --index-id idx-xxx --workspace-id ws-xxx
# → 查看 doc_id 和解析状态

# 3. 如果有文档解析失败，查看导入任务详情
bl knowledge doc status --index-id idx-xxx --job-id job-xxx --workspace-id ws-xxx
```

### 场景 C：创建并部署 Q&A 服务

```bash
# 1. 创建 chat 场景的检索服务
bl knowledge service create --name my-qa --scene chat --index-id idx-xxx --workspace-id ws-xxx
# → 初始状态: draft, 版本: beta

# 2. 调整配置（如修改模型、温度）
bl knowledge service update --agent-id aid-xxx --model qwen-max --temperature 0.7 --workspace-id ws-xxx

# 3. 用 beta 版本测试
bl knowledge chat --message "什么是RAG?" --agent-id aid-xxx --agent-version beta --workspace-id ws-xxx

# 4. 测试通过后发布
bl knowledge service deploy --agent-id aid-xxx --version-desc "首版" --workspace-id ws-xxx --yes
```

### 场景 D：知识库内容运维

```bash
# 1. 查看 chunk 列表
bl knowledge chunk list --index-id idx-xxx --workspace-id ws-xxx
# → 返回 metadata._id (chunk id) 和 metadata.doc_id (document id)

# 2. 修改 chunk 内容
bl knowledge chunk update --index-id idx-xxx --chunk-id chunk-xxx --doc-id doc-xxx --content "文档更新后需要重新核对检索结果。" --workspace-id ws-xxx

# 3. 排除某个 chunk 不参与检索（不删除内容）
bl knowledge chunk update --index-id idx-xxx --chunk-id chunk-xxx --doc-id doc-xxx --exclude --workspace-id ws-xxx

# 4. 手动添加新 chunk
bl knowledge chunk add --index-id idx-xxx --content "新增的知识片段" --title "补充说明" --workspace-id ws-xxx

# 5. 删除 chunk（批量，自动分批每 10 个一组）
bl knowledge chunk delete --index-id idx-xxx --chunk-id chunk-a --chunk-id chunk-b --yes --workspace-id ws-xxx
```

### 场景 E：服务迁移/复用

```bash
# 1. 复制现有服务为新草稿
bl knowledge service copy --agent-id aid-source --workspace-id ws-xxx
# → 返回新的 agent-id，名称加 copy_ 前缀

# 2. 修改新服务配置
bl knowledge service update --agent-id aid-new --name "改进版" --temperature 0.5 --workspace-id ws-xxx

# 3. 测试并发布
bl knowledge chat --message "测试" --agent-id aid-new --agent-version beta --workspace-id ws-xxx
bl knowledge service deploy --agent-id aid-new --workspace-id ws-xxx --yes
```

### 场景 F：从 OSS 批量导入文件

```bash
# 1. 从已授权的 OSS bucket 批量导入文件到数据中心
bl knowledge doc import-oss \
  --bucket my-bucket --region cn-beijing \
  --oss-key docs/a.pdf --oss-key docs/b.docx \
  --workspace-id ws-xxx
# → 返回各文件的 fileId

# 2. 创建知识库并导入这些文件
bl knowledge create --name oss-kb --description 'OSS 导入文档' --doc-id file-a --doc-id file-b --workspace-id ws-xxx --wait

# 3. 检索
bl knowledge search --query "相关内容" --agent-id aid-xxx --workspace-id ws-xxx
```

---

## 命令手册

以下按功能域分组，覆盖知识库子命令。每个条目包含功能说明、用法签名（kscli 前缀）和详细手册链接。

> 完整参数表、参数约束、输出说明、注意事项与示例请参阅各子域手册。子域手册中的用法签名使用 `bl knowledge` 前缀。

---

### 知识库管理

> 📖 [完整手册](kb.md) — 6 个命令

#### `kscli kb list`

列出工作区中的知识库。

```bash
kscli kb list [flags]
```

→ [完整参数与示例](kb.md#bl-knowledge-list)

---

#### `kscli kb info`

查看知识库配置详情。

```bash
kscli kb info --index-id <id> [flags]
```

→ [完整参数与示例](kb.md#bl-knowledge-info)

---

#### `kscli kb create`

创建知识库并导入数据中心文件或分类。

```bash
kscli kb create --name <text> --description <text> (--doc-id <id> | --category-id <id>) [flags]
```

→ [完整参数与示例](kb.md#bl-knowledge-create)

---

#### `kscli kb update`

更新知识库名称、描述或 rerank 阈值。

```bash
kscli kb update --index-id <id> [flags]
```

→ [完整参数与示例](kb.md#bl-knowledge-update)

---

#### `kscli kb delete`

删除知识库及其所有文档和 chunk。

```bash
kscli kb delete --index-id <id> [flags]
```

→ [完整参数与示例](kb.md#bl-knowledge-delete)

---

#### `kscli kb stats`

查看知识库存储和 QPS 监控数据。

```bash
kscli kb stats --index-id <id> [flags]
```

→ [完整参数与示例](kb.md#bl-knowledge-stats)

---

### 文档管理

> 📖 [完整手册](doc.md) — 8 个命令

#### `kscli doc sync`

将本地目录增量同步到已有知识库。

```bash
kscli doc sync --dir <path> --index-id <id> [flags]
```

→ [完整参数与示例](doc.md#doc-sync)

---

#### `kscli doc import`

将数据中心已有文件或分类导入已有知识库。

```bash
kscli doc import --index-id <id> (--doc-id <fileId> ... | --category-id <id> ...) [flags]
```

→ [完整参数与示例](doc.md#doc-import)

---

#### `kscli doc list`

列出知识库中的文档及其解析/索引状态。

```bash
kscli doc list --index-id <id> [flags]
```

→ [完整参数与示例](doc.md#doc-list)

---

#### `kscli doc status`

查看知识库导入任务状态。

```bash
kscli doc status --index-id <id> --job-id <id> [flags]
```

→ [完整参数与示例](doc.md#doc-status)

---

#### `kscli doc upload`

上传本地文件或目录到数据中心，可选导入到知识库。

```bash
kscli doc upload --file <path> [flags]
```

→ [完整参数与示例](doc.md#doc-upload)

---

#### `kscli doc delete`

从知识库中删除文档及其 chunk。

```bash
kscli doc delete --index-id <id> --doc-id <id> [flags]
```

→ [完整参数与示例](doc.md#doc-delete)

---

#### `kscli doc tag`

批量更新数据中心文件的标签。

```bash
kscli doc tag --doc-id <id> --tag <text> [flags]
```

→ [完整参数与示例](doc.md#doc-tag)

---

#### `kscli doc import-oss`

从已授权的 OSS bucket 批量导入文件到数据中心。

```bash
kscli doc import-oss --bucket <name> --region <id> --oss-key <key> [flags]
```

→ [完整参数与示例](doc.md#doc-import-oss)

---

### 检索服务管理

> 📖 [完整手册](service.md) — 7 个命令

#### `kscli service list`

列出工作区中的检索/Q&A 服务。

```bash
kscli service list --scene <chat|search> [flags]
```

→ [完整参数与示例](service.md#bl-knowledge-service-list)

---

#### `kscli service get`

查看服务详情，含各版本配置。

```bash
kscli service get --agent-id <id> [flags]
```

→ [完整参数与示例](service.md#bl-knowledge-service-get)

---

#### `kscli service create`

创建检索/Q&A 服务，初始状态为 draft，版本为 beta。

```bash
kscli service create --name <text> --scene <chat|search> [flags]
```

→ [完整参数与示例](service.md#bl-knowledge-service-create)

---

#### `kscli service update`

更新服务名称、描述或草稿配置。

```bash
kscli service update --agent-id <id> [flags]
```

→ [完整参数与示例](service.md#bl-knowledge-service-update)

---

#### `kscli service deploy`

发布 beta 草稿为新版本。

```bash
kscli service deploy --agent-id <id> [flags]
```

→ [完整参数与示例](service.md#bl-knowledge-service-deploy)

---

#### `kscli service delete`

删除检索/Q&A 服务（软删除，幂等）。

```bash
kscli service delete --agent-id <id> [flags]
```

→ [完整参数与示例](service.md#bl-knowledge-service-delete)

---

#### `kscli service copy`

复制服务为新草稿（名称自动加 `copy_` 前缀）。

```bash
kscli service copy --agent-id <id> [flags]
```

→ [完整参数与示例](service.md#bl-knowledge-service-copy)

---

### Chunk 管理

> 📖 [完整手册](chunk.md) — 4 个命令

#### `kscli chunk add`

直接向知识库添加 chunk。

```bash
kscli chunk add --index-id <id> (--content <text> | --field <k=v>) [flags]
```

→ [完整参数与示例](chunk.md#bl-knowledge-chunk-add)

---

#### `kscli chunk list`

列出知识库中的 chunk，含内容和状态。

```bash
kscli chunk list --index-id <id> [flags]
```

→ [完整参数与示例](chunk.md#bl-knowledge-chunk-list)

---

#### `kscli chunk update`

更新 chunk 内容或切换其检索可见性。

```bash
kscli chunk update --index-id <id> --chunk-id <id> --doc-id <id> [flags]
```

→ [完整参数与示例](chunk.md#bl-knowledge-chunk-update)

---

#### `kscli chunk delete`

从知识库中删除 chunk（不可逆）。

```bash
kscli chunk delete --index-id <id> --chunk-id <id> [flags]
```

→ [完整参数与示例](chunk.md#bl-knowledge-chunk-delete)

---

### 数据中心文件管理

> 📖 [完整手册](file.md) — 3 个命令

#### `kscli file list`

列出数据中心分类下的文件。

```bash
kscli file list --category-id <id> [flags]
```

→ [完整参数与示例](file.md#bl-knowledge-file-list)

---

#### `kscli file get`

查看数据中心文件详情。

```bash
kscli file get --file-id <id> [flags]
```

→ [完整参数与示例](file.md#bl-knowledge-file-get)

---

#### `kscli file delete`

从数据中心永久删除文件。

```bash
kscli file delete --file-id <id> [flags]
```

→ [完整参数与示例](file.md#bl-knowledge-file-delete)

---

### 数据中心数据集与分类

> 📖 [完整手册](collection-category.md) — 5 个命令

#### `kscli collection create`

创建 FILE 数据集。

```bash
kscli collection create --name <text> --description <text> [flags]
```

→ [完整参数与示例](collection-category.md#bl-knowledge-collection-create)

---

#### `kscli collection get`

查看数据集详情。

```bash
kscli collection get (--collection-id <id> | --name <text>) [flags]
```

→ [完整参数与示例](collection-category.md#bl-knowledge-collection-get)

---

#### `kscli category list`

列出数据中心分类。

```bash
kscli category list [flags]
```

→ [完整参数与示例](collection-category.md#bl-knowledge-category-list)

---

#### `kscli category add`

创建数据中心分类。

```bash
kscli category add --name <text> [flags]
```

→ [完整参数与示例](collection-category.md#bl-knowledge-category-add)

---

#### `kscli category delete`

删除数据中心分类。

```bash
kscli category delete --category-id <id> [flags]
```

→ [完整参数与示例](collection-category.md#bl-knowledge-category-delete)

---

### 检索与对话

> 📖 [完整手册](search-chat.md) — 2 个命令

#### `kscli search`

对知识库执行语义检索（RAG 检索）。

```bash
kscli search --agent-id <id> (--query <text> | --image <url>) [flags]
```

→ [完整参数与示例](search-chat.md#bl-knowledge-search)

---

#### `kscli chat`

与知识库进行 RAG 对话。可使用文本、图片或完整消息文件，具体组合见[消息参数与输出](search-chat.md#媒体结果与问答输出合同)。

```bash
kscli chat --message <text> --agent-id <id> [flags]
```

→ [完整参数与示例](search-chat.md#bl-knowledge-chat)

---

## 常见错误与排查

### Workspace ID 缺失

**报错**：`Workspace ID is required.`

**原因**：所有 knowledge 管理命令都需要 workspace ID 来构造 API 端点（`{workspaceId}.cn-beijing.maas.aliyuncs.com`）。

**解决**：

```bash
# 方式1：命令行参数
bl knowledge list --workspace-id ws-xxx

# 方式2：环境变量
export BAILIAN_WORKSPACE_ID=ws-xxx

# 方式3：配置文件
bl config set --key workspace_id --value ws-xxx
```

### 知识库 ID 不存在

**报错**：`Knowledge base not found: idx-xxx`

**原因**：`--index-id` 指定的知识库在当前 workspace 中不存在。

**解决**：先 `bl knowledge list` 确认知识库 ID。

### 导入任务 SystemError

**报错**：服务端返回 `SystemError`

**原因**：`doc status` 传入了不存在的 job ID，或知识库空闲无任务。

**解决**：检查 `doc list` 输出中的 `ingestionId`，或从 `doc upload`/`knowledge create` 的返回值获取。

### doc_id 与 fileId 混淆

**问题**：`doc delete` 时用了 `doc upload` 返回的 `fileId` 而非 `doc list` 返回的 `doc_id`。

**原因**：通过 `knowledge create --doc-id` 导入的文档，`doc_id` 等于 `fileId`；但通过 `doc upload --index-id` 导入的，`doc_id` 可能含 workspace 后缀。

**解决**：使用 `doc list --output json` 的 `data.rows[].doc_id` 获取 `doc_id`。

### OSS 导入权限错误

**报错**：服务端返回权限相关错误。

**原因**：OSS bucket 未授权给平台服务角色。

**解决**：检查 RAM 控制台中的 `AliyunServiceRoleForBailian` 角色是否已正确授权。

### Chat SSE error

**报错**：`Chat API error` + API error code。

**原因**：流式对话过程中服务端返回 error 事件。

**解决**：检查 `--agent-id` 是否存在、服务是否已部署、API Key 是否有效。错误消息和 code 原样透传，不二次包装。

### file list 返回空

**问题**：`file list --category-id default` 返回空列表。

**原因**：与上传 API 不同，`file list` 不解析字面量 `default`，需要真实分类 ID。

**解决**：通过 `file get` 的 category 字段或 `category list` 获取真实分类 ID。

### 数据集无法删除

**问题**：没有 `collection delete` 命令。

**原因**：暂不支持通过 CLI 删除。

**解决**：创建数据集需谨慎。如需隔离，创建新数据集并迁移文件。

---

## 附录：命令速查表

| 命令                      | 功能                        | 关键参数                                                    |
| ------------------------- | --------------------------- | ----------------------------------------------------------- |
| `kscli init`              | [初始化与样例检索](init.md) | `--workspace-id`, `--dry-run`                               |
| `kscli kb list`           | 列出知识库                  | `--name`                                                    |
| `kscli kb info`           | 知识库详情                  | `--index-id`                                                |
| `kscli kb create`         | 创建知识库                  | `--name`, `--description`, `--doc-id`/`--category-id`       |
| `kscli kb update`         | 更新知识库                  | `--index-id`, `--name`/`--description`/`--rerank-min-score` |
| `kscli kb delete`         | 删除知识库                  | `--index-id`, `--yes`                                       |
| `kscli kb stats`          | 监控数据                    | `--index-id`, `--start`/`--end`                             |
| `kscli doc sync`          | 同步本地目录                | `--dir`, `--index-id`, `--dry-run`                          |
| `kscli doc import`        | 导入已有文件                | `--index-id`, `--doc-id`/`--category-id`                    |
| `kscli doc list`          | 文档列表                    | `--index-id`                                                |
| `kscli doc status`        | 导入任务状态                | `--index-id`, `--job-id`, `--wait`                          |
| `kscli doc upload`        | 上传文件                    | `--file`, `--index-id`, `--wait`                            |
| `kscli doc delete`        | 删除文档                    | `--index-id`, `--doc-id`, `--yes`                           |
| `kscli doc tag`           | 文件打标签                  | `--doc-id`, `--tag`, `--mode`                               |
| `kscli doc import-oss`    | OSS 导入                    | `--bucket`, `--region`, `--oss-key`                         |
| `kscli service list`      | 服务列表                    | `--scene`                                                   |
| `kscli service get`       | 服务详情                    | `--agent-id`                                                |
| `kscli service create`    | 创建服务                    | `--name`, `--scene`, `--index-id`/`--config-file`           |
| `kscli service update`    | 更新服务                    | `--agent-id`, 配置参数                                      |
| `kscli service deploy`    | 发布服务                    | `--agent-id`, `--yes`                                       |
| `kscli service delete`    | 删除服务                    | `--agent-id`, `--yes`                                       |
| `kscli service copy`      | 复制服务                    | `--agent-id`                                                |
| `kscli chunk add`         | 添加 chunk                  | `--index-id`, `--content`/`--field`                         |
| `kscli chunk list`        | chunk 列表                  | `--index-id`, `--doc-id`                                    |
| `kscli chunk update`      | 更新 chunk                  | `--index-id`, `--chunk-id`, `--doc-id`                      |
| `kscli chunk delete`      | 删除 chunk                  | `--index-id`, `--chunk-id`, `--yes`                         |
| `kscli file list`         | 文件列表                    | `--category-id`                                             |
| `kscli file get`          | 文件详情                    | `--file-id`                                                 |
| `kscli file delete`       | 删除文件                    | `--file-id`, `--yes`                                        |
| `kscli collection create` | 创建数据集                  | `--name`, `--description`                                   |
| `kscli collection get`    | 数据集详情                  | `--collection-id`/`--name`                                  |
| `kscli category list`     | 分类列表                    | `--collection-id`, `--parent-id`                            |
| `kscli category add`      | 创建分类                    | `--name`, `--parent-id`                                     |
| `kscli category delete`   | 删除分类                    | `--category-id`, `--yes`                                    |
| `kscli search`            | 语义检索                    | `--agent-id`, `--query`/`--image`                           |
| `kscli chat`              | RAG 对话                    | `--agent-id`, `--message`/`--image` 或 `--messages-file`    |

## 音视频升级入口

已有文件接入已有库使用 `bl knowledge doc import --index-id <id> --doc-id <fileId>`，kscli 对应 `kscli doc import`。与 `doc upload`（本地上传）和 `doc import-oss`（OSS 注册）分开；历史 fileId 的发现步骤见 [数据集与分类](collection-category.md#从-collection-查历史-fileid)。媒体接入参数见 [文档管理](doc.md#文件详情与音视频接入补充)，输出合同见 [检索与问答](search-chat.md)。
