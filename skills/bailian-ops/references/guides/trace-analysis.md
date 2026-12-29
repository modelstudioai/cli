# 追踪一次请求

先用 [log status](../commands/monitor.md#bl-monitor-log-status) 核实日志状态。推理日志依赖审计日志。查不到记录时先检查启用时间、权限、地域及查询窗口，不自动开启采集。

- 查模型调用时间、模型和状态，用[模型审计日志](../commands/monitor.md#bl-monitor-log-audit-list)。按 `--request-id` 精确查询，或用 `--model` 和 `--hours` 缩小范围。这里仅记录调用元数据，无法据此判断谁修改了配置。
- 查请求或响应正文，先确认有权查看且调用发生时已开启推理日志。用[推理日志列表](../commands/monitor.md#bl-monitor-log-inference-list)定位请求，再用[推理日志详情](../commands/monitor.md#bl-monitor-log-inference-get)的 `--request-id` 读取正文。
- 查调用链，用[链路列表](../commands/monitor.md#bl-monitor-log-trace-list)的 `--resource-id` 定位资源，再将返回的 Trace ID 传给[链路详情](../commands/monitor.md#bl-monitor-log-trace-get)的 `--trace-id`。不要把请求 ID 当成 Trace ID。列表默认查最近 1 小时，详情默认查最近 24 小时。要核对同一时间段，两次都指定相同的 `--start-time` 和 `--end-time`。

只摘录必要的时间、阶段、状态和脱敏标识。发现敏感输入输出时避免把原文粘贴到对话或工单。
