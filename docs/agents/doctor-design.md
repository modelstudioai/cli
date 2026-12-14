# `bl doctor` 设计与验收

维护诊断命令、增加只读检查或调整报告时，先看本页。可执行命令和参数以[命令参考](../../skills/bailian-cli/reference/doctor.md)为准。

## 一、范围和入口

| 入口                                  | 能回答什么                                                                                     | 不能据此推断什么                                                  |
| ------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `bl doctor`（P0）                     | 离线检查 PATH、版本、运行环境与架构、配置、本机凭证；`agent`（技能）与 `agent.mcp`（注册）分列 | 不访问平台或更新服务；本机有凭证不等于平台已核验；不测 MCP 连通   |
| `bl doctor auth`（P0）                | 按需用只读请求核验模型 Key、控制台会话；报告 OpenAPI 凭证的本地状态                            | 不用模型成功调用推断控制台或 OpenAPI 权限；不调用 STS 做身份核验  |
| `bl doctor agent`（P0）               | 离线分列：`agent.links` 技能软链；`agent.mcp` 托管 MCP 注册                                    | 不启动宿主、不重装技能；连通不探测但提示 `mcp tools` / `mcp list` |
| `bl doctor account`（本阶段业务诊断） | 按字段独立查询账号证据；不同字段可能需要不同鉴权域                                             | 不执行修复、不自动开通服务；一项失败不应遮蔽其他结果              |

`doctor error`、`doctor model`、`doctor endpoint` 不在本次交付范围。后续实现可复用报告契约；本分支不注册占位路由，也不把用户引向尚不存在的命令。

不主动向外部时间源探测。仅在签名 OpenAPI 返回明确的时间戳过期或时差错误码时，保留服务端原文并提示检查系统自动校时；普通拒权、签名不匹配、STS 令牌过期均不作时钟判断。

## 二、报告与退出码

- [core 报告模型](../../packages/core/src/doctor/report.ts)定义 schema v1。命令产生同一份 `checks`；[输出层](../../packages/commands/src/commands/doctor/emit.ts)决定显示文本还是 JSON。脚本读取 `id`、`status`、`reason`、`structured`，不要解析图标或翻译后的摘要。
- `pass`、`warn`、`fail` 是已作出的判断，`reason` 为 `null`；`unknown` 必须给原因。缺输入或接口暂不可用是 `not_run`；请求被拒、超时、无数据和证据不足分别是 `no_permission`、`timeout`、`no_data`、`inconclusive`。缺数不能补零，不用传输失败推断凭证无效。
- 报告正常生成后，有顶层 `fail` 才退出 `1`，否则退出 `0`。`completion` 只看适用的顶层项；`summary.unverified` 还计入未验证的子项，两者均排除 `not_applicable`。退出 `0` 不表示全部通过。
- 文案使用中英文，窄终端按显示宽度对齐。服务端错误原文保留；ID、布尔值和比例不随语言改变。诊断证据与测试样本不得带凭证、签名或会话内容。

## 三、账号字段与现有证据

下表按 `account.` 后的稳定 ID 和报告顺序排列。「有查询」仅指能取得表中的证据，不代表整组需求已验收。

| ID                      | 当前证据                                                                                                                       | 边界或待补项                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `identity`              | Console `loginInfo`：脱敏 uid / parentUid、是否主账号、loginStatus、可选冻结与 userType                                        | 不用 STS GetCallerIdentity；不输出 sessionInfo / cookie；余额与欠费仍属 BSS，不由此接口推断               |
| `workspace`             | Console：站点、地域、列表计数、默认空间、指定目标可见性                                                                        | 无目标只读首页；指定目标最多 10 页，缺总数或分页异常不能证明不可见；只对唯一核实的 tenantId 绑定遥测身份  |
| `funds`                 | 未接入计费查询                                                                                                                 | 待核实只读权限、计费主体及金额口径；余额不能证明无欠费                                                    |
| `repayment`             | 未接入待还金额查询                                                                                                             | 待核实最小权限及明确的欠费状态；不引导未经证实的充值                                                      |
| `free_tier`             | Console：指定模型精确查；无 `--model` 时只取目录首页最多 20 个模型再查额度，明细最多 3 条样本展示余量、到期及用完即停          | 抽样不足全量时 headline/structured 标明 sample；开关失败不丢弃额度；只解释可能转付费，不据此断言已扣款    |
| `personal_usage`        | Console：个人 Token Plan 各用量窗口、已用比例和已返回的重置时间                                                                | 摘要点名实际窗口；无比例不判零、不判未订阅                                                                |
| `personal_subscription` | Console：`/tokenplan/personal/api/v2/subscription` 的 status / spec / 到期与剩余天数、自动续费                                 | 仅认已核验枚举 `VALID`；其他状态不绿；不查 Coding Plan 代答；缺字段不判零                                 |
| `team_plan`             | OpenAPI：席位首页仅查 `NORMAL`；并行查共享包首页；各自记录权益周期余量与本页分配数                                             | 不把 `RELEASE` 等释放席位算进核验；单侧失败保留另一侧；不相加不同周期/权益；不做全账号耗尽推断            |
| `model_limits`          | `--model` 精确匹配模型与显式空间，优先 OpenAPI `ListModelLimits`，无签名凭证时使用模型 Key 的限额接口；区分账号/空间和秒级窗口 | 只描述已返回的限额，不把缺值当零。无目标保留模型 Key 的首页概览                                           |
| `recent_usage`          | 无目标取七天概览；指定模型取近五分钟 `getMonitorData` 分钟采样和证据时间窗                                                     | 压力比较的归属、单位和窗口未完成服务端核验；保留原始样本，`pressure_percent: null`，不宣称已查明 429 原因 |
| `log_delivery`          | Console：SLS 授权、审计及推理日志服务和开关                                                                                    | 投递配置不等于日志已经送达；不触发开通                                                                    |
| `monitor_delivery`      | Console：CMS 授权、监控服务、实例和投递开关                                                                                    | 「实例已就绪」不等于开关已开，更不证明历史指标已送达                                                      |

## 四、实现顺序与验收门槛

1. **先定问题和证据归属。** 明确检查哪个身份、站点、地域、空间和时间窗。核对[账号实现](../../packages/commands/src/commands/doctor/account.ts)与对应业务命令的权限和请求；跨域用运行时注入的 client，不能把 Console token 当作 OpenAPI 凭证。空间级遥测尤其要对齐目标空间的 `switchAgent`，不能悄悄回退到默认身份。
2. **再接只读查询。** 优先复用已有读取和解析函数，不执行命令行或高风险写操作。限制分页、轮询和超时；不能取得全量时标记「本页」或「至少」。不认识的响应或枚举不应显示绿色结果。
3. **最后做针对性验收。** 每个新探针用测试身份至少核验一次成功和一次拒绝，记录脱敏证据；无凭证、空数据、超时、地域不适用用隔离 fixture 覆盖。核对同一个响应的中文、英文、JSON 和退出码。展示层单测通过不能代替鉴权或服务端验收。
4. **保持入口一致。** 命令实现放 `packages/commands/src/commands/doctor/`；从命令库导出并在 `packages/cli/src/commands.ts` 登记产品路径。涉及路由或 help 时同步生成 reference，参照[命令增删改](command-add-remove.md)。优先定向验证，不跑全仓测试。

从仓库根目录运行：

```sh
pnpm --filter bailian-cli-commands exec vp test tests/doctor-account-evidence.test.ts tests/doctor-account-display.test.ts tests/e2e/doctor.e2e.test.ts
pnpm --filter bailian-cli-core exec vp test tests/doctor-report.test.ts
pnpm --filter bailian-cli exec vp test tests/e2e/registry.smoke.e2e.test.ts
```
