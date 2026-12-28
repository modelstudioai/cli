# 调用为什么失败

1. 记录失败时间和时区、地域、工作空间、模型、HTTP 状态、服务端错误码和请求 ID。保留原始错误，移除密钥、签名和用户内容。
2. 只有报错时，用 [doctor ask](../commands/doctor.md#bl-doctor-ask) 传入脱敏后的原文。无 API Key 且消息包含错误码或 HTTP 状态时走本地文档诊断。离线解释不能证明账号现状。诊断窗口由命令根据问题选择，不给 doctor 拼接监控参数。
3. 需要确认影响面时查[监控汇总](../commands/monitor.md#bl-monitor-summary)和[错误分布](../commands/monitor.md#bl-monitor-errors)。同一范围比较失败数和总调用数，按模型、错误码缩小范围。没有样本时说明缺口。

单次失败查[请求链路](trace-analysis.md)，429 见[限流排查](rate-limit-troubleshooting.md)。需要客服介入时先整理证据，按[工单流程](ticket-workflow.md)单独确认提交。
