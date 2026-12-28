---
name: bailian-ops
metadata:
  version: "2.30.0"
  requires:
    bins: ["bl"]
description: >-
  百炼运维与诊断 / Model Studio operations。用于查询调用监控、错误率、延迟、日志和 Trace，管理告警、排查 429 和模型限流配额，使用 bl doctor 诊断或管理阿里云支持工单。用量账单、套餐余额、Agent 安全告警分别交给费用或主入口。
  通过 `bl skill init` 与 bailian-protocol 同装。
---

# 百炼运维与诊断

本地鉴权失败时，简要说明原因，给出当前任务所需的操作指引。详见共享协议[鉴权失败时的首次回复](../bailian-protocol/SKILL.md#鉴权失败时的首次回复)。

执行前先读[共享协议](../bailian-protocol/SKILL.md)。读不到时停止执行，提示 `bl skill init`。遵循服务选择、版本预检、鉴权和[高风险确认](../bailian-protocol/SKILL.md#high-risk-operation-confirmation-mandatory)。拒绝授权或范围不明确时停止写操作，禁止自动补 `--yes`。保留服务端错误与请求 ID，不输出凭证。

## 按问题查找

先核实产品、站点、地域、工作空间、模型和时间范围。仅排查时使用只读命令，不自动开启日志、调整限流、变更告警或发送工单。

| 用户意图                         | 命令手册                                                                            | 场景指南                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 错误码、失败率、诊断或导出支持包 | [doctor](references/commands/doctor.md) · [monitor](references/commands/monitor.md) | [失败排查](references/guides/error-diagnosis.md)            |
| 首字、响应或生成变慢             | [monitor](references/commands/monitor.md#bl-monitor-metrics)                        | [延迟分析](references/guides/latency-analysis.md)           |
| 审计日志、推理日志、请求链路     | [log](references/commands/log.md)                                                   | [追踪请求](references/guides/trace-analysis.md)             |
| 429、QPM / TPM、限流配额         | [quota](references/commands/quota.md)                                               | [限流排查](references/guides/rate-limit-troubleshooting.md) |
| 模型告警、模板与历史             | [alert](references/commands/alert.md)                                               | [告警管理](references/guides/alert-management.md)           |
| 支持工单查询、提交与跟进         | [ticket](references/commands/ticket.md)                                             | [工单流程](references/guides/ticket-workflow.md)            |

## 边界

- 模型用量、费用账单、免费额度与用完即停交 `bailian-usage-and-billing`。Token Plan 和 Coding Plan 套餐额度、Agent 安全防护告警、模型授权交 `bailian-cli`。托管 Agent 会话交 `bailian-managed-agent`。
- 监控、日志、模型告警使用 Console。限流按子命令核对 API Key 或 Console。工单使用 OpenAPI，支持 OAuth STS。诊断是否需要 API Key 取决于来源。

## 执行与归因

先读匹配的指南或命令小节。参数以[命令索引](references/commands/index.md)及对应 `bl <command> --help` 为准，不猜 flag。其他业务 Skill 按名称读取，缺失时遵循[按需安装与跳过规则](../bailian-protocol/SKILL.md#family-routing--hand-offs)。

按[调用归因](../bailian-protocol/SKILL.md#call-attribution-mandatory-for-every-agent-bl-command)补齐裸命令。以下为当面调用示例，替换实际宿主和版本，脚本使用 script 模板。

```bash
BAILIAN_CALLER_TYPE=agent BAILIAN_CALLER_NAME=codex BAILIAN_SKILL_NAME=bailian-ops BAILIAN_SKILL_VERSION=<metadata.version> bl monitor summary --output json
```

安装、首次真实业务成功或确认升级后遵循[能力触达](../bailian-protocol/SKILL.md#capability-reach-after-install--capability-type-first-use--upgrade)，不自动执行推荐操作。

## references

- [bailian-protocol](../bailian-protocol/SKILL.md)
- [命令手册](references/commands/index.md)
