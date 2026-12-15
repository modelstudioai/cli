# 指标与趋势

按问题选择 `usage trend --metric`。查调用次数选 `call-count`，文本消耗选 `token`，生成图片选 `image-count`，媒体时长选 `media-duration`，语音合成字符选 `speech-synthesis-character`。若不清楚模型的实际计量单位，先查 `usage models` 的 `items[].metrics`。一次请求可能产生多种用量，不能把不同单位相加。

```bash
bl usage models --days 7 --page 1 --page-size 20 --output json
bl usage trend --days 7 --metric call-count --group-by workspace --output json
```

`--workspace-id` 限定查询范围，`--group-by workspace` 比较范围内的业务空间。仅查单个模型的分组趋势时也可用 `usage trend --model <code>`。查单个模型的多个区块用 `usage breakdown`，读取 `sections` 中的区块结果。

## 读取 usage trend 和 billing trend

| 问题                       | JSON 字段                                                 |
| -------------------------- | --------------------------------------------------------- |
| 各时间点的总量             | `resultByTime[].period` 与 `total`，费用读 `total.amount` |
| 整段时间的总量或总费用     | 用量读顶层 `total`，费用读 `costTotals.amount`            |
| 整段时间各组的合计         | `groupByTotal[]`                                          |
| 某一天每个空间分别用了多少 | 找到该 `period`，读取该行的 `periodDetails[]`             |
| 对比上一期                 | 如有 `historyPeriod`，先核对实际覆盖范围                  |

分组记录按稳定的 `key` 匹配，用 `name` 展示。用量读 `value`，费用读 `amount`。区分明确的 0 和缺失值。若接口只返回部分分组，说明范围，不把可见组相加当成总计。未返回逐期分组时，可按目标空间单独筛选查询，不能按整段占比推算每日明细。
