# 创建和跟踪评测任务

查询已有任务时用[任务列表](../commands/eval.md#bl-eval-task-list)和[详情](../commands/eval.md#bl-eval-task-get)。新建时用 Console 在目标工作空间查[评测对象](../commands/eval.md#bl-eval-target-list)，核对模型 ID、模态和可评测性。

| 任务               | 入口                                                           | 输入                                                                                       |
| ------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 官方基准           | [baseline create](../commands/eval.md#bl-eval-baseline-create) | 从当前地域的[基准目录](../commands/eval.md#bl-eval-benchmark-list)选取 `--benchmark-codes` |
| 在线推理并评分     | [task create](../commands/eval.md#bl-eval-task-create)         | `--dataset-id` 使用已发布评测集的版本 ID，数据准备交 `bailian-finetune`                    |
| 给已有推理结果评分 | 同上                                                           | `--result-file` 仅用于文本生成，XLS 或 XLSX，最大 2 MB。确认允许上传                       |

创建时指定 `--name`、`--target-id` 和 `--scenario`。自定义任务用已发布的 `--dimension-ids` 或模板 `--dimension-config`，多模态仅支持人工维度。缺少评分标准见[自定义评分器](custom-grader.md)。

用 `--dry-run` 预览参数，预览不验证所有远端资源。核实样本量、重复次数、费用及授权后提交。保存任务 ID，按原 ID 查询进度，超时先查列表。完成后读[结果对比](report-comparison.md)。
