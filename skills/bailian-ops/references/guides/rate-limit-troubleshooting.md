# 收到 429 或需要核对配额

1. 根据接入点、产品、工作空间及原始错误确认范围。Token Plan 或 Coding Plan 套餐剩余额度交 `bailian-cli`，免费额度与用完即停交 `bailian-usage-and-billing`。
2. 对按模型限流的调用，用 [quota list](../commands/monitor.md#bl-monitor-quota-list) 的 `--model` 查限制（API Key）。用 [quota check](../commands/monitor.md#bl-monitor-quota-check) 和 [history](../commands/monitor.md#bl-monitor-quota-history) 核对近期用量和变更（Console）。确认两种凭证指向同一目标。
3. 对照报错时段的请求速率与 Token 速率。区分请求数、Token 数和并发峰值，避免把全天平均值当成峰值。证据不足时保留原始错误。

仅排查时不改配置。用户要求调整时，先展示当前值、目标值和受影响模型，预览并确认后执行 [update](../commands/monitor.md#bl-monitor-quota-update) 或 [delete](../commands/monitor.md#bl-monitor-quota-delete)，再回读。删除会清除自定义限制。
