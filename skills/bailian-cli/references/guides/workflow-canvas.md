# 应用与工作流

先看 [应用和工作流命令](../commands/flow-agent.md)。查询或调用现有应用时不创建新应用。保存画布会替换完整草稿，先导出并保留原始内容，核对节点和边后再保存。保存、发布、调用分别核对回执，发布前确认用户授权。删除按共享协议确认。

## 查找与调用

从[应用列表](../commands/flow-agent.md#bl-flow-agent-list)选定应用，使用返回的 `code` 作为应用 ID。按 `user_prompt_params` 组装 `--biz-params`，通过[调用命令](../commands/flow-agent.md#bl-flow-agent-call)传入用户输入。必填参数不明时先核对应用定义。

## 创建与编辑

- 先确认是否复用已有应用。确需新建时按应用类型[创建](../commands/flow-agent.md#bl-flow-agent-create)，记录返回的 `app_code`。
- 普通应用使用 [update](../commands/flow-agent.md#bl-flow-agent-update) 合并草稿。通过 [get](../commands/flow-agent.md#bl-flow-agent-get) 核对变更，获得发布授权后使用 [publish](../commands/flow-agent.md#bl-flow-agent-publish)。
- 工作流先使用 [workflow get](../commands/flow-agent.md#bl-flow-agent-workflow-get) 导出画布，再用 [workflow save](../commands/flow-agent.md#bl-flow-agent-workflow-save) 提交完整配置。确认目标和草稿内容后按授权执行 [workflow publish](../commands/flow-agent.md#bl-flow-agent-workflow-publish)。

`bl app call` 和 `bl app list` 是已弃用的别名，优先使用 `bl flow-agent`。
