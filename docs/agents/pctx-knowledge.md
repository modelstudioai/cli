# pctx 知识维护

## 触发条件

- 修改 `packages/bailian-context` 的证据、实时归档或检索。
- 调整 Dream 归纳、去重、增量处理和诊断。

## 必查清单

以下路径相对 `packages/bailian-context`。

- [ ] 核对 [知识分层说明](../../packages/bailian-context/docs/knowledge-layers.md)。在 `src/v3/routing.ts` 分别验证 split 的引文完整性和 route 的身份与分流，检查真实请求次数。
- [ ] 用 `src/v3/manual.ts` 中 hostOrigin 与 dwsLink 的原始凭据验证派生关系。修改 `knowledge.ts` 时核对旧库重开、重复输入、冲突、替代和撤回。
- [ ] 在 `src/v3/dream-ledger.ts` 与 `governance.ts` 分别检查入组和逐结论独立性。添加同源转述、独立对照及增量重评测试。
- [ ] 在 `src/v3/recall.ts` 验证自动和主动检索、缓存命中、失权后返回前复核、历史引用以及敏感材料隔离。
- [ ] 在 `src/shared/isolation.ts` 与 `src/cli/session.ts` 核对采集隔离阀门（`PCTX_DISABLE_CAPTURE=1`、`PCTX_ISOLATED=1`、非默认 `PCTX_HOME` 禁触默认生产目录、临时目录与 `capture.excludePaths` 跳过、Orca Worker 及 Agent Mail 会话在 Hook 与转录扫描器中跳过）和评测防连生产硬门禁（`PCTX_ENV=eval` 拒绝默认生产路径及生产云端知识库/记忆库 ID，子进程默认注入 `PCTX_DISABLE_CAPTURE=1`）。
- [ ] 评测工具、脱敏样本和报告存放在仓库之外。冻结资料与答案分离，区分线上调用、本地适配实测与回放。

## 完成后自查

从包目录执行 `vp test`、`vp check`、`vp pack`，记录耗时和已有失败项。

## 常见漏点

原始证据与归档凭据的键可能不同。只测试直接传入的凭据会漏掉宿主召回和撤权传播。
