# 更新日志

`bailian-cli` 系列包的所有重要变更都记录在此。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/),版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/spec/v2.0.0.html)。`bailian-cli`、`bailian-cli-core`、`bailian-cli-runtime`、`bailian-cli-commands`、`knowledge-studio-cli`、`bailian-kb-dsh`、`bailian-memo-dsh` 共享一个版本号。

[English](CHANGELOG.md) · [README](README.zh.md) · [参与贡献](CONTRIBUTING.zh.md)

## [2.33.0] - 2026-12-31

### 图片生成与编辑

- [新增] **异步生成与结果查询**：qwen-image-3.5 加 `--async` 立即返回 `task_ids`，再用 `bl image task --task-id <id> --out-dir <目录>` 查询并下载（与提交同一 Profile）。
- [新增] **持续编辑**：`image edit --consistent-edit` 尽量保持未修改区域一致（仅 qwen-image-3.5）。每轮用 `--image` 传入上轮输出，建议单张 RGB 底图。
- [新增] **3.5 输出控制**：新增 `--force-rgba`（透明背景）、`--prompt-extend-mode`、`--enable-thinking`、`--response-format b64_json`（限同步单张）；仅 qwen-image-3.5。
- [变更] **默认图片模型 qwen-image-3.5（不兼容变更）**：`image generate/edit` 未指定模型时由 qwen-image-3.0 改为 qwen-image-3.5。`--negative-prompt` 需显式 `--model qwen-image-3.0`。
- [变更] **Pipeline 图片步骤遵循 Profile（不兼容变更）**：原先固定 qwen-image-3.0，现改用 Profile `default_image_model`（缺省 3.5）。需固定模型请在步骤显式写 `model`。
- [修复] **登录保留图片模型选择**：再次登录不再用预设覆盖已保存的 `default_image_model`；Token Plan 新登录预设改为 qwen-image-3.5。
- [修复] **dry-run 不再上传本地图片**：`image edit --dry-run` 仅预览请求，不再做临时上传。

### 语音

- [新增] **Qwen Audio 4 语音合成**：`speech synthesize --model qwen-audio-4-tts` 支持 V4 音色（`--list-voices`）、`--duration` 与复刻音色音色/韵律混合；需普通 API Key。
- [新增] **Qwen Audio 4 语音识别**：`speech recognize --model qwen-audio-4-asr` 同步识别单个 ≤5 分钟音频，新增 `--acoustic-scene`、`--keep-dialect`；需普通 API Key。
- [变更] **热词表额度指引**：更正为账号所有模型共用 50 个预编译热词表，每表最多 50 个超级热词；qwen-audio-4-asr 用 `--vocabulary` 即时热词。
- [修复] **dry-run 不再上传本地音频**：`speech recognize --dry-run` 仅预览，不再做临时上传。

### 诊断与配额

- [新增] **doctor 回答用量与费用问题**：`doctor ask` 自由提问可直接调用只读 usage/billing 命令取证；写操作与付费生成命令仍排除。
- [修复] **配额用量读取**：`monitor quota check` TPM 改按 total_tokens 统计；数据缺失显示「-」（JSON `rpmUsage`/`tpmUsage` 为 -1），不再误报 0。

### 登录

- [变更] **登录结果页改版**：`auth login`（OAuth/控制台）浏览器结果页展示脱敏账号、Profile、工作空间与后续指引；失败页不回显回调密钥。

## [2.32.0] - 2026-12-30

### 用量与账单

- [变更] **`usage stats`／`usage summary` 停用（不兼容变更）**：已弃用的两命令不再查询，仅输出迁移指引并以退出码 2 结束。合计改用 `bl usage overview --workspace-id <id>`，模型明细用 `bl usage models`（均需 OpenAPI 凭证）；免费额度用 `bl benefit free-tier` 查询。

### 免费额度

- [修复] **用完即停开关防误伤**：`usage freetier --off` 未指定 `--model` 时，先核验额度列表完整再批量关闭；无法核验即报错且不做任何修改。指定 `--model` 时即使服务端返回全账户，也只操作指定模型。
- [修复] **已用尽／已过期额度展示**：`benefit free-tier` 按服务端 EXHAUST／EXPIRED 状态判定；已用尽额度显示用量进度，不再留空。

### 诊断

- [变更] **doctor account 用量改走 OpenAPI（不兼容变更）**：不带 `--model` 时按 OpenAPI 签名身份查近 7 个自然日（含今天）在线调用，需 OpenAPI 凭证。JSON `structured` 移除 `success`／`models`／`contradictory`，改读 `total_calls`。
- [修复] **免费额度体检状态**：`doctor account` 按服务端状态判定已用尽／已过期，用完即停状态随额度一并返回，减少「未知」结果。

## [2.31.0] - 2026-12-30

### Token Plan

- [新增] **套餐选购对比**：`bl token-plan catalog --anonymous` 免登录对比档位、报价、月额度与模型覆盖；登录后附预计购买资格，成交价以购买页为准。
- [新增] **订阅与用量状态**：`bl token-plan status --edition personal` 查订阅、周期额度、赠送 Credits 与席位；`bl usage token-plan` 新增赠送额度字段。团队版用 `--edition team`。
- [新增] **密钥与邀请管理**：新增 `token-plan key get/create/reset` 与 `invite link get/create/revoke`；秘密只写入新建 0600 私有文件。重置使旧密钥立即失效，需 `--confirm-target` 加 `--yes`。
- [新增] **续费与组织查询**：新增 `autorenew get/set/periods`、`payment get/unbind`、`account get`、`org get` 与 `revoke-seats`；回收席位保留成员身份。
- [新增] **接入编程工具**：`bl token-plan connect --edition personal --agent codex --model <model-id> --preview` 先核验订阅再配置单个宿主；写入需 0600 的 `--key-file`，不自动建密钥。
- [变更] **create-key 秘密交付（不兼容变更）**：`--secret-file <新文件>` 现为必填，明文密钥不再打印到终端；确认后加 `--yes`。旧脚本请补这两个参数。
- [变更] **写操作确认与结果（不兼容变更）**：add-member、assign-seats 等写操作需 `--yes` 确认，JSON 改为含 `state` 的报告；`pending` 表示未核验，先回查远端再决定是否重试，勿直接重发。
- [变更] **list-seats 默认全量**：默认返回全部席位（原仅第 1 页 10 条）；非组织管理员仅见本人已分配席位。单页查询显式传 `--page-no`。

### 监控与日志

- [变更] **quota／alert／log 并入 monitor**：改用 `bl monitor quota|alert|log …`；旧路径保留为弃用别名并提示，未来版本移除。脚本请迁移到新路径。
- [变更] **日志详情空结果**：`monitor log audit/inference/trace get` 未查到时退出 0 并返回 `null`（原报错退出 1）。脚本改判 JSON 是否为 null，勿再凭退出码重试。

### 数据集

- [新增] **类型配置判型**：`dataset validate/upload` 按后端类型配置识别类型并校验；`--schema` 可用配置名称、编号或旧别名，`--refresh-type-config` 刷新本地快照。无配置时回退旧版逐条识别并警告。

### 精调 OPD

- [新增] **LoRA 蒸馏**：`finetune opd run/params` 新增 `--training-type pg-opd-lora`（默认 pg-opd）；LoRA 超参经 `--hp` 原样传入，CLI 不填默认值。
- [新增] **finetune list 空间过滤**：`--workspace-id` 限定可访问多空间的 API Key 的列表范围。
- [修复] **opd run --watch 结果**：任务成功后不再因重复输出而退出 1；仅输出最终任务状态，Ctrl-C 也返回含 job_id 的最后状态。

### 鉴权

- [修复] **缺凭证引导**：缺凭证错误、`auth status` 与 AK/SK 向导统一给出按站点／地域的下一步；Token Plan Profile 指向订阅页；向导 JSON 含 `paste_command`。

### dsh 插件

- [修复] **发布包路径隐私**：kb／memo 插件发布包不再嵌入构建机绝对路径。

## [2.30.0] - 2026-12-28

### 诊断

- [新增] **本机体检**：新增 `bl doctor` 离线检查 PATH、版本、兼容性、配置与凭证存在性；`bl doctor agent [--host <id>]` 检查技能软链与托管 MCP 注册。不联网、不写文件。
- [新增] **凭证核验**：`bl doctor auth [--type api-key|console|openapi]` 用只读、不计费探针在线核验凭证，不刷新令牌、不写配置；OpenAPI 凭证暂标记为未核验。
- [新增] **账号证据**：`bl doctor account [--model <model>]` 只读查看账号身份、工作空间、免费额度、套餐用量与团队席位；控制台字段需已持有会话，单项失败不影响其余字段。
- [新增] **脚本判读报告**：JSON `findings[]` 提供固定 `id`、`status`、`reasonCode`。仅顶层 `fail` 退出码为 1；退出 0 不代表全部通过，`unknown` 表示未核验。

### Agent 接入

- [变更] **Codex 凭证隔离（不兼容变更）**：`bl config agent --agent codex` 不再把密钥写入 Codex 全局 `~/.codex/auth.json`，改存 provider 专用凭证文件。重跑该命令完成迁移，旧配置重配前不受影响。
- [变更] **Codex 版本要求（不兼容变更）**：默认 responses 协议现要求 Codex ≥ 0.118.0 且 PATH 中有 Node.js，检测到旧版会报错；旧版 Codex ≤ 0.80.0 可改用 `--wire-api chat`。
- [修复] **不再执行项目内 Codex**：版本探测不再执行项目目录或相对 PATH 条目中的 `codex`（含符号链接目标），此类安装按版本未知处理。

## [2.29.0] - 2026-12-28

### Skills

- [新增] **评测与运维 Skill**：新增 `bailian-eval` 和 `bailian-ops`，按任务索引命令手册与场景指南；`bl skill init` 会一并安装。
- [新增] **QwenWork 安装目标**：Skill 命令识别千问办公（`~/.qwenworkcn`），与 Qwen Code 区分，可用 `--agent qwenwork` 定向安装；其独立安装的 Skill 会被保留并提示 `QWENWORK_SKILL_PRESERVED`。
- [变更] **命令手册归属调整**：eval、monitor、log、alert、doctor、ticket、quota 手册移入新 Skill，cmodel 移入 bailian-finetune；运行 `bl skill update --source oss` 刷新已安装 Skill。
- [变更] **缺失 Skill 按需补装**：任务缺少领域 Skill 时先询问一次，只安装所需 Skill（`bl skill add --name <skill> --agent <agent-id> --scope <scope>`）；跳过时改用 `--help` 继续。
- [变更] **按 Skill 校验版本**：首次使用每个官方 Skill 时单独比对版本；更新前先询问、更新后复核，不再静默刷新。

### CLI 更新

- [修复] **workspace-id 配置提示**：缺工作空间时的提示原先是无法执行的 `config set workspace_id <id>`，现改为可用的 `config set --key workspace_id --value <id>`。
- [修复] **帮助与示例对齐实际命令**：提示和示例改用 `flow-agent workflow save`、`deploy text create` 等真实路径；`log trace get --hours` 标明实际默认 24 小时；`speech synthesize` 用法标明 `--voice` 必填。

## [2.28.0] - 2026-12-25

### 音乐生成

- [新增] **音乐创作命令**：新增 `bl music generate`、`bl music ref`、`bl music edit` 与 `bl music task get`，用 HappyShrimp 2.0 文生音乐、参考音频创作、编辑已有音乐并查询下载任务。
- [新增] **歌词与参考音频**：`--lyrics`／`--title` 自定义歌词与歌名；`--audio` 最多 3 条 MP3/WAV（320 KB–25 MB、10–600 秒）；`--ref-audios` 支持 tags 与成对起止毫秒。
- [新增] **保存与异步**：默认等待并保存 MP3 到 `music/`，`--download` 以 `.wav` 结尾保存 WAV；`--async` 仅提交，之后用同一业务空间执行 `music task get`。下载链接 24 小时有效。
- [新增] **使用前提**：仅支持北京业务空间专属域名（`--base-url`）；需在中国站单独开通 HappyShrimp。默认水印在音频中可听。

### 文档解析

- [新增] **本地文件直传**：`bl parsex parse submit`／`extract submit` 的 `--file-url` 现接受本地路径，自动上传到控制台 OSS 后提交；上传需 `bl auth login --oauth`，提交后文件不自动删除。

### 图像与视频生成

- [新增] **开通指引**：Wan／Happy 系列模型报 `AccessDenied.Unpurchased` 时，错误提示附「模型开通管理」链接；FAILED 任务查询仍退出 0，JSON 新增 `hint` 字段。
- [变更] **分辨率档位说明**：`--resolution` 帮助现按模型列出 480P/720P/1080P 档位（4K 仅 happywan-prime；wan2.7 仅 720P/1080P）；校验不变。

### 鉴权

- [修复] **固定共享域名先报错不建 Key**：配置固定共享域名而模型需业务空间时，现在在自动创建 API Key 前报用法错误；改用 `--base-url` 指定业务空间 API Host 或控制台登录并指定空间。

### Skills

- [变更] **开通等待规则**：bailian-gen 遇 `AccessDenied.Unpurchased` 时须附「模型开通管理」链接并等用户确认开通后再重试，不自行换模型或生成本地替代。

### CLI 更新

- [修复] **埋点不再上传本地路径**：`--download` 参数在遥测中仅记录下载意图（`true`），不再上报本地路径。

## [2.27.1] - 2026-12-24

### 用量与账单

- [修复] **分析保留已核验结果**：个别解读未过核验时，`bl usage analyze`／`bl billing analyze` 不再整份失败，仅省略未核验语句，数据与图表保留。脚本检查 JSON `status`：`partial` 表示有省略，原因见 `issues`。
- [修复] **用量查询日期与分段提示**：早于 2026-09-01 的区间，重试建议现按粒度给出可执行的 `--start`/`--end`；超限改提示按原粒度分段（首尾均含，上限不变）；跨夏令时的时/分区间不再误算。

### 鉴权

- [修复] **OAuth 会话中断恢复**：OAuth 刷新被中断后不再一律要求重新登录：下次命令重读会话，优先采用其他进程已续期的凭证，仅剩旧令牌时再试一次；仅当服务端拒绝令牌时才需重登。
- [修复] **控制台只读查询重试**：控制台 Token 在请求中被拒时，只读查询（工作空间列表、免费额度、模型列表、套餐用量）用同一 OAuth 身份续期并重试一次；写操作不自动重试。

## [2.27.0] - 2026-12-23

### 诊断

- [新增] **一条消息诊断**：`bl doctor ask "问题"`（或 `--message`）完成咨询与报错诊断；配置 API Key 时由 qwen4-max 规划取证（付费调用），回溯窗口 1–30 天自动选定，结论带文档引用。
- [新增] **离线错误码路由**：未配置 API Key 且消息含错误码或 HTTP 状态码时，基于已安装的 bailian-docs-llm-wiki 完全离线路由，零网络；未命中不臆测解释。
- [新增] **脱敏支持包**：`bl doctor export` 从最近一次或 `--report` 指定的诊断导出支持包，仅含错误码、请求 ID 与检查摘要，不含请求/响应体与鉴权头。

### 工单

- [新增] **工单管理**：新增 `bl ticket` 命令族，查询、创建、回复、重开、关闭与评价阿里云工单；需 OpenAPI 凭证，`auth login --oauth` 即可使用。
- [新增] **提交确认与站点隔离**：创建/回复/重开/关闭/评价为高风险操作，脚本需 `--yes`，可 `--dry-run` 预览；端点跟随 `--console-site`，国内站与国际站工单不互通。
- [新增] **诊断转工单**：每条 `doctor ask` 回答末尾附按问题预填好的工单命令，仅在对回答不满意时执行。

### 日志

- [变更] **单请求查询默认窗口**：`bl log audit get` / `bl log inference get` 未传时间参数时默认回看由 24 小时扩至 15 天；显式 `--hours`/`--start-time` 行为不变。

### Skills

- [新增] **skill_fanout 开关**：`bl config set --key skill_fanout --value false` 后，`skill init/add/update` 只安装到 `~/.bailian/skills`，不链接 Agent；显式 `--agent` 不受影响。
- [变更] **wiki 自动同步不再链接 Agent**：advisor 的文档 wiki 静默同步只更新 `~/.bailian/skills` 副本；需要链接到 Agent 时显式运行 `bl skill add --name bailian-docs-llm-wiki`。
- [修复] **Skill 描述超长被拒**：bailian-cli 与 bailian-finetune 的 SKILL.md 描述超过 Agent Skills 1024 字符上限被校验器拒绝，现已裁剪并加回归校验。

## [2.26.0] - 2026-12-23

### 用量与账单

- [新增] **AI 用量与费用分析**：`bl usage analyze` / `bl billing analyze` 调用一次付费 Chat，对比近 1–31 天（默认 7 天，UTC+8）与上期；默认模型 qwen4-max，独立于默认文本模型，`--analysis-model` 可换。
- [新增] **分析报告与离线复用**：`--report file.html|pdf` 生成图文报告，PDF 需本机 Chrome/Chromium（Windows 支持 Edge），不覆盖已有文件；实时查询需 OpenAPI 凭证，`--input` 可离线复用查询 JSON。

### 监控

- [新增] **稳定性研判**：`bl monitor summary` 只读汇总近 30 天（上限 31）模型调用：总量、失败模型、根因定性、证据与分级待办；`--depth quick|standard|deep` 控制深度，缺数标 unknown，时间按本机时区。
- [新增] **脚本判定与归档**：`--fail-on warning|alert` 输出报告后以非零码退出；`--out` 归档 JSON 报告，不覆盖已有文件；`--sample` 未配 `--depth` 时自动按 deep 执行。

### MCP

- [变更] **按区域路由与前置校验**：国际站下 MCP 管理与 `bl mcp tool` 命令直接报错并提示改用北京工作空间，不再发起请求；`bl mcp tools`/`bl mcp call` 国际站需显式可信 `--url`（端点会收到 API Key）。北京默认路由与显式 `--base-url` 不变。

### Skills

- [新增] **公开目录免凭证检索**：`bl skill search --source oss` 无需工作空间或 API Key 搜索公开 OSS 目录；国际站默认改用 OSS。`bl skill list` 默认合并 store 与 OSS，同名分行，未跟踪目录标 `local`。
- [变更] **更新默认覆盖双目录（不兼容变更）**：`bl skill update` 默认与 `--all` 现同时更新 store 与 OSS 安装，存在 store 安装时需 API Key；仅 OSS 用 `--source oss` 或 `--name all`，仅 store 用 `--source store`。国际站仍仅 OSS。
- [变更] **来源值 cloud 更名 store（不兼容变更）**：`skill list/get` JSON 的 `source` 值由 `cloud` 改为 `store`，`skill update` 结果行新增 `source`（store/oss），`skill list` 合并时新增 `registries.store/oss`；`--source cloud` 仍可用。脚本判断来源需改用 `store`。
- [修复] **SkillLocation 类型导出**：`bailian-cli-core` 现导出 `SkillLocation` 类型，修复 Skill 目录声明的类型引用。

## [2.25.0] - 2026-12-17

### 用量与账单

- [新增] **用量与费用查询**：`bl usage overview/models/trend/breakdown/dimensions` 查用量，`bl billing overview/trend/details/breakdown/dimensions` 查费用；支持筛选、分组与分页，使用 OpenAPI 凭证（AK/SK 或阿里云 OAuth）。
- [新增] **账单明细导出**：`bl billing export` 默认等待并下载，`--async` 仅提交；`bl billing export get --task-id <id>` 续查或下载，`bl billing export list` 查看记录。
- [弃用] **旧 usage 命令**：`usage free/freetier/stats/summary` 仍可用并提示迁移到 `benefit free-tier`、`benefit free-tier free-quota-only` 与 `usage overview`/`usage models`；保留原空间范围请显式传 `--workspace-id`。

### 免费额度

- [新增] **账号级查询与开关**：`bl benefit free-tier` 查询全账号余额、到期与用完即停状态，支持筛选分页；`bl benefit free-tier free-quota-only` 修改开关，须显式 `--on`/`--off` 并加 `--yes`。
- [修复] **大账号查询**：免费额度与开关状态按每批最多 100 个模型查询，超限自动拆分，不再整批失败。

### 训练与部署

- [新增] **新加坡地域**：`bl cmodel import` 支持新加坡（ap-southeast-1），主机跟随 Profile 端点；训练能力预检在未显式设置控制台地域时同样跟随端点地域。
- [变更] **RL 地域校验**：`bl finetune rl` 命令在非北京官方端点上直接报错，提示改用北京 Profile，不再提交后才失败。

### 工作空间

- [变更] **初始化确认与凭证（不兼容变更）**：`bl workspace init` 现为高风险操作，脚本需加 `--yes`（否则退出码 7）；默认用已保存 OpenAPI 凭证（AK/SK 或阿里云 OAuth），仍可显式传 AK/SK，`--dry-run` 预览。

### 语音合成

- [修复] **超时覆盖下载**：`bl speech synthesize` 非流式模式的超时现在同样约束音频下载，超时中止全部并发请求与下载并按超时退出，不再无限等待。

### Skills

- [新增] **用量与账单 Skill**：`bl skill init` 现在安装 `bailian-usage-and-billing`；共享协议新增能力触达（T1/T2/T3）与相关能力推荐规则。

## [2.24.0] - 2026-12-16

### 模型默认值

- [变更] **默认文本模型（不兼容变更）**：未指定模型时，`bl text chat`、`bl search web`、`bl dataset generate`、pipeline 文本步骤与 `bl managed-agent init` 模板改用 `qwen4-max`（原 `qwen3.8-max`）。沿用旧模型请显式指定 `qwen3.8-max`。
- [变更] **Token Plan 登录预设（不兼容变更）**：用 Token Plan Key 重新登录会把预设重写为 `qwen4-max` 与 `happywan` 视频默认（原 `happyhorse-1.1` 系列）。已保存 Profile 不重新登录则不变；沿用旧模型请登录后显式设置。

### 视频生成

- [修复] **旧参数选模**：未显式传 `--model` 时，`--file`、`--negative-prompt`、`--prompt-extend`、`--seed` 在 Profile 默认为 HappyWan 或 auto 时不再报错，改用 `wan3.0-video`；其他 Profile 默认仍优先。
- [修复] **空白 Profile 默认**：视频默认模型为空白时按未设置处理，回落默认选模，不再把空白值当模型 ID 提交。

### CLI 更新

- [变更] **更新源跟随 npm 配置**：版本检查与手动恢复命令改用 npm 配置的 registry（`npm_config_registry`、用户/全局 npmrc，未配置用官方源）。二进制发现仍走 CDN，未命中回退官方 npm。
- [变更] **撤回确认**：撤回仅由官方 npm 版本表确认，镜像同步滞后不再触发降级；安装目标须同时在镜像与官方发布。
- [变更] **官方不可达时的更新**：镜像发现新版但官方 npm 不可达时只提示、不自动安装，提示 details 带 `official_confirm_required: true`；`bl update` 不安装未确认目标（`status: unchanged`）。

### CLI 运行

- [修复] **Windows 退出崩溃**：部分 Windows Node 版本（23–26；24.20 / 26.7 起已修复）在联网请求后退出可能触发 libuv 断言崩溃。现在退出前先收尾网络句柄。

## [2.23.0] - 2026-12-15

### CLI 更新

- [变更] **`--to` 版本固定（不兼容变更）**：`bl update --to <version>` 现在会持续固定所选版本，直到下次不带 `--to` 的更新，而非仅生效一次。要恢复自动更新，运行不带 `--to` 的 `bl update`。
- [变更] **CI 和脚本中的自动更新（不兼容变更）**：普通命令在非交互运行（CI、管道、agent）中不再静默升级，保留已安装版本并仅提示。需要升级时显式运行 `bl update`。
- [变更] **更新结果校验**：`bl update` 成功退出也可能已回滚。检查 JSON `status`：`restored` 表示已恢复旧版（读 `version`），`unchanged` 表示未更新（原因见 `reason`）。
- [变更] **撤回版本与降级**：不带 `--to` 时，`bl update` 会把已撤回的版本替换为仍在发布的最新正式版，但保留仍在发布的更新安装（`status: unchanged`，`reason: ahead`）。
- [变更] **npm 安装来源**：npm 更新现在使用你配置的 npm registry，不再强制官方 registry。
- [修复] **Windows 更新**：PowerShell（`.ps1`）shim 现在通过 PowerShell 启动，失败的更新会恢复全部已发布的二进制。

### 微调

- [新增] **Qwen-Audio-TTS 训练**：`bl finetune audio create` 支持 `qwen-audio-3.0-tts-flash` 全参数 sft。数据集用 `oss://bucket/key` 挂载或文件 ID；`--validations`（仅 OSS 挂载、最多 100 条）下发为 `evaluation_datasets`；`--lm-epoch`（5–15）是唯一超参数。`--dry-run` 会估算训练费用。
- [新增] **TTS 数据集校验**：`bl dataset validate` 新增 `tts-eval` schema，并增强 `tts`：从 WAV 头估算时长、检查说话人一致性、对短于 1 秒的片段提示，以及每说话人 30 分钟最低时长门槛（qwen-audio-tts 报错，其余警告）。

### 鉴权

- [新增] **模型 Key 与业务空间地址自动获取**：保存控制台登录后，`bl` 首次调用模型会自动创建普通 API Key 存入 Profile，并为 HappyWan/Prime 等模型解析业务空间地址。显式 `--api-key`/`--base-url`/env 覆盖时不触发。
- [变更] **控制台登录创建 Key 的时机**：`bl auth login --console` 不再在登录时创建 API Key，改为首次调用模型时创建。需要立即拿到 Key 的脚本，请先运行一次模型命令，或用 `bl auth login --api-key` 导入。
- [修复] **控制台会话续期**：续期绑定已确认的 Profile，切换 Profile 或登出后延迟的续期不再把凭证写回错误 Profile，并保留地域路由。
- [修复] **V4 API Key 脱敏**：调试日志与个人记忆插件不再完整泄露 V4 格式 API Key，现在整段脱敏。

### Batch Chat

- [修复] **`--batch` 地址优先级**：`bl text chat --batch` 现在优先于 `DASHSCOPE_BASE_URL` 和 Profile 中的地址，路由到 Batch 主机。显式 `--base-url` 仍优先；国际站、Token Plan 与实时地址仍被拒绝。

## [2.22.0] - 2026-12-11

### 新增

- 使用 `bl memory library` 和 `bl memory rule` 管理应用记忆库和抽取规则。通过 `library get --statistics` 查看库内资源数量，通过 `bl memory entity list/get` 查找用户。删除规则时须同时指定 `--library-id` 和 `--project-id`。删除记忆库请使用百炼控制台。
- 使用 `bl memory sync --user-id <id>` 导入本地记忆，通过 `--file <path>` 或 `--dir <path>` 选择一个文件或目录。可先用 `--dry-run` 预览写入内容。默认直接保存正文，加 `--extract` 可从正文中抽取事实。每次执行都会重新提交所选输入。

### 变更

- Knowledge Agent 创建、更新和查询时，六个 `enable_*` 开关统一使用 JSON 布尔值。CLI 兼容配置文件中的旧字符串 `"true"` 和 `"false"`，读取历史配置时也会将其转为布尔值。`bl knowledge service list --status` 支持 `draft`、`deployed` 和 `edited`。原先使用 `--status deleted` 验证删除的脚本，请改为按 `--agent-id` 查询并确认结果为空。

### 修复

- `bl memory search` 将 `--top-k` 限定为 1 到 100 的整数，`--plan-version` 接受大小写不同的 `pro` 和 `lite`。
- 在类 Unix 系统上执行 `bl auth login --oauth --no-browser` 时，在隐藏输入的回调地址提示处按 Ctrl+Z 可取消登录并恢复终端。

## [2.21.0] - 2026-12-09

### 变更

- **视频默认模型（BREAKING）**。`bl video generate` 和 `bl video ref` 的文生视频、按帧生视频和参考生视频默认使用 HappyWan（`happywan`）。旧版 DashScope 公共域名不支持 HappyWan，CLI 会在上传或提交前报用法错误。请用 `--base-url` 指定与 API Key 地域一致的新业务空间域名。北京地域未配置 base URL 时可设置 `BAILIAN_WORKSPACE_ID`。使用 HappyWan 或 Prime 执行 `--async` 时，CLI 会随任务 ID 返回 `base_url` 和 `config`，查询或下载时将它们分别传给 `--base-url` 和 `--config`。旧脚本可通过 `--model wan3.0-video` 或在 Profile 中指定该模型继续使用万相 3.0。Token Plan 沿用原选模规则，未指定模型且使用万相专属参数时仍选万相 3.0。省略 `--duration` 时使用模型 API 默认值（HappyWan 为智能时长），不再固定 5 秒；HappyWan 的 `--duration` 必须是整数 `-1` 或 `2–45`。

### 修复

- **视频配置**。`--last-frame` 使用 Profile 的图生视频默认模型。`--duration` 帮助提示省略时由模型 API 决定默认值。配置页用占位文字显示默认值，保存时保留未设置字段的空值。
- **视频 dry-run / 配对 / 编辑入口**。`video generate` / `ref` / `edit` 的 `--dry-run` 不再上传本地素材；Data URI 会脱敏，Token Plan 本地图片预览为脱敏 Data URI（与真实内联发送一致）。多余的 `--image-voice` / `--video-voice` 会报用法错误而不再静默丢弃。`video edit` 接受 `happyhorse-1.0-video-edit` 与 `wan2.7-videoedit`，并拒绝 HappyWan 等生成类模型。Token Plan 允许显式 `--model happywan`，仍拒绝 HappyWan Prime 与旧版 DashScope 公共域名。`happywan-prime-us` 等地区型号复用 HappyWan 的时长校验与 `reference_audio` 组装。旧模型仍会省略 `--duration 0`，不会发送 `duration: 0`。

## [2.20.0] - 2026-12-08

### 新增

- 使用 `bl managed-agent usage summary` 查询工作空间、Agent 或会话的用量汇总，使用 `bl managed-agent usage trend` 查询工作空间或 Agent 的用量趋势。文本输出使用表格，JSON 输出包含完整结果。
- 使用 `bl managed-agent agent create --knowledge-application-id` 或 `agents.yaml` 中的 `agents.<key>.knowledge_application_id` 绑定已发布的知识检索服务。
- 使用 `bl managed-agent session create` 或 `bl managed-agent session run` 的 `--resource` 挂载百炼记忆库，也可以在 `agents.yaml` 中配置 Agent 的默认资源。

## [2.19.0] - 2026-12-07

### 变更

- **AEM 命令埋点**：将通过 Console 或 OAuth 验证的主账号 ID 写入 `uid`，用于跨设备统计账号 UV。原安装 UUID 改为写入 `device_id`。

## [2.18.2] - 2026-12-04

### 新增

- **`bl finetune mtu`**：端到端管理预付费模型训练单元（MTU）。`bl finetune mtu specs` 查询可购规格的容量、库存、支持模型与适配情况；`bl finetune mtu instances list` / `get` 查看持有实例与消耗，`bl finetune mtu usage records` / `total` / `summary` 按规格或实例汇报用量。`bl finetune mtu instances purchase` / `scale` / `renew` / `unsubscribe` 会产生真实计费订单——每个命令先输出计划并要求 `--yes` 确认（`--dry-run` 可只预览不下单）；`purchase --follow` 会轮询订单直至生效。

## [2.18.1] - 2026-12-04

### 修复

- **`bl usage freetier --all`**：启用自动停止且未指定 `--model` 时，仅针对有有效免费额度的模型，批量操作不再因无免费额度模型提前中断。
- **ParseX 帮助**：说明中不再提及预发业务空间域名，与公开 API 面一致。

## [2.18.0] - 2026-12-03

### 新增

- **`bl embedding create`**：创建文本或多模态向量（`--text` / `--image` / `--video`）。纯文本默认 `text-embedding-v4`，含媒体时默认 `qwen3-vl-embedding`；多模态融合用 `--fuse`，完整向量用 `--out` / `--output json`。
- **`bl rerank`**：对候选文档做文本或多模态重排序（默认 `qwen3-rerank`；另支持 `gte-rerank-v2`、`qwen3.7-text-rerank`、`qwen3-vl-rerank`）。文档可通过可重复的 `--document` 或 `--documents-file` 传入。
- **`bl text chat` 内置工具**：`--builtin-tool` 启用 Responses 工具（`web_search`、`web_extractor`、`code_interpreter`、`web_search_image`、`image_search`）；Chat 侧映射 `web_search` 与 `code_interpreter`。Responses 专用 `--image` 会把 `input_image` 挂到最后一条用户消息。
- **`bl vision describe` OCR 任务**：`--ocr-task` 切换到 DashScope 原生 OCR 接口，支持内置任务（`advanced_recognition`、`key_information_extraction`、`table_parsing`、`document_parsing`、`formula_recognition`、`text_recognition`、`multi_lan`）。OCR 默认模型为 `qwen-vl-ocr`；不带 `--ocr-task` 的普通描述行为不变。

### 变更

- **鉴权推荐**：欢迎横幅、恢复提示、配置 UI 与文档优先推荐 `bl auth login --oauth`。缺少模型 API Key 时仍引导 `--api-key` / `DASHSCOPE_API_KEY`（OAuth 不会发放推理密钥）；控制台浏览器登录保留为兼容备选。
- **`BAILIAN_PRE` 预发路由**：设置 `BAILIAN_PRE=1` 时，CLI 将已知的 DashScope、batch DashScope 与工作空间 MaaS 主机改写为预发对应域名，入口不再拦截命令；预发后端未就绪时按普通请求错误暴露。例外：`finetune rl` / `opd` 在 `BAILIAN_PRE` 下仍走沙箱 SDK 自带的线上管理面网关。

## [2.17.0] - 2026-12-03

### 新增

- **模型评测**：新增 `bl eval` 命令，覆盖评测对象、基线、评测维度、任务、基线任务、报告、用例、标注、分桶和排行榜。
- **评测数据集**：新增按 schema 的本地校验，以及 `bl dataset create` / `bl dataset publish` 生命周期命令；扩展数据集组筛选和版本状态轮询，支持完整评测工作流。

### 修复

- **评测任务安全**：校验合并后的配置与基线选择，按场景应用默认并发，并跨全部分页查找评测对象。
- **异步操作**：在途请求现在受超时与中断控制；失败或过期任务不再误报成功。
- **评测数据集处理**：修复空行附近的采样校验，检查未采样记录的媒体引用，按目录匹配媒体路径，并避免同步将大型上传文件读入内存。

## [2.16.0] - 2026-12-02

> 阿里云 OAuth 登录：`bl auth login --oauth` 通过浏览器授权换取自动续期的控制台会话。

### 新增

- **阿里云 OAuth 登录**：`bl auth login --oauth` 使用阿里云账号登录（默认中国站；国际站使用 `--console-site international`），控制台会话与 OpenAPI 凭证自动续期。OAuth 凭证与 API Key、控制台、AK/SK 凭证可共存。
  - `--no-browser` 打印授权地址供其它设备授权，粘贴完整回调 URL 即可完成登录，不监听本地端口。

### 变更

- **`bl auth generate-access-token`**：AK/SK 参数改为可选——命令复用已保存的 OpenAPI 凭证（含 OAuth 托管会话）；仅在未保存凭证时才需要 `--access-key-id` / `--access-key-secret`。
- **`bl auth status`**：展示阿里云 OAuth 会话与 OAuth 托管的控制台/OpenAPI 凭证。

### 修复

- **Token Plan 国际站路由**：`bl token-plan` 命令识别国际站 Model Studio 端点（`modelstudio.ap-southeast-1.aliyuncs.com`），正确路由到 intl OpenAPI 主机，不再因区域预设误判。

## [2.15.1] - 2026-12-02

### 新增

- **`bl deploy price`**：新增控制台专属部署询价命令，覆盖六种计费方案——`lora` / `cu` / `ptu` 按目录单价、`tpm-mu` / `mu` 按预付费或后付费订单询价、`ptu-v2` 按控制台预置吞吐订单询价（kTPM ×1000，含预付费按天与 8 小时时段）。参数与控制台创建页表单对齐，出价、配额约束与错误门控均与控制台一致。
- **`bl finetune price` 训练单元（MTU）计费**：`--mtu-spec-code` 改为按训练单元后付费询价（`--unit-count`、`--duration-hours`，单价为每单元每小时）；此模式下不再需要 `--datasets`。
- **`bl finetune price` 视觉与混训估价参数**：新增 `--max-pixels`、`--max-steps`、`--max-token-length` 与 `--mixed-strategy code:ratio,...`，使估价与计划创建任务参数一致。图片模型（wan2.7-image\*）与训练轮数无关；服务端无法预估某配置时，费用字段省略，以实际账单为准。

### 变更

- **精调费用兜底价**：模型目录缺少 "ft" 价格时（如 CosyVoice），`bl finetune fee` / `get` / `watch` 回退到控制台单价计算，不再直接省略费用。
- **MTU 计费任务**：`bl finetune watch` / `get` 对 MTU 计费任务不再按 token 估算费用（其费用按训练单元计，按 token 单价相乘会得出误导结果）。

## [2.15.0] - 2026-12-01

### 新增

- 使用 `bl connector tools --query` 查找工作空间中的连接器工具和已授权账号。用 `bl connector schema` 查看所选工具的入参，再用 `bl connector call` 在所选账号上执行该工具。

## [2.14.1] - 2026-12-01

### 新增

- **超参来源**：`bl finetune <modality> create` 输出新增 `parameter_sources`，逐个超参标明取值来源：用户指定、参数配置默认值或推荐值、训练选项默认值、训练 Profile 默认值。
- **`bl finetune price` 估价参数**：新增 `--batch-size` 与 `--max-length`，使估价与计划创建任务参数一致；结果新增估价所用的 `hyper_parameters`。

### 变更

- **数据集上传上限**：文本、CPT、decision、TTS 微调数据集上限改为 300 MB（原 200 MB）；图像、视频 ZIP 改为 1 GB（原 2 GB），与官方上传规则对齐。未传 `--schema` 时，从 ZIP 内第一条 `data.jsonl` 记录识别内容，图像、视频 ZIP 自动采用 1 GB；识别失败时请传 `--schema image|video`。适用于 `bl dataset upload` 与 `bl dataset validate`。
- **`batch_size` 2 的幂校验**：参数配置声明为整数输入时，`bl finetune text create` 会拒绝不是正的 2 的幂的 `batch_size`。
- **RL `max_prompt_length`**：`bl finetune rl run` 在合并 YAML 与 `--hp` 后校验 `max_prompt_length >= max_length` 并拒绝；`--dry-run` 同样生效。
- **Console 工作空间提示**：`--workspace-id` 未匹配到可访问工作空间时，错误提示会列出请求的 ID、命中数量及最多 10 个可访问的工作空间 ID。

### 修复

- **数据集上传报错**：服务端返回 `failed_uploads` 时，`bl dataset upload` 会报出被拒文件、服务端错误码与被拒数量；未返回文件 ID 时列出响应字段结构。超限报错给出精确的文件大小与上限；不支持的格式会带出文件名。

## [2.14.0] - 2026-11-27

### 新增

- `bl mcp get` 可查看 MCP 服务详情。自定义服务支持创建、更新和删除，官方及自定义服务支持批量启停。使用 `bl mcp tool search`、`list` 和 `call` 可通过 OpenAPI 搜索、列出和调用工具。
- `bl skill search` 可搜索官方 Skill 和工作空间的私有 Skill。用 `--code` 指定云端 Skill，用 `--name` 指定公共 OSS Skill。安装时可选择 Agent 和用户或项目范围。云端 Skill 支持固定版本、预览更新差异和离线移除本地安装。

### 变更

- `bl mcp list` 改用普通百炼 API Key，结果包含本地 Agent 注册信息。**(BREAKING)**
- `bl skill list` 和 `bl skill update` 默认使用云端目录。原有 OSS 脚本请分别改用 `bl skill list --source oss` 和 `bl skill update --all`。**(BREAKING)**
- `bl mcp connect` 和 `bl skill add` 默认会开通所需的未启用 MCP 服务，可能产生费用。可用 `--dry-run` 预览。跳过自动开通时，连接 MCP 服务用 `--and-activate=false`，安装 Skill 用 `--with-mcp false`。

### 修复

- `bl mcp tools` 现在会读取后续分页，工具较多时也能列出完整清单。

## [2.13.0] - 2026-11-27

### 新增

- **`bl finetune preset-datasets`**：新增命令，查询指定基础模型与训练类型下可混入训练的预置数据集（`--base-model`、`--training-type`、可选 `--model-version`）。结果原样保留服务端字段（`dataset_code`、`dataset_title`、`dataset_desc`）；结果为空属于成功。
- **混合训练**：`bl finetune text create` 新增 `--augmentation-types`（预置数据集编码，按小写下发）与 `--augmentation-ratio`（按位置对应每种数据集的混合倍率，范围 0.0～2.0，两者必须同时提供）。传入 `--augmentation-types` 即开启数据增强。
- **OSS 挂数据集**：`bl finetune text create` 的 `--datasets` / `--validations` 支持 `oss://<bucket>/<object key>` 条目，由服务端原地读取，不做本地校验、不上传，并跳过样本数预检。`--oss-region` 指定 Bucket 所在地域（默认 `cn-beijing`），原样下发。
- **OpenAPI AccessKey 浏览器引导**：`bl auth login --open-api` 在未提供 `--access-key-id` / `--access-key-secret` 时打开控制台 AccessKey 配置页（或配合 `--no-browser` 只打印地址），并给出可粘贴的后续命令；同时提供两个 key 参数时仍按原逻辑校验并保存。`bl auth status` 在缺少 OpenAPI 凭证时会指向同一引导入口。

### 变更

- **`bl finetune train-options` 未知模型（BREAKING）**：目录中找不到且无动态选项的模型，原先会成功返回 `training_options: null`；现在以用法退出码 `2` 结束，stdout 为空。
- **`bl finetune train-options` 的 status**：成功结果新增 `status`，说明 `training_options` 为 null 的原因：`configured`、`not_configured`（已在目录中确认、无动态选项）、`unverified`（目录查询失败）。

### 修复

- **必填超参数**：`bl finetune text create` 未指定 `n_epochs`、`batch_size` 或 `max_length` 时，按模型参数配置中的默认值补齐；创建任务接口在缺少这三项时会拒绝任务。
- **命令输出刷盘**：进程退出前会完整刷完 stdout/stderr，管道或重定向读取较慢时不再截断输出。
- **OpenAPI 引导后续命令**：粘贴用的 `bl auth login --open-api ...` 会保留所选 `--console-site` 与 `--config`；系统打开浏览器过慢时改为报告未能确认，而不再误报为失败。

## [2.12.0] - 2026-11-25

### 新增

- **视频口型驱动**：新增 `bl video retalk`，根据驱动音频生成人像口型视频（固定模型 `videoretalk`，仅北京）。需提供 `--video` 与 `--audio`（URL 或本地路径）；多人输入可选 `--ref-image` / `--face-threshold`；音频长于视频时可使用 `--video-extension`。
- **视频风格转换**：新增 `bl video style`，按 8 种预设风格转换视频（固定模型 `video-style-transform`，仅北京），通过 `--style` `0`–`7` 指定；输入为公网视频 URL；可选 `--fps`、`--animate-emotion`、`--min-len`、`--super-resolution`。基于提示词的编辑仍使用 `bl video edit`。

### 变更

- **默认 TTS 模型**：`bl speech synthesize` 与 Profile `default_speech_model` 的默认值改为 `qwen-audio-3.1-tts-flash`（原 `cosyvoice-v3-flash`）。音色 ID 仍与模型绑定；CosyVoice 音色需显式指定 `--model cosyvoice-v3-flash`。

## [2.11.2] - 2026-11-24

### 新增

- **决策模型精调流水线**：决策模型的数据准备与训练全链路。
  - `bl dataset generate` 依据 `workload.json` 业务配置合成带标注的决策训练样本。
  - `bl dataset split` 将已标注 JSONL 切分为训练集与评估集。
  - `bl finetune decision create` 提交决策模型精调（LoRA / efficient_sft）；`bl dataset validate` 支持决策样本格式校验。
- **`bl finetune train-options`**：新命令，从控制台查询模型的动态训练选项（选项定义、默认值、合法组合）。`training_options: null` 表示该模型无需训练选项。`--training-type` 默认 `sft`。
- **文本精调训练选项 flag**：`bl finetune text create` 新增 `--modality` 与 `--reasoning-mode`，适用于配置了动态训练选项的模型（如 modality 固定 vision 的模型）。

### 变更

- **精调参数预检**：`bl finetune params` 与 `bl finetune text create` 在控制台登录态可用时会调用一次动态训练选项接口——自动补齐选项默认值，并在提交前本地拦截非法取值或组合；无登录态时降级为 warning 并原样透传服务端。`finetune params` 的 JSON 输出新增 `precheck` 字段说明预检是否执行。

## [2.11.1] - 2026-11-24

### 修复

- **符号链接下载目标**：文件下载会穿过符号链接写入真实文件，并保留链接本身，而不再把链接替换成普通文件。
- **语音生成下载失败恢复**：`bl speech generate` 在音频已生成成功但落盘失败时，错误提示会带上可重新下载的地址，无需重新生成。

## [2.11.0] - 2026-11-24

### 新增

- **语音音色命令组**：新增 `bl speech voice` 组，管理自定义音色注册。
  - `bl speech voice clone` 用参考音频克隆音色。CosyVoice / Qwen-Audio 目标走 `voice-enrollment`，后续用 `bl speech synthesize --model <同一 target-model> --voice <id>`；Omni 目标（`qwen3.5-omni-flash` / `qwen3.5-omni-plus`，允许带日期后缀）走 `qwen-voice-enrollment`，后续用 `bl omni --model <同一 target-model> --voice <id>`；Realtime（`*-realtime`）目标在创建时会被拒绝。
  - `bl speech voice design` 用文字描述生成 CosyVoice / Qwen-Audio 音色并本地保存一次性预览；正式试听仍用 `bl speech synthesize`。不支持 Omni 目标。
  - `bl speech voice list` / `get` / `update` / `delete` / `preview` 管理已注册音色（`update` / `preview` / `get` 适用于 CosyVoice / Qwen-Audio；Omni 仅支持 clone / list / delete）。
- **语音内容生成**：新增 `bl speech generate`，通过 `--text-prompt` 与可选的 `@voice1`…`@voice3` 参考音频（`--audio`，仅 WAV/MP3/OGG Opus）生成播客/对话类音频；默认北京 MaaS 端点需要 Workspace ID；不接受系统音色或已克隆 `voice` ID。
- **Qwen-MT 翻译命令**：新增文本、图片排版与多模态文件翻译入口。
  - `bl text translate` 用 Qwen-MT（`qwen-mt-flash` / `plus` / `lite`）翻译文本，支持 `--term` 术语对与可选流式输出。
  - `bl image translate` 翻译图片内文字并尽量保留排版（默认 `qwen-mt-image`，可选 `qwen-mt-image-2.0`），支持等待完成或 `--async`。
  - `bl omni translate` 用 Qwen-MT-Uni（`qwen-mt-uni`）翻译文档、图片或音频文件，支持术语表 / 敏感词等选项，以及等待完成或 `--async`。
- **全局 `--biz-from` 参数**：所有命令支持 `--biz-from <source>`，调用方（skill/agent/产品）可声明业务来源，便于按来源统计命令调用（如 `flow-agent`）的 PV/UV。

### 修复

- **CLI npm 更新**：`bl update` 与自动更新改为从官方 npm registry 安装，与版本检测使用同一来源，从而避免因用户配置的镜像同步滞后而将未实际升级的安装结果报告为更新成功。

## [2.10.5] - 2026-11-23

### 新增

- **模型路由命令组**：新增 `bl deploy router` 组，管理后付费模型路由（`plan=mr`）。
  - `bl deploy router versions` 分页列出可用路由版本、支持策略与候选模型。
  - `bl deploy router create` 通过 `--name`、`--route-version`、`--strategy`（`EFFECT_FIRST` / `COST_FIRST`）与 `--candidates` 创建路由；创建后立即进入 RUNNING 状态，遵循试运行 → 确认 → `--yes` 闸门。
  - `bl deploy router list` / `get` 查询路由；`get` 会校验部署为 `plan=mr`。
  - `bl deploy router update` 更新 RUNNING 路由的指定配置项并保留未提供字段；`--candidates` 会替换整个候选模型列表。
  - `bl deploy router delete` 确认后永久删除路由；RUNNING 路由无需先停机。
- **容量自动续费**：新增 `bl deploy capacity auto-renew enable` / `disable`，通过 `--cycle Day` 与 `--auto-renewal-duration` 开启或关闭单个预付费容量实例的自动续费。两者均为高风险计费操作，支持试运行预览与实例能力预检；8 小时闲时实例不支持。
- **8 小时闲时容量**：`bl deploy capacity create` 与 `bl deploy text create --plan ptu` 支持通过 `--pricing-cycle Hour --duration 8 --auto-renewal false` 购买预付费 8 小时闲时窗口；PTU 还须显式指定 `--service-tier ptu_default`。售卖时段（北京时间 22:00–24:00）与模型支持由服务端校验。闲时实例不可变配、续订、自动续费、释放或退订，到期自动失效。

### 变更

- **PTU 思考输出容量**：`bl deploy text create --thinking-output-tpm` 不再在本地对 PTU 直接拒绝；是否支持由模型决定并由服务端校验。
- **部署删除**：`bl deploy delete` 识别模型路由（`plan=mr`），允许 RUNNING 路由无需停机即可删除。

## [2.10.4] - 2026-11-20

### 新增

- **RL 训练命令组**：新增 `bl finetune rl` 组，覆盖百炼强化学习训练的端到端链路。
  - `bl finetune rl authorize` 检查准入白名单、服务关联角色与业务开通状态；绝不自动创建角色，角色缺失时中止并给出双语手动授权指引。`--authorize` 开通 RL 训练模式（高风险，需 `--yes`）。
  - `bl finetune rl run` 通过 flag 或 YAML 规格提交训练任务，并打包 Rollout/Reward 函数代码；提交在托管的 OS 沙箱 Python 运行时内执行（仅 macOS/Linux）。创建任务消耗计费的 MTU 算力，遵循试运行 → 显式确认 → `--yes` 闸门；`--watch` 轮询至终态，超时不会取消云端任务。
  - `bl finetune rl get` / `list` / `watch` / `logs` / `cancel` / `delete` 经共享的 fine-tunes 后端管理任务；`get` 原样返回完整 OpenAPI 响应（含数据集与 MTU 规格/容量）。
- **OPD 蒸馏命令组**：新增 `bl finetune opd` 组，使用平台登记的教师模型进行纯模型在线蒸馏（`pg_opd`）。
  - `bl finetune opd authorize` / `run` / `params` / `get` / `watch` / `logs` / `cancel` / `delete`；`run` 在计费提交前可用 `--dry-run` 预览任务规格，`params` 查询学生基座模型支持的超参数。
- **托管运行时命令**：新增 `bl finetune runtime prepare` / `doctor` / `clean`，管理 RL/OPD 沙箱运行时。
  - `prepare` 按受审查的多源清单下载固定版本 CPython + dashscope 运行时，逐源 SHA256 校验并带镜像回退，缓存后长期复用；受限地区可设 `BAILIAN_RL_PYTHON_MIRROR` / `BAILIAN_RL_PIP_INDEX_URL`，`BAILIAN_RL_RUNTIME` 可复用本机开发态运行时。
  - `doctor` 验证沙箱隔离（凭据禁读、home 重定向、SDK 导入、代理出口管控），并以增强项探测宿主出站网络可达性：阻断网络的 agent 沙箱会收到降级提示与指引，而不是在提交中途失败。
  - `clean` 回收孤儿任务目录与旧版本运行时，支持 `--dry-run` 预览；绝不触碰当前基线运行时。
- **沙箱网络拒绝提示**：连接级网络拒绝（`EPERM` / `EACCES` / `ENETUNREACH` / `EHOSTUNREACH`）现在给出双语提示，说明执行环境（如 AI agent 沙箱）可能阻断出站网络，并引导放行网络、改在普通终端执行或设置 `HTTPS_PROXY`；运行时下载失败也会携带底层 errno。

### 变更

- **代理环境变量**：大写变量未设置时，小写 `http_proxy` / `https_proxy` / `no_proxy` 现在作为兜底生效；大写仍优先。

## [2.10.3] - 2026-11-18

### 修复

- **工作空间列表**：`bl workspace list` 现在返回全部可访问的业务空间，不再只返回网关默认的第一页（10 个）。遥测、告警、日志、数据集、文件与部署命令使用的控制台工作空间解析同样覆盖第一页之外的空间。

## [2.10.2] - 2026-11-17

### 变更

- **遥测服务关联角色**：`bl monitor delivery enable` 与 `bl log audit/inference enable` 不再自动创建服务关联角色，改为检查角色状态，缺失时以双语指引中止并指向模型可观测文档，避免静默授予跨服务权限。

## [2.10.1] - 2026-11-13

### 修复

- **输出格式**：`--output` 仅接受 `text` 或 `json`，其他取值会在命令执行前被拒绝。
- **免费额度试运行**：`bl usage free` 与 `bl usage freetier` 在针对全部模型、且尚未解析出模型列表时，试运行结果会标明范围为全部模型且尚未解析，避免被当成已经确定的模型集合。
- **API Key 登录**：密钥校验改为遵循已配置的请求超时，不再在固定的短时限处中断。

## [2.10.0] - 2026-11-13

### 新增

- **flow-agent 命令组**：新增 `bl flow-agent` 组，通过控制台网关管理百炼应用。
  - `bl flow-agent create` / `get` / `update` / `publish` / `delete` / `copy` / `versions`：管理智能体（app-control 2.0）与工作流；`delete` 为高风险操作，需 `--yes`。
  - `bl flow-agent workflow get` / `save` / `publish` / `export`：管理工作流画布；`save` 整幅替换草稿并带乐观锁版本，`publish` 按控制台编辑器逻辑规范化触发器。
  - 智能体配置更新先读取当前草稿，再合并 `--model` / `--instructions` / `--config-json` / `--config-file`。
  - `bl flow-agent list --type workflow` 按控制台排除法列出工作流。

### 已弃用

- **app 组**：`bl app call` / `bl app list` 已废弃，请改用 `bl flow-agent call` / `bl flow-agent list`，将在未来版本移除。2.9.0 引入的应用控制面命令现仅位于 `bl flow-agent` 下。

## [2.9.0] - 2026-11-12

### 新增

- **应用控制面命令**：通过控制台网关在命令行管理百炼应用。
  - `bl app create` / `get` / `update` / `publish` / `delete` / `copy` / `versions`：管理智能体（app-control 2.0）与工作流；`delete` 为高风险操作，需 `--yes`。
  - `bl app workflow get` / `save` / `publish` / `export`：管理工作流画布；`save` 整幅替换草稿并带乐观锁版本，`publish` 按控制台编辑器逻辑规范化触发器。
  - 智能体配置更新先读取当前草稿，再合并 `--model` / `--instructions` / `--config-json` / `--config-file`。
- **应用列表筛选**：`bl app list --type workflow` 按控制台排除法列出工作流。

### 变更

- **Omni 默认模型**：`bl omni` 默认模型改为 `qwen3.8-omni-flash`（原 `qwen3.5-omni-plus`）。

### 修复

- **免费额度模型操作**：收紧确认闸门与错误处理；恢复操作保持在确认闸门之后。
- **恢复提示**：API Key 回退后保留显式 `--config` 配置 profile，并为命名 profile 追加 `--config` 提示。

### 内部

- **遥测身份**：以持久化的匿名 uid 替代匿名 device_id，采用原子发布（临时文件+重命名），避免短写与陈旧锁竞争。

## [2.8.6] - 2026-11-12

### 新增

- **Console 数据集查询**：新增 `bl dataset groups`，支持分页和名称筛选；新增 `bl dataset version`，通过 `--dataset-group-id` 列出组内版本，或通过 `--dataset-id` 查询单版本详情，可选 `--include-status` 补充状态。
- **Console 文件地址解析**：新增 `bl file url --file-key`，将 Console 文件键解析为下载 URL，不自动下载文件。
- **Console 部署查询**：新增 `bl deploy instances`，支持分页、关键词和模型服务 ID 筛选。原有 API Key 域的 `dataset list/get` 与 `deploy list` 保持不变。

### 修复

- **Console 响应处理**：正确解析嵌套成功与失败响应，保留服务端错误消息、错误码及请求 ID，避免将有效工作空间列表误判为空。
- **工作空间参数校验**：拒绝显式传入空白 `--workspace-id`，避免静默回退到其他已配置工作空间。

## [2.8.5] - 2026-11-10

### 修复

- **精调任务创建**：上传前查询权威超参配置，只校验用户显式覆盖且有明确约束的参数；查询或校验失败时不上传数据、不提交任务，未指定参数不再由本地填充或裁剪。
- **部署删除**：显式部署计划优先于残留的 PTU 特征字段；无法可靠判断计划类型时拒绝提交删除请求。
- **思考模式控制**：`bl text chat` 支持 `--enable-thinking=false`，同时保持省略参数和裸参数的原有行为；关闭思考时不再发送 `thinking_budget`。
- **模型调用示例**：仅返回精确匹配型号的示例代码，不再回退到同系列其他型号。
- **数据集上传帮助**：删除不受支持的 `evaluation` purpose 示例，默认值仍为 `fine-tune`。

## [2.8.4] - 2026-11-06

### 新增

- **精调训练参数查询**：新增 `bl finetune params` 命令，查询基础模型的训练超参配置，支持 `--training-type`、`--param-type`、`--mtu-spec-code` 筛选及 `--modality` / `--reasoning-mode` 动态训练选项。
- **精调训练指标查询**：新增 `bl finetune metrics` 命令，查询微调任务的训练指标，支持 `--page` / `--page-size` 显式分页。

## [2.8.3] - 2026-11-06

### 新增

- **模型联网搜索**：`bl search web` 新增模型搜索模式（`--mode model`），并改为默认实现。
- **对话内置联网搜索**：`bl text chat` 新增 `enable_search` 参数，支持内置联网搜索。

### 变更

- **Profile 凭证**：Profile 可按搜索模式（`model` / `mcp`）声明凭证，切换搜索模式时自动选择对应 Profile 凭证。

## [2.8.2] - 2026-11-04

### 内部维护

- 完善 CLI 使用统计。

## [2.8.1] - 2026-11-04

### 新增

- **Linux ARM64 二进制**：新增 Linux ARM64 安装包（glibc），支持独立安装和二进制更新。

### 修复

- **图片结果**：完整保留异步并发图片生成和编辑任务返回的全部图片，兼容不同任务使用不同响应格式的情况。
- **流式对话**：修复 Chat Completions 提前断流被误判成功的问题，结构化输出保留完整 `tool_calls` 并返回 `finish_reason`。
- **CLI 退出**：避免待发送的遥测请求拖延退出，并在遥测初始化失败时保留已排队事件。

## [2.8.0] - 2026-11-03

### 新增

- **Aliyun CLI 接入**：支持通过 `aliyun bl` 调用，帮助、示例、操作指引和结构化命令适配对应入口。
- **AK/SK 鉴权**：支持 `BAILIAN_ACCESS_KEY_ID`、`BAILIAN_ACCESS_KEY_SECRET` 和可选的 `BAILIAN_SECURITY_TOKEN`；Console token 缺失或过期时，可通过 AK/SK 自动获取。
- **自定义模型导入**：新增 `bl cmodel base-models/import/get/list/watch/delete`，支持从 OSS 导入自定义模型、查询可导入基础模型、跟踪导入任务，以及查询或删除已导入模型；导入 API 当前仅北京地域开放。

### 变更

- **命令输出**：JSON 模式返回完整业务结果，警告、诊断和错误以 JSONL 单独写入 stderr，方便脚本和 Agent 处理。
- **quiet 模式**：只隐藏进度和过程提示，保留完整结果、警告及错误；支持 `DASHSCOPE_QUIET=1`。原先依赖 quiet 提取 ID、路径或回答的脚本，需改为读取 JSON 字段。
- **凭证优先级**：AK/SK 按“命令参数 → 百炼环境变量 → 百炼配置 → 阿里云环境变量”解析。
- **模型推荐**：关闭推荐过程中的思考模式，`--no-thinking` 保持兼容。
- **输出模式校验**：交互式登录、本地 UI、Pipeline 事件流和语音流式输出明确各自支持的格式，避免产生混合输出；原生交互模式与 Pipeline JSONL 事件使用 text 输出，语音流式 JSON 输出需指定 `--out`。

### 修复

- **语音识别**：JSON 输出保留完整响应和转写结果，空转写结果仍返回任务信息。
- **Managed Agent 警告**：quiet 和 JSON 模式下保留 SDK 警告。
- **更新提示**：使用缓存结果时仍能显示可升级通知。
- **错误诊断**：避免重复错误信息，完善模型推荐和精调费用查询的请求诊断。

## [2.7.2] - 2026-10-30

### 新增

- **AIGC 命令新增 auto 模式**：`bl image generate` / `bl image edit` / `bl video generate` / `bl speech synthesize` / `bl speech recognize` 新增 `--model auto` 通过百炼自研 MCP 实现 AIGC 模型自动路由。

### 变更

- **MCP 客户端迁移**：自研 SSE MCP 客户端替换为官方 MCP SDK。

## [2.7.1] - 2026-10-29

### 修复

- **Token Plan 配额查询**：支持展示接口返回的全部配额窗口，JSON 输出新增 `hasQuotaData`，用于区分无配额数据与正常结果。

## [2.7.0] - 2026-10-29

### 新增

- **ParseX 解析**：新增 `bl parsex parse submit/result`，支持文档及音视频解析、结果查询和 Markdown 输出。
- **ParseX 字段抽取**：新增 `bl parsex extract submit/result`，支持按 JSON Schema 从文档或已有解析结果中抽取字段，并返回原文引用。
- **配置来源诊断**：`bl config show` 展示 API Key 与 Base URL 的生效来源，请求使用的两者来自不同配置源时给出提示。

### 修复

- **工作空间 API Key 登录**：修复 `bl auth login` 在 MaaS Endpoint 上拒绝有效工作空间 API Key 的问题。
- **登录校验错误**：API Key 校验保留服务端及网络错误，避免将所有失败统一报告为 Key 无效。

## [2.6.2] - 2026-10-28

### 变更

- **遥测默认输出（BREAKING）**：`bl alert`、`bl monitor` 和 `bl log` 的业务结果统一默认 JSON，即使 Profile 配置为 text。依赖文本输出的脚本需显式传入 `--output text` 或设置 `DASHSCOPE_OUTPUT=text`。

### 修复

- **工作空间身份**：遥测命令根据选定空间自动解析 Console 身份，预检、业务请求、异步轮询及后续请求使用同一身份，修复 `--workspace-id` 过滤失效及跨空间结果异常；不修改已保存配置。
- **审计日志解析**：规范化时间、模型、请求 ID、工作空间及用量字段，修复缺失字段、NaN 时间及异常计数展示；拒绝空间不匹配的审计结果。
- **日志计数**：`log audit count` 和 `log inference count` 分别采用对应列表接口的 `totalCount`，修复列表非空而计数为 0 的问题，不遍历分页或获取完整日志内容。
- **推理计数过滤与完成判定**：保留多模型、多 API Key 过滤，去重后按单值组合查询并汇总；支持异步轮询，仅全部成功后输出，空过滤、无效计数及累计溢出明确报错。
- **Dry-run 预览**：展示工作空间身份解析计划和实际计数请求组合，不发送业务请求。

## [2.6.1] - 2026-10-28

### 新增

- **异步批量推理**：新增 `bl batch convert/create/list/get/cancel/download`，支持 CSV 转 JSONL、创建 Chat/Embedding 批量任务、跟踪进度、取消任务及下载结果和错误文件，可选导出 CSV。
- **同步 Batch Chat**：`bl text chat --batch` 支持单次非流式请求，与异步文件批量任务分开使用；支持 60–3600 秒请求超时。
- **模型推荐参数**：`bl advisor recommend` 新增 `--top`、`--model`、`--no-agent`、`--trace`、`--think` 和 `--no-thinking`。

### 变更

- **模型推荐**：升级意图分析、路由、候选召回、评分及排序流程；交互终端支持 Agent 澄清与多步骤推荐，推荐结果保留原有 JSON 主结构。

### 已移除

- **Advisor 库接口（BREAKING）**：移除旧推荐流程导出，包括 `getModels`、`recallCandidates`、`recallSemantic` 和 `rankModels`。库调用方需适配新的推荐引擎接口；旧类型通过 `LegacyIntentProfile`、`LegacyModelProfile` 和 `LegacyRecommendResult` 导出。

### 修复

- **临时文件上传**：根据当前模型 Endpoint 选择上传服务，修复新加坡地域及 Prime 视频上传误用北京地址的问题；官方临时上传仅支持北京和新加坡，不支持的地域及 Token Plan 明确报错，显式自定义上传代理不再因 Key 类型被提前拒绝。
- **Node 26 兼容**：修复 fetch 与 dispatcher 不兼容及代理初始化问题，覆盖模型请求、控制台请求、文件上传和下载。
- **API 错误透传**：正确识别嵌套业务错误，保留非 JSON 错误正文及请求 ID，避免将错误响应作为成功结果。

## [2.6.0] - 2026-10-27

### 新增

- **知识库初始化**：新增 `knowledge init`，串联样例上传、建库、检索服务创建及首次检索验证，支持恢复和资源复用。
- **目录同步与文件导入**：新增 `knowledge doc sync` 和 `knowledge doc import`，支持同步本地目录及导入已有文件。
- **多媒体知识库**：支持音视频知识库、解析配置、流式上传、纯图片检索及在线检索过滤配置。
- **Agent 能力发现**：新增 `--introspect` 结构化命令说明和 `bailian-knowledge` Skill；Knowledge Studio CLI 同步提供对应能力。

### 变更

- **知识库问答输出**：结构化输出区分最终答案、阶段、工具、来源和用量；quiet 模式仅输出最终答案。
- **建库提示**：补充计费说明、资源记录与清理指引。

### 修复

- 拒绝知识库命令中的空白必填参数。
- 切片批量删除失败时，明确报告已完成批次、结果未确认批次及未执行部分。

## [2.5.1] - 2026-10-23

### 新增

- **控制台登录**：支持 `--no-browser` 手动打开登录地址，以及 `--token-stdin` 从标准输入导入并校验控制台凭证。
- **Agent 调用标识**：支持声明 Agent 来源、Skill 名称和版本；未声明来源记为未知。

### 修复

- **登录完成判定**：修复浏览器快速回调时的登录状态处理，未收到凭证时明确报告超时。
- **凭证刷新**：修复控制台凭证刷新的地域选择，刷新后验证请求成功再保存凭证。

## [2.5.0] - 2026-10-20

### 新增

- **Memory 管理** —— 新增节点详情、Skill记忆导出，以及画像模板列表、详情、更新和删除；支持按规则召回、pro/lite检索、技能元数据和仅画像抽取。
- **个人记忆 Skill** —— 新增 `bailian-memory`，支持经用户授权的个人记忆、召回和画像流程。
- **DeepSeek Harness 集成** —— 新增个人记忆插件，提供自动召回、异步整理和记住/遗忘工具；知识库插件适配dsh 0.2.1设置体系与隔离的管理凭据。

### 变更

- **Memory CLI 迁移（BREAKING）** —— Memory命令改用Workspace专属端点。配置 `--workspace-id`、`BAILIAN_WORKSPACE_ID` 或 `workspace_id`；在支持记忆库参数的命令中将 `--memory-library-id` 替换为 `--library-id`。`memory update` 和 `memory delete` 移除 `--user-id`；确认删除节点时需传 `--yes`。
- **记忆写入（BREAKING）** —— `memory add` 改为提交异步抽取，默认最多等待120秒。仅提交可使用 `--wait 0`；JSON调用方需适配 `event_id`、`events`，提交回执不等于抽取完成。
- **统一发布** —— CLI、Knowledge Studio CLI和两个dsh插件共用版本与发布流程；dsh知识库插件从独立0.1.x版本系列迁至2.5.0。

### 已移除

- **旧知识库检索（BREAKING）** —— 移除 `bl knowledge retrieve`、`kscli retrieve` 和 `knowledgeRetrieve` 命令导出。迁移至 `bl knowledge search` 或 `kscli search`，使用检索服务的 `--agent-id`；旧的index参数不能直接照搬。
- **旧Memory库接口（BREAKING）** —— 导出类型 `MemoryAddResponse` 替换为 `MemoryAddAsyncResponse`；库调用方需适配更新后的异步请求/响应契约。

### 修复

- **记忆完成判定与输入校验** —— 空事件列表或缺少事件ID不再误报完成；轮询遵守超时预算，部分失败返回非零退出码，非法JSON元素和属性类型在请求前拒绝。
- **检索说明** —— 明确 `--min-score` 默认0.3且仅对pro生效，lite不按该阈值过滤。

### 安全

- **Workspace端点** —— 拒绝可能改变请求目标主机的Workspace标识，防止凭据被发送到非预期主机。

## [2.4.0] - 2026-10-19

### 新增

- **Managed Agent 记忆管理** —— 支持管理 Memory Store、记忆内容和历史版本，并将记忆挂载到 Session。
- **工作空间 Webhook** —— 支持管理和测试 Webhook、重置签名密钥及查询投递事件。
- **Agent 资源绑定** —— 创建 Agent 时可通过 `--environment`、`--vault` 和 `--mcp` 绑定默认 Environment、Vault 及 MCP 市场服务。
- **运行时环境变量** —— 创建 Session、运行 Session 和创建 Deployment 时可重复传入 `--environment_variables KEY=VALUE`。

## [2.3.3] - 2026-10-19

### 修复

- **二进制 CLI 请求** —— 修复二进制 CLI 的模型 API 请求失败问题，包括语音和视频生成。
- **请求超时** —— 修复核心 API 长请求在配置的 `--timeout` 之前提前超时的问题；补充流式响应空闲保护，并在流结束时释放连接。
- **Windows 控制台登录** —— 修复 Windows 打开浏览器时控制台登录链接的查询参数丢失问题。
- **登录提示** —— 控制台登录后或执行 `bl auth status` 时，若未配置模型 API Key，会明确提示模型调用仍需配置 Key，并给出配置命令。

## [2.3.2] - 2026-10-16

### 修复

- **CLI 更新** —— `bl update` 在升级失败或无法获取最新版本时返回非零退出码，便于脚本和 Agent 正确识别失败。

## [2.3.1] - 2026-10-16

### 修复

- **请求超时** —— 设置超过 300 秒的请求超时时间后，不再被默认的响应头超时提前中断。

## [2.3.0] - 2026-10-14

### 新增

- **Pi Agent 接入** —— 新增 Pi 支持：
  - `bl config agent` 新增 `--agent pi`，用于配置 Pi 使用百炼模型。
  - `bl mcp connect` / `bl mcp disconnect` 新增 `--agent pi`，用于接入和移除百炼 MCP 服务。

### 修复

- **全局参数位置** —— 支持在完整命令路径前使用全局参数，例如 `bl --config token-plan auth status`；命令专属参数和鉴权参数需放在路径后。
- **参数校验与提示** —— 帮助和版本查询会校验已传入的参数；仅接受命令支持的参数名，参数解析错误支持按配置语言显示中英文提示。
- **文件上传超时** —— `--timeout` 可设置本地文件上传至临时 OSS 的传输超时时间。

## [2.2.2] - 2026-10-14

### 新增

- **模型压缩完整生命周期** —— 新增 `bl finetune compress templates/create/list/get/watch/logs/cancel/delete`，支持对符合条件的全参调优模型执行量化压缩，并覆盖 dry-run 预览、状态轮询、日志查询和安全删除确认。
- **支持 Pi Agent** —— `bl config agent` 与 `bl mcp connect` / `bl mcp disconnect` 新增支持 Pi，写入其原生配置并保留已有设置，输出中的凭据会脱敏。
- **全局参数可前置** —— `--config` 等全局参数现在既可放在命令之后，也可放在命令之前（`bl --config token-plan auth status`）；两种写法都只对本次调用选择 Profile，不修改 `active_config`。命令专属参数和凭证域参数仍须放在命令路径之后。
- **决策模型推理** —— 新增 `bl decision`，通过工作空间专属 Endpoint 调用 TypeSafe System One，支持 `choice` / `noul` / `score` 校验、JSON 与文本输出、复用训练样本、北京/新加坡地域路由及 dry-run 预览。

### 变更

- **决策数据集校验** —— 与最新 API 对齐：`state` 可为字符串、对象或数组，`instructions` 改为可选，并按接口限制校验各类问题的 criteria。
- **更严格的参数校验** —— 只接受命令已定义的参数。未知参数、缺少参数值或参数值非法时，即使本次调用原本会显示帮助，也返回用法错误退出码 2，解析错误提示跟随 Profile 语言；不带参数的根命令或命令组仍显示帮助并返回 0。`--timeout` 在命令行和最终生效配置中使用同一套“正有限数”校验规则。

### 修复

- **临时文件上传超时** —— 本地文件上传到临时 OSS 存储时会遵循 `--timeout`，不再固定为 120 秒。

## [2.2.1] - 2026-10-12

### 修复

- **Hermes Agent 配置路径** —— `bl config agent --agent hermes` 现在会写入 Hermes 实际读取的位置（`$HERMES_HOME/config.yaml`，或平台原生默认路径：Windows 为 `%LOCALAPPDATA%\hermes`，其它平台为 `~/.hermes`），不再固定写 `~/.hermes/config.yaml`。此前在 Windows 或自定义 `HERMES_HOME` 环境下，配置被写到 Hermes 不读取的文件、变更静默失效，Agent 探测也可能误报 Hermes 为「未配置」。

## [2.2.0] - 2026-10-12

### 变更

- **Token Plan 额度窗口** —— `bl usage token-plan` 现在只展示月度额度（使用百分比与重置时间），不再显示此前的 5 小时和 1 周窗口。

## [2.1.0] - 2026-09-28

### 新增

- **文本微调参数** —— `bl finetune text create` 现在支持任务名、优先级、LoRA、评估、Checkpoint、数据集切分和数据增强参数；`bl finetune get` 返回更完整的任务元数据与超参数。

### 修复

- **Windows Skill 安装** —— 处理传统路径长度限制，并可在运行中的 Agent 占用目录时原地更新已安装的 Skill。

### 内部

- 调整发布顺序，在 npm `latest` 前发布二进制，并对 macOS 发布二进制进行 ad-hoc 签名。

## [2.0.0] - 2026-09-22

### 新增

- **原生 MCP 注册** —— 新增 `bl mcp connect` 和 `bl mcp disconnect`，支持在 Agent 原生配置中接入或移除百炼 MCP 服务：
  - 支持 `streamable-http` 与 SSE，可指定单个 Agent 或使用 `--agent all`。
  - 支持 Codex、Claude Code、Cursor、Qoder、Qoder Work、QwenWork、Qwen Code、Gemini、OpenCode、OpenClaw、DeepSeek Harness、ZCode 和 WorkBuddy。
  - 不会覆盖非 CLI 管理的同名配置；移除时会保留已被用户修改的注册项。
- **扩展 Skill 分发范围** —— Skill 安装和更新新增支持 WorkBuddy、Trae CLI 与 DeepSeek DSH，并使用各自的全局 Skill 目录。

### 修复

- **Skill 操作预览** —— `bl skill init`、`add`、`update` 和 `remove` 现在会正确响应 `--dry-run`，只读展示计划操作的 Skill、Agent 和目标路径；无效请求的失败状态与实际执行保持一致。
- **Skill 清理安全性** —— `bl skill remove` 的预览与实际执行现在使用相同的托管链接发现范围，可识别历史托管链接，并在删除前重新校验目标，避免误删已变化或不再由 CLI 管理的内容。

## [1.28.0] - 2026-09-20

### 新增

- **Agent 安全命令** —— `bl agents security overview`（最近 24 小时的防护总览）与 `bl agents security alerts`（告警列表，支持风险等级、资产类型、状态、厂商、分页与排序等筛选）。两者均对接按 workspace 区分的 AgentStudio 域名，遵循统一的 `text` / `json` / `--quiet` / `--dry-run` 约定。域名默认由 `--workspace-id` 推导，也可通过 `--base-url` / `DASHSCOPE_BASE_URL` / `auth login --base-url` 指向某个 workspace 或预发源覆盖（例如 `https://<workspace-id>.cn-beijing.maas.aliyuncs.com/api/v1/agentstudio`）。

### 内部

- 补充 Agent 安全 E2E 覆盖（help、缺 workspace 的 usage 错误、dry-run 域名推导与 `--base-url` 覆盖、query string 筛选、枚举快失败），并为新的 `agents` 组生成 `bailian-cli` 技能 reference。

## [1.27.0] - 2026-09-18

### 新增

- **监控、日志与告警** —— 新增 `bl monitor`、`bl log` 和 `bl alert` 命令组，支持查看模型调用量、失败、耗时、Token 用量、审计与推理日志、调用链，配置数据投递并管理告警。
- **模型发现与示例代码** —— 新增 `bl model search`，可按相关度搜索模型目录；新增 `bl model code`，可获取开箱即用的 SDK 调用示例。

### 变更

- **模型目录** —— `bl model list` 新增输入/输出模态筛选，默认隐藏已下线模型，并可通过 `--include-deprecated` 将其包含在结果中。

### 修复

- **语音音色** —— `bl speech synthesize --list-voices` 现在支持查看 `qwen-audio-3.0-tts-plus` 和 `qwen-audio-3.0-tts-flash` 的内置音色及对应文档。
- **Unix 二进制分发** —— 为 macOS 和 Linux 增加带校验和的 `.tar.gz` 发布资产，使安装流程可不依赖 `unzip`，同时保留 `.zip` 资产以兼容现有流程。

## [1.26.0] - 2026-09-17

### 变更

- **简化认证方式** —— 默认推荐使用控制台登录，需要时可自动创建普通 API Key。已有普通 API Key 和 Token Plan 订阅 Key 统一使用 `bl auth login --api-key <API_KEY>` 登录。
- **API Key 自动校验与地域识别** —— API Key 会在保存前进行校验，CLI 自动选择可用地域，并在适用时完成 Token Plan 配置。

## [1.25.0] - 2026-09-14

### 新增

- **Token Plan harness 权益额度** —— `bl token-plan harness-quota` 查看 Token Plan harness 权益额度用量（Console 认证），联合 harness 列表与已发放权益，展示已用/总额度、使用比例和重置时间；待发放权益的 harness 以「发放中」状态列出。
- 通过 `--type official_tool|infrastructure` 筛选 harness 列表；支持额度框输出或 `--output json`。

## [1.24.0] - 2026-09-11

### 新增

- Sandbox 实例与模版生命周期命令，支持自动轮询构建状态和 `--async` 异步提交。
- `bl sandbox official-images` 与模版 `--image` 参数，内置代码解释器、浏览器和全能型镜像预设。
- `bl sandbox file upload` 使用 `source=sandbox_template` 上传模版挂载文件，返回的 File ID 可用于 `mntConfig`。
- Sandbox 复用 `--base-url`、环境变量和 Profile 配置，未配置时通过工作空间拼接接入地址。
- 独立的 `bailian-sandbox` Skill，提供命令参考和实例连接指南。

### 修复

- 模版构建轮询失败时保留已提交的 `templateID` 和 `buildID`，便于先查询已有构建，避免重复提交。

### 安全

- Sandbox REST 调用使用百炼 Bearer 鉴权，不依赖 E2B SDK 或 E2B API Key；连接凭据和 dry-run 环境变量默认脱敏。

## [1.23.0] - 2026-09-10

### 新增

- **Profile 级水印控制** —— 可通过 `bl config set --key watermark --value true|false` 设置图片生成与编辑、视频生成与编辑以及参考生视频命令的默认水印行为。
- **ASR 准确率增强** —— `bl speech recognize` 现支持通过 `--vocabulary` 传入即时热词、通过 `--context` 增强上下文词表，以及通过 `--vocabulary-id` 使用适用于对应 ASR 模型的预编译热词表。
- **语音热词表管理** —— 新增 `bl speech vocabulary create|list|get|update|delete`，用于管理可复用的预编译热词表。

## [1.22.0] - 2026-09-08

### 变更

- **项目初始化** —— `managed-agent project init` 默认创建 `./managed-agent` 子目录；如需原地初始化，请使用 `--project .`。**(BREAKING)**
- **Build 确认机制** —— `managed-agent project build` 无需确认，并且不再接受 `--yes`。使用 `--dry-run` 可只读预览；Publish 仍需显式确认。**(BREAKING)**
- **Managed Agent SDK** —— 升级至 `0.7.1`。Build 自动关联 Agent 目录下已启用的资源，保留显式引用、Skill 版本和 File 挂载路径；Environment 或 Vault 选择存在歧义时，在写入前报错。

### 修复

- **项目诊断** —— 提供可操作的项目根目录提示，并展示 Build 校验失败的具体原因。
- **YAML 初始化路径** —— 创建成功及文件已存在的错误信息均展示 YAML 绝对路径。

### 内部

- 补充项目初始化和 Build 回归覆盖，移除本地闭环 E2E 测试中过时的 Build 确认参数。

## [1.21.0] - 2026-09-07

### 新增

- **Managed Agent 目录项目** —— 支持初始化、校验、构建和发布本地项目，按 Agent 组织资源配置，并提供资源示例。
- **本地项目版本管理** —— 无需 Git 即可启停快照版本管理、查看和预览历史，以及恢复项目文件。
- **项目 Workbench** —— 在浏览器中编辑资源、审阅变更、发布更新和管理本地版本。

### 变更

- **Playground 版本选择** —— 启动前查询 npm，复用版本一致的本地安装，否则按需下载最新版；保留显式版本和启动文件覆盖。
- **Managed Agent SDK** —— 升级至 `0.7.0`，通过 SDK 子路径复用项目目录和版本服务。

## [1.20.0] - 2026-09-03

> Managed Agent 现在同时提供 YAML-first 基础设施管理与百炼 AgentStudio 资源、运行时 API 操作。

### 新增

- **Managed Agent API 命令** —— 新增 Agent、Environment、Skill、Vault、Deployment、Session 和 File 的列表、详情、搜索、版本、上传、下载、运行、暂停、归档、事件及诊断等操作。
- **基于 YAML 的单资源创建** —— `agent create`、`environment create`、`skill create`、`vault create`、`vault credential create` 和 `deployment create` 会更新 `agents.yaml`，并且只 Apply 目标资源，不受无关资源 Drift 阻塞。
- **Agent Skill 挂载** —— 创建 Agent 时支持引用已有的自定义或官方 Skill ID，也支持本地 Skill 目录和 ZIP 文件。

### 变更

- **Managed Agent CLI 限定为百炼 Provider** —— `bl managed-agent` 现在只面向百炼，移除 Provider 选择参数，并拒绝包含其他 Provider 的配置。
- **运行时变更增加确认** —— Deployment 运行/暂停/恢复、Session 归档/删除以及 File 删除操作需要显式进行高风险确认。

### 修复

- **Managed Agent 错误输出** —— Apply 和单资源创建失败时会保留底层 Provider 的具体诊断，不再只显示 `Apply failed.`。

### 安全

- 凭证仅在内存中解析并从进程环境清除；Vault Credential 声明通过环境变量引用 Secret，不会持久化明文。

## [1.19.0] - 2026-09-01

### 新增

- **`bl quota delete`** — 清除指定模型的全部自定义 QPM/TPM 限流配置。

### 变更

- **高风险操作确认** — 高风险命令会在 `--help` 和 Skill 命令参考中展示风险说明。未传入 `--yes` 时，高风险操作不会执行；JSON 输出会返回退出码 `7` 和 `error.type: "requires_confirmation"`。确认后可添加 `--yes` 重新执行；`--dry-run` 无需确认。

## [1.18.2] - 2026-09-01

### 变更

- **删除与清除操作增加确认** —— `bl finetune delete`、`bl deploy delete`、`bl dataset delete` 和 `bl quota update --delete` 现在会在执行前要求确认；非交互场景请传入 `--yes`。

### 修复

- **Skill 安装可靠性** —— `bl skill init` 现在会重试临时性网络故障；备份清理受阻时，已完成的 Skill 更新不再被误报为失败。

## [1.18.1] - 2026-08-28

### 已移除

- 移除 `bl auth login` 的 API Key 校验。

## [1.18.0] - 2026-08-27

### 新增

- **Profile API Key 自动回退** —— 当前 Profile 不支持某条命令时，自动使用 `default` 中的 API Key 和接入地址，无需手动切换 Profile；显式凭证仍然优先。
- **语音合成与识别支持独立默认模型** —— Profile 支持分别配置 TTS 和 ASR 默认模型。
- **Wan3.0 文件生视频** —— `bl video generate --file` 支持本地文件或 URL，并校验互斥输入。

### 变更

- **视频默认模型升级至 Wan3.0** —— 普通 API Key 的文生、图生和参考生视频默认使用 `wan3.0-video`，并支持首尾帧与参考音频；Token Plan 默认模型保持不变。
- **扩展 Token Plan 预设** —— 登录后自动补充语音默认模型和缺失能力，同时保留用户已有配置。
- **优化语音与 Skill 安装体验** —— 流式语音合成默认输出 PCM；Skill 安装文档补充兼容 Node 18 的降级方式及 Node.js、Git 前置条件。

## [1.17.1] - 2026-08-22

### 修复

- **`knowledge create` 的 `--description` 更新为必填** —— 对齐服务端对知识库描述的必填校验：新增 `--description` 参数并设为必填，在发出请求前于本地校验 1–500 个字符的长度限制。`bl knowledge create` / `kscli kb create` 调用需带上该参数。
- **`knowledge service update` 对服务端自己返回的配置字段误报警告** —— 通过 `--policy` 等标量参数更新草稿配置时，CLI 会先读取完整草稿再合并回写；草稿中的 `user_system_prompt`、`anti_leak_prompt`、`refusal_prompt`、`credibility_prompt`、`session_file_parse_mode` 以及 `enable_thinking` / `enable_temperature` / `enable_credibility` / `enable_max_completion_tokens` 此前不被 CLI 识别，导致每次更新都刷出一串 `unknown agent_config field passed through` 警告。配置本身始终被正确写入，现在不再误报。

### 新增

- **`bailian-web-search` 路由技能** —— `bl skill init` 现在会一并安装专门的联网搜索路由技能，让 agent 直接选中正确的搜索入口，不再靠猜。
- **Knowledge Studio CLI 命令手册** —— 完整的 `kscli` 参考文档，覆盖知识库、文档、切片、集合/类目、文件、检索/问答服务以及 search/chat，每条命令均附可运行示例。

### 变更

- **描述类参数说明写清该填什么** —— 数据集合与服务的 `--description` 帮助文案现在会说明该字段的用途（在列表中区分同类项；服务描述供 agent 判断该调用哪个服务），不再只是重复「必填」。
- **`knowledge retrieve --rerank-model` 补充前置条件说明** —— 帮助文案现在会说明目标知识库必须已配置重排序模型，否则任何取值都会被拒绝。

## [1.17.0] - 2026-08-18

### 新增

- **百炼原生 Managed Agent Deployment** —— `agents.yaml` 中声明的 `deployments` 现在会创建原生 AgentStudio 资源，支持服务端 Cron 调度、本地文件资源上传、通过 `destroy` 归档，以及在下次 `apply` 时迁移旧版模拟 Deployment state。
- **CLI 中英文体验** —— 可通过 `bl config set` 或 Config UI 将 `language` 设置为 `en-US` 或 `zh-CN`，在英文和中文的 CLI Help、Quick Start、命令示例及 Config UI 之间切换；所选语言跟随当前激活的配置。

### 修复

- **Free Tier Auto-Stop 控制** —— `bl usage freetier --off` 现在可在免费额度尚有剩余时关闭 Auto-Stop；状态展示会反映实际开关状态，并仅查询筛选后的模型，避免触发服务端批量查询上限。

## [1.16.0] - 2026-08-17

> CLI 迎来知识库全生命周期管理：从创建配置知识库、上传文档、调优切片，到部署检索/问答服务，均可通过 `bl knowledge` 与 `kscli` 完成。

### 新增

- **知识库管理** —— `bl knowledge create` / `list` / `info` / `update` / `delete` 覆盖知识库的完整生命周期；`bl knowledge stats` 查询指定过去时间段内的文档数量与用量统计。
- **文档管理** —— `bl knowledge doc upload` 支持上传本地文件或整个目录（递归扫描，自动跳过不支持的格式及 `node_modules` 等工具目录）；`doc list` / `status` / `tag` / `delete` 覆盖文档生命周期其余环节，`doc import-oss` 支持从 OSS 导入文档。
- **检索 / 问答服务管理** —— `bl knowledge service list` / `get` / `create` / `update` / `deploy` / `delete` / `copy` 管理检索与问答服务配置，支持将草稿部署为正式版本。
- **切片管理** —— `bl knowledge chunk add` / `list` / `update` / `delete` 查看并精调文档切片。
- **数据中心管理** —— `bl knowledge category list` / `add` / `delete`、`bl knowledge file list` / `get` / `delete`、`bl knowledge collection create` / `get` 管理类目、原始文件与数据集。
- **检索与问答支持指定服务版本** —— `bl knowledge search` 和 `bl knowledge chat` 新增 `--agent-version`，可调用 beta（草稿）配置进行调试，或指定已发布的版本号。
- **`kscli` 同步支持** —— 全部新知识库命令在 Knowledge Studio CLI 中以更短路径提供，如 `kscli kb list`、`kscli doc upload`、`kscli service deploy`。

### 移除

- **移除 `bl knowledge search --query-history`** —— 该参数此前并未实际生效；多轮场景请改用 `bl knowledge chat` 并通过 `--message` 传入对话历史。

### 内部

- 请求现在携带静态的 OpenAPI 来源标识请求头，用于后端渠道归因。
- 新增知识库 E2E 测试套件，含冷启动、内容运营、切片调优、服务调优、数据面五条用户旅程场景。

## [1.15.1] - 2026-08-17

### 新增

- **模型权限管理** —— `bl permission list` 查看各模型的推理 / 微调 / 部署授权；`bl permission grant` 与 `bl permission revoke` 负责授予和回收，支持 `--all` 一键为工作区全部模型（含后续新增模型）开启推理授权。

### 变更

- **`bl quota request` 更名为 `bl quota update`** —— 通过 `--rpm`/`--tpm` 设置单模型 QPM/TPM，新增 `--delete` 一键清除自定义限制；未指定的字段保持当前值，旧命令 `quota request` 仍作为别名可用。
- **`bl quota list` 重构** —— 改从模型限制接口读取数据，单表展示模型级与工作区级的请求/用量限制及异步队列/并发限制。
- **`bl model list` 不再需要控制台登录** —— 模型目录与 `--enrich` 参数结构端点均为公开接口。
- **`bl skill init` 输出精简** —— 单技能状态改为 `success`/`failed`（原为 `installed`），新增 `success`/`partial`/`failed` 汇总结果；移除 `publishedAt` 与 `agents` 字段。

## [1.15.0] - 2026-08-14

### 新增

- **`bl text chat` 支持 Responses API** —— 可通过 `--api responses` 调用 DashScope Responses API，支持流式输出、工具定义和结构化 JSON 输出；默认仍使用 Chat Completions。
- **订阅套餐用量视图** —— `bl usage token-plan` 支持查看 5 小时和每周额度，`bl usage coding-plan` 支持查看 5 小时、每周和每月额度；两者均提供文本与 JSON 输出。
- **命令帮助展示鉴权要求** —— Help 输出现在会明确标注命令需要 API Key、控制台登录还是阿里云 OpenAPI 凭证。

### 变更

- **扩展语音识别模型支持** —— `bl speech recognize` 现在会将异步文件转写和同步 Flash ASR 模型路由至对应的 DashScope API，并为暂不支持的实时模型提供明确提示。
- **增强 MCP 传输兼容性** —— MCP 命令现在可为兼容的百炼及自定义端点从 Streamable HTTP 自动回退至经典 SSE。

### 修复

- 二进制方式升级 CLI 成功后，现在会同步刷新已安装的 Agent Skills。
- 修复 Token Plan 额度不可用或缺少重置时间时的展示问题。
- 修复 Qwen3 文件转写结果处理，使等待模式和 `--out` 能够正常工作。
- 修复 MCP SSE 分块解析、响应头超时、中止清理和回退状态匹配问题。
- JSON 输出中的网络错误现在会在 `cause.code` 中保留 errno。

## [1.14.3] - 2026-08-12

### 修复

- **免费额度兼容性** —— `bl usage free` 和 `bl usage freetier` 现在使用最新的 Bailian Commerce 控制台 API 查询、开通和关闭免费额度，并统一处理异步任务轮询。

## [1.14.2] - 2026-08-07

### 新增

- **`bl skill init`** —— 一次性将全部官方 `bailian-*` Skill 安装到本机检测到的 AI Agent。

### 变更

- **Skill 命令接口** —— Skill 管理命令现在默认输出适合 Agent 工作流的 JSON；`bl skill add` 和 `bl skill update` 使用明确的 `--all` 与 `--name` 选择参数。

## [1.14.1] - 2026-08-05

### 新增

- **百炼 Skill 按领域拆分** —— 通过 `npx skills add modelstudioai/cli --all -g` 可统一安装图片与视频生成、模型微调、Managed Agent 和共享执行协议等专用 Skill，提升任务路由准确性并减少无关上下文。

### 变更

- **默认图片模型升级至 Qwen-Image 3.0** —— 普通 API Key 用户的图片生成、图片编辑、Pipeline、配置 UI 和相关文档现在默认使用 `qwen-image-3.0`。
- **扩展 Coding Agent 兼容范围** —— Skill 安装与更新现在能够识别更多 Coding Agent，保留已有安装链接，并自动将 Skill 补充到新识别的 Agent。

## [1.14.0] - 2026-08-04

### 新增

- **免 Node.js 的二进制安装** — 支持 macOS Apple Silicon / Intel、Linux x64 和 Windows x64；npm 安装方式继续保留。
- **指定版本更新** — 二进制和 npm 安装均可通过 `bl update --to <version>` 更新或切换到指定版本。

### 变更

- **二进制自更新** — 二进制安装现在通过独立的发布通道检查和下载更新；执行 `bl update` 时不会覆盖正在运行的程序，下次运行自动使用新版本。

## [1.13.1] - 2026-08-03

### 变更

- **默认文本模型升级至 Qwen3.8-Max** — `bl text chat`、Pipeline、API Key 登录校验、配置 UI 和 Managed Agent 初始化模板现在默认使用 `qwen3.8-max`；Token Plan 也由预览版切换至正式版。

## [1.13.0] - 2026-07-30

### 新增

- **`bl config ui` 技能 / MCP / 代理 / 资产清单** — 在本地 Web UI 中浏览已安装的技能、MCP 服务器、编码代理和生成的资产，点击打开右侧详情抽屉：
  - 技能：将 `SKILL.md` 渲染为 Markdown（支持 GFM 表格），展示本地/远程来源徽章，支持上传 `.zip` 压缩包将技能安装到任意受支持代理的技能目录。
  - MCP：查看和编辑 JSON 配置，支持密钥掩码与掩码保真写回；支持在 Claude Code、Qwen Code、OpenCode、Cursor、Windsurf、Gemini、Qoder Work、OpenClaw 和 Claude Desktop 中创建、更新、删除 MCP 条目。
  - 代理：从 UI 一键启动编码代理（需对应 CLI 二进制在 PATH 中）。
  - 资产：按类别分组、按时间排序的浏览器，支持预览、本地打开和删除。
- **模型目录建议芯片** — 在配置 UI 的每个 `default_*_model` 字段下方展示按类别分组的模型名称，点击即可填入。
- **Profile 磁贴网格** — 配置文件以磁贴网格展示，新增添加磁贴和设计一致的新建 Profile 弹窗。

### 变更

- 配置 UI 布局：可折叠分组侧边栏（带图标和持久化状态）、响应式断点、更宽的主区域、吸顶视图标题、右侧抽屉式编辑。

### 修复

- 修复软链接技能目录未被正确识别为已安装来源的问题。
- 配置文件检测现支持基于环境变量的路径和旧版配置方案。

## [1.12.0] - 2026-07-28

### 新增

- **`bl config agent --key` / `--region`** —— 百炼控制台生成的命令可直接运行：`--key` 接收控制台编码后的 API Key 并在本地解码（与 `--api-key` 二选一）；`--region` 根据地域名自动派生 Token Plan 接入地址（与 `--base-url` 二选一）。
- **`bl config agent --context-window`** —— 设置写入 OpenClaw 配置的上下文窗口大小（默认 256000）。
- **`bl config agent --wire-api`** —— 选择写入 Codex 配置的通信协议；`chat` 仅保留给 Codex 0.80.0 及更早版本（会显示警告）。

### 变更

- `bl config agent` 配置 Codex 时默认写入 `wire_api = "responses"`，以适配已不再支持 `chat` 的新版 Codex。
- `bl config agent` 配置 Qwen Code 时改用 `DASHSCOPE_API_KEY` 环境变量，不再使用 `BAILIAN_CLI_API_KEY`。

### 修复

- `bl config agent` 写入的配置现已与各 Agent 官方格式对齐：Claude Code 尊重 `CLAUDE_CONFIG_DIR` 并清理残留的 `ANTHROPIC_API_KEY`；Qwen Code 采用 v3 配置 schema 并正确写入凭证，避免被系统级 `OPENAI_API_KEY` 干扰；OpenCode 支持带注释和尾部逗号的 JSONC 配置文件；OpenClaw 会将主模型注册进模型白名单并补齐计费元数据；Hermes 改用官方扁平 `model.*` 结构；Codex 写入官方 `env_key` 并支持 `auth.json` 兜底。
- `bl config agent` 写入配置时现会保留用户已有配置：合并而非覆盖，避免重复添加 provider 条目，并保留用户自定义的显示名。

## [1.11.2] - 2026-07-28

### 变更

- MCP 工具或 WebSearch 因对应服务未开通而不可用时，CLI 现在会提供开通指引和市场直达链接；对于使用旧版 SSE 连接的 WebSearch，还会提示重新开通以切换至 Streamable HTTP。

### 修复

- 修复文本对话与 API Key 登录校验因传递不受支持的 `enable_thinking` 参数值而产生的兼容性错误。文本对话仅在用户明确开启思考模式时传递该参数，登录校验则改用兼容模型且不再传递该参数。

## [1.11.1] - 2026-07-28

### 新增

- `bl image edit` 新增 `--function` 参数，支持为万相图片编辑模型（如 `wanx2.1-imageedit`）指定编辑功能。

### 修复

- 修复部分图片模型在图片生成与编辑时的调用失败和尺寸参数错误，并完善 Qwen-Image、Wan/Wanx、Z-Image 系列及 `wanx-v1` 日期版本的兼容性。

## [1.11.0] - 2026-07-28

### 新增

- **`bl managed-agent`** —— 通过统一 CLI 声明式管理 Managed Agent 基础设施；百炼 Provider 对接 AgentStudio，并支持 Claude、Qoder 和 Ark：
  - `init` / `validate` / `plan` / `apply` / `destroy` —— 基于 `agents.yaml` 初始化、校验、预览和执行资源变更，以及销毁已托管资源。
  - `state list` / `state show` / `state rm` / `state import` —— 查看和管理本地资源状态，包括纳管已有远端资源或仅解除本地跟踪。
  - `session create` / `session list` / `session get` / `session delete` / `session run` / `session send` / `session events` —— 完整的会话生命周期操作，支持流式响应和结构化的 `--output json` 输出。
  - `skill-list` —— 浏览自定义与官方 Skill；使用 `--source all` 可一次返回两个来源。

### 变更

- 模型 Base URL 现在统一仅保留 URL Origin；传入的路径、查询参数和 Fragment 不再参与后续 API 请求路径拼接。

### 修复

- 安装指南不再推荐已移除的 `--non-interactive`，改为说明显式传入必填参数，并使用 `--output json` 或 `NO_COLOR=1` 适配非交互环境。

## [1.10.1] - 2026-07-22

### 变更

- Token Plan 默认模型已更新为当前文本、图片，以及文生视频、图生视频和参考生视频的专用模型。
- 百炼 CLI Skill 现在能更准确地区分百炼专属任务与普通宿主 Agent 任务，并避免在已授权的工作流中重复征求同意。
- 已发布的 CLI 包现在支持 Node.js 18.17 及以上版本，最低版本要求由 Node.js 22.12 下调至 18.17。

### 修复

- Token Plan 现在能在图片编辑、图生视频、参考生视频和视觉理解中正确处理本地图片，无需另行托管为 URL。

## [1.10.0] - 2026-07-19

### 新增

- **`bl config agent`** —— 一键配置 Claude Code、Qwen Code、OpenCode、OpenClaw、Hermes Agent 和 Codex 接入百炼模型服务。

### 变更

- 百炼 CLI Skill 现在只将匹配的百炼任务与多模态任务路由到 `bl`，并会在调用与平台无关的远程或计费能力前征求同意。

### 修复

- 完整执行 `bl auth logout` 时会同时清除模型 Base URL，避免后续登录继承失效的自定义或 Token Plan 接入地址。

## [1.9.0] - 2026-07-17

### 新增

- **支持 Token Plan** —— 登录后即可直接调用支持的模型，无需手动配置接入地址。
- **命名 Config Profile** —— 支持创建、切换和管理相互隔离的配置，登录后会自动激活当前 Profile。
- **Console Access Token 自动化** —— 支持生成并自动刷新 Console Access Token。
- **`bl workspace init`** —— 一站式完成百炼工作空间初始化和所需服务开通。

### 修复

- 提升配置安全性与一致性，包括密钥脱敏和自定义配置字段保留。

## [1.8.3] - 2026-07-16

### 修复

- 修复 Windows 上 `bl text chat --messages-file -` 将标准输入当作 `/dev/stdin` 文件路径读取的问题；通过管道传入的 JSON 消息现在可以从标准输入正常读取。（#103）

## [1.8.2] - 2026-07-15

### 变更

- `bl model list` 现在默认以 JSON 输出；需要表格视图请传 `--output text`。

### 修复

- `bl model list --enrich` 现在能正确返回每个模型的输入参数 schema（predictConfig）；此前因未解包控制台网关响应信封而始终为空。

## [1.8.1] - 2026-07-14

### 变更

- 扩展 Command Pack 白名单，允许加载额外的内部命令扩展。

## [1.8.0] - 2026-07-13

### 新增

- **`bl model list`** —— 浏览百炼模型市场：列出模型家族，或用 `--model` 查看单个家族的完整详情；支持按 provider、能力、特性、上下文窗口过滤，分页（`--page` / `--page-size`）、价格展示，以及 `--enrich` 获取更丰富的元数据。
- **`bl usage summary`** —— 统一用量视图，一屏合并免费额度与近期用量概览；`--days` 设置概览时间窗口（默认 7 天）。
- **Command Pack 宿主支持** —— 新增面向白名单内部命令扩展包的加载能力。
- **音频与图像精调** —— 在原有文本流程之外新增 `bl finetune audio create`（CosyVoice 语音合成）与 `bl finetune image create`（万相图像生成）。`bl finetune image create` 支持 `--generation-type t2i|i2i` 显式选择文生图或图生图训练。
- **音频与图像部署** —— `bl deploy audio create` 与 `bl deploy image create` 可将精调后的语音合成与图像模型部署为推理接入点。
- **多模态数据集校验** —— `bl dataset upload` 与 `bl dataset validate` 现在支持使用 `tts`、`image` schema 的 `.zip` 压缩包，可校验包内引用的媒体文件，图像数据压缩包上限提升至 1 GB。

### 变更

- **精调与部署命令按模态拆分（BREAKING）**：`bl finetune create` → `bl finetune text create`，`bl deploy create` → `bl deploy text create`。请更新使用旧路径的脚本。
- **部署参数重命名（BREAKING）**：部署创建命令的 `--template-id` 更名为 `--deploy-spec`。
- **精调状态退出行为变更（BREAKING）**：`bl finetune watch` 不再使用退出码 3 表示任务运行中；运行中与成功均返回 0，失败与取消使用 CLI 的常规错误流程。
- `bl deploy audio create` 默认使用 `--plan mu`（按模型单元计费，符合 CosyVoice 部署契约）；文本与图像仍默认 `lora`。
- `bl finetune audio create` 现在会校验 CosyVoice 训练数据：音频必须为 `.wav`，每条 `wav_fn` 必须以 `train/` 开头，且只接受一个训练文件。
- `bl quota list` 与 `bl quota check` 现在会基于监控数据展示真实的 RPM/TPM 用量与限额，新增 `RPM Left` / `TPM Left` 列及剩余额度进度条。
- `bl usage free` 的输出现在与 `bl usage summary` 共用渲染逻辑，免费额度表格更一致。
- `bl advisor recommend` 不再依赖独立的意图识别模型来分析你的需求。

### 已移除

- **移除 `bl advisor recommend` 使用的 `tongyi-intent-detect-v3` 集成（BREAKING）**，同时移除 `intent_detect_base_url` 配置字段与 `DASHSCOPE_INTENT_DETECT_BASE_URL` 环境变量。

### 修复

- Skill 命令参考文档生成现在直接读取产品命令源码，并在发布检查中保持稳定格式。

## [1.7.0] - 2026-07-09

### 新增

- `bl auth login --open-api` 现在可以保存阿里云 OpenAPI AK/SK 凭据，供 Token Plan 命令使用；`bl auth status` 会分别展示 API Key、控制台和 OpenAPI 凭据状态，`bl auth logout --open-api` 可只清除 OpenAPI 凭据。
- `kscli` 的 help 与示例现在展示为 `kscli search`、`kscli chat`、`kscli retrieve` 等 Knowledge Studio 独立入口路径。

### 变更

- Token Plan 命令统一使用 OpenAPI AK/SK 凭据流程，支持登录持久化凭据和 `ALIBABA_CLOUD_ACCESS_KEY_ID` / `ALIBABA_CLOUD_ACCESS_KEY_SECRET` 环境变量。
- 鉴权 flag 现在只对可使用它们的命令生效。把模型、控制台或 OpenAPI 凭据 flag 传给错误的命令时，现在会报 unknown flag，而不是接受后忽略。
- help 与命令参考现在只展示当前命令鉴权域适用的 flag，更容易区分模型、控制台和 OpenAPI 凭据。
- 缺少必填 flag 时现在返回用法错误并以退出码 2 退出，不再进入交互式补全或打印 help 后以退出码 0 退出。
- 图片、视频、语音任务类命令现在统一用 `--async` 表示提交任务后不等待；`--concurrent` 只在支持并发请求的命令上展示。
- 命令默认输出为文本；仅在显式设置 `--output json`、`DASHSCOPE_OUTPUT=json` 或配置文件要求 JSON 时输出 JSON。
- 更新检查节流调整为每天一次，并可在非 TTY / agent 场景展示更新提示。
- 代理配置现在只读取大写 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`，忽略小写代理环境变量。
- `bl auth login` 成功后不再额外打印 onboarding quick start 内容。

### 已移除

- 移除 `bl knowledge retrieve` 已废弃的 AK/SK 鉴权；知识库命令请使用 DashScope API Key。
- 移除 `--no-color`、`--non-interactive` 和 `--no-wait`。纯文本输出使用 `NO_COLOR=1`，提交任务后不等待使用 `--async`。
- 移除删除 / 登出类命令的 `--yes` 与交互式确认提示；执行破坏性操作前请用 `--dry-run` 预览。

### 修复

- 需要凭据的 `--dry-run` 路径现在会跳过鉴权前置检查，例如 Token Plan 可在未配置凭据时先打印请求信息。
- `--verbose` 的模型请求日志恢复输出请求方法、URL、鉴权来源与响应状态等信息。

## [1.6.1] - 2026-07-03

### 变更

- `bl vision describe` 的示例与 skill 参考文档中的模型 id 由旧版 `qwen-vl-plus` 更新为 `qwen3-vl-plus`，与命令默认模型保持一致。

## [1.6.0] - 2026-07-02

### 新增

- `bl knowledge search` — 基于新版 workspace RAG API 的知识库语义检索。支持 `--query`、`--agent-id`、`--workspace-id`、`--image`（多模态检索，可重复）和 `--query-history`（多轮对话上下文 JSON，用于查询重写）。
- `bl knowledge chat` — 知识库 SSE 流式问答。支持 `--message`（可重复，支持 `角色:内容` 前缀传入多轮历史）、`--agent-id`、`--workspace-id` 和 `--image`（多模态）。交互模式下实时展示检索、规划、生成等步骤进度。
- `bailian-cli-core` 新增 workspace 级知识 API 类型与端点：`KnowledgeSearchRequest` / `KnowledgeSearchResponse`、`KnowledgeChatRequest` / `KnowledgeChatStreamChunk` / `KnowledgeChatMessage` / `KnowledgeChatContentPart`，以及 `knowledgeSearchEndpoint` / `knowledgeChatEndpoint`。
- `kscli` 现已包含 `search` 和 `chat` 命令。

### 变更

- `bl knowledge retrieve` 描述中已标记为废弃，请改用 `bl knowledge search`。
- `kscli` README（中英文）更新，以 `search` 和 `chat` 为主推命令，`retrieve` 标记为废弃。

## [1.5.0] - 2026-07-01

### 新增

- 模型精调 —— `bl finetune`:创建、列出、查询、观察、取消训练任务;拉取训练日志;列出 checkpoint;将 checkpoint 导出为可部署模型;查询训练能力(按模型或按训练类型)。支持 `sft`、`sft-lora`、`dpo`、`dpo-lora`、`cpt` 训练类型。
- 模型部署 —— `bl deploy`:创建、列出、查询、更新(限流)、扩缩容、删除部署;列出可部署模型与套餐。
- 数据集管理 —— `bl dataset`:上传、列出、查询、删除数据集文件,并新增 `bl dataset validate` 在上传前本地校验 `.jsonl`(ChatML / DPO / CPT 格式)。
- Token Plan 管理 —— `bl token-plan`:列出订阅座位、添加成员、批量分配座位、为座位创建 API Key。
- 自动更新检查:命令执行完成后,CLI 会(节流地)检查 npm 上是否有新版本并提示 `Update available`;若与稳定版存在大版本差距则自动升级。`--quiet` 或执行 `bl update` 时跳过。
- 可组合包:`bailian-cli-runtime`(CLI 框架)与 `bailian-cli-commands`(命令库)现在与 `bailian-cli-core` 一起发布,并在其之上新增了同家族 CLI `knowledge-studio-cli`(`kscli`)。`bl` 行为保持不变。

### 已移除

- 移除 `bl config export-schema` 命令(原用于把 CLI 命令导出为 Anthropic/OpenAI 兼容的 JSON tool schema)。

### 修复

- 控制台网关类命令(`bl console call` 等)在网关返回非字符串 `errorCode` 时,现在会给出可读的错误信息,而不是 `[object Object]`。

## [1.4.2] - 2026-06-24

### 新增

- `bl omni --list-voices` 无需 API key 即可打印内置输出音色列表(ID、名称、描述、语言)并退出。内置音色表从 6 个扩展到 17 个,新增 Dylan、Sunny、Kiki 等方言音色。

### 变更

- `bl omni` 默认 `--voice` 改为 `Tina`(原为 `Cherry`)。`--voice` 帮助文案改为指向 `--list-voices`,不再内联列出全部音色。
- `bl speech synthesize --list-voices` 输出及缺少 `--voice` 时的提示中,新增官方 CosyVoice 音色文档链接。
- Agent skill 配置指引新增 console 站点选择说明(`--console-site domestic` / `international`),适用于 console 登录与网关类命令。

### 修复

- `bl speech synthesize` 修正 `cosyvoice-v3-flash` 内置音色 ID,由 `longanhuan` 改为 `longanhuan_v3`。

## [1.4.1] - 2026-06-22

### 变更

- 视频生成默认升级到 HappyHorse 1.1 模型,画面质量更佳。如需使用 1.0 模型,可通过 `--model` 指定。
- `bl update` 现在会把 agent skill 同步更新到所有 agent 应用(Claude Code、Cursor 等),即使 CLI 已是最新版本也会刷新 skill。

## [1.4.0] - 2026-06-17

### 新增

- 控制台网关支持多 region 与多站点：`cn-beijing` 与 `ap-southeast-1`，各含国内站 / 国际站变体，并新增 `switchAgent` 委托访问。
- 新增全局标志 `--console-region`、`--console-site`、`--console-switch-agent`；`bl console call` 另外新增 `--site` 与 `--switch-agent`。
- `bl auth login --base-url <url>`：使用 API Key 登录时可指定 base URL。
- `bl omni` 新增 `--voice` 选项（Chelsie、Cherry、Ethan、Serena、Sunny、Tina，默认 Cherry）。

### 变更

- 所有面向用户的 CLI 文案统一为英文。
- `bl advisor recommend` 内部意图 / 排序模型由 `qwen-turbo` 升级为 `qwen-flash`。
- 优化 `usage`、`quota`、`workspace` 命令的 JSON 输出。
- 配置文件中的 `base_url` 现在优先级高于环境变量 `DASHSCOPE_BASE_URL`。
- `bl config show` 现在展示 `config.json` 中的全部字段（敏感值已脱敏）。

### 移除

- 移除遗留的 `region` 配置字段及其相关选项。
- 清理 `model list` 命令移除后遗留的无效代码。

### 修复

- 当控制台会话未登录或已过期时，CLI 现在会给出明确的登录提示，不再是笼统的网关错误。
- 修正 `bl video` 命令 `--resolution` / `--ratio` / `--duration` 的帮助文案。

## [1.3.3] - 2026-06-16

### 变更

- `bl knowledge retrieve --help` 现在明确指出 `--api-key` 是推荐的鉴权方式；AK/SK 相关选项已标注废弃并引导用户使用 `--api-key`。

### 新增

- 命令定义新增 `notes` 字段 — 命令可以附带上下文说明（鉴权要求、废弃提示等），同时展示在 `--help` 输出和生成的命令手册中。

## [1.3.2] - 2026-06-12

### 修复

- 修复 `bl omni --audio` 始终返回 HTTP 400 的问题（#54），音频输入现已能正常理解。

## [1.3.1] - 2026-06-12

### 修复

- `bl` 现在会读取 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` 环境变量(#35)。Node 内置的 `fetch`(undici)默认忽略代理环境变量,导致 VPN 或公司代理下出现 `ECONNRESET`。现已在启动时根据这些变量安装全局代理 dispatcher,并在 `ECONNRESET` 报错提示中给出 `export HTTPS_PROXY=http://127.0.0.1:<port>` 的指引。

## [1.3.0] - 2026-06-11

### 新增

- `bl usage` 命令组：
  - `bl usage free` — 查询所有模型的免费额度（可通过 `--model` 指定模型）。
  - `bl usage freetier` — 启用（`--on`）或禁用（`--off`）免费额度模型的自动停服。
  - `bl usage stats` — 查询模型用量统计（需指定 `--workspace-id`）。
- `bl quota` 命令组：
  - `bl quota list` — 查看模型 RPM/TPM 速率限制（支持 `--model` 过滤，`--all` 展示全部）。
  - `bl quota check` — 查看当前 RPM/TPM 用量与速率限制。
  - `bl quota history` — 查看配额变更记录，支持分页。
  - `bl quota request` — 申请模型临时配额提升。
- `bl workspace list` — 列出所有业务空间，包含地域和 endpoint 信息。
- `bl knowledge retrieve` 新增 API-Key 鉴权（DashScope 网关），与原有 AK/SK 并存，可用时自动优先使用 API-Key。
- 新增检索参数：`--dense-similarity-top-k`、`--sparse-similarity-top-k`、`--rerank-model`、`--rerank-mode`、`--rerank-instruct`，API-Key 与 AK/SK 两条链路均支持。
- `bailian-cli-core` 新增 `DashScopeKnowledgeRetrieveRequest` / `DashScopeKnowledgeRetrieveResponse` 类型及 `knowledgeRetrieveEndpoint` 端点。
- 知识库检索全面 E2E 测试，覆盖两种鉴权路径、dry-run、rerank 参数及错误场景。

### 变更

- 凭据解析优先级：显式 API-Key → 显式 AK/SK flag → 自动检测 API-Key → 回退至配置/环境变量中的 AK/SK。
- `--workspace-id` 仅在 AK/SK 鉴权时必填，API-Key 模式下不再强制要求。
- `--top-k` 标记为废弃，改用 `--rerank-top-n`；使用时输出警告并自动映射。
- `--access-key-id` / `--access-key-secret` 标记为废弃（推荐使用 API-Key）。
- 全部文档中的 API Key 和控制台链接更新为直达密钥管理页面。

### 修复

- AK/SK 链路 `--rerank` 现在正确设置 `EnableReranking`，而非之前无效的 `Rerank: true` 布尔值。

## [1.2.1] - 2026-06-09

### 变更

- Skill 安装命令从 `npx skills add modelstudioai/skills` 更新为 `npx skills add modelstudioai/cli --all -g`，所有 README 和文档已同步。
- `bl update` 现在会在 CLI 升级后自动更新 `bailian-cli` agent skill。
- 全仓库 `README_CN.md` 统一重命名为 `README.zh.md`（ISO 639 命名规范）。

### 新增

- 官方 skill（`skills/bailian-cli/`）迁入本仓库，pre-commit 自动生成 reference 文档并同步 SKILL.md 版本号。
- `bailian-cli` skill 新增中英文双语 README。

## [1.2.0] - 2026-06-05

### 新增

- `bl mcp` 命令组：`bl mcp list` 列出 MCP 服务器，`bl mcp tools <server>` 查看可用工具，`bl mcp call <server>.<tool>` 通过 `--arg k=v` 或 `--json` 调用工具。
- `bl advisor recommend` — 用自然语言描述任务需求，智能推荐最合适的模型，展示上下文窗口、定价及能力详情。

### 修复

- 图片/视频水印始终开启的问题，现在正确遵守 `bl config set watermark false` 配置。
- 成对 flag（如 `--watermark` / `--no-watermark`）现已正确互斥。
- 可选参数为空时 flag 校验不再崩溃。
- **安全**：凭据不再泄漏到磁盘日志，文件权限已收紧。
- **安全**：校验 `base_url` / `console_gateway_url` 为合法 HTTP(S) URL。
- **安全**：script/JS `code` 字段强制为字符串字面量（阻止不可信代码 RCE）。
- **安全**：URL 路径段已百分号编码，SSE 缓冲区设上限。
- **安全**：流水线规划、指针遍历及并发安全加固。
- MCP 命令现在在参数校验和 dry-run 检查之后才处理鉴权。

### 变更

- 所有命令的 flag 默认值文案统一并去重。
- 非法/未知 flag 名称现在会报明确错误，而非静默忽略。

## [1.1.3] - 2026-06-02

### 新增

- `bl auth login --console` 在未配置 DashScope API Key 时会自动获取并保存,一次浏览器登录即可完成 OAuth 与 API Key 配置。

### 变更

- API Key 校验更稳健:网络 / 401 / 5xx 等瞬时错误会自动重试,单次请求超时上限收紧为 30 秒。

## [1.1.2] - 2026-05-29

### 变更

- 默认视觉模型由 `qwen-vl` 升级为 `qwen3-vl-plus`,视觉推理与图表/文档解析能力更强。

### 修复

- 修复 1.1.0 开源切换后暴露的 TypeScript / lint 问题。

## [1.1.1] - 2026-05-29

仅文档更新，CLI 与 SDK 行为无变化。

### 新增

- 新增 `INSTALL.md`，提供面向 AI Agent 的安装指引。

### 变更

- 同步根目录与 `packages/cli` 的 README 互链；中文 README 与英文版对齐。
- 移除 README 中的 unpkg 链接,改用官方来源。
- `tools/release.mjs` 在发布前会校验根目录与 `packages/cli` 的 README 保持同步。

### 修复

- `tools/release.mjs check` 现在会先构建包再执行类型检查,确保 `bailian-cli-core` 在干净检出环境下能正确解析(此前会级联出约 80 个虚假的 TS 错误)。

## [1.1.0] - 2026-05-28

GitHub 上的首次公开发布。本项目此前在内部开发,这是首个以 Apache-2.0 协议开源的版本。

### 新增

让您的 AI Agent 开箱就具备以下能力,并可在复杂任务中自动组合调用:

**模型服务**

| 能力       | 默认服务                    | 简介                                                             |
| ---------- | --------------------------- | ---------------------------------------------------------------- |
| 文本生成   | `qwen3.7-max`               | 面向智能体时代的旗舰 Max 模型,编程、办公与长周期自主执行能力出色 |
| 语音生成   | `cosyvoice-v3-flash`        | 多音色实时流式合成,自然度/情感增强,5-20s 样本即可克隆            |
| 语音识别   | `fun-asr`                   | 汉语七大方言 + 20+ 口音官话,覆盖 30 种语种                       |
| 图像生成   | `qwen-image-2.0`            | 图片生成与编辑融合,专业文字渲染、真实质感、强语义遵循            |
| 图像编辑   | `qwen-image-2.0`            | 智能编辑,支持多图合成                                            |
| 图生视频   | `happyhorse-1.0-i2v`        | 精准理解文本语义,输出流畅自然的高质量视频                        |
| 文生视频   | `happyhorse-1.0-t2v`        | 高度还原动态画面,细节丰富                                        |
| 参考生视频 | `happyhorse-1.0-r2v`        | 支持最多 9 张图片参考,稳定主体与场景保持                         |
| 视频编辑   | `happyhorse-1.0-video-edit` | 自然语言指令编辑视频,支持最多 5 张图片参考                       |
| 视觉理解   | `qwen-vl`                   | 长视频分析、图表/文档解析、视觉推理、多语言 OCR                  |

**应用数据**

| 能力   | 默认服务         | 简介                                           |
| ------ | ---------------- | ---------------------------------------------- |
| 知识库 | 阿里云百炼知识库 | 多模态数据知识库增删改查检索,需 AccessKey 认证 |
| 记忆库 | 阿里云百炼记忆库 | 跨会话持久化存储,提供个性化连贯对话体验        |

**应用构建**

| 能力       | 默认服务   | 简介                     |
| ---------- | ---------- | ------------------------ |
| 工作流调用 | 工作流服务 | 调用已有的工作流应用服务 |
| 智能体调用 | 智能体服务 | 调用已有的智能体应用服务 |

**工具能力**

| 能力         | 默认服务                            | 简介                                                              |
| ------------ | ----------------------------------- | ----------------------------------------------------------------- |
| 联网搜索     | `bailian_web_search`                | 实时互联网全栈信息检索,提升回答准确性及时效性                     |
| 临时文件上传 | 临时文件上传服务                    | 免费临时存储空间,上传本地文件获得 URL(有效期 48 小时)             |
| 模型额度查询 | 模型额度查询                        | 根据模型 id 查询可以使用的免费额度                                |
| 接口文档     | 阿里云百炼模型应用 API 调用参考文档 | 在构建应用的过程中,自动为您的应用集成阿里云百炼模型和应用能力 API |
