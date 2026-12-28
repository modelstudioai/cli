# 免费额度与用完即停

浏览默认只看有余额的模型。指定模型或筛选“不支持”时，默认包含所有额度状态。查全状态用 `--quota-status all`。`--all` 只展开当前筛选的全部结果，与 `--page`、`--page-size` 互斥。

```bash
bl benefit free-tier --quota-status used-80-plus --output json
bl benefit free-tier --quota-status all --all --output json
bl benefit free-tier --quota-status all --free-quota-only on --all --output json
```

`used-80-plus` 指已用至少 80% 且仍有余额。`exhausted-or-expired` 包含用尽或过期的模型。查询所有已开启用完即停的模型时，保留 `--quota-status all` 和 `--all`，以免漏掉已耗尽的模型或后续页。只查开关状态时不调用写命令。

## 只有用户要求修改时

1. 核对模型、当前状态与期望方向。开启表示免费额度用尽后停止调用，关闭可能产生付费调用。
2. 在 `benefit free-tier free-quota-only` 中选择一个范围（`--model` 或 `--all`）和一个方向（`--on` 或 `--off`）。写命令的 `--all` 不继承上次查询的筛选。仅修改筛选出的模型时显式列出目标。
3. 用 `--dry-run --output json` 预览。若 `models_resolved` 为 false，预览尚未列出全部目标，不能把空列表解释为没有影响。
4. 按共享协议确认同一范围和方向，禁止自动补 `--yes`。遇到 `requires_confirmation` 时停止并请求明确确认。部分失败时区分成功、跳过、失败、未执行和结果未确认的模型，先查状态再决定是否重试。
