# 数据集类型配置与本地预检

> 场景：改 `dataset validate` / `dataset upload` 的本地预检、`--schema` 解析、类型识别规则或快照缓存。依据《数据集类型配置前端对接说明-CLI 判型修订版》第 7 章。

## 契约

- 配置来源：console 网关 `zeldaEasy.broadscope-platform.modelConfig.datasetTypeConfig`，body `{"input":{}}`，响应 `types[]`（`core/dataset/type-config/fetch.ts`）。CLI 只读 `numCode / name / forbidUpload / fileLayout / dataSourceConfig / detectionRule`，不读 `kind / separateValidationFormat`，不判训练/验证格式，不产 `isValid`。
- 快照：`<config dir>/dataset-type-config.json`（`snapshot.ts`）。24h 内直接用缓存；过期或 `--refresh-type-config` 时经控制台刷新；刷新失败回退旧快照并输出 `DATASET_TYPE_CONFIG_STALE` 警告；既无快照又无法刷新 → 自动模式回退旧版逐条识别并输出 `DATASET_TYPE_CONFIG_UNAVAILABLE`，显式非别名 `--schema` 直接 USAGE 报错。
- `--schema` 解析顺序（`resolve.ts`）：省略 → 自动判型；纯数字 → `numCode`；配置 `name` 精确匹配；否则旧版别名（chatml/dpo/cpt/decision/tts/tts-eval/image/video）走原检查器；未知值 USAGE 并列出已知 name / numCode。
- 判型（`detect.ts`）：只考虑 `fileLayout.type` 与输入布局一致且带 `detectionRule` 的类型；按 `priority` 降级，同级用标准 JSON Schema（ajv，不转换类型/不补默认/不删字段）匹配首条记录：唯一命中 → 选定；多命中 → `DATASET_TYPE_AMBIGUOUS`；全不命中 → `DATASET_TYPE_UNRECOGNIZED`；规则编译失败 → `DATASET_TYPE_RULE_ERROR`（不是未命中）。只看字段存在性，取值由后续公共 Schema 负责；后续坏行不重判型。
- 校验（`validate.ts`）：多文件必需条目（`DATASET_FILE_MISSING`，issue 带 `file`）→ 本地上传规则 `dataSourceConfig["2"]`（`enabled` / `extension` / `max_size` 替代固定 300MB/1GB 常量）→ `forbidUpload` 警告 → 公共 `jsonSchema` 抽样/全量校验（`SCHEMA_VIOLATION`，带行号与文件）+ 每条记录必须是 JSON 对象 → 类型 `name` 等于旧版别名时追加运行原检查器（同名必须同语义）。
- `ValidationIssue.file` 为新增可选字段（多文件定位）；`ValidationResult` 之外新增 `type`（numCode/name/source/layout）与 `config`（快照时间、是否过期）仅出现在类型配置路径。

## 改动清单

- 改规则消费面：`core/src/dataset/type-config/*`；改命令接线：`commands/src/commands/dataset/shared.ts#preValidateDataset`（validate / upload 共用）。
- 新增/修改 `--schema` 语义或 flag：同步 `validate.ts` / `upload.ts` 双语文案与示例，运行 `pnpm run sync:skill-assets`。
- finetune 本地文件仍按训练类型显式走旧版检查器（`finetune/profiles/common.ts`），尚未接入类型配置；若接入，复用快照读取而非在 profile 内联网。
- 测试：core `tests/dataset-type-config.test.ts`（解析 / 快照 / 判型 / 校验）；commands `tests/e2e/dataset-type-config.e2e.test.ts`（在隔离 `BAILIAN_CONFIG_DIR` 预置快照，覆盖自动判型、显式 name/numCode、歧义/未识别、过期快照、无配置回退、多文件）；旧版契约见 `tests/e2e/dataset.e2e.test.ts`。
