# 能力触达层（清单 / T1 / T2 / T3）

## 触发条件

- 新增、下架、改名、改用途一个 `bl` 能力，需要动能力清单
- 改首次安装（T1）/ 能力首用（T2）/ 升级增量（T3）的触发、去重、展示规则
- 改 `bl capability list` / `bl capability updates` 两个读取入口
- 改 `bailian-protocol` 的 Capability reach 节或 `assets/reach.md` 契约
- 改安装器（npm `postinstall` / `install.sh` / `install.ps1`）里的首装判定或触达拉起

## 分层落点

```
packages/core/src/capability-reach/   纯逻辑：类型、账本、快照摘要、增量比对、选取规则、清单自检
packages/cli/src/capabilities/catalog.ts   产品数据：能力清单全量快照（含 T1 推荐位）
packages/runtime/src/capability-reach/     通用框架：service（渲染+领取）、stage（命令成功后）、render、隐藏入口
packages/commands/src/commands/capability/ 两个读取入口命令（薄，只调注入的 service）
skills/bailian-protocol/                   宿主契约：SKILL.md 的 Capability reach 节 + assets/reach.md
```

启用方式是**注入而非开关**：`packages/cli/src/main.ts` 传 `capabilityReach: { catalog }`。
不注入的产品入口（`kscli`）整层静默 —— 既没有 `bl capability` 路径，也不会打印任何触达内容。

## 必查清单

### A. 清单内容

- [ ] **一条目一能力类型**：同一能力下多个子命令共用一个 id（例如 `finetune rl` 全组只算一次首用）。若按子命令拆类，T2「每类型一次」形同虚设
- [ ] **首用记账按最长前缀匹配**，不是命令路径全等：`commandPath` 是代表命令（也是展示入口），`matchPrefixes` 声明这一类还认领哪些前缀。组兜底（`finetune`）与更具体前缀（`finetune rl`）可共存，最长者赢。只登记代表命令会让 `finetune rl get`、`knowledge search`、`speech vocabulary *` 这类同组命令永远领不到 T2
- [ ] `id` 跨版本稳定：改名不换 id；用途变化挂到既有条目并写 `changeNote`，**不新建条目**
- [ ] 全局参数、修复、内部变更**不进清单**；弃用项从快照移除，也不做推荐
- [ ] `commandPath` 必须是 `packages/cli/src/commands.ts` 里真实存在的路径；`argTemplate` 只放占位符，**不含真实资源 id、凭证、URL**
- [ ] `argTemplate` 必须真能跑：代表命令的必填 flag 都要出现；**高风险命令必须给 `--dry-run` 预览形态**；需要密钥才能跑的命令一律指向 `--help`，不给可复制的密钥行
- [ ] `name` / `summary` 必须双语齐全（自检会挡住单语）
- [ ] 数组顺序即展示顺序；T1 恰好 5 条、位次 1..5 连续不重复，**由产品定稿**，改推荐位是一次显式评审
- [ ] 一级命令组要么被某条目认领，要么显式记在测试的「非能力 / 待产品定稿」白名单里，不能悄悄成为 T2 盲区
- [ ] 快照版本与已装 CLI 硬锁：清单以 TS 模块随 bundle 编译，**不要改成运行时读旁挂文件** —— 二进制是 `bun build --compile` 的单文件产物，没有旁挂资源
- [ ] 改完跑 `pnpm run check:capability-catalog`（或 `vp test packages/cli/tests/capability-catalog.test.ts`）

### B. 触发与去重

- [ ] 触发事实与去重**只归 CLI**：宿主不自建账本、不凭会话记忆推断、不重复展示已记已触达的触发
- [ ] **T1 按「送达」记账，不按「尝试」**：安装那一刻送不出去（npm 默认隐藏生命周期脚本输出；无归因脚本）就落 `capability-reach/pending/`，**不写 `t1.json`**，由第一条真实命令兑现。出口判定只有 `decideReachSurfaceFor()` 一处，安装器与 stage 必须同源，不要各写一套 TTY 判断
- [ ] pending 落盘时**基线也要落盘**（`deferInstall()` 里带 `initBaseline()`）：T1 没领取就不写基线的话，这台机器第一次升级的增量会没有旧快照可比
- [ ] 一次命令最多送达一个触发：pending T1 优先，走这个分支时**不要**调 `claimFirstUse()`，否则 T2 机会在让路时被白烧
- [ ] 自省类调用（`--version` / help / `--introspect`）与读取入口自身**不兑现** pending T1：前者在跑到 stage 之前就退出，后者由 `REACH_COMMAND_ROOT` 拦住；兑现后要 `clearDeferredInstall()`，并发输了也要清
- [ ] 领取即记账必须是**原子动作**（`capability-reach/` 下独占创建标记文件），两个出口并发时只有一个成功；不要用「先读再写」
- [ ] T1 每台机器一次；T2 每机器每类型一次；T3 每目标版本一次
- [ ] 失败、中断、被高风险确认拦下（exit 7）、`--dry-run`、只读预演、help / `--version` / `--introspect` **都不消耗机会**
- [ ] 触达账本**独立于遥测**：`DO_NOT_TRACK=1` 时 `install.json` 根本不写，因此不能用它判首装，也不能因关遥测把触达一起吞掉
- [ ] **比对基线要在活着的时候就落盘**：T1 领取时写、T2 领取时写。只让读取入口写基线，会让「安装 → 正常使用 → 升级」这条主路径的第一次 T3 增量被静默吞掉（基线直接跳到新版本）
- [ ] 基线**不要**在每条成功命令上无条件补写：那会让任何一次业务调用都创建配置目录，破坏 `deploy-wait-http` 这类「普通命令不写用户配置」的既有契约。只在领取机会时写才对
- [ ] 但 **silent 路径要补写基线**（不领取、不输出）：纯脚本 / CI 机器若完全不落基线，它下一次升级的增量照样没有旧快照可比。
      折中是 `configDirExists()` 为真才写——配置目录已存在的机器才补，绝不凭空创建目录
- [ ] T2 领到机会但没有可展示条目（极小清单）时，基线仍要落盘：`initBaseline()` 必须排在空结果判断之前
- [ ] **拉取路径的 text 也不得截断**：`capability updates` 的 JSON 是全量，text 若仍按 5 条切，就等于把变更明细藏起来，
      而它提示去看的 `capability list` 是全量清单、补不出这些明细。主动推送的红线只在 stage / 安装器那条通道生效
- [ ] 机器通道只对**声明了 agent 归因**的调用发标记（`BAILIAN_CALLER_TYPE=agent`）；未归因的脚本调用**既不发也不领取**，机会留给之后的宿主会话。这让「宿主必须带归因调用」第一次有了实际后果
- [ ] 快照写入必须原子（临时文件 + `rename`）：半截快照会被判成「无历史」，随后被当前版本盖掉，未领取的增量一起消失
- [ ] `already-given` 时若基线仍落后于当前清单要**补推进**（自愈），否则下一版拿更旧的快照做差，已展示过的变化会再推一次
- [ ] 存量迁移：无可信旧快照只建当前基线，**不补发 T1、不把全量清单当 T3 增量**
- [ ] 首装判定要早于写 `install-method`，否则新机器会被自己的痕迹判成老用户
- [ ] 安装器的 reach 判定只看**本次安装不会写**的痕迹（`config.json` / `credentials.json` / `install-method`），不看 `install.json` 与 wiki 状态：否则第一次 spawn 没跑成（缺 bundle、超时）就被自己的记录永久锁死。重复拉起由 CLI 侧 T1 标记静默去重，所以这里宁可多试

### C. 展示

- [ ] 主动展示（推）≤ 5 条是红线；用户显式要完整清单（拉）不受此限
- [ ] **拉取返回全量**：`deltaEntries` 不截断，红线只加在终端主动块上。在领取时截断等于把第 6 条之后永久吞掉（基线已推进，无法再领）
- [ ] 终端 T2 只铺 2 条，且文案说「这些能力你可能还没试过」而不是「下一步」：CLI 侧没有相邻表，按清单顺序取前几条不该冒充工作流建议
- [ ] T2 只挑**其他条目**，同条目内的命令导航归 help 与文档；2–3 条是建议上限不是配额，凑不出相邻就少给
- [ ] T3 只写新增与用途变化；不兼容变化由自动更新文档负责，这里不重复提醒
- [ ] 档位只压 T3：`disabled` 完全不展示也不记账；`automatic` 终端不主动打印但读取入口仍可领取；`notify` 终端提示一次。T1/T2 任何档位都展示
- [ ] 出口共用一本账：哪个出口先展示，另一个对同一触发静默
- [ ] 触达内容绝不插入凭证 / 密钥；推荐不构成授权，不得因此自动执行或自动加 `--yes`
- [ ] 读取入口缺位或读取失败 → 静默跳过，不重试循环，**不阻塞安装 / 升级 / 主路径**，不改命令退出码

### D. 输出通道

- [ ] 业务结果只在 stdout；触达的人类文案走 `ctx.output.info`（stderr，`quiet` / JSON 下自动隐藏）
- [ ] 宿主可见的触发标记走 `ctx.output.warning`（JSON 模式为 stderr 单行 JSONL，`quiet` 下保留），只带指针不带清单内容
- [ ] T2 标记只带 `focus_capability_id` 与读取入口，**不带兜底选择**，否则宿主会照抄 CLI 的顺序而不是自己判断相邻
- [ ] 触达不得混进业务命令的 stdout —— 脚本与宿主按 JSON 解析 stdout，污染即坏结果

## 接缝与外部依赖

- `Settings.updateMode`（`ConfigFile.update_mode` / `BAILIAN_UPDATE_MODE`）**只读不写**：写入方属于自动升级项目。本项目不提供写入口，缺省按 `automatic`。因此该字段在 `Settings` 上允许缺省，避免把 18 个无关测试 fixture 一起改掉；接入真实档位后无需改触达层
- 安装器侧（`install.sh` / `install.ps1` / `public/install.txt` / 线上 `install.md`）在 `bailian-cli-static-resources`，属联动交付：本仓只保证 `bl` 侧的判定、账本与渲染可复用
- 需求文档里的第 6 章（发版流程 Agent/Skill 化）不在本层；本层只吸收两点：**changelog 是策展输入不是清单本身**、**版本号判定 ≠ T3 增量判定**

## 完成后自查

```sh
pnpm run check:capability-catalog
pnpm --filter bailian-cli-core exec vp test tests/capability-reach.test.ts
pnpm --filter bailian-cli-runtime exec vp test tests/capability-reach.test.ts
pnpm --filter bailian-cli-commands exec vp test tests/e2e/capability.e2e.test.ts
pnpm --filter bailian-cli exec vp test tests/capability-catalog.test.ts tests/postinstall-install-record.test.ts
pnpm --filter bailian-cli exec vp test tests/install-doc.test.ts
```

产物级还要验一次：从 `npm pack` 的 tarball 与从 `dist-bin` 的编译二进制各跑一次断网 `bl capability list`，两者内容一致（挡住「只测了源码路径」）。

## 常见漏点

- 把「CLI 给过信号」当成「用户看见」：npm 默认隐藏生命周期脚本输出，安装当时没显示就按既定口径**不补发**
- 把「CLI 给过信号」当成「用户看见」：npm 默认隐藏生命周期脚本输出，安装当时送不出去就必须**落 pending**、不能写 `t1.json`——旧口径「不补发」等于把信息直接销毁
- 在 pending 兑现分支里顺手 `claimFirstUse()`：T1 让路的同时把 T2 机会烧了，下一条命令就永远不推
- 用 `install.json` 判首装（受 `DO_NOT_TRACK` 影响，且升级不会重写它）
- 只在读取入口里建比对基线：真实主路径不碰读取入口，第一次升级增量会被静默吞掉
- 把 5 条红线当成「领取时的截断」：红线管的是主动展示，不是数据可见性
- 清单只登记代表命令：同组子命令永远领不到 T2，之后跑代表命令又突然推一次
- 把 T1 五条写进 skill 或安装脚本 —— 清单只在 CLI 里，skill 只写行为规则
- 每次任务完成后都推「下一步」：会把引导变成唠叨，并让宿主 Agent 的任务链自我延续、无人值守烧额度
- 只改 `skills/*/SKILL.md` 不跑 `pnpm run sync:skill-assets`，或手改生成的 `reference/`
