# pctx V3 隔离验收指南

四层知识的补充验收见 [知识分层说明](knowledge-layers.md)。通过 `vp test tests/v3-knowledge.test.ts tests/recall-v2.test.ts` 检查旧库重开、冲突替代、独立来源、撤权和召回时复核。

用量只统计由 pctx 发起的操作。下列 28 组验收使用合成数据。“模拟”只验证给定输入下的行为，“接线”表示经过真实的 pctx 入口，网络服务仍用替身。

## 复验

在 `packages/bailian-context` 下使用已安装依赖。仅运行下列本地测试。不要用日常 pctx 数据目录替代临时 HOME。模拟宿主、虚拟时钟、假适配器和仅回环 HTTP 服务器都在测试内建立。

```sh
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/home"
run_isolated() {
  env -i PATH="$PATH" HOME="$sandbox/home" TMPDIR="$sandbox/" LANG=en_US.UTF-8 CI=1 "$@"
}
run_isolated ../../node_modules/.bin/vitest run --maxWorkers=1 tests/v3-*.test.ts --no-color
run_isolated ../../node_modules/.bin/vitest run --maxWorkers=1 --no-color
run_isolated ../../node_modules/.bin/tsc --noEmit --pretty false
run_isolated ../../node_modules/.bin/vp lint src/v3 tests/v3-*.ts scripts/v3-usage-bench.ts
run_isolated ../../node_modules/.bin/tsx scripts/v3-usage-bench.ts
git diff --check
```

Node 24 运行时可能提示内置 SQLite 为实验性功能。

### Dream 批次追踪与增量重评

隔离运行 `vitest run tests/v3-manual.test.ts -t "waits for new evidence|holds .*without sending"`，打包后运行 `node scripts/verify-dream-isolated.mjs dist/pctx.mjs`。后者启动独立 Chrome 和回环服务，用假响应核对 CLI 与桌面、移动界面上的同一材料标识。

用 `pctx dream history --json`、`pctx dream show --latest --json` 或管控台「归纳历史与审核 → 最近运行」按批次 id、steps 顺序和 materials 短标识追踪。标识按授权和材料键散列。basis 说明共同主题、事件、孤立或队列筛选，historical 是此前缺证数量。requests 为本轮实际请求，sentPositions 是 materials 的零基下标。checks 记录解析、结构、引用及范围失败，rejected 包含纠错前淘汰次数，accepted 是本地校验通过数。submitted 仅表示已提交，按 jobIndex 查 jobs 的当前回执。prior_* 属于历史状态，不计作本轮失败。unknown 表示无法确定，steps 为 null 表示历史明细缺失或已清理，旧版 reasons 可能混合此前状态。最近 50 个结束批次各保留最多 288 行明细（达到 256 行后只记实际处理组），每行展示前 64 个标识，size 和 omitted 分别说明实际组大小及整行省略材料数。

日记扫描天数只限制发现。已登记的 waiting 材料始终按当前权限、保留期和版本重读。对有 insufficient 的主题，先用完整来源链判断新增独立证据，每组最多带回最近 32 条缺证材料，超额留待后续。仅复述、事件或顺序变化不会触发重评。已排除的空结论、撤权和待审核记录不作为历史缺证重新打开。词面分组和近重复判断仍可能误判。

### Dream 事件和引用复验

在上述隔离环境运行 `run_isolated ../../node_modules/.bin/vitest run tests/v3-manual.test.ts -t P0`。用例走假服务、真实登记和写入流程，同时核对知识任务和本地输出。合成消息使用虚拟时钟，覆盖 58 秒内交错的两个服务、影响建议和回复提醒。事件单独出现时不调用归纳模型。有独立规则时，事件可作为上下文，不能给结论计票。

先逐条检查授权、隐私和版本，再在同一授权和会话内从首条消息起观察 90 秒。关联依据为业务标识、可用的回复关系或唯一且明确的上下文。含引用的原始钉钉回复仍按原禁发策略处理。主题跨公开渠道归并，引用保留原始记录。模型只看到批内来源编号和来源类型。相同来源、近重复链、转述、执行回传都不能提供第二票。来源和结论检查在本地执行，独立核验标签本身不证明独立。

检查 `counts.incidents`、`counts.relatedCopies` 和 `reasons`。临时要求、对象不符、丢失条件、扩大限制或无依据推断仅记录原因码，缺证等待新证据。混合输出只保留通过的结论。复核批准重读引用，旧版无逐条引用的候选不能直接批准。词面规则无法证明语义等价，改写、短句、隐含对象和未标记的转述仍可能误判。禁止用正式任务、真实模型或历史重放代替本组测试。

## 入口与授权

- `src/runtime-bundle.ts` 在配置显式提供 v3 身份域时创建 Archive。shadow 关闭旧云端通路，readonly 禁止任务写入。生产凭据不会自动授予新模型、聊天、文件或发布权限。不带 V3 的原工作流继续走原适配器。使用新代码时，pctx 执行的适配器可独立记录本地用量。
- `src/v3/runtime.ts` 的 ArchiveOptions 由可信宿主注入授权、清单、在线权限验证、密钥保管和远端端口。无清单不暴露 context_deliver。MCP 只能报已登记对象和定稿状态，不能传任意路径或批准上传。UTF-8 文件由 approveDocument 核对，sendDocument 再读原件。快照密钥需调用方保管。
- `src/v3/routing.ts` 使用 qwen-plus 拆分、decision-model 逐项 choice。明确规则绕过模型。可核实的本人片段经 approveMessages 审核，Memory 抽取与直存互斥。归纳只形成知识候选。关闭 Dream 后 maintain 仍处理已批准的交付和回执。
- `src/v3/migration.ts` 支持元数据盘点、检查备份完整性、恢复防重和拒读记录。恢复进入只读，旧条目待核对，不自动重发。切换前仍需停旧写入者并核对授权、历史事件及删除清单。

## 28 组证据

测试列按 `tests/v3-名称.test.ts` 定位。实现列的短文件名相对 `src/v3`。

| 组  | 实现与测试                                          | 已核实及边界                                                                                                          |
| --- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 01  | delivery、daemon/mcp · gateway、bridge              | 模拟六宿主启动与 Stop。接线测试验证清单外路径被拒，只有声明产生记录。未安装真实宿主。                                 |
| 02  | store、registry、jobs · store、jobs                 | 两 SQLite 连接争用同一动作，仅一份占位。同名异文独立，旧租约不得提交。                                                |
| 03  | delivery、gateway、staged · gateway、bridge         | 稳定 5 分钟、移动、旧审批失效、失败保留旧版、探针门禁和条件回切。假服务并发只追加一次。                               |
| 04  | registry、delivery · gateway                        | 模拟两设备父版本分叉送审。移出根拒读。无共享跨设备登记服务。                                                          |
| 05  | dws、plugins/host · ingress                         | 模拟重叠页、群私混合、忽略项、断页和重复消息。游标与合格消息同事务的断言针对 DwsIngress.backfill。                    |
| 06  | dws、plugins/dingtalk-dws/history · ingress         | 13 份分批，循环快捷方式有界，未授权附件拒绝，名单外纪要待审。群权限不代替文件 ACL，读取后换版拒绝。                   |
| 07  | dws、facts · ingress、runtime                       | 提议和反对不生效，可信确认才登记，撤回关闭证据。长期事实另验归属和冲突。                                              |
| 08  | governance、engine/dream · ingress、bridge、runtime | 664 排除段无投递，12 合法段限额 5，中断三天后水位 676。实际日记入口只补已发现缺口，预览优先。                         |
| 09  | jobs、engine/dream · jobs、ownership                | 1、5、15、60 分钟和 Retry-After，重开无提前执行，403 暂停同域、单项试放。并发以任务租约模拟。                         |
| 10  | routing · ingress                                   | 四选项、额外字段、0.42 低分和越权建议。明确禁止推理时无模型请求。                                                     |
| 11  | gateway、staged · gateway、bridge                   | 多事件、空抽取、UNRECORDED、单文件失败、未知追加不重发，依赖端阻塞。撤回后迟到节点仅留作清理。                        |
| 12  | gateway、migration · gateway、runtime               | 过滤后融合、故障降级、撤权阻断会话展开、旧备份不复活墓碑。                                                            |
| 13  | delivery · gateway、bridge                          | 加密快照与缓存分离，密钥隔离，硬截止清理，未知结果保留回执记录。                                                      |
| 14  | delivery、gateway · gateway                         | TTL 不撤销发布，需在线验权时离线拒读，撤销后远端清理失败可重查。                                                      |
| 15  | routing · ingress                                   | 显式路径不调用模型，归属不足不写个人记忆，低分留审。                                                                  |
| 16  | meter、ports、runtime-bundle · ownership、usage     | 新口径。独立同账号调用零入账，24 路混合并发仅 12 条内部操作。真实 CLI 代理只计执行端，MCP 和 Web 可分辨，查账零增量。 |
| 17  | usage、ports · usage、ownership                     | 新口径。第 13.6 节复算、乱序、重复流帧、补报、稳定分页。后台重开后 1 次逻辑写、2 次发送和 1 次事件查询。              |
| 18  | usage、daemon/server · usage、runtime               | 时区夏令时、非法过滤、权限代次、失效游标、未鉴权 HTTP 拒绝。SQLite query_only 模拟写失败，未占满实际磁盘。            |
| 19  | runtime、engine/dream · bridge、runtime、ownership  | 关闭治理后实际 MCP 交付、独立后台轮询仍可运行。手动返回 disabled。                                                    |
| 20  | jobs、gateway · gateway                             | 三路争用、空结果和恢复不重提，同证据不能改走 custom。                                                                 |
| 21  | governance、routing · ingress、usage                | 两个模型三用途。归纳需多源、逐结论出处和审批，撤权即失效。                                                            |
| 22  | routing、runtime · ingress、runtime                 | 第 34 题分别绑定两段，拒绝整段或 A 段发往 Memory。25、29 题型漏拆待审。                                               |
| 23  | routing · ingress                                   | 模拟 11、14、19、20、48 题风险，保留生效条件、他人意见、撤回与主体。未重跑线上评测。                                  |
| 24  | routing · ingress                                   | 截断、歧义、超限、单个 C 均保留待审，未决不算 D。                                                                     |
| 25  | registry、routing · ingress                         | Dream 关闭时 1 次拆分、2 次判断、0 次归纳，可单撤一项。                                                               |
| 26  | routing、registry · ingress                         | 分阶段模拟故障，模型互不代判，推理授权不足不发请求。                                                                  |
| 27  | runtime、governance · bridge、ingress               | 实际 curate 使用独立 dailyGrant，标题和路径不进入模型输入。日记复遇仅链接，撤权后旧用量快照也隐藏相关明细。           |
| 28  | dws、jobs · ingress                                 | 发言人和事实主体独立，同名、缺身份、引用、转述不建本人记忆，撤回后重放被拒。                                          |

## 第 13 节修订与复算

只接收 pctx 执行链。进程内入口建立异步上下文，实际适配器显式标记用途。自建任务保留 traceId 和 operationId，重试沿用操作号，物理发送独立编号。名称、账号、进程号和请求头均不能单独授权。没有全局命令监听，不要求为其他工具加载采集器。未实现跨进程子命令认领，当前没有此类委托路径，未来接入须先绑定可信任务凭据。

将原表 M5、K6 两项“直接 SDK”按独立执行处理。R4 为外接 SDK，K4 为独立 bl，K5 为独立 kscli。五项在入账前排除，不产生明细、汇总、导出或缺口。R0、K7 在时间窗外。保留全部 6 次本地规则判定，单独查看。

| 北京时间 2026-12-20                  | 逻辑操作 | 发送 | 发送失败 | 逻辑失败 | 重试 | 轮询 |
| ------------------------------------ | -------: | ---: | -------: | -------: | ---: | ---: |
| 模型 R1、R2、R3、R5、R6、R7          |        6 |    7 |        2 |        1 |    1 |    0 |
| Memory M1 至 M4，含 1 次缓存         |        4 |    3 |        0 |        0 |    0 |    2 |
| 知识 K1 至 K3，归属一条 pctx.kb.sync |        3 |    6 |        0 |        0 |    0 |    1 |
| 合计                                 |       13 |   16 |        2 |        1 |    1 |    3 |

已知输入、输出、总量分别为 640、65、395。完整总量来自 120 + 240 + 35。Decision 只上报 150 + 160 输入，R3 断流无完整用量。R3 补报 12/3/15 后新快照为 652/68/410，旧快照不变。Plus 拆分 3 次、4 发送，已知总量从 155 更新到 170。按每页两条，模型页依次为 R5、R3，R2、R7，R6、R1。费用、平台内部推理和未返回字段均不推算。

```sh
pctx usage summary --kind all --from 2026-12-20 --to 2026-12-21 --tz Asia/Shanghai
pctx usage list --kind model --model qwen-plus --purpose split --limit 2 --json
pctx usage list --kind memory --operation event.get --view attempt --json
pctx usage list --kind knowledge --view command --command pctx.kb.sync --json
```

查询契约为 /v1/usage/summary、/v1/usage/events 和 /v1/usage/events/{id}。模型与用途只可用于模型类别。权限每次复核。快照和游标有效 15 分钟，日期含起点不含终点。JSON 是同权限的输出。基准脚本一次生成十万条合成模型记录，查 20 次第一页，每次 20 行并核对 1200 万已知 token。P50 为 135.3 毫秒、P95 为 153.3 毫秒，仅覆盖本机账本，不含 Web 和网络。

## 放行前仍需处理

1. 当前是单机隔离实现。旧版索引、摘要与 profile 不自动变成 V3 授权来源。正式环境仍需确认交付清单、稳定身份、秘密保管和上游撤权通知。真实宿主回调及跨设备写租约未验。
2. 运行时仅在注入受控端口后支持新写入。真实钉钉文件鉴权、附件安全检查、RAG 状态分页、探针文件标识、Memory 节点映射及物理删除回执须经获准的测试环境联调。不能据假服务宣称云端成功、全局原子切换或远端恰好一次。
3. 日记默认只登记待审。跨源归纳、事实治理和双库过滤可通过 SDK 复验，尚未将全部审批、技能画像投影和检索路径替换为常驻 V3 流程。旧版自动直写在 V3 下阻断。既有历史数据不自动补传。
4. 用量按本地事件即时计算。尚未交付长期分桶归档、跨进程磁盘故障缺口汇总与独立审计导出服务。业务执行不因记账失败重发。真实账单未核对。
