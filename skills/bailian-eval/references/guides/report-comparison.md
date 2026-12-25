# 对比评测结果

- 单个任务用 [report get](../commands/eval.md#bl-eval-report-get) 的 `--task-id`，区分任务配置和统计结果。记录状态、数据集版本、有效样本数、失败数、采样次数与评分维度版本。
- [report compare](../commands/eval.md#bl-eval-report-compare) 接受 2–5 个同模态任务，用 `--task-ids` 传入逗号分隔的任务 ID。先核对测试集、评分标准、分母、推理参数和失败处理方式。条件不一致时分别展示，标清哪些差异无法归因给模型。
- 用 [case list](../commands/eval.md#bl-eval-case-list) 复核差距最大的维度。按同一输入对齐样本，分开报告单次通过率和多次采样的 pass@k，保留失败和缺失样本。需要复核时见[人工标注](human-annotation.md)。
- 已有排行查[榜单](../commands/eval.md#bl-eval-ranking-list)。比较报告无需创建或修改榜单。
