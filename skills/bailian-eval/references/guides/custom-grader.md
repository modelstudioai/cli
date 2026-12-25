# 创建和验证评分维度

1. 定义评分尺度、标签含义及通过标准。先查[维度列表](../commands/eval.md#bl-eval-dimension-list)与[模板](../commands/eval.md#bl-eval-dimension-template-list)，用 [template get](../commands/eval.md#bl-eval-dimension-template-get) 核实参数。多模态任务使用人工维度。
2. 准备已知通过、明确失败和边界样本。用 [dimension test](../commands/eval.md#bl-eval-dimension-test) 验证现有版本或候选配置。调用评分模型前确认样本可上传和费用范围。

```bash
bl eval dimension test --dimension-id <维度ID> --samples ./grader-samples.jsonl
bl eval dimension test --type <评分类型> --config-file ./grader-config.json --samples ./grader-samples.jsonl
```

3. 对照预期逐条看分歧。需保存时[创建草稿](../commands/eval.md#bl-eval-dimension-create)，复核实际草稿的测试结果。获得发布授权后[发布](../commands/eval.md#bl-eval-dimension-publish)，从[版本列表](../commands/eval.md#bl-eval-dimension-version-list)记录已发布的版本 ID，回到[评测流程](evaluation-workflow.md)。
