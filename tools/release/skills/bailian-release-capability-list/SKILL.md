---
name: bailian-release-capability-list
description: 按固定 Git 范围核对并更新百炼 CLI 能力清单与 related-domains prefer 池。在 stable 发布候选、capability-list、related-domains 或能力清单核对时使用；于版本与双语 changelog 生成之后执行。
---

# 百炼 CLI 发布能力清单核对

**必读**：`skills/bailian-protocol/references/guides/capability-list.md`、`related-domains.md`；若存在则读 `docs/agents/capability-reach.md`。  
**按需**：有命令增删/重命名/归属变化时读 `docs/agents/command-add-remove.md`；不确定发布边界时读 `docs/agents/publish.md` 与根 `AGENTS.md`。

本 Skill 在版本号与中英文 changelog 生成后执行，使用调用方固定的已发布基线、目标提交和本次版本号。

## 1. 建立变更证据

1. 用 `git diff --name-status <已发布基线> <目标提交>`、`git log <已发布基线>..<目标提交>` 和必要的 `git show` 核对完整范围。以真实命令注册、参数校验、产品入口 map、生成 reference 和测试断言为事实源，不凭提交标题或记忆补能力。
2. 对照 `packages/cli/src/commands.ts`、`packages/kscli/src/main.ts`、`packages/commands/src/commands/` 与 `tools/generate-reference.ts` 的 `GROUP_OWNER_SKILL`，确认新增、删除、重命名或归属变化。共享逻辑追到真实调用方。
3. 对每个变更判断是否改变用户可发现、可执行的能力类型。新增子命令、flag、默认值或输出通常只更新既有行；只有形成独立工作流能力时才新增行。纯内部重构、测试、构建、文档措辞和版本号变化不新增能力。
4. 在最终消息中列出新增、更新、删除、保留但无需修改的条目及依据。无法核实的命令或归属列为待核实项，不猜入口。

### 何时更新既有行 vs 新建 id

**更新既有行（正确）**：区间为 `text chat` 增加 `--builtin-tool`，用户任务仍是「文本对话」。只改 `text-chat` 行的 `purpose` / `entry` / `changelog`，不新建 id，不改 `related-domains.md`。

**新建 id（正确）**：区间新增独立工作流入口（例如全新 `bl sandbox create` 类能力且清单中无对应行）。新增稳定 `id`，补齐六列；仅当确有跨域相邻关系时，把该 id 写入相关领域的 prefer 池。

**错误**：为每个 flag/修复新建一行；或新 id 自动塞进所有 prefer 池；或无清单级变化却改 snapshot 版本号制造 diff。

## 2. 更新能力清单

只修改 `skills/bailian-protocol/references/guides/capability-list.md`；没有清单级变化时保持文件逐字节不变。

- 保持 `Capability rows` 只有一张六列表，列顺序固定为 `id`、`name (zh)`、`能力域`、`purpose (zh)`、`entry`、`changelog`。
- `id` 使用稳定的小写连字符标识。既有能力不随意改名或删除；确需删除时，在最终消息说明替代入口和迁移依据。
- `能力域` 使用从该文件出发指向领域 `SKILL.md` 的相对链接，并与 `entry` 命令所在的 `skills/<skill>/references/commands/` 归属一致；仅 `bl search *` → `bailian-web-search`、`bl finetune opd *` → `bailian-opd` 两个路由例外。目标 skill 须在发布名单 `SKILL_MANIFESTS` 中。新增或变更能力域时同步 `Full-pull section titles` 的固定展示名映射。
- `purpose (zh)` 一句说明用户能完成什么，不写内部实现。
- `entry` 必须是经源码核实的**单条** `bl` 命令路径：仅命令段、位置参数占位、`--flag`、`<占位>`、`[可选]` 与简单枚举值；占位符内不要空格，不写 `…`，不用 `;` / `&` / `|` / `` ` `` / `$()` 等控制符。高风险创建入口按现有约定使用 `--dry-run` 预览。机器只做数据契约核对（命令路径、域/prefer、计数），不做 Markdown 对抗解析。**必填 flag 与参数组合由本 Skill 自查。**
- `changelog` 保留历史注记。追加本次版本前先读该行已有注记：同版本号或同义内容已在则不要重复追加，只补缺失信息。不要为每个 flag 或修复新建一行，也不要把 T1 安装提示复制进清单。
- 顶部必须有 `Capability list … (N entries)`，且 `N` 等于 Capability rows 数据行数；snapshot 可随折叠版本更新。Full-pull 展示名表与 Capability rows / related prefer **只改表格本身**；各节表外说明文案保持不变，展示名映射不可留空。

## 3. 同步相关能力域

仅当本次新增、删除或重命名清单 `id`，或工作流相邻关系发生变化时，修改 `skills/bailian-protocol/references/guides/related-domains.md`；否则保持逐字节不变。

- prefer 池只写清单中存在的 `id`，按优先级排列，不写模糊领域名；domain skill 须在 `SKILL_MANIFESTS` 中。
- 有 prefer 行的领域只从该池选择；hub 等同域回退语义保持不变。
- 删除 `id` 时同步清理所有 prefer 引用。新增 `id` 不自动塞进所有池，只加入确有工作流相邻关系的领域。

## 4. 交稿前自查

- 清单数据行 id 唯一，六列完整，能力域链接与 `entry` 命令的手册归属一致（联网搜索、OPD 两个路由例外除外），且在 `SKILL_MANIFESTS` 中。
- 改动过的 `capability-list.md` 与 `related-domains.md` 已保留合法 Markdown 表格及表外原文；宿主会在隔离环境中用 `oxfmt` 对齐允许区域内的表格，Agent 无需安装依赖或执行格式化。
- 每个 `entry` 的命令路径必须以生成 reference 收录为准（prepare 只对照 `references/commands/`，源码有注册但手册未收录仍会被拒）；必填参数已按源码保留，无 `…`、无猜测参数。
- `related-domains.md` 的所有 prefer `id` 均存在于最终清单。
- 没有修改 `reach.md`、业务 `SKILL.md`、安装提示或其他发布文件；契约和路由变化应随功能提前合入。
- 执行 `git diff --check`，复核 `git diff --stat` 只包含允许的发布文件。

## 5. 最终消息模板

在 changelog 证据之后追加以下小节（无变化的项写「无」）：

```markdown
### 能力清单核对

- 修改文件：…
- 新增 id：…（依据：…）
- 更新 id：…（依据：…）
- 删除 id：…（替代入口：…）
- related prefer 变化：…
- 保留未改：…（或「全部保留」）
- 待核实：…（或「无」）
```
