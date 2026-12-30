# Token Plan 选购、用量、席位与接入

沿用用户已指定的站点、账号、个人版或团队版。只有范围会改变查询且上下文不明确时才追问。只问个人版时，对支持版本筛选的命令显式指定 `--edition personal`。`bl usage token-plan` 和 `bl token-plan harness-quota` 已限定个人版，不传 `--edition`。用户要对照两版时才用 `bl token-plan status --edition all --output json`，按 `personal` 和 `team` 分开解读。

先回答用户的问题，再给支持结论的数字、有效期或限制，必要时给一个下一步。下文引用为独立的模拟答复，只使用本次查询已证实的事实。优先用 JSON 核对 `partial`、`errors`、`checks`、`warnings` 和相关字段。保留已确认的部分，缺项、无权限和查询失败都不能当成零。引用时间时区分刷新时间、周期结束和订阅到期，按返回的时间单位和时区解释。

示例省略调用归因，执行前遵循入口中的共享协议。参数按需查阅[套餐命令](../commands/token-plan.md)、[用量命令](../commands/usage.md)和[配置命令](../commands/config.md)。若本机帮助缺少命令或字段，说明版本限制，使用已有只读能力或引导到对应控制台页面，避免猜测命令、擅自升级或用写操作探测。

## 选套餐、查模型与购买资格

- “哪种套餐支持我的模型？”用 `bl token-plan catalog --anonymous --include-models --output json` 对照 `editions[].models[].modelId`，只比价格可省略 `--include-models`。按版本报告模型覆盖。仅有版本级目录时，不能保证某一档位支持。目录不完整时说明未核实。用户指定站点时，目录可选 `--region cn-beijing` 或 `--region ap-southeast-1`。
- “我现在能升级吗？”在同站点登录后用 `bl token-plan catalog --edition personal --output json` 查看各档 `editions[].offers[].eligibility` 的 `status`、`reason` 和 `purchasable`。区分新购、升级、已订阅、不可购买及未知。布尔值为真也可能仅支持升级，空值表示未核实。
- 比较同币种、同周期、同席位数的报价。说明整期价格、团队单席口径和适用税费。公开报价及档位月额度只供选购参考。资格为客户端估算，`ACCOUNT_QUOTE_UNVERIFIED` 时无法确认个人优惠和成交价。按购买页核价，不自动下单。

> 个人版目录列出了这个模型。你当前的套餐预计可以升级到 Pro，具体档位支持范围和本次应付金额还要在购买页确认。

## 查赠送额度与个人版可用性

只问“送的还剩多少”时运行 `bl usage token-plan --output json`。从顶层读取赠送字段，无需扩大到订阅、团队或工具。周期的 `per*Percentage` 是已用比例，`hasQuotaData` 只描述这里的周期数据。即使周期缺失，也可以单独回答已确认的赠送余额。不要从百分比倒推 Credits。

| 接口结果                                  | 回答方式                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `promoStatus=reported` 且剩余大于零       | 先报 `promoRemainingCredits`，再按有值的 `promoTotalCredits`、`promoUsedCredits` 补充总额和已用。 |
| 总额为零，状态为 `reported`               | 本期无赠送额度。                                                                                  |
| 总额大于零且剩余为零，状态为 `reported`   | 本期赠送额度已用完。                                                                              |
| `not_reported`、`incomplete` 或 `invalid` | 分别说明未返回、数据不全或数据异常。只报告可信分项，余额无法确认时建议核对个人订阅页。            |

问“为什么不能用”“月度还剩多少 Credits”“何时到期”时运行 `bl token-plan status --edition personal --output json`。核对 `subscription` 的状态和起止时间，再看 `usage.windows`、`usage.per1MonthRemainingCredits`、`usage.promoStatus`、`usage.promoRemainingCredits` 和 `addons`。汇总两版时对应字段在 `personal` 下。

- 模型额度依次抵扣套餐内额度、赠送额度、额外用量包。赠送随本期订阅到期，日期取 `subscription.endTime`。窗口的 `resetTime` 只表示相应周期刷新。
- 订阅有效且 `PROMO_AVAILABLE` 时说明基础额度已用完、赠送仍有余额。`PROMO_COVERAGE_UNVERIFIED` 表示覆盖范围暂不能确认。检查 `usage.windows[]` 的 `key`、`percentage` 和 `resetTime`，只说明实际返回的周期。例如 `per1Week` 的 `percentage=1` 表示周用量已达 100%。仅有诊断码、比例缺失或刷新时间已过时，不能断言周限额已满。订阅过期、覆盖未知或周期受限时，不能仅凭余额承诺调用成功。额外包需核对有效期及覆盖范围。
- 查自动续费使用 `bl token-plan autorenew get --edition personal --output json`，团队版改用 `--edition team`。按对应版本的状态和周期回答。失败或不适用不能推断为关闭。查询不改变续费设置。

**只查赠送余额**

> 赠送额度还剩 75 Credits，共赠送 100，已用 25。

**月度额度耗尽，赠送仍可用**

> 月度套餐额度已用完，还有 75 Credits 赠送额度。接下来会先抵扣赠送额度，再使用额外用量包。

**周用量也已达上限**

> 你还有 75 Credits 赠送额度，但本周用量已达上限。请在周额度刷新后再试。

## 区分工具权益与模型免费额度

- “附赠工具还剩几次？”用 `bl token-plan harness-quota --output json`，按 `items[]` 逐项读取 `availableQuota`、`totalQuota` 和 `quotaUnit`。`issued` 为已发放，`issuing` 为发放中。`applicability` 为 `not_applicable` 或 `unknown` 时分别说明不适用或暂不能确认。工具独立计量，提示已返回的超额付费风险。
- “模型免费额度还有多少？”若已安装与 CLI 配套的 `bailian-usage-and-billing`，用该技能查模型免费额度和用量统计。否则先核对当前版本帮助，支持 `bl usage free` 时用它查询模型免费额度。免费额度、工具次数与套餐 Credits 分开回答。切勿用修改自动停用策略的 `bl usage freetier` 查余额。

> 搜索工具还可用 7 次，另一项权益正在发放。工具次数与套餐 Credits 分开计算。

## 查团队席位与管理范围

- “还有哪些空闲席位？”用 `bl token-plan status --edition team --assignment unassigned --output json`，可加 `--tier standard`。只看一个席位用 `--seat-id <id>`，不能同时传档位、分配筛选，也不包含共享包汇总。看已分配给谁用 `bl token-plan list-seats --query-assigned true --output json`。
- 先看 `visibility`、`role`、`restricted` 和筛选条件，再解释 `summary`。仅本人可见时不能推断全组织有多少空位。`mine=null` 表示归属未核实。判断本人能否使用时核对归属、分配状态、有效期、周期及席位余额。共享包单列，不能把组织总额算给个人。
- 如需变更，核对组织、工作空间、目标成员和席位容量，展示影响范围，按共享协议确认后再操作。加入成员和分配席位是不同操作。回收席位会保留成员身份。只查空位时不分配或回收。

> 当前账号只能看到自己的 1 个席位，无法确定团队还有多少空位。组织管理员可以查看团队可分配席位。

需要核对管理范围时，用 `bl token-plan account get` 查组织与工作空间角色，用 `bl token-plan org get` 查组织与单点登录方式。查询代扣协议和续费周期分别用 `bl token-plan payment get` 和 `bl token-plan autorenew periods`，均须指定要查的版本。

## 管理密钥与邀请

- 查看个人版主、子密钥 ID 用 `bl token-plan key get --include-derived`。创建或重置密钥时用新私有文件接收。重置前先核对控制台账号、站点、目标密钥 ID 和文件路径，向用户说明旧密钥立即失效。用户确认后才能带上该目标的 `--confirm-target` 和 `--yes`。个人版密钥的 `--dry-run` 只做本地预览，无法核验远端目标。
- 查看团队邀请状态用 `bl token-plan invite link get`。需要交付邀请链接时使用新私有文件，聊天和日志中只报告操作结果与文件位置。

## 接入 Codex 等编程工具

1. 根据对应站点与版本的目录选取实际模型 ID。用 `bl token-plan connect --edition personal --agent codex --model <model-id> --preview --output json` 预览，团队版明确指定 `--edition team`。仅询问是否支持时无需写配置。
2. 说明 `subscription`、`included`、`credential`、`changes` 和 `warningCount`。无密钥文件时为 `not_checked`，有文件时个人版仅比对掩码，团队版仅查格式。预览可能读取远端状态。遇到冲突、订阅或模型未核实时先说明阻碍。不会自动创建密钥、安装工具或调用模型。
3. 用户明确授权写入且校验通过后，使用指定的 0600 私有文件作为 `--key-file`，移除 `--preview`。不索取或展示明文密钥。核对 `state`、`local`、`applied` 和 `outstanding`，部分成功时说明待处理项。`invocation=not_run` 时仅能确认本地结果。普通 `bl config agent` 只负责本地配置，无法核验套餐或席位，不能用来绕过套餐检查。

> 个人订阅有效，所选模型在目录中。预览显示需要更新 `~/.codex/config.toml`。尚未写入文件、核验密钥或发起模型调用。
