# 追踪一次请求

先用 [log status](../commands/log.md#bl-log-status) 核实日志状态。审计和推理日志分别管理，查不到记录时先检查启用时间、权限、地域及查询窗口，不自动开启采集。

- 查谁改了配置，用[审计日志](../commands/log.md#bl-log-audit-list)，按操作时间和资源核实。
- 查一次调用，用[推理日志](../commands/log.md#bl-log-inference-list)的 `--request-id`。没有请求 ID 时用 `--model` 和 `--hours` 缩小范围。
- 查调用链，用[链路列表](../commands/log.md#bl-log-trace-list)的 `--resource-id` 定位资源，再将返回的 Trace ID 传给[链路详情](../commands/log.md#bl-log-trace-get)的 `--trace-id`。不要把请求 ID 当成 Trace ID。列表默认查最近 1 小时，详情默认查最近 24 小时。要核对同一时间段，两次都指定相同的 `--start-time` 和 `--end-time`。

只摘录必要的时间、阶段、状态和脱敏标识。发现敏感输入输出时避免把原文粘贴到对话或工单。
