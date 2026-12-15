# 发布（npm + GitHub Release 二进制）

## 触发条件

- 准备发布 channel（mcp/plugin 等）或正式版到 npm **与** GitHub Releases 二进制
- 准备打 git tag（仅 stable）

## 发布方式：GitHub Actions 总入口

发版**必须**通过 CI 完成，不要本地手动 `pnpm publish`。

入口：GitHub Actions → **Publish** workflow（`.github/workflows/publish.yml`）→ Run workflow。只选择 `mode` 和 channel 模式下的 `channel`；统一发布 bailian-cli、knowledge-studio-cli 及两个 dsh 插件，没有 package 选择或单独补发入口。

**编排关系（重要）：**

```text
publish-stable.mjs / publish-channel.mjs   ← 唯一发版入口
        ├─ binary 先走（lib/binary-release
        │     → 复用已发布资产 OR binary-build → gh-release 草稿
        │     → oss-direct-upload → FC release 通道 → 草稿公开）
        ├─ OSS 成功后再 npm（core/runtime/commands/cli/kscli/kb 插件/memo 插件）
        └─ 滚动 CDN 指针最后（finalizeRollingPointers）
```

bailian-cli 的二进制（GitHub Release + OSS）在 npm 之前。OSS 上传受网络波动可能失败；若 npm 先成功，会出现 latest 已发出但 CDN 没有对应二进制。GitHub Release 采用 **draft-first**：资产先传到草稿，OSS 镜像成功后才公开；滚动 CDN 指针在 npm 成功后由 `finalizeRollingPointers` 移动。stable 仍要先推 `v<version>` tag，因为 GitHub Release 首次创建带 `--verify-tag`。kscli 随 CLI 发布，没有独立二进制；底层 `--skip-binary` 仍可跳过 bl 二进制。

`tools/release/lib/binary-release.mjs` 等是实现，一般不要单独当发版入口（调试可用）。

### OSS 通道：FC 预签名上传（仓库不持有任何 OSS 凭据）

二进制与静态文件（changelog）上 OSS 不再由 CI 持 AK/SK 直传，而是经 FC 函数
（bailian-docs-llm-wiki-crawl 的 `release-prepare` / `release-finalize` action）：

1. CI 用本 job 的 GitHub OIDC token（`id-token: write`）调 `release-prepare`；FC 验签
   （白名单仓库 + ref）后返回 OSS 预签名 PUT URL（30 分钟过期）
2. runner 拿 URL 直传 OSS（文件体不经过 FC）；预签名 URL 过期（30 分钟）时自动对剩余文件重新调 `release-prepare` 换新签名续传（最多 3 轮），而不是原地重试已失效的 URL
3. CI 调 `release-finalize`：FC 用函数角色 STS 凭证做 HEAD 字节数对账；stable 额外
   维护 `manifest.json` / `latest.json`（newer-version 守卫在 FC 侧）

配置面：

| 位置             | 变量                                                                                                                        | 说明                                                                                             |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| GitHub Variables | 触发 URL 复用共享的 `FC_TRIGGER_URL`（publish-skills 同源，同一 FC 函数按 URL 路径路由 action）；另需 `FC_RELEASE_AUDIENCE` | 未设 URL 则跳过 OSS 通道（不阻塞 npm 发布）；复用意味着 FC 部署完成前不要合入 release 工具链改动 |
| FC 函数 env      | `RELEASE_OIDC_AUD` / `RELEASE_ALLOWED_REPOS` / `RELEASE_ALLOWED_REFS`                                                       | 鉴权策略；audience 需与 CI 侧一致                                                                |
| FC 函数 env      | `OSS_BUCKET` / `OSS_REGION` / `OSS_RELEASE_PREFIX` / `OSS_STATIC_PREFIX`                                                    | bucket 与 key 前缀（原七组 OSS secrets 收敛至此）                                                |

改动 FC 侧逻辑（验签策略 / 对账 / manifest 守卫）去 bailian-docs-llm-wiki-crawl 仓库；
本仓库只维护 client（`tools/release/lib/oss-direct-upload.mjs`）。

### dsh 插件（统一版本与发布）

两个插件加入 `ALL_PACKAGES`，与 CLI、kscli 一起升版、校验、pack、扫描和发布 npm。它们保留自己的构建命令，但不再有独立版本、发布脚本或插件专属跳过逻辑；stable 共用 `v<version>` tag。详见 [dsh-plugin.md](dsh-plugin.md#发布)。

两种模式：

| 模式    | 用途                                                                                    | 触发方式                                     |
| ------- | --------------------------------------------------------------------------------------- | -------------------------------------------- |
| channel | npm dist-tag +（仅 bailian-cli）二进制 + CDN **一律**覆盖 `sync-release.json`           | mode=channel，channel 填 **npm dist-tag** 名 |
| stable  | npm latest + GitHub Release `v<ver>` + CDN **`manifest.json`**（及 `latest.json` 别名） | mode=stable，需 production environment 审批  |

可选 flag：`--skip-binary`（仅发 npm，紧急逃生）。

### CDN 滚动指针（bailian-cli）

| 发布模式 | CDN 指针                           | 本机安装 / 更新                                                   |
| -------- | ---------------------------------- | ----------------------------------------------------------------- |
| channel  | 始终覆盖 `sync-release.json`       | `BAILIAN_CHANNEL=sync-release` / `install --channel sync-release` |
| stable   | `manifest.json`（+ `latest.json`） | 默认安装 / `bl update`（无 channel）                              |

workflow 的 `channel` 输入**只决定 npm dist-tag**（如 `mcp` / `plugin` / `sync-release`），**不再**生成 `release-test.json` 这类旁路文件。

GitHub 滚动 prerelease `channel-sync-release` 已退役（immutable releases 禁止修改已发布 Release）；滚动指针的唯一表面是 CDN `sync-release.json`。GitHub 上现存的 `channel-sync-release` Release 冻结在最后状态，不再更新。

### Agent 发布入口

在 Actions → **Agent Release Start** 选择 main 和 test 或 live。test 在审批及 CI 通过后会把版本和变更日志合入 main，并记录测试回执。旧的只读发布预演定义归档在 tools/release/fixtures/release-rehearsal.yml。

Gate 与测试回执现在是 Start 的后台 jobs。Release Review Signal 保留独立的无权限 PR 审核事件；Start 从默认分支接收 workflow_run 后重新验证。Prepare release bundle 与 Deliver prepared release objects 保留独立的运行身份，用于校验原始构建、交付及人工修复。

### channel 发布

1. 在 GitHub 触发 Publish workflow，mode 选 `channel`，channel 填 npm dist-tag 名：
   - **`bailian-cli`**：npm 发到该 tag；二进制同时刷新 CDN `sync-release.json`（与 tag 名无关）。本机验证：`BAILIAN_CHANNEL=sync-release`。
   - **`knowledge-studio-cli` 和两个 dsh 插件**：随上述流程发布 npm，七包使用同一个临时 beta 版本。
2. CI 自动：生成 `0.0.0-beta-<sha7>-<YYYYMMDDHHMM>`（UTC 到分钟；同 commit 同分钟重跑复用同号 Release 的已发布字节）→ 临时 bump → 自检 →（bailian-cli）**Bun 编二进制 + GH prerelease 草稿 + OSS 镜像** → 草稿公开 → **npm 发到 dist-tag** → 覆盖 CDN `sync-release.json` → 还原 package.json
3. 对应脚本：`tools/release/publish-channel.mjs`

### Agent 候选的稳定版基准

生成和 Gate 使用同一份已发布版本及其 tag 提交。GitHub 正式 Release、二进制资产、七个 npm 包的 latest 和两个稳定 CDN 指针必须一致；较新版本已被占用、账本未完成或无法核实时，先处理原发布。候选的父提交仍固定为当时的 main。线上基准在生成或审核期间改变时，需要重新生成候选。

例如线上为 2.22.0，main 上一次 test 已合入 2.23.0 且回执完成，下一次仍可更新 2.23.0 的未发布中英文条目。没有实质差异时，Start 在运行摘要中说明原因并结束。正式交付需要有实质变更的新 live 候选和该 head 的独立审批。

### stable 发布

1. 确保当前 release tooling 覆盖的包(`tools/release/lib/packages.mjs`)已升到目标版本且一致;CLI 发布集合固定为 `packages/core` / `packages/runtime` / `packages/commands` / `packages/cli` / `packages/kscli` / `packages/bailian-kb-dsh` / `packages/bailian-memo-dsh`
2. 在 GitHub 触发 Publish workflow，mode 选 `stable`
3. 需要 production environment 审批人批准
4. CI 自动：自检 → **推送 git tag `v<ver>`** → **Bun 编二进制并创建 GitHub Release 草稿**（每平台 `.zip`，darwin/linux 额外 `.tar.gz`）→ OSS 镜像 → **草稿公开** → **npm 发到 latest** →（bailian-cli）维护 CDN **`manifest.json`**（unix 资产含 `tar` / `tarSha256`，`file` 仍为 zip）→ 完成
5. 如果所选发布集合的当前版本已全部存在于 npm，stable 发布会失败并提示先升级版本号；如果只有部分包已发布，CI 会继续补发缺失包
6. 对应脚本：`tools/release/publish-stable.mjs`

## 重跑与不可变发布（immutable releases）

**契约：任何版本一旦公开，其字节永不改变；重跑只补缺失渠道，绝不重建、绝不覆盖。**（issue #382）

- **复用闸门**：编译前 `binary-release` 先查目标 Release。已发布且资产齐全 → 下载现有资产，按 SHA256SUMS + GitHub sha256 digest 双重校验，原字节用于后续 OSS / npm，不重编、不重传。已发布但资产不全 → 立即报错（不可变发布无法原地修复，核实现场后发新版本）。
- **draft-first**：新构建上传到草稿 Release，OSS 镜像成功后才公开；草稿不完整则删除重建（公开面永远不会出现半套资产），git tag 不受影响。
- **指针后置**：`manifest.json` / `latest.json` / `sync-release.json` 只在 npm 成功后由 `finalizeRollingPointers` 移动。
- **OSS 签名自愈**：预签名 URL 过期自动对剩余文件重签续传（最多 3 轮）；其它网络错误仍走指数退避重试。
- **重跑是安全的**：任何一步失败后直接 Re-run Publish job 即可，已公开字节不会变化；npm 侧天然跳过已发布包。
- **immutable releases 开关**：本契约落地后在 repo Settings 开启 immutable releases（开启后已发布 Release 的资产不可增删改、tag 不可移动；草稿不受影响；已锁定的 Release 即使之后关闭开关也保持锁定）。开启前确认 manual 与 prepared 两条路径都不再依赖覆盖已发布资产：prepared stable 本就是 create-only + digest 对账（`github-delivery.mjs`），滚动 GH prerelease 已从两条路径退役。

## 自检（`tools/release/check.mjs`）

两种模式都会先跑 `check.mjs`，覆盖以下检查：

| 检查项                           | 说明                                                                                                                                                                          |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile` | lockfile 一致性                                                                                                                                                               |
| README 同步                      | `packages/cli/README.md` / `README.zh.md` 与根目录逐字节一致；内容图用可公网绝对 URL（如 `raw.githubusercontent.com/.../assets/`），不要用相对路径或 GitHub Camo 拉不到的 CDN |
| 版本号一致                       | `tools/release/lib/packages.mjs` 中待发布包集合 version 相同                                                                                                                  |
| `workspace:*` 替换               | 发布包间 workspace 依赖解析为真实版本号                                                                                                                                       |
| 构建                             | 统一构建 core/runtime/commands 依赖、cli、kscli 和两个 dsh 插件                                                                                                               |
| 生成资产                         | 重建各 `skills/<skill>/reference/`;非 channel 模式还同步各 `skills/*/SKILL.md` version（含 `bailian-protocol`）                                                               |
| pnpm pack                        | 打 tarball                                                                                                                                                                    |
| publint                          | 包元数据校验                                                                                                                                                                  |
| gitleaks                         | 敏感信息扫描                                                                                                                                                                  |

本地可以 dry-run 验证：

```sh
node tools/release/publish-channel.mjs --channel test --dry-run
```

## CI 基础设施

若部分重跑后，必需检查 `lint + typecheck + test` 提示分片报告缺失，请在同一提交的 **CI** 运行中选择 **Re-run all jobs**，重新生成全部四份报告。分片报告保留 3 天。此操作仅针对 CI。Publish 的重跑语义见上文「重跑与不可变发布」：重跑复用已发布字节，只补缺失渠道。

### 批量清理 npm dist-tags

独立入口：GitHub Actions → **Clean npm tags**（`.github/workflows/cleanup-npm-tags.yml`）。

- 发布包复选框按该workflow实际选项选择；`tags` 输入待删除的标签，支持空格、逗号或换行分隔。
- `dry_run` 默认开启，只查询并预览。实际删除前先检查预览，再取消勾选；首次试跑只选 `bailian-cli`，标签填 `release-test`。
- 先校验全部输入并读取所有所选包的标签，拒绝空选择、非法标签和 `latest`；标签不存在则跳过。
- 实际删除串行调用 `npm dist-tag rm`，每次删除前检查标签是否仍指向预览版本，删除后最多查询 5 次确认（间隔 1、2、4、8 秒），容忍 registry 短暂返回旧数据，删除命令只执行一次；发生错误立即停止，已删除的标签不会自动恢复。日志及 Actions Summary 保留每条完成结果，可按同样输入重跑剩余项。
- 此入口不发布版本、不构建二进制、不修改 CDN、不删除 npm 历史版本。
- 所有目标包需要新增指向 `modelstudioai/cli` / `cleanup-npm-tags.yml` 的 Trusted Publisher，开启 **Allow npm dist-tag**；保留原 `publish.yml` 配置。清理入口使用 npm 11.21.0、`id-token: write` 和 GitHub 托管 runner，不使用长效 npm token。
- 新增手动 workflow 需先进入默认分支才能触发。新 Trusted Publisher 有 48 小时首次验证期限；2026-10-15 首次试跑仅删除 `bailian-cli` 的 `release-test`，npm 页面确认该清理连接已变为 `Valid`，没有发布新版本。其他连接仍需查看各包页面确认，不能由清理成功推断 `Valid`。不要为验证自动发布 beta。

- **认证**：npm OIDC Trusted Publishing（无 token），需要 `id-token: write` 权限；OSS 通道复用同一 OIDC token 向 FC 证明身份（见上文「OSS 通道」）
- **GitHub Release**：`contents: write` + `GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}`（stable / channel 均需）
- **Node 版本**：24（npm 11.5+ 才支持 OIDC token 交换）
- **Bun**：`oven-sh/setup-bun`，版本钉死在 workflow 中。目标以 `tools/release/lib/binary-build.mjs` 的 `BINARY_TARGETS` 为准，含 glibc 的 `bun-linux-arm64`（x64 runner 交叉编译）
- **darwin 签名**：编完后 `binary-codesign.mjs` 对 darwin Mach-O 做 ad-hoc 重签，并按 Apple 的方式重算每一页 SHA-256（末页不补零）。对不上就中止发布。macOS runner 额外跑 `codesign --verify --strict`。Linux runner 用 `rcodesign 0.29.0 sign`；不要用 `rcodesign verify`（会拒绝 Apple 已通过的 ad-hoc 签名）。漏签时 Apple Silicon 会在启动时 SIGKILL
- **Actions 版本**：checkout/setup-node/pnpm-action 均为 v6（Node 24 兼容）
- **npm 配置**：七个发布包(`bailian-cli-core` / `bailian-cli-runtime` / `bailian-cli-commands` / `bailian-cli` / `knowledge-studio-cli` / `bailian-kb-dsh` / `bailian-memo-dsh`)的 Trusted Publisher 指向 `modelstudioai/cli` 的 `publish.yml`;新增发布包时同步 npm Trusted Publisher

## `check.mjs` 不覆盖的（手动确认）

### 版本号目标（仅 stable）

- [ ] `tools/release/lib/packages.mjs` 覆盖的目标包集合已升到目标版本且一致
- [ ] 源码包 `packages/core/package.json`、`packages/runtime/package.json`、`packages/commands/package.json`、`packages/cli/package.json`、`packages/kscli/package.json`、`packages/bailian-kb-dsh/package.json`、`packages/bailian-memo-dsh/package.json` 已一起升版，七包版本一致
- [ ] `tools/release/lib/packages.mjs` 的 `PACKAGES` 覆盖基础发布包;`ALL_PACKAGES` 是 stable/channel 固定发布集合;如果新增发布包,同步 `publish-stable.mjs` / `publish-channel.mjs` 的 bump、publish、idempotency 逻辑和 `.github/workflows/publish.yml` 的发布步骤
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

### Agent 自动发布试跑（稳定版）

#381 合入后，在 Actions 的 **Agent Release Start** 选择 main，将 mode 设为 test，点击 Run workflow。已有候选会返回原 PR。没有候选时，Codex 读取固定 main 与上个稳定标签之间的提交和源码，在单独的只读权限作业生成七个包的版本及两份 changelog。独立 GitHub App 校验变更并开 Release PR。审批人核对 diff，在该 PR 点击 Approve。新提交需要重新通过 CI 和审批。

Gate 发现 main 已前进会保留旧 PR 历史，关闭并重建候选。main 未变时，Gate 使用通过审查的 head SHA 请求 squash merge，再交给 Agent Release Test Receipt 核验合并提交的父提交、文件树及版本。最后在 Actions summary 查看版本、实际合并 SHA 和双语 changelog 的 SHA-256。测试会真实更新 main 上的版本文件与 changelog；只允许这九个文件进入测试 PR，以免触发 skills 同步。成功路径只需一次 Start 和一次 PR 审批。

启用前需配置 RELEASE_AUTOMATION_ENABLED、RELEASE_BOT_LOGIN、RELEASE_APPROVERS、RELEASE_APP_ID、RELEASE_APP_PRIVATE_KEY 以及 RELEASE_CODEX_BASE_URL、RELEASE_CODEX_MODEL、RELEASE_CODEX_API_KEY。须允许 squash merge，给 main 配置严格的最新分支必需 CI 检查及独立审批，禁止 Gate 身份绕过。release-automation 环境的保护配置须与单次 PR 审批流程兼容。模型端点需支持 Responses API；GitHub App 需能创建候选分支、PR、请求评审和记录检查。test 始终只生成回执。正式模式须在发起时显式选 live，启用 AGENT_RELEASE_LIVE_ENABLED=true。共存时设置 RELEASE_ENTRY=manual 和 AGENT_RELEASE_WITH_PUBLISH=true，旧 Publish 的 stable 与 channel 均保留，Agent 正式交付和对应的补发共用同一把写锁。仅允许新入口时设置 RELEASE_ENTRY=prepared。正式候选还包含现有同步工具生成的十份 Skill 版本字段；Bot 和 Gate 将这些文件逐字与基线比较，只允许版本字段更新。一次 Release PR 审批后，Gate 自动把实际合并 SHA 交给 Prepare release bundle；该作业验证最初的 Start 和审批身份，构建一次，再调用已有的 GitHub Release → OSS → npm 交付作业。每个交付作业按原始 artifact ID 下载并校验 ZIP 和文件清单，不需要另开审批收据 PR。渠道发布和手动 prepared 的审批保持原流程。

启用前还需核准生产环境、可信发布身份、七个包的 dist-tag 权限、FC 与受保护账本。生产环境如设有人工审核，会保留平台审核。若 main 在构建入场前前进、工件过期、来源不一致或 OSS 结果不明，流水线停止。部分交付后保留原 run、attempt、artifact ID、摘要和账本；禁止通过新建一次 Start 覆盖现场。自动运行已认领且以失败、取消或超时结束后，使用 main 上的修复入口，approval_source 选 agent、receipt_pr 填原 Agent Release PR 号。工件、版本和尝试次数由受保护账本指定。OSS 状态不明时，人工按原工件补齐对象，再从 Deliver prepared release objects (destination: reconcile-oss) 指定经独立审批的 reconciliation_pr。核对通过后，在 Deliver prepared release objects 依次选择 npm（缺失的包或 all）和 promote（all），最后核实七个标签与完成记录。agent 修复拒绝全量交付和再次写 OSS。无已认领账本、来源已分叉、当前代已被替换或工件过期时，先停并核实现场；不能借修复入口补建或覆盖历史认领。手动 prepared 的收据仍选择 manual。
