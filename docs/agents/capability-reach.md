# 能力触达层（protocol skill）

能力清单与相关能力域优先在功能变更时随手维护；stable 发布 Agent 还会按固定 Git 范围执行 `tools/release/skills/bailian-release-capability-list/SKILL.md` 做一次发布前核对。自动核对不替代源码验证，也不应把内部变更扩写成用户能力。

## 触发条件

- 增删改能力清单条目（能力名、用途、可执行入口、changelog 注记）
- 改域级 T2 相关能力 prefer 池（`related-domains.md`）或各领域 Related capability scope
- 改 T1 / T2 / T3 触达契约文案或硬规则
- 改各领域 skill 对 Capability reach 的引用
- 改安装后固定 tip（T1）文案时——须与本层约定对齐，但文案本体不在本目录

## 分层落点

```
skills/bailian-protocol/references/guides/capability-list.md   能力清单唯一事实源（需求 §4.4 全集）
skills/bailian-protocol/references/guides/related-domains.md   域级 T2 优先搜索池（清单 id；不设 id→id 固定相邻表）
skills/bailian-protocol/references/guides/reach.md             宿主 Agent 触达契约（T1/T2/T3）
skills/bailian-protocol/SKILL.md                    Capability reach 节 → 指向上述资产
skills/*/SKILL.md                                   各领域 CRITICAL / 前置句引用 Capability reach；领域 skill 含 Related capability scope

T1 固定 tip（现状，不在 protocol 另定一套）：
  INSTALL.md §5.2
  packages/cli/src/main.ts  quickStartTasks
  （线上 install 页 / 静态 install.txt 若同步安装说明，须与 INSTALL.md 对齐）
```

本轮**无** CLI 运行时账本、无 `bl capability *` 命令。T2/T3 硬去重靠**本会话可见** reach 块；跨会话靠宿主记忆（优先）/ 已启用百炼记忆的软记录（铺前查、**实际展示后**写结构化 `bailian-reach …`，见 `reach.md` §3.1）——不保证同机一次验收口径。首次安装同轮优先固定 T1 tip（§3.3）。

## 必查清单

### A. 能力清单

- [ ] 改清单只改 [`skills/bailian-protocol/references/guides/capability-list.md`](../../skills/bailian-protocol/references/guides/capability-list.md)
- [ ] stable 发布候选允许 Agent 修改清单与 `related-domains.md`；prepare 检查六列表、唯一 `id`、能力域（须在 `SKILL_MANIFESTS`，且须为 entry 命令手册的归属 skill，联网搜索与 OPD 两个路由例外除外）、entry 命令路径（对照生成 reference）和 prefer 引用；生成后由宿主在隔离目录与白名单环境中，仅对改动资产允许区域内的表格运行固定版本 `oxfmt`，按表格实际起始位置逆序拼回，表外内容保持原样且不加载工作区配置；回写使用拒绝跟随链接的文件描述符，写回前比对格式化快照，写后复核候选路径与句柄的 `dev/ino` 身份，不再调用 Git，生成脚本在 Agent 后不再在工作区仓库中执行 Git 命令；能力资产不存在时跳过格式化工具安装；Gate 只做结构与域/prefer 复核；必填 flag 仍人工/Agent 对照源码
- [ ] 不要把清单全文复制进业务 skill 或 INSTALL tip
- [ ] **不要**在清单里再标一套与 INSTALL / `quickStartTasks` 冲突的 T1 五条
- [ ] 条目含稳定 `id`、能力名、**能力域**（指向关联 `bailian-*` skill 的相对链接）、一句用途、可执行入口；changelog 出处可保留
- [ ] 能力域与 `tools/generate-reference.ts` 的 `GROUP_OWNER_SKILL` / hub 路由一致（如 `search-web` → `bailian-web-search`，`finetune-opd` → `bailian-opd`）
- [ ] 本轮清单按产品文档 §4.4 全集维护；精简须显式单独立项，勿顺手删条

### A2. 相关能力域（T2 搜索范围）

- [ ] 域级 prefer 池只改 [`skills/bailian-protocol/references/guides/related-domains.md`](../../skills/bailian-protocol/references/guides/related-domains.md)；池内一律用清单 `id`，不写模糊领域名
- [ ] 不要把整表复制进业务 skill；各领域 skill 只写本域一行 + 链到该文件
- [ ] prefer `id` 必须能在 `capability-list.md` 找到；增删清单 `id` 时核对 related 池
- [ ] **不**做 `id`→`id` 固定相邻表；hub `bailian-cli` 无行时走同域 / 既有 soft hand-off
- [ ] 八个领域 skill（gen / finetune / knowledge / managed-agent / memory / opd / sandbox / web-search）有 `Related capability scope` 短节；引导句须写明**仅当** `related-domains.md` 本域行可读时用本地 prefer，不可读时按 `reach.md` §3 T2 同域回退——不得无条件「只搜本列表」覆盖共享回退

### B. 触达契约

- [ ] T1：只指向现有安装 tip / `quickStartTasks`（固定五条），契约内不重写；**同轮首次安装优先 T1**，defer **T2 与 T3**（`reach.md` §3.3）；T1 不与 T2/T3 叠铺，也不占用 T2/T3 的 ≤5 预算（该预算仅在无 T1 夺优时生效）
- [ ] T2：capability type = 清单行 **源** `id`；有可读 prefer 行时相邻**其他** `id` **只从**该域 prefer 池挑（不得因「池里没有合适的」再扩到同域）；**仅**无行/不可读时才同域 fallback；禁止全表凑数；2–3 为上限非配额；同 `id` 子命令不算触达层下一步；**主动搜索集为空**才静默且不写 T2 记录（有 prefer 行≠还要再跑同域）
- [ ] T2「成功」= **真实业务成功**且能映射到清单 `id`；排除 `--dry-run` / 预览、`--help` / `--version`、`--list-*` 等仅发现类（exit 0 不够）
- [ ] T2 推荐块必须有**自然语言 lead-in 点名源能力**（清单 name，非裸 id / 协议黑话），再列相邻项；会话硬去重靠该 lead-in 识别源，不能只靠相邻项重合
- [ ] T2/T3 硬去重认**本会话可见**的 reach 块；软去重：铺前查宿主/百炼记忆，**实际展示后**才写；T2 **只记源能力** `bailian-reach T2 id=<源>`，**不写**推荐块里的相邻 `id`
- [ ] 记忆写入渠道：优先宿主记忆；百炼记忆仅在**已启用**时可读写结构化 `bailian-reach …` key，不得为触达记账去开通/推销/索同意或上传非触达内容
- [ ] 记忆缺失/失败不阻塞主路径，也不因此跳过本应铺的首次触达（仅会话+记忆都无命中才必须铺）
- [ ] 触发且未去重 ⇒ **必须铺**；Discretion 只管措辞（含源 lead-in）/选哪几条相邻，不管「出不出块」、也不得扩出主动搜索集（主动集空 / 预算延期 / §3.2 / §3.3 defer 除外）
- [ ] **同轮 T2+T3**：只铺 T3；该 `id` 的 T2 视为未触达（不铺 T2、不写 `bailian-reach T2`）；下次再用同一 `id` 再走 T2。T3 空增量时不 defer T2
- [ ] 「不要每次任务都推」= 同 `id` / 同 T3 story 已展示或记忆已记则静默；**不等于**首次成功可以不铺（§3.2 / §3.3 defer 除外）
- [ ] 业务 skill 在收尾（Summarize / Before ending）有 reach 检查点，不只写在文首；收尾须带 **T3 去重** 条件，不能只写「增量非空就铺」
- [ ] T3：只认**本会话确认的 `from→to`**（如刚跑完的 `bl update`）；会话外升级本轮不覆盖；只写该区间新增或用途变化，无增量或已去重则静默
- [ ] 收尾检查顺序：**T1（若首次安装）→ T3 → T2**；纯 `bl update`（无清单 `id`）也必须能走 T3，不得把 T3 挂在「业务成功且能 map id」下面
- [ ] 清单 `entry` 须为最小可执行模板（含必填 flag）或显式 `--help`；高风险创建可用 `--dry-run` 预览入口；禁止裸 `…`
- [ ] 主动 T2/T3 展示 ≤5；同轮 T2+T3 时 **T3 整轮取代 T2**（§3.2，不拿剩余预算再塞 T2）；预算延期只约束**多个 T2 源**之间（不足 ⇒ 延期例外，不写记录，之后该源再次成功再判定）；T2 只为**展示了推荐块的源 `id`** 记账；T1 固定五条走安装 tip 通道，同轮夺优时不叠 T2/T3；用户显式要完整清单（full pull）时 Read `capability-list.md` **逐条铺满全部 `id`**（行数对齐；**不受** §3.3 T1 独占/defer；**只能**按能力域分组，标题必须用文件内固定展示名；禁止自创/合并分类；单条消息放不下则续写并标 `shown x/<total>`）
- [ ] 改能力域归属或新增域时：同步 `capability-list.md` 的 Full-pull section titles 映射表
- [ ] 推荐 ≠ 授权：不得因此自动执行、烧额度或加 `--yes`
- [ ] Reach 是事后触达，不是 pre-flight：业务 skill CRITICAL 不得把 Capability reach 写进「执行前必须」
- [ ] 读不到清单 / 契约 → 静默跳过，不阻塞安装 / 升级 / 主路径
- [ ] **对用户不说元话语**：禁止「按协议检查/准备能力触达或能力推荐」「查一下能力触达清单」「我看一下效果并按协议…」等（含工具调用之间的中间句）；检查在内部完成，用户侧只见任务总结 + 推荐块

### C. 引用与同步

- [ ] 改 `reach.md` / Capability reach 节后，确认各领域 skill 仍提到 Capability reach
- [ ] 改 `related-domains.md` 后，同步八个领域 skill 的 Related capability scope 本行，并核对 hand-off 与 prefer 无明显冲突
- [ ] 改 T1 tip 文案时：`INSTALL.md` 与 `packages/cli/src/main.ts` `quickStartTasks` **同步**；安装文档场景另见 [install-doc-change.md](install-doc-change.md)
- [ ] 改 skill 文案后跑 `pnpm run sync:skill-assets`（或走 pre-commit）

## 完成后自查

```sh
# 清单数据行：Capability rows（能力域列含 skill 链接）；id 后允许一个或多个空白；排除表头与 Full-pull 展示名映射
rg -N '^\| [a-z][a-z0-9-]*[[:space:]]+\| .+\| \[' skills/bailian-protocol/references/guides/capability-list.md | wc -l
# 期望 50；抽查 id 唯一：
# rg -N '^\| [a-z][a-z0-9-]*[[:space:]]+\| .+\| \[' skills/bailian-protocol/references/guides/capability-list.md \
#   | awk -F'|' '{print $2}' | awk '{$1=$1;print}' | sort | uniq -d

# 各领域应引用 Capability reach
rg -n 'Capability reach' skills/*/SKILL.md

# 八个领域 skill 应有 Related capability scope
rg -n 'Related capability scope' skills/*/SKILL.md

pnpm run sync:skill-assets
```

## 常见漏点

- 在 protocol 里再写一套 T1 五条，与 INSTALL tip 打架
- 把 T2「下一步」写成同能力组内子命令导航，或把 capability type 理解成整组命令而非 list `id`
- T2 仍在全表扫相邻项，或 prefer 池写成 skill 名 / 模糊词而非清单 `id`
- 把整份 `related-domains.md` 复制进每个业务 skill（应只挂本行 + 链接）
- 领域 `Related capability scope` 无条件「只搜本列表」，在关联表不可读时挡住共享同域回退
- 把 Capability reach 写进业务 skill「Before executing」CRITICAL，当成前置闸
- 每次任务后都推下一步，把引导变成唠叨并诱发无人值守续跑
- 把「按协议检查/准备能力推荐」说给用户听，或在工具调用之间先报一句再铺推荐（应全程静默，只输出总结+推荐块）
- 同轮 T2+T3 两块都铺，或 defer T2 时仍写入 `bailian-reach T2`（应只铺 T3且 T2 保持未触达）
- 首次安装同轮仍强制铺 T2/T3，叠在固定五条 tip 上（应 T1 夺优，§3.3 defer T2 与 T3；禁止理解成 5+5）
- 收尾只写「升级增量非空就铺 T3」，漏写 T3 去重（同 story 已展示/已记仍重复铺）
- 候选为空仍「必须铺」或凑数，或空铺却写入 `bailian-reach T2`（应静默且不写记录）
- 有 prefer 行仍再跑同域回退，或把「池里没有合适的」当成同域扩搜理由（应 prefer-only；同域仅无行/不可读）
- 摘要写「prefer+同域都空才跳过」却在有 prefer 行时仍要求同域（与方案 A 冲突）；或 hub 无 prefer 行时漏同域 fallback
- T2 块只列相邻项、不点名源能力，导致同池多源同轮时会话去重认不出源
- 把推荐块里的相邻 `id` 写成 `bailian-reach T2`（应只记源能力；否则源重复推、目标首成漏推）
- 多源同轮超 ≤5 仍要求逐项必须铺，或预算延期却写入已触达（应列入静默例外，之后再成功再判定）
- 为触达记账去开通百炼记忆，或把对话内容当触达记录上传（只允许已启用时写结构化 key）
- 领域 skill 收尾句只写「铺 T2/T3 并 persist」，漏写 §3.2 / §3.3（与 protocol Summarize 打架）
- 把 `--dry-run` / `--help` / 仅发现类 exit 0 当成 T2 首用成功
- 会话外升级仍触发 T3，或无 `from→to` 时拿累计 changelog 当增量
- 清单 `entry` 缺必填 flag 或仍写 `…`（如 speech 缺 `--voice`、cmodel 缺 `--weight-type`、opd/rl 省略号）
- 收尾把 T3 塞进「能 map 到清单 id」分支，导致纯 `bl update` 漏升级推荐
- 用户要完整清单时只吐部分分类/几行就停，或自称 N 项却铺不满 N 行（应全量对齐并允许分条续写）
- 完整清单自创章节名或合并能力域（如把 managed-agent + sandbox 合成「Agent 基础设施」）——应只用固定展示名、一域一节
- 只写「查记忆」却不要求触达后落盘，或记忆写失败就挡住主任务
- 只改 `skills/*/SKILL.md` 不跑 `sync:skill-assets`
