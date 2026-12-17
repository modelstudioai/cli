---
name: bailian-usage-and-billing
metadata:
  version: "2.24.0"
  requires:
    bins: ["bl"]
description: >-
  Use when a user asks about Alibaba Cloud Model Studio (Bailian / DashScope) model usage,
  billing, bill exports, cost changes, free-tier balances or stopping paid use when free quota runs out.
  百炼模型用量、Token 消耗、调用次数、费用账单、账单导出、费用上涨排查、免费额度、用完即停。
  RPM/TPM 限流配额、Token Plan 与 Coding Plan 额度归 bailian-cli，托管 Agent 或 Session 用量归 bailian-managed-agent。
---

# 百炼用量与费用 · Usage & Billing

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

参数和示例以对应的 [usage](references/commands/usage.md)、[billing](references/commands/billing.md)、[benefit](references/commands/benefit.md) 或 `bl <command> --help` 为准，不猜 flag。现行模型用量与账单查询使用 OpenAPI，免费额度使用 Console。交互式登录优先按共享协议使用 OAuth。某一项鉴权失败时说明缺少哪部分数据，避免把查询失败当成零。

## Agent 调用

查询优先显式传 `--output json`，解析成功返回的结构化数据。不要从终端表格或条形图提取数值。向用户报告范围、单位和结论，按需附明细。遇到分页检查 `pagination.hasMore`，只有任务需要完整列表时才翻完所有页。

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

- RPM/TPM 限流、Token Plan 或 Coding Plan 套餐额度交给 `bailian-cli`。托管 Agent 或 Session 用量交给 `bailian-managed-agent`。按名称读取已安装的 Skill，未安装时查看对应命令帮助。
- 迁移旧脚本时，`usage stats` 按合计或列表分别选 `usage overview` 或 `usage models`。把 `usage summary` 拆成用量与免费额度两项查询，保留原用量查询的 `--workspace-id`。
- 旧 `usage free` 迁到 `benefit free-tier`。旧 `usage freetier` 是写操作，迁到 `benefit free-tier free-quota-only` 前须确认方向和范围。用户只问余额时不修改设置。

## References

- [共享协议](../bailian-protocol/SKILL.md)
- [命令索引和全局参数](references/commands/index.md)
