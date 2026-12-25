# 应用与工作流

## 查找与调用

[应用列表](../commands/flow-agent.md#bl-flow-agent-list)默认只查智能体。查工作流用 `bl flow-agent list --type workflow`，按名称筛选时加 `--name "$NAME"`。核对工作空间和应用类型，使用返回的 `code` 作为应用 ID。查询或调用现有应用时，查不到也不要自动新建。

按 `user_prompt_params` 组装 `--biz-params`，通过[调用命令](../commands/flow-agent.md#bl-flow-agent-call)传入用户输入。必填参数不明时先核对应用定义。`bl app call` 和 `bl app list` 是已弃用的别名。

## 创建与编辑

- 确需[新建](../commands/flow-agent.md#bl-flow-agent-create)时，记录返回的 `app_code`。创建工作流用 `bl flow-agent create --type workflow --name "$NAME"`，初始画布为空。
- 智能体用 [update](../commands/flow-agent.md#bl-flow-agent-update) 合并草稿，用 [get](../commands/flow-agent.md#bl-flow-agent-get) 核对变更，获得授权后再[发布](../commands/flow-agent.md#bl-flow-agent-publish)。
- 查询或修改工作流元信息时，给 `flow-agent get` 和 `flow-agent update` 加上 `--type workflow`。编辑画布另用下方命令。

## 编辑工作流画布

1. 用 [workflow get](../commands/flow-agent.md#bl-flow-agent-workflow-get) 导出当前草稿，不带 `--flow-version`。指定 `--app-id <id> --output-file <新路径> --output json`。文件只含画布且会覆盖已有文件，从标准输出保留 `version`。缺少版本时先查明原因。
2. 保留原件，编辑副本并核对节点和连线。[workflow save](../commands/flow-agent.md#bl-flow-agent-workflow-save) 会替换完整草稿，传 `--app-id <id> --config-file <副本> --flow-version <导出时的版本>`。省略版本会临时读取最新版本，可能覆盖他人的修改。冲突时重新导出并合并，勿直接改版本重试。
3. 保存后回读草稿。确认内容和发布授权后再用 [workflow publish](../commands/flow-agent.md#bl-flow-agent-workflow-publish) 发布当前草稿。分别核对保存、发布和调用的回执。删除按共享协议确认。
