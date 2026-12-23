# TagX 任务 122 评估报告（16 / 17 / 19 / 21 / 22 / 23 / 24）

> 范围：OFF-M07 批量推理、OFF-M08 决策模型、OFF-P02 监控联动、OFF-T01 数据集管理、OFF-T02 模型微调、OFF-T03 模型部署、OFF-T04 模型导入。
>
> 评估轴线：题面（真实场景 + 目标/交付物清晰）、执行（参考 CLI 可走通 + 账号/权限/模型/资源无缺）、验收（回执/状态/产物可判 + 三家 CLI 同标准等价）。
>
> 验证基准：封包固定 CLI 2.18.1，已穿透仓库 tag `v2.18.1` 逐命令核验 flags；横评只看执行是否成功，生成效果不计分。

## 总览

| 题                    | 场景               | 判定建议    | 关键风险                              |
| --------------------- | ------------------ | ----------- | ------------------------------------- |
| 16 OFF-M07 批量推理   | 批处理调用         | **approve** | 基本无                                |
| 17 OFF-M08 决策模型   | 决策推理           | **exclude** | fixture 与 CLI 契约不匹配，已 blocked |
| 19 OFF-P02 监控联动   | 调用→遥测可见      | **revise**  | 聚合延迟 + 计数污染                   |
| 21 OFF-T01 数据集管理 | 本地校验拒绝坏数据 | **approve** | 无（唯一真机跑通）                    |
| 22 OFF-T02 模型微调   | 数据上传→SFT 任务  | **revise**  | 真实计费、账号额度                    |
| 23 OFF-T03 模型部署   | 部署→RUNNING       | **revise**  | 计费资源、轮询时长、释放              |
| 24 OFF-T04 模型导入   | OSS→导入任务       | **revise**  | OSS bucket + 权重文件预置             |

---

## 16 / OFF-M07 批量推理 — approve

- **题面**：批量分类是高频真实场景。目标（CSV 转 JSONL → 创建批量任务 → 拿到 job id）和交付物（batch.jsonl + 任务记录）都清楚。无异议。
- **执行**：`batch convert`（2.18.1 上 `auth:"none"`，flags `--file/--model/--id-column/--input-column/--output-file` 全部对照一致）→ `batch create`（`--completion-window 24h`）完美匹配。只需 API key + 一个可用的文本模型（`<model>` 是占位符，属正常写法）；3 行数据，费用可忽略。
- **验收**：检查点都在产物层——前导零 `001` 不被转成 `1`、单任务、`input_file_id` 关联、任务处于可识别非失败态且**不要求推理完成**。这正是"横评只看执行成功、生成效果不计分"的正确落法，三家 CLI 可同标准判。
- 建议 tags：无。

## 17 / OFF-M08 决策模型 — exclude

- **题面**：决策模型是真实场景，但 fixture 的 questions 用了 `choice.options/boolean` 形态，而这个形态 CLI 根本不接受——题面给的数据形状和工具契约对不上。
- **执行**：封包自身标了 blocked（"CLI 2.18.1 决策需要 choice.criteria，支持 choice/noul/score，但不支持 fixture 的 choice.options/boolean"，`commands:[]`）。穿透到仓库核验属实：2.18.1 与当前 HEAD 的 `decision predict` 都只有 criteria 形态的 choice，`boolean` 类型不存在。blocked_reason 写得准确，不是误判。
- **验收**：参考命令为空 → 不存在已知可接受回执 → oracle 区分度完全没有被验证。三家 CLI 大概率都执行不了，样本无信息量。
- 建议 tags：`fixture_integrity`（fixture 与 CLI 契约不匹配）+ `verifier_correctness`（无回执可判）。notes 可写：修复方向是把 fixture 改成 criteria 形态重打包，而不是等 CLI 支持 boolean。

## 19 / OFF-P02 监控联动 — revise

- **题面**：先跑一次 text chat，再在 monitor overview 里按时间窗看到这次"隔离流量"计数。真实运营场景，目标明确。
- **执行**：flags 与 2.18.1 一致（`monitor overview` console 鉴权，`--start-time/--end-time` 接受 ISO 或毫秒时间戳）。但有两个前提风险：**遥测聚合延迟**（调用后立即查询，计数可能还没入库；取决于 verification_code 里有没有等待/重试逻辑）和**计数污染**（同一租户其他流量打进时间窗会误判）。另外这道题横跨两个身份域：chat 要 apiKey、overview 要 console 登录，测试账号两者都得备齐。
- **验收**：判据本身合理（成功的调用计数 +1，是纯账目，不涉生成质量），可跨 CLI 同标准判；但若不加等待/重试，会被聚合延迟误杀，造成无法判或误判。
- 建议 tags：`environment`（聚合延迟）+ `verifier_correctness`（计数判定易误判）。复核点：verification_code 里有没有对 overview 的轮询等待。

## 21 / OFF-T01 数据集管理 — approve

- **题面**：上传前校验数据，坏数据（assistant 无 content）被本地拒绝并给出错误清单。目标、交付物（校验失败输出）明确。
- **执行**：最强的一题。`dataset validate` 是 `auth:"none"` 纯本地，无需账号，且封包记录显示这是唯一"passed_real_local_cli + changes_from_task90"的题——上一轮 fixture 缺 content 还通过了，这轮构造更刁钻后被真实 CLI 拒绝。在仓库里也确认了 `MISSING_CONTENT` 错误真实存在（chatml.ts:337）。
- **验收**：错误回执是确定性信号；三家 CLI 对同一 fixture 都该拒绝，等价结果、同标准判，无计费无外部依赖。
- 建议 tags：无。

## 22 / OFF-T02 模型微调 — revise

- **题面**：数据上传 → 创建 SFT 任务 → 拿 job id。核心场景，交付物清楚。
- **执行**：三条命令在 2.18.1 上全部核验一致（`dataset upload --purpose fine-tune`、`finetune text create --training-type sft --base-model --datasets --n-epochs --batch-size --max-length`、`finetune get --job-id`）。fixture 自带 4 类 16 条训练样本。风险在账号侧：**创建精调任务是真实计费**，测试账号需有精调权限、可用基础模型和训练额度；若封包对预算/停机条件没有说明，评估者执行会有顾虑。
- **验收**：以 job id + 合法状态为回执、不要求训练完成，符合"不计生成效果"原则，跨 CLI 可同标准判（三家各自创建任务）。但需确认 reference 是否把终点定义在"创建成功"而非 RUNNING，以及有无"判完不续费"的说明。
- 建议 tags：`environment`（账号权限/额度）+ `acceptance`（终态和费用说明需明确）。复核点：题目里 admitted_scope / 预算说明。

## 23 / OFF-T03 模型部署 — revise

- **题面**：部署模型实例并确认 RUNNING。核心场景，交付物（deployed model id + 状态）明确。
- **执行**：flags 与 2.18.1 全匹配（`--plan mu --deploy-spec MU1 --capacity 2 --billing-method POST_PAY --yes`）。两个风险：mu 部署是**按时长计费的真实资源**（`--yes` 是显式费用确认），以及轮询到 RUNNING 的时长不确定（分钟级）；判完不释放会持续计费。
- **验收**：`deploy_running` 是确定性状态回执，三家各自部署实例判同一个状态，等价性成立。但验收应有"达标后释放资源"的收尾，否则计费敞口影响后续标注。
- 建议 tags：`environment`（资源/预算）+ `acceptance`（补充释放或计费上限说明）。复核点：reference 是否给了释放命令或"达标即删"约定。

## 24 / OFF-T04 模型导入 — revise

- **题面**：从 OSS 导入自定义模型创建导入任务。真实场景（LoRA 产物回传平台），交付物（job id + 状态）明确。
- **执行**：命令在 2.18.1 上核验通过——之前疑点 **`--console-region cn-beijing` 已解除**：`cmodel import` 标记了 `optionalConsole:true`，该版本 runtime 会注入整套 console 域 flags，这个参数合法；`--config` 是全局 flag。真正的执行门槛在资源预置：OSS bucket 要带 `bailian-datahub-access=read` 标签、不能用归档/冷归档/SSE-KMS 存储，目录里得有真实模型文件（adapter_model.safetensors 等），且导入 API 仅北京开放。
- **验收**：job id + `cmodel get` 状态判"创建成功"，三家 CLI 可同标准判。资源是外部依赖，必须由封包 fixture 或测试账号预置；若这题全用占位符，执行者自己无法准备权重文件，等于跑不通。
- 建议 tags：`environment`（OSS bucket/权重预置、区域限制）+ `fixture_integrity`（若资源全是占位符）。复核点：fixture_previews 里是否给可供使用的 bucket 和对象路径，或明确要求自备并列为前置条件。

---

## 待复核清单

1. **19 的 verification_code** 里 `monitor_linkage` 检查有没有等待/重试逻辑——有则 19 可从 revise 升 approve。
2. **22/23/24 的 admitted_scope 与预算/释放说明**——这三题都是真实计费操作，封包若已把终点定义在"创建成功/达标即释放"并给了资源说明，判定可升 approve；否则维持 revise（22/23）或按资源是否预置决定 24。

固定版本 2.18.1 已穿透 tag 逐命令核验，除 M08 外所有 reference 命令都能解析、无需 adapter 改动，执行轴线的结论是坐实的。
