# 从诊断到支持工单

1. 明确用户要查进展、起草还是提交。用 OpenAPI 鉴权查[工单列表](../commands/ticket.md#bl-ticket-list)、[详情](../commands/ticket.md#bl-ticket-get)及[沟通记录](../commands/ticket.md#bl-ticket-notes)，避免重复提交。
2. 新建时查[产品](../commands/ticket.md#bl-ticket-product)和[问题分类](../commands/ticket.md#bl-ticket-category)。正文写明影响、时间和时区、复现步骤、脱敏错误和请求 ID。可用 [doctor export](../commands/doctor.md#bl-doctor-export) 导出支持包供本地核对，创建命令不支持附件。
3. 用 [ticket create](../commands/ticket.md#bl-ticket-create) 的 `--dry-run` 预览。提交、回复、关闭、重开和评价均按高风险操作确认，不能从用户同意排查推断其同意发送。
4. 写入后回读状态或最新留言。超时或回执不明时按工单号、时间和标题核对，避免重复发送。
