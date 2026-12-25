# 批量推理

1. 文件推理统一使用异步任务。读取 [Batch 命令](../commands/batch.md) 的数据样例；CSV 用 `bl batch convert` 构造，已有标准 Batch JSONL 可直接使用。
2. 用 `bl batch create --dry-run` 预览。`--file <jsonl>` 会校验本地文件内容。`--input-file-id <来源> --endpoint <路径>` 只校验参数和来源格式，不验证远端内容、访问权限或有效期。确认模型、数据上传和费用后提交，保留返回的任务 ID。
3. 用 `bl batch get --batch-id <id> --follow` 等待终态。单次查询退出码 0 只表示查询成功。Ctrl-C 仅结束本地等待。
4. `completed` 仍可能有失败行。及时用 `bl batch download --batch-id <id>` 下载结果和错误文件，按 `custom_id` 对照输入检查失败和缺失，不能依赖行序。以 JSONL 为准，`--csv` 仅用于展示。下载部分失败时保留已有文件，确认可覆盖后再用 `--force` 恢复。

单次同步推理使用 `text chat --batch`，通过 message 或 messages-file 提供同一请求的对话上下文，不用于独立请求文件；命令等待该次响应，不创建任务 ID。Batch 不适用于 Token Plan；显式 Batch/自定义代理使用现有解析凭证，不推断 Key 类型。端点、请求超时及互斥参数见 [同步 Batch Chat](../commands/text.md#bl-text-chat)。
