# 复核失败样本和人工标注

1. 用 [case list](../commands/eval.md#bl-eval-case-list) 的 `--task-id` 和 `--view sample` 查样本，再用 [case get](../commands/eval.md#bl-eval-case-get) 看完整内容。同一输入的多次推理各有自己的 `code`。需分桶时核对[分桶配置](../commands/eval.md#bl-eval-bucket-apply)的覆盖范围，普通筛选和分桶筛选不能混用。
2. 从[任务详情](../commands/eval.md#bl-eval-task-get)的 `columnConfig.graderColumns[].key` 获取维度键，核对标签取值。单条用 [annotation set](../commands/eval.md#bl-eval-annotation-set) 的 `--case-code` 和 `--labels`。
3. 批量用 [annotation import](../commands/eval.md#bl-eval-annotation-import) 的 `--file`，每行一个 JSON 对象，例如 `{"case_code":"<code>","labels":{"<维度键>":"<该维度允许的标签>"}}`。写入前核对已有标注和覆盖范围，确认后执行。可能部分成功，按失败清单回读后仅重试仍需更新的行。
4. 只需离线复核时按授权范围[导出](../commands/eval.md#bl-eval-case-export)。用户明确要求沉淀样本时再[另存数据集](../commands/eval.md#bl-eval-case-save-dataset)，核实用途，避免同一批样本同时用于训练和验收。
