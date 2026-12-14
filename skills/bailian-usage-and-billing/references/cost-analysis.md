# 费用分析

用户问“为什么这周比上周贵”，先确定比较的是两个完整周还是本周截至当前与上周同期。`--days 7` 包含今天，不能直接当作上一个完整自然周。需要固定区间时显式指定 `--start` 和 `--end`。

1. 用 `billing overview` 核实账单金额，用 `billing trend` 定位增长日期。核对币种、费用类型、付费类型和业务空间。`billing trend` 默认筛选 `billing` 与 `postpaid`，核对其他查询的筛选后再比较。
2. 按模型或业务空间对比两个区间的**金额增量**。本期金额最高的组未必贡献了最大增量。若分组被截断，某组缺席不代表上期为零。
3. 仅对贡献较大的组查看 `billing details`。用 `billing dimensions --dimension model-name` 查具体模型标识后再查 `billing breakdown`，不要把基础模型分组名直接当成模型 ID。
4. 需要解释用量变化时，再查同一范围的 `usage trend`。核对返回期间和单位。区分用量变化、单价或折扣变化，以及尚无数据支持的推测。

```bash
bl billing overview --days 7 --fee-type billing --charge-type postpaid --output json
bl billing trend --days 7 --group-by workspace --output json
bl billing details --days 7 --fee-type billing --charge-type postpaid --page 1 --page-size 20 --output json
```

报告先给出本期、上期和差额，再列主要贡献项与未覆盖范围。上期为零时报告绝对变化。应付金额与实际扣款分开描述，不能用 Token 数或当前剩余额度推算历史账单。
