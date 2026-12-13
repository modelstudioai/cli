---
name: bailian-release-changelog
description: 准备百炼 CLI 正式发布时，按固定 Git 版本范围直接更新各发布包版本、中英文 changelog 和生成资产，再执行预检。历史回放或预览时生成只读结果。
---

# 百炼 CLI 发布准备

开始前读仓库的 `AGENTS.md`、`docs/agents/changelog-write.md` 与 `docs/agents/publish.md`，核对仓库文件约定、包清单和发布脚本。正式发布准备直接在准备分支或独立工作区修改发布文件。明确要求历史回放或只读预览时，只返回生成结果。

## 1. 固定版本范围，阅读代码

1. 检查分支、工作区和 worktree。准备发布时核对最新的目标分支与发布 tag，有未提交改动或基线不对时在独立 worktree 处理。历史回放使用调用方指定的两个版本。
2. 把基线和目标解析为完整提交 SHA，用 `git merge-base --is-ancestor` 验证祖先关系。先用 `git diff --name-status <基线> <目标>` 看完整变更文件，再用 `git log <基线>..<目标>` 了解改动意图。
3. 自行用 `git diff`、`git show <提交>:<路径>` 和仓库搜索核对命令注册、参数校验、配置优先级、实际执行路径及测试断言。共享逻辑追到真实调用方。历史回放以代码为事实源，排除目标版本已发布的 changelog 和 Release 正文。
4. 每条记录最短的有效源码范围，包括完整提交 SHA、仓库相对路径和起止行。描述前后差异时引用两端。默认值、限制、输出字段和迁移动作要和实际实现对得上。无法核实的具体说法留在待核实项。

## 2. 写中英文更新日志

- 一条只讲一个用户可观察的行为。多个行为拆条，多处实现带来同一结果时合为一条。
- 用户收益或现象放前面，用动作起句，例如「现在可以……」。只有影响理解或使用时才补充背后的机制。修复先写用户遇到的现象，再写修复后的行为。
- 分类小节按 `Added`、`Changed`、`Deprecated`、`Removed`、`Fixed`、`Security` 排布，对应「新增」「变更」「已弃用」「已移除」「修复」「安全」。省略空组。每条的短标题用「能力域 · 对象」，例如「精调 · 任务创建」「对话 · 思考模式」。能力域沿用 CLI 文档或仓库命令参考。
- 先把正文说清楚，再在句尾或单独的用法行给命令、flag 或 JSON 字段。示例保留完成操作所需的参数和已核实的限制。
- 行为变更回答「用不用改」。写清哪些旧用法受影响、应该怎么迁移。仍能保留旧行为时，给出经核实的开关或配置。影响脚本时可直接写「原先依赖该行为的脚本，需改为……」。
- 补丁版需要版本摘要时，用一句话说明哪些用户值得升级。中英文的条目、类型、顺序和关键限制一一对应。下游转述以仓库的中英文 changelog 为内容源。
- 有对应帮助文档时，每种语言附一个经核对的「详见」链接，优先链接到章节或命令锚点，其次链接到能力页。缺少可核实的帮助文档时链接填 `null`。

写法示例。**对话 · 思考模式**。现在可以显式关闭思考模式。省略参数时沿用原有行为。用法 `bl text chat --enable-thinking=false`。

### 对照示例与交稿自查

仅在固定版本区间的实现与测试支持时采用以下写法。反例：「新增 · --to：调整升级、回滚和 CI 流程。」「Added · --to: Updated upgrade, rollback and CI flows.」这样的摘要没有说明哪些用户需要采取什么行动。按实际影响拆条：

| 分类           | 中文                                                                                                                                                                   | English                                                                                                                                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新增 / Added   | **更新 · 版本固定**。npm 或独立二进制用户可以安装指定版本并保持到下次主动更新。固定：`bl update --to 0.1.14`；解除固定：`bl update`。Homebrew 和 WinGet 不支持此参数。 | **Updates · Version pinning**. npm and standalone binary users can keep a specific version until the next explicit update. Pin with `bl update --to 0.1.14` and unpin with `bl update`. Homebrew and WinGet do not support this option.        |
| 变更 / Changed | **更新 · CI 脚本**。【不兼容】在 CI 中运行普通命令会保留已安装版本。原先依赖静默升级的 npm 安装用户，需要在脚本中显式执行 `bl update`。普通交互终端仍可静默升级。      | **Updates · CI scripts**. **Breaking:** Ordinary commands in CI keep the installed version. For npm installations that relied on silent upgrades, add an explicit `bl update` step. Interactive terminals remain eligible for silent upgrades. |
| 修复 / Fixed   | **更新 · 自动回滚**。更新后的二进制无法启动时，如果上一版本已恢复且能启动，CLI 会报告恢复后的版本。                                                                    | **Updates · Automatic rollback**. If the updated binary fails to start and the previous version is restored and starts successfully, the CLI reports the restored version.                                                                     |
| 修复 / Fixed   | **更新 · 手动恢复**。换回的文件仍无法启动时，CLI 会提示如何恢复。若提示中列出了备份文件和恢复命令，请按本机提示操作。                                                  | **Updates · Manual recovery**. If the restored files still fail to start, the CLI shows recovery instructions. When it lists saved files and a restore command, follow the instructions for that installation.                                 |

先按故障结果拆草稿，再翻译。自动回滚成功、自动回滚失败后由用户手动恢复、失败版本的静默重试冷却，是三个独立结果；即使来自同一函数，也分别写条目。不要把回退失败或重试限制附在回滚成功条目的末尾。交稿前逐行对照中英文：遮住命令，读者还能看出谁会看到什么变化吗？每条是否只有一个结果，修复是否先提现象？两种语言的分类、对象、例外和迁移动作是否对应？即使建议 minor，也须标出每个不兼容场景并给出可执行的迁移动作。内部发布编排、提交依据和验证记录只放 PR 正文。公开命令文档链接只使用仓库内已核实的公开地址及锚点；无法核实时省略链接，不联网补查，不推测 URL。

## 3. 判断兼容性并建议版本号

先核对命令、参数、默认值、输出结构、退出码、配置、鉴权和库导出。每条列出受影响的公共接口，接口声明不完整时记录待确认项。

| 变更分类    | 判定                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------- |
| `BREAKING`  | 已有命令、脚本、配置或集成依赖的行为不兼容，例如删除命令、参数由可选变为必填、切换影响既有调用的默认模型。 |
| `FEATURE`   | 增加命令、参数或可选行为，或增加可用能力，已有用法继续有效。                                               |
| `DEPRECATE` | 宣布弃用，当前仍可使用。                                                                                   |
| `FIX`       | 修正错误行为，已有正确用法保持兼容。                                                                       |
| `SECURITY`  | 兼容性不变的安全修复。影响兼容性的安全修复在内容类型上仍为 `Security`，变更分类标 `BREAKING`。             |

`BREAKING` 在中英条目中都要标出，写清受影响的用法、前后变化和实际可执行的迁移动作。CLI 和 pipeline 等入口分别核对。弃用时同步更新文档。移除前至少发布一个带弃用公告的 `minor`，移除时写清替代方案。

| 版本增量 | 百炼 CLI 团队规则                                                                              |
| -------- | ---------------------------------------------------------------------------------------------- |
| `major`  | 主版本号加一，后两位归零。团队明确将重大功能调整定为大版本时采用，并重新走开源流程。           |
| `minor`  | 次版本号加一，修订号归零。用于常规功能新增、弃用或现有功能调整，包括带 `BREAKING` 的常规变更。 |
| `patch`  | 修订号加一。用于仅含兼容性不变的修复、安全修复或内部维护的版本。                               |

从基线的包清单读取旧版本，给出建议版本及理由。规模较大但尚未确定为大版本时，先给出常规版本建议，另记变更范围、开源流程要求和待确认的版本决策。历史回放使用历史版本作为标题，另列建议版本。已发布版本的纠正由新版本承载。

## 4. 更新并核验发布文件

1. 把第 3 节确定的目标版本写入 `tools/release/lib/packages.mjs` 的 `ALL_PACKAGES` 所列各包的 `package.json`。当前覆盖 `core`、`runtime`、`commands`、`cli`、`kscli`、`bailian-kb-dsh`、`bailian-memo-dsh` 七包，使用同一个版本。
2. 将中英文正文分别写入 `CHANGELOG.md`、`CHANGELOG.zh.md`。两份使用相同的版本和日期，本次版本放在历史版本之前。执行 `pnpm run sync:skill-assets` 更新生成的命令参考和 Skill 版本元数据。
3. 检查七包版本、生成资产、两份日志及实际变更范围，运行 `git diff --check` 和 `vp check`。在隔离工作区使用 `node tools/release/publish-stable.mjs --dry-run` 做正式发布预检。若预检因本次生成资产的未暂存 diff 被拦，可用临时索引校验候选内容，保留真实索引。需要验证 channel 时使用 `node tools/release/publish-channel.mjs --channel test --dry-run`，结束后确认临时 beta 版本已恢复。记录实际执行的检查和结果。

## 5. 交付结果

正式发布准备交付可提交的文件差异，并返回版本号及理由、每条源码出处、待核实项和检查结果。源码出处和检查结果作为附加信息返回，仓库 changelog 保持面向用户的正文。

历史回放或只读预览返回中英文正文、每条源码出处、版本建议和理由。自动化生成时，按照调用方指定的固定范围更新工作区，并把版本理由、源码依据和待核实项作为最终消息，交给工作流写入发布 PR。
