# 国际站（新加坡 ap-southeast-1）能力审查：训练 / 部署 / 数据集 / 模型导入命令

- 日期：2026-12-16
- 分支：`codex/intl-sg-finetune-deploy-dataset`（基于 `origin/main` `67d9c0e1`）
- 范围：`bl finetune *`（含 rl / opd / compress / mtu / runtime）、`bl deploy *`（含 capacity / router / price / instances）、`bl dataset *`、`bl cmodel *`（模型导入）
- 参考文档：**以国际站文档为权威**（`https://www.alibabacloud.com/help/en/model-studio/<slug>` 与 `https://docs.modelstudio.console.alibabacloud.com/en/model-studio/<slug>`）。`bailian-docs-llm-wiki` 仅含国内站内容，作为国内对照，不作为新加坡可用性的最终依据。

## 0. 关键方法论：镜像文档（mirror-doc）模式

国内站与国际站文档对同一 API 各自声明「仅本地域开放」，**两者同时成立 ⇒ 该 API 在两个地域都可用**，只是各站文档只描述本站地域。本次审查据此纠正了若干「仅北京」的误判：

| 能力                   | 国内站文档                | 国际站文档                                 | 真实结论                |
| ---------------------- | ------------------------- | ------------------------------------------ | ----------------------- |
| 模型导入 API（cmodel） | 「仅在北京 Region 开放」  | 「only in the Singapore region」           | **北京 + 新加坡均可用** |
| 模型压缩               | 「仅在北京 Region 开放」  | 「only in the Singapore Region」           | **北京 + 新加坡均可用** |
| Checkpoint 列举 / 导出 | 「仅在华北2（北京）可用」 | 「only available in the Singapore region」 | **北京 + 新加坡均可用** |

反之，国际站文档**明确点名「China (Beijing)」**（而非镜像式「Singapore」）的能力，才是真正仅北京：

- 部署 `mu` / `dtu`：国际站部署文档「MU and DTU deployments are supported only in the China (Beijing) region」。
- 全参 SFT / DPO / CPT / OSS 导入 / 云存储挂载：国际站调优总览「Full-parameter training, DPO, CPT, OSS import, and cloud storage mounting are only available in China (Beijing)」。
- RL / OPD：国际站调优总览仅列 SFT / CPT / DPO 三种方式，不含 RL / OPD。
- 语音 TTS 调优：国际站无对应文档页（`fine-tune-speech-synthesis-model` 国际站不存在），调优总览的新加坡覆盖也不含语音。

> 注意国内站文档自身存在矛盾：`model-training-overview.md` 顶部称「DPO、CPT、RL、OPD、数据集挂载与模型压缩仅北京」，但其新加坡模型表与正文又称「Qwen3-14B 支持 DPO 高效训练」，且国内站「压缩仅北京」与国际站「压缩仅新加坡」互为镜像。以国际站文档为准：**新加坡 = 仅 SFT-LoRA（高效），无全参 / DPO / CPT；压缩 / Checkpoint / 导入均新加坡可用。** 国内站新加坡模型表中 27B 系列标注的「SFT 全参 ✓」与国际站「全参仅北京」冲突，按国际站判定为仅高效（LoRA）。

## 1. 结论摘要

命令的**网络路由本身已是地域无关的**：所有 `apiKey` 命令经凭据 `baseUrl` 发请求（国际站 Profile 即 `dashscope-intl.aliyuncs.com`），所有 `console` 命令经 `consoleRegion` / `consoleSite` 选网关（国际站即 `ap-southeast-1` + `international` → `bailian-singapore-cs.alibabacloud.com`）。**唯一例外是 `cmodel` 导入 API**：其端点曾硬编码北京公共主机，本次已改为地域感知（见 F4）。

本次审查发现并修复了 4 类会损害国际站体验/正确性的具体问题（见 §5），其余命令的行为与官方文档地域矩阵一致：国际站不支持的能力由服务端拒绝、CLI 原样透传错误（符合错误处理边界），并补充了帮助文案指引。

## 2. 官方地域能力矩阵（权威来源：国际站文档）

来源（国际站）：`model-training-overview`、`custom-models-api`、`model-compression-api`、`list-checkpoints-api`、`model-deployment-api-reference`、`throughput-reservation-api`。国内对照：`bailian-docs-llm-wiki` raw 层同名 slug。

### 2.1 训练（模型调优）

| 能力                                   | 华北2（北京） | 新加坡 ap-southeast-1                                                                                     |
| -------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------- |
| SFT 文本 — 高效（sft-lora）            | 支持          | 支持：`qwen3.5-9b` / `qwen3-14b` / `qwen3.8-27b` / `qwen3.6-27b` / `qwen3.5-27b`                          |
| SFT 文本 — 全参（sft）                 | 支持          | **不支持**（全参仅北京）                                                                                  |
| DPO（全参 / 高效）                     | 支持          | **不支持**（国际站明确 DPO 仅北京）                                                                       |
| CPT                                    | 支持          | **不支持**                                                                                                |
| RL / OPD                               | 支持          | **不支持**（国际站不提供）                                                                                |
| 图像 SFT-LoRA                          | 支持          | `qwen-image-2.0` / `qwen-image-2.0-pro`；`wan2.7-image(-pro)` / `qwen-image-2.1` 仅北京                   |
| 视频 SFT-LoRA                          | 支持          | `wan2.7-i2v`；`wan2.5` / `wan2.2` i2v/kf2v 仅北京                                                         |
| 语音 TTS（CosyVoice / qwen-audio-tts） | 支持          | **不支持**（国际站无此调优页）                                                                            |
| 决策模型（OpenAPI 提交）               | 支持          | 支持（控制台提交仅北京）                                                                                  |
| Checkpoint 列举 / 导出                 | 支持          | **支持**（镜像文档；`dashscope-intl`，`/api/v1/fine-tunes/{job_id}/checkpoints`、`/export/{checkpoint}`） |
| 模型压缩                               | 支持          | **支持**（镜像文档；`dashscope-intl`，`/api/v1/fine-tunes/compress/*`）                                   |
| 数据集挂载（OSS mount）                | 支持          | **不支持**                                                                                                |

> 新加坡调优计费仅按 Token（按量付费）；训练单元（MTU）为控制台计费方式，国际站 API 创建任务仅支持按 Token 计费。

### 2.2 部署

| 部署方式（plan）             | 北京 | 新加坡                                     |
| ---------------------------- | ---- | ------------------------------------------ |
| `lora`（PTU 按 Token 用量）  | 支持 | 支持                                       |
| `ptu` / `ptu_v2`（吞吐预留） | 支持 | 支持                                       |
| `mu`（模型单元 MU）          | 支持 | **不支持**（国际站明确仅 China (Beijing)） |
| `dtu`（独占吞吐 DTU）        | 支持 | **不支持**（CLI 未暴露 dtu plan）          |
| 智能路由 MR（router）        | 支持 | 支持                                       |

### 2.3 数据集

| 能力                | 北京 | 新加坡                           |
| ------------------- | ---- | -------------------------------- |
| 本地上传 / API 上传 | 支持 | 支持                             |
| 日志回流            | 支持 | 支持（仅文本 prompt&completion） |
| 从 OSS 导入         | 支持 | **不支持**                       |
| 云存储挂载          | 支持 | **不支持**                       |

### 2.4 模型导入（cmodel）

| 能力                                     | 北京                                                                               | 新加坡                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 导入 API（create/get/list/delete/watch） | 支持                                                                               | **支持**（镜像文档）                                                                             |
| 导入主机 / 路径                          | 公共 `dashscope.aliyuncs.com` + `/api/v1/custom_models/import`（下划线，实测可用） | 公共 `dashscope-intl.aliyuncs.com` + `/api/v1/custom-models/import`（连字符，实测可达 OSS 阶段） |
| 权重类型                                 | `lora` / `full`（协议保留两值）                                                    | `lora` / `full`（文档保留两值；实际可用模型以目录为准）                                          |

> 接入域名：北京 `dashscope.aliyuncs.com`；新加坡 `dashscope-intl.aliyuncs.com`；业务空间专属 `{WorkspaceId}.{region}.maas.aliyuncs.com` 各地域均可用。API Key 与地域绑定，不可跨地域混用。

## 3. 路由架构核验

- `apiKey` 命令：`packages/core/src/finetune/api.ts`、`deploy/api.ts`、`dataset/api.ts` 全部经 `client.requestJson({ path })`，由凭据 `baseUrl` 前置拼接，**无硬编码北京主机**。国际站 Profile 自动命中 `dashscope-intl`。
- **`cmodel` 导入例外（已修复 F4）**：`customModelImportEndpoint` 曾硬编码北京公共主机 + 下划线。现按模型端点地域感知，**仍走公共 DashScope 主机**：北京 `dashscope.aliyuncs.com/api/v1/custom_models/import`（下划线），新加坡 `dashscope-intl.aliyuncs.com/api/v1/custom-models/import`（连字符）。**实测（2026-12）证实 workspace 主机不部署此 API**：`https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/api/v1/custom-models/import` 返回 404，而公共 intl 主机可达 OSS 访问阶段——故文档的 workspace 主机形式与实际部署不符，CLI 采用公共主机。无需 workspace ID。服务面分类（`service-planes.ts`）由固定 domestic 改为 follow（随主机地域），前缀含下划线/连字符两种。
- `console` 命令：`packages/core/src/console/gateway.ts` 的 `REGION_GATEWAYS` 已含 `ap-southeast-1` × `international` → `bailian-singapore-cs.alibabacloud.com`（action `IntlBroadScopeAspnGateway`）。`auth: "console"` 自动注入 `--console-region` / `--console-site`。
- 临时上传：`packages/core/src/files/upload.ts` 的 `SUPPORTED_UPLOAD_REGIONS` 已含 `ap-southeast-1`，国际站公共站与 Workspace 同源上传可用。
- 询价：`core/src/finetune/price.ts`、`core/src/deploy/price.ts` 已按站点区分商品码（`_cn` / `_intl`）与 `service_site`（`ap-southeast-1` → `international`）。
- 登录：`bl auth login --oauth --console-site international` 已为一等公民，派生模型 origin 为 `dashscope-intl`。
- pre 环境：`rewriteUrlForPre` 同时覆盖 `dashscope-intl` 与 `*.maas.aliyuncs.com`（含 `ap-southeast-1` workspace），地域感知端点在 `BAILIAN_PRE` 下正确改写。

## 4. 逐命令清单与判定

判定列：✅ 国际站可用（路由核验通过）；🟡 仅北京（服务端拒绝，CLI 透传 + 文案指引）；⚪ 本地/链接，与地域无关。

### 4.1 finetune

| 命令                                                              | auth                     | 路由                  | 判定  | 说明                                                               |
| ----------------------------------------------------------------- | ------------------------ | --------------------- | ----- | ------------------------------------------------------------------ |
| text create                                                       | apiKey(+optionalConsole) | baseUrl               | ✅/🟡 | 新加坡仅 SFT-LoRA；全参/DPO/CPT 仅北京；能力预检跟随端点地域（F2） |
| audio create                                                      | apiKey                   | baseUrl               | 🟡    | TTS 调优仅北京（新增文案）                                         |
| image create                                                      | apiKey                   | baseUrl               | ✅/🟡 | qwen-image-2.0/pro 可用；wan2.7-image/2.1 仅北京（新增文案）       |
| video create                                                      | apiKey                   | baseUrl               | ✅/🟡 | wan2.7-i2v 可用；wan2.5/2.2 仅北京（新增文案）                     |
| decision create                                                   | apiKey                   | baseUrl               | ✅    | OpenAPI 北京+新加坡均支持                                          |
| list / get / cancel / delete / logs / watch / metrics             | apiKey                   | baseUrl               | ✅    | 任务管理 API 北京+新加坡                                           |
| checkpoints / export                                              | apiKey                   | baseUrl               | ✅    | **北京+新加坡**（镜像文档；文案已纠正为双地域）                    |
| capability                                                        | none                     | 匿名目录网关          | ✅    | 目录地域跟随模型端点（F2）                                         |
| params / preset-datasets                                          | apiKey                   | baseUrl               | ✅    | 随端点地域                                                         |
| train-options / price                                             | console                  | console 网关          | ✅    | 地域/站点感知；price 含 intl 商品码                                |
| compress \*（templates/create/list/get/watch/logs/cancel/delete） | apiKey                   | baseUrl               | ✅    | **北京+新加坡**（镜像文档；文案已纠正为双地域）                    |
| mtu \*（specs/instances/usage）                                   | apiKey                   | baseUrl               | 🟡    | MTU 伴随 RL/OPD（北京）；路由随端点，服务端判定                    |
| rl authorize                                                      | console                  | console 网关          | 🟡    | RL 仅北京                                                          |
| rl run/get/list/watch/logs/cancel/delete                          | apiKey                   | 沙箱 SDK 默认北京网关 | 🟡    | F1：非北京端点快速失败并指引                                       |
| opd authorize                                                     | console                  | console 网关          | 🟡    | OPD 仅北京                                                         |
| opd run/params/get/watch/logs/cancel/delete                       | apiKey                   | baseUrl（REST）       | 🟡    | 路由随端点；OPD 仅北京，服务端拒绝透传                             |
| runtime prepare/doctor/clean                                      | none                     | 本地                  | ⚪    | 本地运行时管理，与地域无关                                         |

### 4.2 deploy

| 命令                                                                  | auth    | 路由         | 判定  | 说明                                                                           |
| --------------------------------------------------------------------- | ------- | ------------ | ----- | ------------------------------------------------------------------------------ |
| text / image create                                                   | apiKey  | baseUrl      | ✅/🟡 | lora/ptu 可用；mu 仅北京（新增文案）                                           |
| audio create                                                          | apiKey  | baseUrl      | 🟡    | 默认 mu，仅北京                                                                |
| list / get / models / scale / update / delete / overflow              | apiKey  | baseUrl      | ✅    | 随端点地域                                                                     |
| operation get / wait                                                  | apiKey  | baseUrl      | ✅    | 容量操作查询，随端点                                                           |
| capacity list/get/create/scale/renew/auto-renew enable/disable/delete | apiKey  | baseUrl      | ✅    | 吞吐预留北京+新加坡                                                            |
| capacity unsubscribe                                                  | none    | 链接构造     | ⚪    | 纯链接构造（固定国内费用中心 billing-cost.console.aliyun.com），与端点地域无关 |
| instances / pause / resume / price                                    | console | console 网关 | ✅    | 地域/站点感知；price 含 intl 商品码                                            |
| router versions/create/list/get/update/delete                         | apiKey  | baseUrl      | ✅    | 智能路由 MR 北京+新加坡                                                        |

### 4.3 dataset

| 命令                                | auth    | 路由         | 判定 | 说明                                                       |
| ----------------------------------- | ------- | ------------ | ---- | ---------------------------------------------------------- |
| upload / list / get / delete        | apiKey  | baseUrl      | ✅   | 本地/API 上传全地域；OSS 导入/挂载仅北京（新增文案）       |
| create / groups / publish / version | console | console 网关 | ✅\* | 地域/站点感知；新加坡控制台数据集 API 可用性建议 live 复核 |
| validate / split                    | none    | 本地         | ⚪   | 本地校验/切分                                              |
| generate                            | apiKey  | baseUrl      | ✅   | 教师模型随端点；模型可用性由服务端判定                     |

### 4.4 cmodel（模型导入）

| 命令                        | auth                     | 路由             | 判定 | 说明                                                                 |
| --------------------------- | ------------------------ | ---------------- | ---- | -------------------------------------------------------------------- |
| import                      | apiKey(+optionalConsole) | 公共主机地域感知 | ✅   | **北京+新加坡**（F4：公共主机 + 地域路径；移除错误的「仅北京」守卫） |
| get / list / delete / watch | apiKey                   | 公共主机地域感知 | ✅   | 同上，随端点地域路由（无需 workspace-id）                            |
| base-models                 | console                  | console 网关     | ✅   | 清单按所选 console 地域/站点动态返回                                 |

## 5. 发现与修复

- **F1 — RL 沙箱忽略 Profile 地域（已修复）**：`executeRl` 仅向沙箱 SDK 传 token，SDK 固定走北京 RL 管理网关。国际站 Profile 会把国际站 key 发到北京网关，产生困惑的 401/403。修复：在 `executeRl` 入口对「已知非北京官方端点」（`isNonBeijingDashScopeEndpoint`）快速失败，给出「RL 仅支持 cn-beijing，请使用北京 Profile」的双语 USAGE 错误；自定义代理（unknown host）不拦截。覆盖 rl run/get/list/watch/logs/cancel/delete。dry-run 不受影响。
- **F2 — 可训练目录预检默认北京地域（已修复）**：`fetchModelCapability` / `finetune capability` 经匿名 `listFoundationModels` 查询，`consoleRegion` 缺省回退 `cn-beijing`。纯 apiKey 国际站用户（未设 console_region）会查北京目录，可能误判新加坡端点支持的模型与训练类型（新加坡 SFT-LoRA 模型清单与北京不同）。修复：新增 `isSingaporeModelEndpoint` + `catalogConsoleSettings`，当未显式指定 console 地域/站点且模型端点为新加坡时，目录查询对齐 `ap-southeast-1` + `international`；显式 console 配置始终优先，非新加坡端点保持默认。接入 `finetune create` 预检与 `finetune capability` 两个方向。
- **F3 — 地域可用性文案纠正与补充（已修复）**：
  - **纠正**：checkpoints / export / compress-create 原「仅北京」文案改为「北京 + 新加坡，随端点地域」（镜像文档证实新加坡可用）；`finetune create` 通用 notes 将「模型压缩」移出「仅北京」列表，并明确新加坡为 SFT-LoRA（高效），全参 SFT/DPO/CPT/RL/OPD/OSS 挂载仅北京。
  - **补充**：audio create / rl run / deploy create（plan 地域）/ image create / video create / dataset upload 的双语地域可用性说明。
  - 同步生成 `skills/bailian-finetune/references/commands/` 与 `skills/bailian-cli/references/commands/cmodel.md`。
- **F4 — cmodel 导入端点硬编码北京 + 错误守卫（已修复）**：国际站 `custom-models-api` 证实导入 API 新加坡可用（镜像文档），且国内/国际文档均描述 workspace 主机 + 连字符路径。原代码两处错误：
  1. `assertCmodelRegion` 守卫对非北京端点快速失败（「仅北京」），与新加坡可用矛盾 → **整体移除**（含 import/get/list/delete/watch 的调用与 4 个守卫 e2e 用例）。
  2. `customModelImportEndpoint` 硬编码北京公共主机 + 下划线 → **改为公共主机 + 地域感知**：`isSingaporeModelEndpoint(client.baseUrl)` 为新加坡时走 `https://dashscope-intl.aliyuncs.com/api/v1/custom-models/import`（连字符），否则走 `https://dashscope.aliyuncs.com/api/v1/custom_models/import`（下划线）。**曾尝试文档化的 workspace 主机形式，实测返回 404（该主机未部署导入 API），遂回退公共主机**；公共主机接受 workspace API Key，无需 workspace ID。`core/src/model-import/api.ts` 四个 wrapper 传入 `client.baseUrl`。`PUBLIC_DASHSCOPE_NOTE` 更名为 `IMPORT_ENDPOINT_NOTE` 并改写。`service-planes.ts` 的 custom-model-import 面由固定 `domestic` + 下划线前缀改为 `follow` + 下划线/连字符双前缀（随主机地域）。

## 6. 验证

- `vp lint`（含 typeCheck）：改动文件无 error / 无新增 warning（仅 `tools/release/` 存量 warning，与本次无关）。
- `vp fmt --check`：改动文件全部通过。
- 新增/相关测试（均通过）：
  - `packages/core/tests/model-import-api.test.ts`（共 8）：北京命中公共 cn 主机 + 下划线，新加坡（公共 intl 或 workspace baseUrl）均命中公共 intl 主机 + 连字符（workspace 主机 404 故强制公共主机）。
  - `packages/core/tests/sg-catalog-region.test.ts`（10 用例）：`isSingaporeModelEndpoint` / `catalogConsoleSettings` / `fetchModelCapability` 网关地域跟随 / RL 守卫信号。
  - `packages/commands/tests/e2e/cmodel.e2e.test.ts`（21 用例，含 3 地域路由）：以 `httpTransport.fetch` spy 捕获路由 URL，新加坡命中 `dashscope-intl.aliyuncs.com/api/v1/custom-models/import/{id}`、北京命中 `dashscope.aliyuncs.com/api/v1/custom_models/import/{id}`，零真实网络；dry-run 仍预览。
  - `packages/commands/tests/e2e/finetune-rl.e2e.test.ts`（+2 用例）：国际站 rl get 快速失败（exit 2）、dry-run 仍预览。
  - 回归（均通过）：`finetune.e2e` + `finetune-rl.e2e` + `deploy.e2e` + `dataset.e2e` + 2 个 core 套件（354 通过 / 1 live 跳过）；`finetune-compress.e2e` + `finetune-mtu.e2e` + `cli registry.smoke`（632 通过）；`finetune-capability-catalog` + `finetune-train-options`（core + output，43 通过）。
- 技能参考资产：`pnpm run sync:skill-assets` 已重新生成（`bailian-cli/references/commands/cmodel.md` 与 `bailian-finetune/references/commands/{dataset,deploy,finetune}.md` 变化）。

## 7. 残留风险 / 后续建议（需 live 或业务确认）

1. **cmodel 导入端到端实测**：端点已定为公共主机 + 地域路径（新加坡 `dashscope-intl` + 连字符，实测可达 OSS 阶段；workspace 主机实测 404 已排除）。剩余阻塞是 **OSS 源访问**（实测 `Failed to access source OSS`）：需服务关联角色 `AliyunServiceRoleForSFMDataHubOSSImport` 授权、Bucket 标签 `bailian-datahub-access=read`、非归档/SSE-KMS、子目录直接含 `adapter_model.safetensors`/`adapter_config.json`/`config.json`。建议用 `ossutil ls oss://<bucket>/<prefix>/` 确认文件层级后重跑。另：国际站 OAuth 登录回调不带 api_key，key 由首次模型命令懒创建（账号级普通 key），公共主机可用。
2. **新加坡控制台数据集 API**（dataset create/groups/publish/version）：路由已地域感知，但 `zeldaEasy` 数据集接口在 ap-southeast-1 国际站网关的实际可用性建议用国际站 console 会话 live 复核。
3. **MTU 国际站可用性**：MTU 主要伴随 RL/OPD（北京）；国际站 SFT 按 Token 计费，API 创建任务仅支持按 Token 计费。如需在国际站购买训练单元，建议业务确认。
4. **目录地域跟随的边界**：F2 仅对新加坡端点对齐目录；其他国际地域（US/HK/EU/JP）不支持模型调优，保持默认目录不影响（服务端会拒绝）。
5. **国内站文档矛盾**：国内 `model-training-overview` 的新加坡模型表（27B 全参 ✓、qwen3-14b DPO 高效）与国际站文档冲突，本报告以国际站为准（新加坡仅 SFT-LoRA）。建议向文档团队反馈国内站新加坡表的口径偏差。
6. 本次未改动 `bl eval`（评测）；如需扩展到评测集发布在国际站的可用性，可另起审查。
