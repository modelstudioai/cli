# Skill 目录、文案、路由与安装约定

## 触发条件

- 新增、调整或下线用户可见功能，包括命令路径不变但默认值、鉴权、计费、输入输出或执行流程有变化
- 改 `skills/*/SKILL.md` 的 description、路由表、consent、安全闸、hand-off、references 落款
- 调整 `bailian-protocol` 与业务 skill 的关系，或业务 skill 之间的软 hand-off 约定
- 新增 / 拆分 / 合并 `bailian-*` 业务 skill，或改 `tools/generate-reference.ts` 的 `GROUP_OWNER_SKILL` 归属（与命令增删改交叉时两边都看）
- 给业务 skill 补安装说明、README，或统一「勿猜 flag → `references/commands/`」类约定

## 功能开发时同步维护

**功能开发者在同一个 PR 中维护受影响的 Skill。** 只改内部实现且不影响用法时，无需修改 Skill。

1. **从任务找入口。** 从 `bailian-cli` 和所属领域的 `SKILL.md` 走一遍用户路径。核对任务归属、跨 Skill 转交、手册和指南链接。重命名或下线时，搜索旧命令、参数和 Skill 名，清理失效引用。
2. **从实现核对手册。** 对照参数校验和实际请求，更新命令定义里的中英文说明、`usageArgs`、`exampleArgs`、`notes` 和错误提示。特别检查条件必填项、不同模式的默认值、时间单位和鉴权范围。运行 `pnpm run sync:skill-assets` 并检查生成差异，勿直接编辑生成页。
3. **按任务更新手写内容。** 核对 `references/guides/` 中的适用条件、步骤、授权及费用、结果判断和失败恢复。同步受影响的共享协议、模板和脚本。能力范围变化时，按[能力触达](capability-reach.md)核对能力清单与关联推荐。指南保留可复用的判断方法，具体业务案例留给最佳实践。
4. **验证实际用法。** 查看受影响命令的 `--help`，用安全的本地样例、已有测试或合适的 `--dry-run` 核对关键步骤和预期结果。预演可能读取远端资源，先确认命令行为。涉及多个入口或模式时，分别核对有差异的部分。

## 目录与维护职责

本规范适用于仓库根目录下随 `bl skill init` 分发的 `skills/bailian-*/`。每个 Skill 必须有 `SKILL.md`。其余内容按需创建，避免空目录和重复文档。

| 位置                        | 内容                                             | 如何维护                                                                |
| --------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------- |
| `SKILL.md`                  | 触发条件、任务路由、安全规则、最小示例和直接链接 | 手写正文。工具从 `packages/cli/package.json` 同步 `metadata.version`    |
| `references/commands/`      | `index.md`、各组命令的参数、鉴权、示例和风险     | 修改命令定义或生成器，运行 `pnpm run sync:skill-assets`。生成物纳入 Git |
| `references/guides/`        | 业务口径、准备步骤、例外情况和恢复流程           | 由功能开发者手写，复用命令手册中的参数定义                              |
| `assets/`                   | 模板、结构化样例、图片和静态数据                 | 由使用它的指南或脚本引用                                                |
| `scripts/`                  | 可执行的辅助程序                                 | 随 Skill 一起测试和分发                                                 |
| `README.md`、`README.zh.md` | 面向用户的安装和使用介绍                         | 按需维护中英文版本                                                      |

修改 CLI 命令时，参照 [命令增删改](command-add-remove.md) 或 [选项变更](command-flag-change.md)。修改判断规则或业务解释时，先区分所有任务都要遵守的规则和特定场景才要读取的指南。

### 让 Agent 按任务查找文档

- 在 `SKILL.md` 写明何时读取哪一页。每份命令手册和指南都用 Markdown 相对链接直接指向文件。需要先定位命令时再读索引。
- 主入口按模型调用、模型训练与部署、Agent 基础设施、平台管理与工具、CLI 工具组织。按用户意图在同一行链接自己的命令手册和指南，领域任务只写 Skill 名。展示分组与文件归属可以不同，例如 CLI 工具下的 doctor 交给 `bailian-ops`。
- 以[费用用量入口](../../skills/bailian-usage-and-billing/SKILL.md)为例，导出前查[账单参数](../../skills/bailian-usage-and-billing/references/commands/billing.md)，下载中断时按[导出指南](../../skills/bailian-usage-and-billing/references/guides/cost-analysis.md#导出账单明细)复用原任务。
- 指南内部的链接从当前文件所在目录计算。相邻指南用 `setup.md`，返回入口用 `../../SKILL.md`，读取模板用 `../../assets/profile-attributes.json`。移动文件时检查入链、回链和标题锚点。
- 共享协议优先链接 `../bailian-protocol/SKILL.md` 的对应章节，让当前安装的协议选择自己的指南。其他业务 Skill 之间按名称交接。
- **指南写可复用的判断方法。** 交代输入条件、选择依据、结果校验和失败边界。保留必要的协议结构，业务字段与取值来自当前任务。具体场景和端到端案例放在最佳实践中。评测原题、样本和预期答案不进入分发内容。复核时换一组输入和输出要求，再检查指定服务不可替换的情况。

## 统一口径（安装）

1. **Supported install：** `bl skill init`（装齐 registry 中全部 `bailian-*`，含 `bailian-protocol`）
2. **`bailian-protocol` 是共享协议 skill**，业务 skill 执行前应 Read 它
3. **不要**在 frontmatter 写 `companions`，也不要对外说「companions = 安装器硬依赖」
4. 子集安装：`bl skill add --name bailian-protocol,<skill>`；漏装 protocol 会导致相对路径 Read 失败
5. **批量安装 OSS Skill** 用 `bl skill add --all`，会安装公开 Registry 中的全部 Skill（含 `spark-video` 等非百炼 Skill）。CLI 自动升级和 `bl update` 使用 `bl skill update --source oss`，仅同步已安装的 OSS Skill。`bl skill update` 和 `bl skill update --all` 在国内站还会更新云端 Skill，来源和鉴权规则见[鉴权扩展](auth-change.md#鉴权链路)。

迁移文档目录时，用 `bl skill update --source oss` 一起更新已安装的 OSS Skill。单独更新共享协议会使旧版入口找不到原来的安装指南。升级后缺少领域 Skill 时，按[共享协议](../../skills/bailian-protocol/SKILL.md#family-routing--hand-offs)在任务需要时询问，勿引导全量重装。

## 职责划分

- `bailian-protocol` 统一管理授权、鉴权、确认、版本检查与错误上报。
- `bailian-cli` 维护通用资源和套餐额度等命令手册，负责把领域任务交给对应 Skill。
- 领域 Skill 维护自己的选择规则和业务指南。用量、账单、免费额度属于 `bailian-usage-and-billing`。套餐查询 `usage token-plan` 和 `usage coding-plan` 仍由 `bailian-cli` 负责。
- 仅负责任务编排的 Skill 可以没有命令手册。例如 `bailian-web-search` 引导联网搜索，具体参数由 `bailian-cli` 的搜索手册提供。

## 必查清单

### A. 分层边界

- [ ] 首次**整包安装**使用 `bl skill init`。升级同步用 `bl skill update --source oss`，只更新已安装的 OSS Skill。业务 Skill **不**声明 `companions`。
- [ ] **协议读取**：CRITICAL / references 可链 `../bailian-protocol/…`；若读不到 → 停止执行 `bl`，提示 `bl skill init`
- [ ] **调用归因**：协议 `SKILL.md` 放 bash + PowerShell 的 agent / script 模板与协议样例；每个业务 skill **只留一条**填好的 agent 样例并链回协议；其余示例 / `references/guides/` / `references/commands/` 保持裸 `bl …`。Agent 当面 inline 套 agent 四变量；**抄进可复用脚本时改用 protocol `script` 模板**，并写明「样例仅当面 inline」。禁止为冒充 agent 而设变量，也禁止写入 shell profile / direnv / CI 全局环境
- [ ] **高风险确认**：统一由 `bailian-protocol` 定义；reference / leaf help 以 `risk: high` 明示风险，业务 skill 不得引导 Agent 自动补 `--yes`。遇到 exit code 7 / `requires_confirmation` 时停止执行并请求确认；目标或范围变化后重新确认
- [ ] **正常控制流**：`requires_confirmation` 不是 CLI bug，`references/guides/issue-reporting.md` 必须将 exit code 7 保持在 EXCLUDE 范围
- [ ] **软 hand-off**：兄弟业务 skill **只写 skill 名**；已安装则 Read，缺失时按[安装指南](../../skills/bailian-protocol/references/guides/setup.md#on-demand-installation)征得同意后仅装目标 Skill，核对 Agent、范围和实际入口。拒绝、无法交互或安装失败时用 `bl … --help` 继续，不重复询问；**不要**把 `../bailian-gen/…` 等写成执行前提
- [ ] **入口与领域**。主入口直接索引自有任务，领域任务按名称转交。默认模型和子命令明细由所属 Skill 维护。
- [ ] **渐进披露**：SKILL 写意图路由与领域硬规则；flags / usage / examples 以 `references/commands/` 或 `bl <command> --help` 为准，表后保留「勿猜 flag」指向句

### B. 文案与落款一致性

- [ ] 知识库用户可见术语统一为「数据集（collection）」；服务端原始字段、API 路径和必需标签保留协议名称。
- [ ] 个人知识库 Skill 的本地绑定属于 Skill 文件协议，不伪装成 CLI 配置。验证自然语言发现、跨会话范围复用、当前附件不建库、暂停和失败恢复；纯文本模拟不等同于真实宿主行为验证。
- [ ] 首次新建并上传目录须串起 init、目录同步与真实资料召回；检索前从原文件制定多问题预期，逐题核对来源和必要事实，报告跳过/失败/pending 范围。样例命中或单题命中不能替代整组验收；同步完成时间与召回验证时间分别记录。
- [ ] 从任务路由能直接找到所属的手册和指南。仅做编排的 Skill 写明转交对象和所需信息。
- [ ] description 含 WHAT + WHEN + 反触发；≤ 1024 字符（Agent Skills 规范，`packages/cli/tests/skill-description-length.test.ts` 守护），超长时优先删与兄弟 skill 重复的路由枚举和正文已有的细节；首次整包安装说明指向 `bl skill init`，不写 companions 必装
- [ ] Quick examples 只演示本 skill 职责（hub 不示范 `bl image` / `bl video` 等）
- [ ] 若改了安装方式：同步 `README.md` / `README.zh.md` / `INSTALL.md` / `skills/*/README*` / `skills/bailian-protocol/references/guides/setup.md` 中的 `bl skill init` / `bl skill add …` 示例（改 `INSTALL.md` 时按 [install-doc-change.md](install-doc-change.md) 同步静态页）

### C. 归属与生成

- [ ] 新一级命令组归属领域时：改 `tools/generate-reference.ts` 的 `GROUP_OWNER_SKILL`，并更新**拥有方** skill 的路由表；hub 最多加一行 hand-off
- [ ] 增删或重命名 Skill 时，同步总入口、共享协议的路由，以及 `tools/release/release-automation.mjs` 的 `SKILL_MANIFESTS`。稳定版候选只接受这份名单内的版本字段变更。
- [ ] 发布自动化 Skill 放 `tools/release/skills/`，由 `generate-stable-candidate.mjs` 从固定提交读取；新增发布阶段时同步候选文件白名单、校验和测试
- [ ] 调整归属时核对共享协议的调用归因、`capability-list.md`、`related-domains.md` 和发布校验用例。命令手册需要链接场景指南时通过 `GROUP_AGENT_NOTICE` 生成，并检查指南中的命令锚点。
- [ ] 核对 `ownerSkillForCommand` 的例外规则。命令组归属变化时，同时更新旧入口和新入口的直达链接。
- [ ] `pnpm run sync:skill-assets` 先重建命令手册，再同步入口版本。生成器检查文件头，遇到无法识别的 Markdown 时停止并报告路径。先保留内容，手写说明移入 `references/guides/` 后重试。
- [ ] 格式化脚本、提交钩子和发布检查按 `skills/bailian-*/references/commands/` 匹配。钩子自动暂存命令手册和入口，手写指南、模板和脚本须自行暂存。迁移或删除时也要提交旧路径的删除。
- [ ] 高风险命令生成的 reference 必须包含 `Risk` / `Risk message` 和简短 Agent safety 提示；带 `--yes` 的示例必须标注只能在确认后执行，不要手改生成物
- [ ] `bailian-knowledge/references/commands` 由 `generate-knowledge-reference.ts` 通过 runtime 的 `buildCommandSchema` 生成，与 `--introspect` 共用数据源；分别读取 bl / kscli 的真实入口 map，不用字符串替换推导产品路径。统一生成入口负责归属迁移与旧文件清理。改动后运行 `tools/generate-reference.test.ts`、`tools/generate-knowledge-reference.test.ts` 和 `tools/knowledge-reference-renderer.test.ts`。
- [ ] 纳入 Git 的 reference 不写入包版本号：channel 发布会在生成前临时 bump 为带时间戳的 beta 版本，否则每次发布都会触发生成物差异。可保留 schema 协议版本，实际 CLI 版本通过 `--version` / `--introspect` 查询。
- [ ] 默认模型若写在领域路由表（如 `bailian-gen`）：与命令 default / [model-add-remove.md](model-add-remove.md) 一并核对

## 完成后自查

```sh
pnpm run sync:skill-assets
vp test tools/skill-layout.test.ts tools/generate-reference.test.ts tools/generate-knowledge-reference.test.ts tools/knowledge-skill-assets.test.ts
vp test packages/core/tests/knowledge-skill-install.test.ts tools/release/release-automation.test.mjs
vp check
```

- 本地用仓库中的 Skill 文件构造安装包，逐个验证安装、覆盖旧版本和文件内容。发布后再用 `bl skill init` 验证 registry 分发。
- 复查 `SKILL.md` 的触发条件、任务链接和交接规则，确认示例能找到对应命令。改动生成器时，重复同步并核对第二次没有内容变化。

## 常见漏点

- ✗ hub 路由表再次抄回 image / video / finetune / managed-agent 明细 → token 膨胀且与领域 skill 双份漂移
- ✗ 重新加回 `companions` 并宣称安装器硬依赖 → 与 `bl skill add` 合同不符
- ✗ 软 hand-off 写成硬路径 `../bailian-*/SKILL.md` 当执行前提 → 子集安装断链
- ✗ 只改 SKILL、忘改 `GROUP_OWNER_SKILL` → reference 落错 skill
- ✗ 安装测试只隔离 HOME，遗漏 `/etc/codex` 或 `/Applications/ZCode.app` 等系统安装标记 → 开发机上多检测出 Agent。单元测试应模拟这些标记，并单独覆盖标记存在的行为；不要放宽 Agent 数量断言或修改产品识别规则来迁就测试环境。
- ✗ 手改 `skills/*/references/commands/*.md` → 下次 generate 被覆盖
- ✗ 改默认模型只改了参数说明和手册，遗漏领域入口或指南中的旧型号（见 [model-add-remove.md](model-add-remove.md)）
