# 模型调用告警

Agent 安全防护告警交 `bailian-cli`。模型告警先查[规则列表](../commands/monitor.md#bl-monitor-alert-list)和[触发历史](../commands/monitor.md#bl-monitor-alert-history)，核对模型、启用状态、阈值、通知时段和静默期。区分未触发与已触发但未收到通知。

新建前查[指标](../commands/monitor.md#bl-monitor-alert-metrics)和[模板](../commands/monitor.md#bl-monitor-alert-template-list)，确认模板条件与统计窗口，核实云监控联系人组。先预览[新建规则](../commands/monitor.md#bl-monitor-alert-create)。

```bash
bl monitor alert create --name <规则名> --template-id <模板ID> --model <模型名> --dry-run
```

确认通知对象和影响范围后再写入，按规则 ID 回读。修改共享模板前先确认关联规则，不能为测试通知擅自改变生产阈值。
