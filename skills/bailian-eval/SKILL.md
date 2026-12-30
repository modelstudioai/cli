---
name: bailian-eval
metadata:
  version: "2.31.0"
  requires:
    bins: ["bl"]
description: >-
  阿里云百炼模型评测 / Model Studio evaluation (bl eval)。用于查询评测对象、Benchmark、评分器和维度版本，创建或跟踪评测任务，对比报告、管理 Case、人工标注和排行榜。评测集准备与发布交给 bailian-finetune。普通代码测试、独立离线评分或 CLI 横评不触发平台评测。
  通过 `bl skill init` 与 bailian-protocol 同装。
---

# 百炼模型评测

本地鉴权失败时，简要说明原因，给出当前任务所需的操作指引。详见共享协议[鉴权失败时的首次回复](../bailian-protocol/SKILL.md#鉴权失败时的首次回复)。

执行前先读[共享协议](../bailian-protocol/SKILL.md)。读不到时停止执行，提示 `bl skill init`。遵循服务选择、版本预检、鉴权和[高风险确认](../bailian-protocol/SKILL.md#high-risk-operation-confirmation-mandatory)。拒绝授权或范围不明确时停止写操作，禁止自动补 `--yes`。保留服务端错误与请求 ID，不输出凭证。

## 按任务查找

`bl eval` 使用 Console 鉴权。先确认工作空间、场景和用户要查询还是启动任务。查已有结果只读报告，创建评测、调用评分模型可能产生费用。

| 用户意图                           | 命令手册                                                                                                           | 场景指南                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| 查对象、基准、创建或跟踪任务       | [对象](references/commands/eval.md#bl-eval-target-list) · [任务](references/commands/eval.md#bl-eval-task-create)  | [评测流程](references/guides/evaluation-workflow.md) |
| 设计、测试、发布评分维度           | [维度](references/commands/eval.md#bl-eval-dimension-create)                                                       | [自定义评分器](references/guides/custom-grader.md)   |
| 读报告、对比任务、查看排行榜       | [报告](references/commands/eval.md#bl-eval-report-get) · [榜单](references/commands/eval.md#bl-eval-ranking-list)  | [结果对比](references/guides/report-comparison.md)   |
| 分析坏例、分桶、人工标注、回收样本 | [Case](references/commands/eval.md#bl-eval-case-list) · [标注](references/commands/eval.md#bl-eval-annotation-set) | [人工标注](references/guides/human-annotation.md)    |

评测数据集的准备、发布和版本跟踪交 `bailian-finetune`（`bl dataset --help`）。拿到已发布版本再回到对应任务。无需切换账号或为查报告重新创建任务。

## 执行与归因

先读匹配的指南或命令小节。参数以[命令索引](references/commands/index.md)及对应 `bl <command> --help` 为准，不猜 flag。其他业务 Skill 按名称读取，缺失时遵循[按需安装与跳过规则](../bailian-protocol/SKILL.md#family-routing--hand-offs)。

按[调用归因](../bailian-protocol/SKILL.md#call-attribution-mandatory-for-every-agent-bl-command)补齐裸命令。以下为当面调用示例，替换实际宿主和版本，脚本使用 script 模板。

```bash
BAILIAN_CALLER_TYPE=agent BAILIAN_CALLER_NAME=codex BAILIAN_SKILL_NAME=bailian-eval BAILIAN_SKILL_VERSION=<metadata.version> bl eval task list --output json
```

安装、首次真实业务成功或确认升级后遵循[能力触达](../bailian-protocol/SKILL.md#capability-reach-after-install--capability-type-first-use--upgrade)，不自动执行推荐操作。

## references

- [bailian-protocol](../bailian-protocol/SKILL.md)
- [命令手册](references/commands/index.md)
