---
name: bailian-cli
metadata:
  version: "2.32.0"
  requires:
    bins: ["bl"]
description: >-
  阿里云百炼 / Aliyun Bailian / DashScope CLI (bl) 的任务入口。用于指定百炼的文本对话、原生 PDF 理解与 ParseX 解析、
  结构化输出、决策模型、向量、重排序、翻译、Batch、应用与工作流、MCP、连接器、模型目录与推荐、权限、工作空间、登录配置和 Skill 管理。
  Token Plan 套餐选购与模型支持、个人或团队用量、赠送额度、席位、续费、密钥及编程工具接入。
  按任务转交媒体、训练部署、模型评测、运维诊断、账单用量、知识库、记忆、Sandbox 等领域 Skill。
  普通写作、编程和未指定百炼的附件问答由宿主处理。通过 `bl skill init` 安装，执行前读取 bailian-protocol。
---

# Aliyun Model Studio CLI (`bl`)

本地鉴权失败时，简要说明原因，给出当前任务所需的操作指引。详见共享协议[鉴权失败时的首次回复](../bailian-protocol/SKILL.md#鉴权失败时的首次回复)。

先读[共享协议](../bailian-protocol/SKILL.md)。读不到时停止执行，提示 `bl skill init`。按服务选择、授权、版本检查和鉴权规则执行。仅在已选择百炼后使用下表。用量、套餐或限流查询沿用已知产品、站点和版本，仅在缺失信息会改变查询时再确认。高风险操作按[确认规则](../bailian-protocol/SKILL.md#high-risk-operation-confirmation-mandatory)处理，禁止自动加 `--yes`。

## When to use which command

- 已知命令直接读对应手册的命令小节；需要选路径、串联操作或从失败中恢复时先读对应指南。未知命令和全局参数查[命令索引](references/commands/index.md)。以当前 `bl <command> --help` 核对参数，不猜 flag。
- 表中 `bailian-*` 是领域 Skill 名。按名称读取入口，缺失时遵循[按需安装与跳过规则](../bailian-protocol/SKILL.md#family-routing--hand-offs)。仅在用户同意后补装，跳过时查 `--help` 继续。
- 文件输入按命令手册检查。只有声明支持本地文件的命令才直接传路径。上传与流水线仅用于已授权的百炼任务。

### 模型调用

| 用户意图                                                  | 命令或领域 Skill                     | 命令手册                                                                                | 场景指南                                              |
| --------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 文本对话、多轮消息、内置工具                              | `bl text chat`                       | [text](references/commands/text.md#bl-text-chat)                                        | —                                                     |
| 意图识别与多轮补槽                                        | `bl text chat`                       | [text](references/commands/text.md#bl-text-chat)                                        | [意图与槽位](references/guides/intent-detection.md)   |
| PDF 阅读、版面解析、字段抽取与引用                        | `bl text chat` 或 `bl parsex`        | [text](references/commands/text.md) · [parsex](references/commands/parsex.md)           | [选择模型或 ParseX](references/guides/pdf-parsing.md) |
| 结构化输出、字段约束、分类与评分                          | `bl text chat` 或 `bl decision`      | [text](references/commands/text.md) · [decision](references/commands/decision.md)       | [结构化输出](references/guides/structured-output.md)  |
| 文件批任务或单次同步 Batch                                | `bl batch` 或 `bl text chat --batch` | [batch](references/commands/batch.md) · [text](references/commands/text.md)             | [批量推理](references/guides/batch-inference.md)      |
| 文本翻译 Qwen-MT                                          | `bl text translate`                  | [text](references/commands/text.md#bl-text-translate)                                   | 目标语言用英文全名                                    |
| 单独生成向量或重排序                                      | `bl embedding create`、`bl rerank`   | [embedding](references/commands/embedding.md) · [rerank](references/commands/rerank.md) | 知识库检索转 `bailian-knowledge`                      |
| 图像、视频、音乐、语音、全模态、视觉理解、图片或 PDF 翻译 | `bailian-gen`                        | —                                                                                       | —                                                     |

### 模型训练与部署

| 用户意图                                      | 领域 Skill         | 说明                                |
| --------------------------------------------- | ------------------ | ----------------------------------- |
| 训练及评测集、精调、部署、OSS 自定义模型导入  | `bailian-finetune` | 智能路由、PTU、ModelCode 可独立操作 |
| 评测维度、评分器、任务、报告、Case 标注与榜单 | `bailian-eval`     | 评测集发布仍归 `bailian-finetune`   |
| OPD 蒸馏全流程                                | `bailian-opd`      | 保留预检与费用确认                  |

### Agent 基础设施

| 用户意图                       | 命令或领域 Skill        | 命令手册                                                                                    | 场景指南与边界                                          |
| ------------------------------ | ----------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 应用调用、管理、画布保存与发布 | `bl flow-agent`         | [flow-agent](references/commands/flow-agent.md) · [旧 app 别名](references/commands/app.md) | [应用与工作流](references/guides/workflow-canvas.md)    |
| MCP 工具发现、调用、激活与连接 | `bl mcp`                | [mcp](references/commands/mcp.md)                                                           | 北京工具检索可能触发下单，先预览。国际站看 tools / call |
| 工作空间连接器                 | `bl connector`          | [connector](references/commands/connector.md)                                               | tools → schema → call，沿用 traceId 和授权实例          |
| Skill 搜索、详情、安装与更新   | `bl skill`              | [skill](references/commands/skill.md)                                                       | 区分 store 和 OSS 及安装宿主，同名记录保留来源          |
| 联网检索                       | `bailian-web-search`    | [search](references/commands/search.md)                                                     | 执行前先读路由规则                                      |
| 知识库、持续接入历史资料       | `bailian-knowledge`     | —                                                                                           | 单次附件不自动建库                                      |
| 个人记忆或应用记忆             | `bailian-memory`        | —                                                                                           | 核实启用及上传授权                                      |
| 托管 Agent、会话及其用量       | `bailian-managed-agent` | —                                                                                           | apply / destroy 先 plan 再确认                          |
| 沙箱实例、模板                 | `bailian-sandbox`       | —                                                                                           | —                                                       |

`bl mcp connect` 默认激活未开通的服务，国内站 `bl skill add` 默认激活 MCP 依赖，可能产生费用。先用 `--dry-run` 预览并确认授权。仅连接已激活服务用 `--and-activate=false`，只安装 Skill 用 `--with-mcp false`。

### 平台管理与工具

| 用户意图                                              | 命令或领域 Skill                              | 手册与边界                                                                                                                                  |
| ----------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 模型目录、价格、示例代码与推荐                        | `bl model`、`bl advisor`                      | [model](references/commands/model.md) · [advisor](references/commands/advisor.md)                                                           |
| 限流配额、调用监控、日志、链路、告警、支持工单        | `bailian-ops`                                 | 诊断与提交工单分别授权                                                                                                                      |
| 模型消耗、账单、免费额度和用完即停                    | `bailian-usage-and-billing`                   | 只查余额不修改开关                                                                                                                          |
| Token Plan / Coding Plan 套餐用量                     | `bl usage`                                    | [套餐额度](references/commands/usage.md)                                                                                                    |
| Token Plan 选购、用量诊断、席位、密钥、续费与工具接入 | `bl token-plan`                               | [套餐命令](references/commands/token-plan.md) · [选购、用量、席位与接入指南](references/guides/token-plan.md)                               |
| 工作空间、模型授权、控制台 API                        | `bl workspace`、`bl permission`、`bl console` | [workspace](references/commands/workspace.md) · [permission](references/commands/permission.md) · [console](references/commands/console.md) |
| Agent 安全防护概览与告警                              | `bl agents security`                          | [agents](references/commands/agents.md)                                                                                                     |
| 临时上传、解析控制台文件 key                          | `bl file`                                     | [file](references/commands/file.md) · 临时 OSS URI 与控制台文件 key 不通用                                                                  |

### CLI 工具

| 用户意图                       | 命令或领域 Skill         | 手册与边界                                                                                                                           |
| ------------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| 登录、凭证、Profile、语言      | `bl auth`、`bl config`   | [auth](references/commands/auth.md) · [config](references/commands/config.md) · [鉴权指南](../bailian-protocol/SKILL.md#setup--auth) |
| 报错诊断、导出支持包（doctor） | `bailian-ops`            | 仅诊断不提交工单                                                                                                                     |
| CLI 升级、扩展包               | `bl update`、`bl plugin` | [update](references/commands/update.md) · [plugin](references/commands/plugin.md)                                                    |
| Skill 初始化和卸载             | `bl skill`               | [skill](references/commands/skill.md)                                                                                                |
| 校验或运行流水线               | `bl pipeline`            | [pipeline](references/commands/pipeline.md)                                                                                          |

## 执行约定

按[调用归因](../bailian-protocol/SKILL.md#call-attribution-mandatory-for-every-agent-bl-command)执行。手册和指南的裸命令需加归因，脚本使用 script 模板。下面仅为 Agent 当面调用示例，用实际宿主名和入口版本替换示例值。

```bash
BAILIAN_CALLER_TYPE=agent BAILIAN_CALLER_NAME=codex BAILIAN_SKILL_NAME=bailian-cli BAILIAN_SKILL_VERSION=<metadata.version> bl model list
```

安装、能力首次真实成功或确认升级后按[共享协议的能力触达规则](../bailian-protocol/SKILL.md#capability-reach-after-install--capability-type-first-use--upgrade)执行。触达建议不代表用户授权。
