# 发布（npm + GitHub Release 二进制）

## 触发条件

- 准备发布 channel（mcp/plugin 等）或正式版到 npm **与** GitHub Releases 二进制
- 准备打 git tag（仅 stable）

## Skill 发布前检查

新增、删除或重命名根目录下的 Skill 时，同步 `tools/release/release-automation.mjs` 的 `SKILL_MANIFESTS`。稳定版候选校验会逐项检查，Skill 入口仅允许改动版本号。目录迁移和指南修改应先随功能变更合入。命令手册检查覆盖新增、修改和删除的文件。channel 构建跳过入口版本同步。

Stable 候选由 `tools/release/skills/bailian-release-changelog/SKILL.md` 生成。当目标提交同时存在 `skills/bailian-protocol/references/guides/capability-list.md`、`related-domains.md` 与 `tools/release/skills/bailian-release-capability-list/SKILL.md` 时，`generate-stable-candidate.mjs` 还会注入能力清单 Skill，让同一个 Agent 按固定 Git 范围核对并更新能力清单。资产存在但 Skill 缺失时直接失败。两份能力资产已纳入 live 候选白名单；修改它们会计入实质变更，且仅允许改顶部 `Capability list … (N entries)` 计数（必须存在且 `N` 与 Capability rows 数据行数一致）、snapshot、Full-pull 展示名表、Capability rows 与 related prefer 表。校验是**数据契约**（常规 GFM 表 + 行字段），不是 Markdown 对抗解析。资产存在时 prepare / Gate **始终**校验：Agent 生成后，`generate-stable-candidate.mjs` 使用工作区外的固定版本 `oxfmt`，在临时目录、空白配置与白名单环境中仅格式化改动资产允许区域内的表格，按表格实际起始位置逆序拼回，回填前校验资产为工作区内单链接普通文件，读取与写回均使用拒绝跟随链接的文件描述符，写回前比对格式化快照，写后复核候选路径与句柄的 `dev/ino` 身份；格式化结果不再经 `git apply` 回写，避免按路径补丁回写的检查/使用竞态，以及宿主直接跟随符号链接或硬链接写入或加载 Agent 可改的 Git 配置，生成脚本在 Agent 后不再在工作区仓库中执行 Git 命令，表外内容（包括列表标记）逐字节保持不变，不执行工作区工具或配置；固定提交不存在两份能力资产时跳过安装格式化工具，探测命令失败直接报错。prepare 做完整核对（六列表、唯一 `id`、能力域 ∈ `SKILL_MANIFESTS`、单条 entry 命令路径对照生成 reference、能力域须为该命令手册的归属 skill（`bl search *` → `bailian-web-search`、`bl finetune opd *` → `bailian-opd` 例外）、prefer → 清单 `id`）；Gate 复核结构与域/prefer，不再经 API 拉取命令手册。探测资产是否存在时，仅「明确不存在」可降级跳过，读失败不得当作缺失。必填 flag 与参数组合仍由 Agent / 人工对照源码。main 上两份能力资产都不存在时，prepare / Gate 跳过能力相关 substantive 与结构校验，保持原有九文件发布行为；只存在其中一份则失败。channel 仍不允许修改它们。

## 发布方式：GitHub Actions 总入口

发版**必须**通过 CI 完成，不要本地手动 `pnpm publish`。

在 GitHub Actions → **Publish** → Run workflow 的「发布方式」中选择版本。正常发布时「故障补发」（`repair`）留空。

- **beta 版**（默认）选来源分支，在 `channel` 填 npm 标签，如 `mcp`、`plugin`。`beta` 是保留标签，不能直接填写。旧分支先同步新版 Publish。
- **正式版**选 `main`，留空 `channel`。仅发下一 minor 或 patch。Bot 创建 Release PR，通过 CI 和发布校验后自动合并并交付，无须人工 Review。
- **大版本（需开源审批）**同样选 `main`，留空 `channel`。只准备下一个主版本 `X.0.0`。完成开源流程并在该 Release PR 确认后才可合并。

通过 GitHub CLI 或 API 触发新版工作流时，`mode` 要传 `beta 版`、`正式版` 或 `大版本（需开源审批）`。发布脚本内部仍使用 `channel` 和 `stable`。

```mermaid
flowchart TD
    P[Actions · Publish] --> M{发布方式}
    M -->|正式版 · main| A[Agent 生成七包版本、双语日志并按需核对能力清单]
    M -->|大版本 · main| A
    A --> B[Bot 创建或复用同策略 Release PR]
    B --> C{当前提交通过 CI 和发布校验}
    C -->|未通过| Stop[等待或停止]
    C -->|普通正式版通过| D{main 仍是候选基线}
    C -->|大版本通过| Review[授权负责人确认该版本及提交已通过开源审批]
    Review --> D
    D -->|已变化| R[关闭旧 PR，按新基线重新生成]
    R --> A
    D -->|是| E[自动合并并核对实际 SHA 与候选源码树]
    E --> F[一次构建并保存原始产物]
    F --> G[GitHub Release 草稿与 OSS 版本文件]
    G --> H[验证资产并公开 GitHub Release]
    H --> I[按依赖顺序逐包直接发布到 latest]
    I -->|七包全部成功| J[记录本次发布结果]
    J --> K[更新并核实两个稳定 CDN 指针]
    K --> S[按需同步官方 Skill 到 OSS，回读索引核对摘要]
    S --> T[台账确认正式版交付完成]
    M -->|beta 版 · 指定分支和标签| L[临时 beta 版本与二进制]
    L --> N[GitHub 预发布草稿与 OSS 镜像]
    N --> O[公开预发布并发布七包到指定 npm 标签]
    O --> Q[更新 sync-release.json]
```

正式版 PR 的轻量 CI 仅用于本仓库发布机器人从 `release/agent-test/` 发往 `main` 的非草稿候选。要求基线提交的最新 push CI 已通过构建、四个测试分片及汇总，且候选为该基线上的单次提交。用基线代码复查补丁、七包版本、双语日志、Skill 和能力清单，并核对完整 Git 树。大版本、缺少证据或校验不匹配时执行全量 CI。普通 PR 和 main push 保持全量 CI。分支保护检查名、Gate 的发版审批和来源校验保持不变。

正式版向 GitHub 草稿上传 9 个压缩包和 SHA256SUMS 时最多并发 3 项，每项独立检查来源和摘要。任一失败后停止派发，等待在途任务完成核对后报错，不进入 OSS。按文件补发只处理指定文件。

正式版合并后的正常交付在一个 Job 内按步骤执行。构建后上传一份七天有效的原始归档，后续步骤在同一台机器上校验并使用本地产物。只有补发时才下载原始归档，保留原版本、摘要与台账绑定。人工 OSS 对账单独执行。Beta 继续通过业务分支的独立 Job 发布。

两种模式共享构建工具和 GitHub Release 校验。Beta 草稿可能尚未生成 git tag，按标签查不到时通过 Release ID 读取。公开之前校验来源、版本、类型和全部附件摘要，OSS 镜像成功后按同一 ID 公开并回读。Beta 重跑时，已存在的 npm 版本必须仍由指定渠道指向，否则停止并核对归属。

Stable 使用通过校验的产物执行 `npm publish --tag latest`。先发 core、runtime、commands，再发 bailian-cli、knowledge-studio-cli 和两个 dsh 插件。每包成功即更新自己的 `latest`，不再创建临时 npm 标签或单独切换标签。发包前检查版本，防止降级。以命令退出状态为准，不在写入后回查或自动重试。

中途失败会保留已发布的包，后续包和默认 CDN 指针暂停。先核对原运行，再用 `PR号:finish-npm` 补缺。独立恢复只跳过 SHA-512 与原包相符且 `latest` 已就位的版本。内容冲突、标签不符或状态不明时先停下核实。详见[交付与恢复](../../tools/release/migration/OPERATIONS.md)。

### OSS 通道：FC 预签名上传（仓库不持有任何 OSS 凭据）

二进制与静态文件（changelog）上 OSS 不再由 CI 持 AK/SK 直传，而是经 FC 函数
（bailian-docs-llm-wiki-crawl 的 `release-prepare` / `release-finalize` action）：

1. CI 用本 job 的 GitHub OIDC token（`id-token: write`）调 `release-prepare`；FC 验签
   （白名单仓库 + ref）后返回 OSS 预签名 PUT URL（30 分钟过期）
2. runner 直接 PUT 到 OSS。若预签名 URL 以 `http://` 开头，仅替换为 `https://`，保留路径、签名查询串和 Content-Type。Channel 仍可为过期签名重新申请剩余文件的上传地址。Stable 上传结果不明时暂停并核对原产物。
3. CI 调 `release-finalize`：FC 用函数角色 STS 凭证做 HEAD 字节数对账；stable 额外
   维护 `manifest.json` / `latest.json`（newer-version 守卫在 FC 侧）

配置面：

| 位置             | 变量                                                                                                                        | 说明                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| GitHub Variables | 触发 URL 复用共享的 `FC_TRIGGER_URL`（publish-skills 同源，同一 FC 函数按 URL 路径路由 action）；另需 `FC_RELEASE_AUDIENCE` | Stable 必须配置，Channel 保留原有跳过逻辑         |
| FC 函数 env      | `RELEASE_OIDC_AUD` / `RELEASE_ALLOWED_REPOS` / `RELEASE_ALLOWED_REFS`                                                       | 鉴权策略；audience 需与 CI 侧一致                 |
| FC 函数 env      | `OSS_BUCKET` / `OSS_REGION` / `OSS_RELEASE_PREFIX` / `OSS_STATIC_PREFIX`                                                    | bucket 与 key 前缀（原七组 OSS secrets 收敛至此） |

改动 FC 侧逻辑（验签策略 / 对账 / manifest 守卫）去 bailian-docs-llm-wiki-crawl 仓库；
本仓库只维护 client（`tools/release/lib/oss-direct-upload.mjs`）。

### dsh 插件（统一版本与发布）

两个插件加入 `ALL_PACKAGES`，与 CLI、kscli 一起升版、校验、pack、扫描和发布 npm。它们保留自己的构建命令，但不再有独立版本、发布脚本或插件专属跳过逻辑；stable 共用 `v<version>` tag。详见 [dsh-plugin.md](dsh-plugin.md#发布)。

两种模式：

| 模式    | 用途                                                                                    | 触发方式                             |
| ------- | --------------------------------------------------------------------------------------- | ------------------------------------ |
| beta 版 | npm dist-tag +（仅 bailian-cli）二进制 + CDN **一律**覆盖 `sync-release.json`           | 在 `channel` 填写 npm 标签           |
| 正式版  | npm latest + GitHub Release `v<ver>` + CDN **`manifest.json`**（及 `latest.json` 别名） | 在 `main` 发起，仅大版本需要开源审批 |

正式发布固定覆盖全部七包和二进制。

### CDN 滚动指针（bailian-cli）

| 发布模式 | CDN 指针                           | 本机安装 / 更新                                                   |
| -------- | ---------------------------------- | ----------------------------------------------------------------- |
| beta 版  | 始终覆盖 `sync-release.json`       | `BAILIAN_CHANNEL=sync-release` / `install --channel sync-release` |
| 正式版   | `manifest.json`（+ `latest.json`） | 默认安装 / `bl update`（无 channel）                              |

所有 beta 版共用一个 CDN 下载入口（`sync-release.json`）。例如，先发布 `mcp`，再发布 `plugin`，通过该入口下载的是后一次发布的版本。两个 npm 标签各自指向对应版本，正式版下载不受影响。

GitHub 滚动 prerelease `channel-sync-release` 已退役（immutable releases 禁止修改已发布 Release）；滚动指针的唯一表面是 CDN `sync-release.json`。GitHub 上现存的 `channel-sync-release` Release 冻结在最后状态，不再更新。

### beta 版发布

1. 在 **Publish** 选择「beta 版」，在 `channel` 填写 npm 标签。
   - **`bailian-cli`**：npm 发到该 tag；二进制同时刷新 CDN `sync-release.json`（与 tag 名无关）。本机验证：`BAILIAN_CHANNEL=sync-release`。
   - **`knowledge-studio-cli` 和两个 dsh 插件**：随上述流程发布 npm，七包使用同一个临时 beta 版本。
2. CI 校验所选分支七个包版本一致，生成 `<分支版本>-beta.<GITHUB_RUN_NUMBER>`，例如 `2.27.0-beta.358`。同一个 Publish 工作流中，每次新发起发布都有独立编号，分支和 npm 标签共用该序列。本地 `--dry-run` 缺少编号时用 `1` 预览。
   - 临时写入七包版本 → 自检 →（bailian-cli）**Bun 编二进制 + GH prerelease 草稿 + OSS 镜像** → 草稿公开 → **npm 发到 dist-tag** → 覆盖 CDN `sync-release.json` → 还原 package.json。
3. 对应脚本：`tools/release/publish-channel.mjs`

### AI 生成耗时与脱敏轨迹

在 Publish 的 Summary 查看正式版候选生成用时、模型 HTTP 请求及重试次数、工具执行时间和 Token 用量。在 Artifacts 下载 `release-ai-trace`，保留 7 天。同一运行重试时更新这份记录。三份文件只供排查，不参与候选校验、审批和交付。

- `summary.md` 与运行摘要一致。总耗时为 Codex 进程用时。成功请求从发起到流式结束计时，包含网络等待。工具耗时按执行区间去重，请求与工具可能重叠。
- `timeline.md` 按启动后的相对时间列出请求、工具、可见回复和用量。工具与回复标注当时最近开始的 HTTP 请求编号，便于按时间定位，不能证明调用因果。相同原始命令标注首次工具编号。多次提到某文件不一定表示读取了相同内容。
- `events.jsonl` 的首行记录目标提交、上次发布提交和过滤后的任务指令（含发版 Skill）。后续事件包含 HTTP 状态、响应头耗时、流结束类型、工具退出码、过滤后的命令和返回内容、输出字节数与行数、文件修改类型与路径、可见回复。计时单位为毫秒。仅在 CLI 提供时写入单次请求用量，整轮用量以 usage 事件为准，不做分摊。未采集的字段为空或缺省。
- 附件按公开内容处理。启动前从两个固定 Git 提交建立路径、词汇与源码行索引，只读已提交的内容。仅展示可识别的查询命令和管道，输出行须能匹配公开文件、源码或差异格式。未知词、敏感行或私密值会被替换为 `[redacted]`。单次命令输出最多保留 64 Ki 字符，可见回复 24 Ki 字符，累计文本预算 2 Mi 字符，超限标记 `[truncated]`。超大事件可能整体跳过。不要在发版指令或业务代码中放入私密信息。

采集器仅监听本机随机端口，不保存原始事件、环境、请求头、内部推理、原始错误或凭证。过滤属于纵深防护，无法保证识别所有自由文本中的敏感信息。公开索引构建失败会退回基础计时。生成失败仍尝试保存轨迹，采集或上传失败不阻断发布。Beta 不走此步骤。

### 正式版官方 Skill 同步

自动合并使用仓库工作流令牌，不能依赖合并后的 push 再启动同步。正式版在 CDN 回读通过后，用发布提交中每个官方 Skill 的相对文件路径和原始内容计算摘要，核对 OSS 索引的 `object` 和 `contentHash`。有差异才调用一次现有 FC 的 `publish-skills`，等待索引更新，全部匹配后才记录完成。普通功能合并仍由 `publish-skills.yml` 处理 `skills/**`，Beta 不同步正式 Skill。

同步失败后在 **Publish** 选择正式版和 `main`，留空渠道，填写 `原发布PR号:sync-skills`。仅校验原交付并恢复 Skill，不重发 npm、不推进 CDN。`confirm-cdn` 只核对现状。FC 按 main 最新提交同步，若期间有新的 Skill 变化，先检查普通同步。仅显式的 `sync-skills` 可以只读确认同版本、同一组官方 Skill 的后续 main 快照，要求整个索引与该快照匹配，并在台账记录实际校验的提交。仍有差异时停止，不能回滚新内容。

### Agent 候选的稳定版基准

生成和 Gate 使用同一份已发布版本及其 tag 提交。GitHub 正式 Release、二进制资产、七个 npm 包的 latest 和两个稳定 CDN 指针必须一致；较新版本已被占用、账本未完成或无法核实时，先处理原发布。候选的父提交仍固定为当时的 main。线上基准在生成或审核期间改变时，需要重新生成候选。

例如线上为 2.22.0，main 上一次 test 已合入 2.23.0 且回执完成，下一次仍可更新 2.23.0 的未发布中英文条目。没有实质差异时，Publish 在运行摘要中说明原因并结束。正式交付需要有实质变更的新 live 候选。

### 正式版发布

1. 有仓库写权限的用户可在 **Publish** 选 `main` 发起正式版或大版本，无需加入审批人名单。系统记录发起人的 GitHub 数字 ID，仅原发起人可以重跑原请求。Agent 生成版本和双语日志，并在能力清单资产存在时核对其增量；发布 App 将校验过的候选提交与 PR 绑定。同一基线且策略一致才复用，已有其他策略的候选要先处理。无新变更时不建空 PR。
2. 普通「正式版」自动继续。例如线上 `2.25.0` 只允许 `2.25.1` 或 `2.26.0`。重大调整或版本判断不明确时应停止，不能把大版本改小放行。常规不兼容调整仍按 minor 处理，写清迁移。只有「大版本（需开源审批）」才能准备 `3.0.0`。大版本开源审批确认人的 GitHub 登录名和数字 ID 必须分别在 `RELEASE_APPROVERS` 和 `RELEASE_REVIEWER_IDS` 中。开源流程通过后，确认人在该 PR 最新提交上选择 **Approve**，评审正文只填一行，例如 `开源审批已通过 v3.0.0 OSS-123`。替换成实际版本和可公开的确认编号（1–64 位英数字、下划线或短横线，首位英数字）。不要粘贴内部链接或审批材料。系统核对确认人、版本、评审和提交，不直接访问外部审批系统。普通 Approve 不解锁大版本。
3. Gate 自动合并并将实际合并 SHA 交给另一次 **Publish** 运行（「发布正式版 · PR #…」）。核对交付运行中的 **Confirm automatic delivery** 成功后再确认完成。仅 Release PR 合并或 GitHub Release 公开都不足以证明全量成功。

「检查发布条件」由候选 CI 或评审触发。大版本的评审通知不代替当前提交的 CI。基线过期后按原策略重建，大版本重新确认。不要手改候选分支，提交与 App 记录不符时停止。旧请求沿用原审批要求。「定时检查发布进度」每半小时兜底检查一次。`publish-stable.mjs` 仅支持本地 `--dry-run`。

## 重跑与不可变发布（immutable releases）

- 普通 PR 和 main CI 在安装依赖前检查根目录和 `packages/cli/` 下的 `README.md`、`README.zh.md`。两份语言版本各自逐字节一致，发布构建保留相同检查。
- 仅当原交付在构建发布包这一步失败、尚未上传或占用版本时，先合入修复，再由有仓库写权限的用户在更新后的 main 按原发布方式发起新请求，留空 `channel` 和 `repair`。流程核对唯一运行、任务和产物记录、台账与已发布基线后重新生成候选，照常执行 CI 和审批。证据不全时停止。保留原失败记录，不要重跑原构建。
- 已登记的正式版交付失败后保留原始运行和产物。在 **Publish** 选当前 main 和「正式版」，留空 `channel`，仅这时填写 `repair`，按[恢复手册](../../tools/release/migration/OPERATIONS.md)补缺，不要重新运行构建、切换到 beta 版 或覆盖已发布资产。
- beta 版在来源提交仍是分支最新提交时可重跑原任务，版本号保持不变。所有分支共用 CDN 指针，如果已有编号更大的 beta 发布标签，旧任务会停止，请重新发起 Publish。归属记录绑定提交和 `GITHUB_RUN_ID`，若已有 npm 包或 Git 发布标签但归属缺失或不符则停止。已公开且资产齐全时按 SHA256SUMS 和 GitHub 摘要校验并复用，只补发缺失的 npm 包。已公开但资产缺失时停止，草稿才能重建。
- `latest` 或 CDN 状态不确定时先核对所有目标，不凭返回码重试写入。

## 自检（`tools/release/check.mjs`）

两种模式都会先跑 `check.mjs`，覆盖以下检查：

| 检查项                           | 说明                                                                                                                                                                          |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile` | lockfile 一致性                                                                                                                                                               |
| README 同步                      | `packages/cli/README.md` / `README.zh.md` 与根目录逐字节一致；内容图用可公网绝对 URL（如 `raw.githubusercontent.com/.../assets/`），不要用相对路径或 GitHub Camo 拉不到的 CDN |
| 版本号一致                       | `tools/release/lib/packages.mjs` 中待发布包集合 version 相同                                                                                                                  |
| `workspace:*` 替换               | 发布包间 workspace 依赖解析为真实版本号                                                                                                                                       |
| 构建                             | 统一构建 core/runtime/commands 依赖、cli、kscli 和两个 dsh 插件                                                                                                               |
| 生成资产                         | 重建各 `skills/<skill>/references/commands/`;非 channel 模式还同步各 `skills/*/SKILL.md` version（含 `bailian-protocol`）                                                     |
| pnpm pack                        | 打 tarball                                                                                                                                                                    |
| publint                          | 包元数据校验                                                                                                                                                                  |
| gitleaks                         | 敏感信息扫描                                                                                                                                                                  |

本地可以 dry-run 验证：

```sh
node tools/release/publish-channel.mjs --channel test --dry-run
```

## CI 基础设施

若部分重跑后，必需检查 `lint + typecheck + test` 提示分片报告缺失，请在同一提交的 **CI** 运行中选择 **Re-run all jobs**，重新生成全部四份报告。分片报告保留 3 天。此操作仅针对 CI。Stable 请按上文恢复手册处理。

### 批量清理 npm dist-tags

独立入口：GitHub Actions → **Clean npm tags**（`.github/workflows/cleanup-npm-tags.yml`）。

- 勾选目标包。`bailian-memo-dsh` 默认不勾选，实际删除前先确认目标包已授权清理工作流。`tags` 支持空格、逗号或换行分隔。
- `dry_run` 默认开启，只查询并预览。实际删除前先检查预览，再取消勾选；首次试跑只选 `bailian-cli`，标签填 `release-test`。
- 清理历史版本别名时，可在 `RELEASE_ENTRY=manual` 下从最新 `main` 运行，标签例如 `prepared-2.23.0 prepared-2.24.0`。即使只选一个包，也会检查七个包的 `latest` 对应同一正式版本。别名必须指向名称中的版本，且不高于 `latest`。任何一个包不符合就中止。
- 普通渠道标签（包括和历史版本别名混选）仍需 `RELEASE_ENTRY=maintenance`。实际删除前先检查发布任务，进入共享队列后复核主分支和发布记录。若有未完成的发布，先恢复发布。禁止删除 `latest`，标签不存在则跳过。
- 实际删除串行调用 `npm dist-tag rm`，每次删除前检查标签是否仍指向本次执行开始时读取的版本，删除后最多查询 5 次确认（间隔 1、2、4、8 秒），容忍 registry 短暂返回旧数据，删除命令只执行一次；发生错误立即停止，已删除的标签不会自动恢复。日志及 Actions Summary 保留每条完成结果，可按同样输入重跑剩余项。
- 此入口不发布版本、不构建二进制、不修改 CDN、不删除 npm 历史版本。
- 所有目标包需要新增指向 `modelstudioai/cli` / `cleanup-npm-tags.yml` 的 Trusted Publisher，开启 **Allow npm dist-tag**；保留原 `publish.yml` 配置。清理入口使用 npm 11.21.0、`id-token: write` 和 GitHub 托管 runner，不使用长效 npm token。
- 新增手动 workflow 需先进入默认分支才能触发。新 Trusted Publisher 有 48 小时首次验证期限；2026-10-15 首次试跑仅删除 `bailian-cli` 的 `release-test`，npm 页面确认该清理连接已变为 `Valid`，没有发布新版本。其他连接仍需查看各包页面确认，不能由清理成功推断 `Valid`。不要为验证自动发布 beta。

- **认证**：npm OIDC Trusted Publishing（无 token），需要 `id-token: write` 权限；OSS 步骤使用 OIDC 向 FC 证明身份（见上文「OSS 通道」）
- **GitHub Release**：`contents: write` + `GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}`（stable / channel 均需）
- **Node 版本**：24（npm 11.5+ 才支持 OIDC token 交换）
- **Bun**：`oven-sh/setup-bun`，版本钉死在 workflow 中。目标以 `tools/release/lib/binary-build.mjs` 的 `BINARY_TARGETS` 为准，含 glibc 的 `bun-linux-arm64`（x64 runner 交叉编译）
- **darwin 签名**：编完后 `binary-codesign.mjs` 对 darwin Mach-O 做 ad-hoc 重签，并按 Apple 的方式重算每一页 SHA-256（末页不补零）。对不上就中止发布。macOS runner 额外跑 `codesign --verify --strict`。Linux runner 用 `rcodesign 0.29.0 sign`；不要用 `rcodesign verify`（会拒绝 Apple 已通过的 ad-hoc 签名）。漏签时 Apple Silicon 会在启动时 SIGKILL
- **Actions 版本**：checkout/setup-node/pnpm-action 均为 v6（Node 24 兼容）
- **npm 配置**：七个发布包(`bailian-cli-core` / `bailian-cli-runtime` / `bailian-cli-commands` / `bailian-cli` / `knowledge-studio-cli` / `bailian-kb-dsh` / `bailian-memo-dsh`)的 Channel 保留现有 `publish.yml` 授权。切换前逐包核实 Stable 的 `publish.yml` 在 `release-automation` 环境可执行 `npm publish`（无需 `npm dist-tag` 权限），并检查 FC 的 OIDC 策略。不要为迁移放宽 Channel 授权。历史 `prepare-release.yml` 仍可作为原交付记录。

## `check.mjs` 不覆盖的（手动确认）

### 版本号目标（仅 stable）

- [ ] `tools/release/lib/packages.mjs` 覆盖的目标包集合已升到目标版本且一致
- [ ] 源码包 `packages/core/package.json`、`packages/runtime/package.json`、`packages/commands/package.json`、`packages/cli/package.json`、`packages/kscli/package.json`、`packages/bailian-kb-dsh/package.json`、`packages/bailian-memo-dsh/package.json` 已一起升版，七包版本一致
- [ ] `tools/release/lib/packages.mjs` 的 `PACKAGES` 覆盖基础发布包;`ALL_PACKAGES` 是 stable/channel 固定发布集合;如果新增发布包,同步 Stable 交付与 `publish-channel.mjs` 的 bump、publish、idempotency 逻辑和 `.github/workflows/publish.yml` 的发布步骤
- [ ] pre-release 格式正确（`1.0.0-beta.0` / `1.0.0-rc.1`，**不要直接用 `1.0.0` 当 beta**）

### CHANGELOG（仅 stable）

- [ ] `CHANGELOG.md` 和 `CHANGELOG.zh.md` 都已新增目标版本条目，中英文一一对应
- [ ] 分类标题用 Keep a Changelog 规范的 `Added` / `Changed` / `Deprecated` / `Removed` / `Fixed` / `Security`（中文版对应 `新增` / `变更` / `已弃用` / `已移除` / `修复` / `安全`），**不要自创 `Improved` / `优化` 等规范外分类**
- [ ] 条目日期与发版日期一致

### 用户面文档

- [ ] `README.md` / `README.zh.md` 的 Quick Start 命令仍能跑通
- [ ] README 的 Node.js 徽章版本与 `cli/package.json.engines.node` 一致
- [ ] README 宣传的 bin 名称在 `cli/package.json.bin` 都真的注册
- [ ] `packages/kscli/README.md` / `README.zh.md` 与 `knowledge-studio-cli` 的 bin、控制台 URL、认证方式一致
- [ ] `LICENSE` 文件存在（根 + 当前实际发布包;新增发布包时补该包 LICENSE）

## 完成后

- [ ] 验证 npm 上能装：`npm view bailian-cli@<tag> version`;如发布 `knowledge-studio-cli`，同时 `npm view knowledge-studio-cli@<tag> version`
- [ ] 试装一次：`npm i -g bailian-cli@<tag> && bl --version`;如发布 `knowledge-studio-cli`，同时 `npm i -g knowledge-studio-cli@<tag> && kscli --version`

## 常见漏点（基于历史踩坑）

| 漏点                                                                | 后果                                                                                       |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 只升部分包,漏升 runtime/commands/kscli                              | 当前 check.mjs 按所选发布集合校验,但现在 stable/channel 均固定覆盖 kscli，七包必须一起升版 |
| 新增发布包但没加 `tools/release/lib/packages.mjs`                   | CI 不会 bump/publish/校验该包                                                              |
| cli 升版号但 core 没升                                              | check.mjs 会拦下                                                                           |
| 发版漏更 CHANGELOG，或分类写成规范外的 `优化`/`Improved`            | 用户看不到本次变更，分类与历史不一致                                                       |
| `1.0.0` 当 beta 直接发                                              | 占了 `latest` tag，所有用户被强升，撤回成本极高                                            |
| README 写的 bin 名实际 `package.json.bin` 没注册                    | 用户复制命令报 `command not found`                                                         |
| Node 徽章与 `cli/package.json.engines` 不一致（当前应为 `>=18.17`） | 用户在声明外的 Node 上 `npm i` 被 engine 警告或直接失败                                    |
| npm Trusted Publisher 的 workflow filename 改了没同步               | OIDC 匹配不上，publish 报 404                                                              |
| CI 用 Node 22（npm 10）跑 publish                                   | npm 10 不支持 OIDC token 交换，publish 报 404                                              |
| stable 发布前没有升级版本号                                         | 所选发布集合的版本已全部存在于 npm，CI 明确报错并要求先升级版本号                          |
| channel job 缺少 `contents: write`                                  | `gh release create` 失败                                                                   |
| darwin 二进制编完后没有 ad-hoc 重签                                 | Apple Silicon / macOS 27 对失效的 linker 签名直接 SIGKILL（`Killed: 9`）                   |
| npm 先于二进制 / OSS 成功                                           | latest 已发出，CDN 上没有对应 zip/tar.gz；OSS 网络失败时无法回滚 npm                       |
| stable 未先推 tag 就建 Release                                      | `--verify-tag` 失败                                                                        |
