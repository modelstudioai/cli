---
name: bailian-usage-and-billing
metadata:
  version: "2.30.0"
  requires:
    bins: ["bl"]
description: >-
  Use when a user asks about Alibaba Cloud Model Studio (Bailian / DashScope) model usage, billing, bill exports, cost changes, free-tier balances or stopping paid use when free quota runs out.
  百炼模型用量、Token 消耗、调用次数、费用账单、账单导出、费用上涨排查、免费额度、用完即停。
  RPM/TPM 限流配额归 bailian-ops，Token Plan 与 Coding Plan 额度归 bailian-cli，托管 Agent 或 Session 用量归 bailian-managed-agent。
---

# 百炼用量与费用 · Usage & Billing

**最终回答有两项，发送前逐项核对**。先给查询结论。首次列出有消耗的各模型金额、用量排名、趋势或对比时，末尾还要问一句“要用百炼模型生成本期图表报告吗？单次调用可能收费。” 根据[查询结果怎么答](#查询结果怎么答)选费用或用量，并跳过已邀请、拒绝、只要数字等场景。邀请不执行分析。

本地鉴权失败时，简要说明原因，给出当前任务所需的操作指引。详见共享协议[鉴权失败时的首次回复](../bailian-protocol/SKILL.md#鉴权失败时的首次回复)。

运行 `bl` 前先读 [bailian-protocol](../bailian-protocol/SKILL.md)，遵循产品确认、版本预检、调用归因、鉴权与操作确认规则。协议缺失时先用 `bl skill init` 补齐。上下文已明确百炼时直接处理。若只说“查一下我的额度”且产品不明，先确认产品。已确定是百炼但仍不清楚是免费额度、套餐余额还是限流配额时，先问清额度类型。

## 选择查询

| 用户要了解什么                       | 命令                                                                   | 如何判断                                                                      |
| ------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 总用量、各模型用了多少               | `bl usage overview`、`bl usage models`                                 | 区分次数、Token、张数、时长等单位                                             |
| 什么时候用量增加、来自哪些空间       | `bl usage trend`                                                       | 显式选指标和分组，见[指标与趋势](references/guides/metric-definitions.md)     |
| 单个模型用了哪些规格或工具           | `bl usage breakdown`                                                   | 按需选择模型用量、工具用量或调用次数                                          |
| 账单金额、每日费用、费用上涨原因     | `bl billing overview`、`bl billing trend`                              | 对齐比较范围，见[费用分析](references/guides/cost-analysis.md)                |
| 查账单行或单个模型的费用构成         | `bl billing details`、`bl billing breakdown`                           | 分清原价、优惠和应付金额                                                      |
| 导出账单明细、查看下载记录           | `bl billing export`、`bl billing export get`、`bl billing export list` | 复用原任务，见[导出账单明细](references/guides/cost-analysis.md#导出账单明细) |
| 查可选的模型、空间、API Key 等筛选值 | `bl usage dimensions`、`bl billing dimensions`                         | 使用对应业务返回的标识，避免猜测名称                                          |
| 查看免费余额、到期时间或用完即停状态 | `bl benefit free-tier`                                                 | 仅查询。需要修改时先读[免费额度与用完即停](references/guides/free-tier.md)    |

参数和示例以对应的 [usage](references/commands/usage.md)、[billing](references/commands/billing.md)、[benefit](references/commands/benefit.md) 或 `bl <command> --help` 为准，不猜 flag。普通查询先核对日期。模型用量与账单查询使用 OpenAPI，免费额度使用 Console。

## 普通查询的时间范围

仅模型用量从 **2026-09-01** 起可查。跨过起点时先说明缺失时段，只查可用部分并注明实际范围。整段更早时不发用量请求，可引导查账单明细中的计费用量和金额。账单仍按原范围查，不能用计费用量代替完整模型用量。

普通 `usage` 和 `billing` 查询的 `--start`、`--end` 成对使用，**包含首尾**。按用户要求保留粒度。

| `--granularity` | 起止格式             | 单次上限  |
| --------------- | -------------------- | --------- |
| `minute`        | `"YYYY-MM-DD HH:mm"` | 1440 分钟 |
| `hour`          | `"YYYY-MM-DD HH"`    | 168 小时  |
| `day`（默认）   | `YYYY-MM-DD`         | 31 天     |
| `month`         | `YYYY-MM`            | 12 个月   |

- `--days` 包含今天，不能与起止参数或月粒度混用。按整月统计可直接用月粒度。账期模式 `billing overview --bill-month` 和 `analyze` 按各自规则处理。
- 超限时按原粒度和相同筛选拆段，下一段从上一段终点的下一个时间点开始。例如 90 天日趋势可分 31、31、28 天。按时间合并，标明缺失或失败的区间。各段的 Top N 不能直接合成全期排名。遇到越界提示先修正范围，不原样重试。

## 只读查询缺少 OpenAPI 凭证

1. 收到 `No OpenAPI AK/SK credentials found` 时，先核对原配置、站点和地域。未指定 `--region-id` 时，可用原查询的 `--dry-run --output json` 核实实际地域（环境变量和端点也会影响它）。地域或站点不明先问清。不要让用户在聊天里发送密钥。
2. `us-east-1` 不支持当前 CLI 的 OAuth 登录地域参数。保留原地域，引导用户在本地安全设置[同一来源的 OpenAPI 环境凭证](../bailian-protocol/references/guides/setup.md#aksk-for-openapi-and-console-tokens)，如 `BAILIAN_ACCESS_KEY_ID` 和 `BAILIAN_ACCESS_KEY_SECRET`，临时凭证还要配套 `BAILIAN_SECURITY_TOKEN`。此场景不走浏览器登录或 `auth login --open-api`，等用户确认配置完成后再续查。
3. 北京、新加坡可引导浏览器授权。先解释并征得同意，例如“模型 API Key 用于调用模型，查账还需要阿里云账号授权。可以打开浏览器授权吗？完成后我会继续查刚才的账单。”如指定了 `--config`，事先说明登录成功会激活该配置。同意后按[共享协议](../bailian-protocol/SKILL.md#setup--auth)执行 `bl auth login --oauth --console-region <原地域>`，沿用原配置，国际站加 `--console-site international`。
4. 授权成功后自动续查原只读命令一次，保留配置、地域、空间、日期、筛选和分页。拒绝、取消、登录失败或续查仍失败时停止，说明缺少哪些数据，不把失败当成零。不要自动重跑 `analyze`、创建导出任务或修改开关。

## 可选的模型分析

普通查询、核对和本地解读沿用上表。推荐时不执行 `analyze`。先说明会把去除标识的汇总数据和问题发给配置的 Chat 端点，单次调用可能收费，得到用户明确同意后再执行。问题里不要放密钥、账号、业务空间 ID 或个人信息。沿用查询结果的实际日期和筛选条件，固定日期用 `--start` 和 `--end`，不要直接照搬含今天的查询 `--days`。无法保持原范围时先和用户确认。

- 用量变化用 `bl usage analyze --days 7`。费用或费用与用量联合分析用 `bl billing analyze --days 7`，一次推理即可。实时查询需要 OpenAPI，分析模型使用与 `text chat` 相同的 API Key 和端点。
- 默认比较最近 7 个完整自然日（UTC+8）和前 7 天。账单取后付费账单金额，用量取在线推理，二者范围有差异。先用 `--dry-run` 看计划。`--model` 筛选业务模型，分析默认用 `qwen4-max`，可用 `--analysis-model` 覆盖，不继承通用文本模型设置，`--question` 指定问题，`billing analyze --budget` 可传本期同币种预算。
- 要查单个模型的峰值日，使用按模型分组的每日趋势，核对 `facts.usage.modelPeaks`。只有总览、模型列表或空间分组时，不能用整体峰值代替模型峰值。实时账单按基础模型分组时，会按需补查问题中点名且未进前十的模型。
- 已有日粒度查询结果时，优先用 `--input <file>` 或 `--input -`，不再请求 OpenAPI。支持 `usage overview/models/trend`、`billing overview/trend` 的 JSON。模型列表必须完整。可按同范围组合 `billing`、`usage` 和可选的等长上期 `previousBilling`、`previousUsage`。先核对各次查询的筛选条件。
- 用 `--output json` 查看 `conclusion`，按 `findings[].evidence` 的编号查 `evidence` 并核实 `facts` 中的数值。先阅读 `limitations`。若 `status=partial`，只引用已核对的数据。实时查询的 `nextSteps` 可附只读命令，默认不执行。文件输入不推断原始筛选条件。`usage` 顶层字段记录本次推理的 Token，业务用量在 `facts.usage`。缺少分组或对比数据时不要按零计算。
- 用户要求可视化报告时，在分析命令中加 `--report <新文件.html|新文件.pdf>`，PDF 需本机 Chrome 或 Chromium。由模型编排章节与选图，CLI 校验数据引用并填入数值、图表和本地模型名。报告模式下 `qwen4-max` 开启思考，`--output json` 返回文件信息和本次 `modelAliases`。代号仅在当前报告内有效。分享前检查模型名，根据原始数据核实模型结论。格式或安全检查失败时不要自动重试。

## Agent 调用

查询优先显式传 `--output json`，解析成功返回的结构化数据。不要从终端表格或条形图提取数值。税额为零不能推断税率为零。遇到分页检查 `pagination.hasMore`，只有任务需要完整列表时才翻完所有页。

下面是本轮直接执行的归因示例。将 `codex` 换为实际宿主，版本取当前 Skill 的 `metadata.version`。下文裸命令执行前也要按[调用归因协议](../bailian-protocol/SKILL.md#call-attribution-mandatory-for-every-agent-bl-command)包装。可复用脚本用协议中的 `script` 模板，交给用户粘贴时去掉归因变量。

```bash
BAILIAN_CALLER_TYPE=agent BAILIAN_CALLER_NAME=codex BAILIAN_SKILL_NAME=bailian-usage-and-billing BAILIAN_SKILL_VERSION=<metadata.version> bl usage overview --days 7 --output json
```

```bash
bl usage trend --days 7 --metric token --group-by workspace --output json
bl billing trend --days 7 --group-by base-model --output json
bl billing details --page 1 --page-size 20 --output json
bl benefit free-tier --output json
```

## 路由与兼容

- RPM/TPM 限流交给 `bailian-ops`，Token Plan 或 Coding Plan 套餐额度交给 `bailian-cli`。托管 Agent 或 Session 用量交给 `bailian-managed-agent`。按名称读取已安装的 Skill，缺失时遵循[按需安装与跳过规则](../bailian-protocol/SKILL.md#family-routing--hand-offs)。
- `usage stats` 和 `usage summary` 已停用，仅返回迁移提示和退出码 2。迁移旧脚本时，`usage stats` 按合计或列表分别选 `usage overview` 或 `usage models`。把 `usage summary` 拆成用量与免费额度两项查询，保留原用量查询的 `--workspace-id`。
- 旧 `usage free` 迁到 `benefit free-tier`。旧 `usage freetier` 是写操作，迁到 `benefit free-tier free-quota-only` 前须确认方向和范围。用户只问余额时不修改设置。

## 查询结果怎么答

**发送最终回答前检查这两项**。看本次查询结果和当前对话即可，不写入跨会话记忆。

1. **查询结论**。查询失败时说明缺失的数据，跳过报告邀请。因本地鉴权受阻时，仍需给出对应的操作指引。查询成功时保留实际范围、单位和数值。用户只要数字或限定输出格式、无消耗、只查合计且无分布或变化、仅查免费额度、筛选项或导出进度时，到此结束。不要为了推荐而扩大查询范围。
2. **报告邀请**。本任务首次展示有消耗的模型分布、趋势或对比时，结尾必须附一句邀请，即使用户只问各模型花费或用量排名。先按下方规则去重，用户已要求或拒绝分析、分析无法保留原口径时跳过。

同一业务目标最多邀请一次。回看本任务之前的回答，问过是否生成报告或运行 `analyze` 就不再提。用户没接话、换日期或模型、翻页、复核、改查用量来核对同一笔费用都算同一任务。明确换成独立目标（例如从核账转到容量规划）才重新判断，拿不准就不推。用户说“以后别推荐”就持续遵守。

根据任务只选一句，按本次发现调整。使用“本期”，不要重算天数、推断异常或添加未核实的数字。

- 后付费账单或费用与用量联查（`bl billing analyze`），可以问“要用百炼模型生成本期费用图表报告，对比上期的费用和用量变化吗？单次调用可能收费。”
- 在线推理用量（`bl usage analyze`），可以问“要用百炼模型生成本期用量图表报告，看看主要模型的用量分布和每日变化吗？单次调用可能收费。”

这是当前任务的回答格式，独立于共享协议按会话触发的能力列表。相同建议只展示一次，不为推荐追加查询或调用模型。执行前按[可选的模型分析](#可选的模型分析)说明数据发送范围及费用，取得明确同意。

## References

- [共享协议](../bailian-protocol/SKILL.md)
- [命令索引和全局参数](references/commands/index.md)
