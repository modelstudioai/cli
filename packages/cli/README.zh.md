<div align="center">

<img src="https://raw.githubusercontent.com/modelstudioai/cli/main/assets/banner.jpg" alt="Aliyun Model Studio CLI" />

**阿里云百炼 (DashScope) AI 平台命令行工具**

[![npm version](https://img.shields.io/npm/v/bailian-cli?color=0969da&label=npm)](https://www.npmjs.com/package/bailian-cli)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18.17-brightgreen)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)](https://www.typescriptlang.org)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

[阿里云百炼 CLI 官方主页](https://bailian.console.aliyun.com/cli?spm=a2ty07.github) · [English](https://github.com/modelstudioai/cli/blob/main/README.md) · [API 文档](https://help.aliyun.com/zh/model-studio/) · [获取 API Key](https://bailian.console.aliyun.com/cn-beijing/?spm=a2ty07.github&tab=app#/api-key)

---

_千问对话、图像生成与编辑、视频生成与编辑、图像理解、语音合成与识别、_
_应用调用、记忆管理、知识检索、联网搜索 — 一行命令，触达所有 AI 能力。_

_专为 AI Agent 打造，每个命令均可作为结构化工具调用。_

</div>

## 功能特性

- **模型生成** — 文本、图像、视频、音乐、语音生成，支持编辑与参考生成
- **向量与重排序** — 创建文本/多模态向量（`bl embedding create`）与候选文档打分排序（`bl rerank`）
- **素材理解** — 图像、文档、音频、长视频的解析与问答
- **应用编排** — 调用百炼已发布的 Managed Agent、智能体和工作流，接入知识库、记忆库、联网搜索与 MCP 工具；并可在命令行创建/更新/发布/复制/删除智能体与工作流、编辑工作流画布
- **工作空间连接器** — 用 `bl connector tools --query` 查找工具，用 `bl connector schema` 查看所选账号下的入参，再用 `bl connector call` 执行。
- **原生 MCP 接入** — 将百炼 MCP 服务注册到 Codex、Claude Code、Cursor、Qoder、Qoder Work、千问办公（QwenWork）、Qwen Code、Gemini CLI 或 Pi
- **模型训推** — 决策训练数据准备（本地切分 / teacher 模型生成 / 全异步离线 Batch）、数据集校验上传、模型精调（SFT/DPO/CPT）、在隔离沙箱内执行强化学习（RL）训练（macOS/Linux）、通过 OpenAPI 提交 OPD 蒸馏训练、专属模型部署上线
- **批量推理** — CSV/JSONL 构造、异步 Chat/Embedding 任务创建与跟踪、原始结果/错误下载及可选 CSV，或同步单请求 Batch Chat
- **账号运维** — 授权登录、界面化配置、模型市场、用量与额度、限流提额、团队席位管理
- **套餐接入** — 支持 Token Plan 等订阅计划一键接到 CLI 和常见 Coding Agent

> **注意：** 应用编排、原生 MCP 接入、模型训推、账号运维和套餐接入目前仅支持中国站（aliyun.com）账号，暂不支持国际站 / 全球站账号。

## 示例 1：一句话生成一部电影短片

<p align="center">
  <a href="https://cloud.video.taobao.com/vod/dS2F4huqbw5Nfe5L3wwb3grz2q2DNYD3retq8dU-iHo.mp4">
    <img src="https://raw.githubusercontent.com/modelstudioai/cli/main/assets/showcase-short-film.jpg" alt="点击播放演示视频" width="720" />
  </a>
</p>

<p align="center"><i>👆 点击封面播放完整 2 分钟演示</i></p>

一部完整的 **2 分钟、16:9 电影感短片** —— 由一句自然语言端到端生成，**全程零手动剪辑**。这个示例展示了 AI Agent 如何把三个基础能力编排成一条多步创作流水线：

- **[Qwen Code](https://github.com/QwenLM/qwen-code)** —— Agentic coding 模型，解析用户意图、驱动整个工作流
- **[阿里云百炼 CLI](https://github.com/modelstudioai/cli/)** —— 调用 **HappyWan**，百炼的文生/图生/参考生视频模型
- **[spark-video Skill](https://github.com/JohnKeating1997/spark-video)** —— 负责场景拆分、分镜设计、镜头连贯性和最终拼接

### 唯一的提示词

> _“帮我生成一段日系影视风格，高中女生的青涩初恋故事，剧情高甜，让人看了想谈恋爱，2 分钟左右的视频，尺寸是 16:9。”_

## 示例 2：一句话构建短片导演 Managed Agent

<p align="center">
  <a href="https://cloud.video.taobao.com/vod/2v0GYLbJSQb2saj4iopTJDW3iRIHsintYlK-wTKbhqE.mp4">
    <img src="https://raw.githubusercontent.com/modelstudioai/cli/main/assets/showcase-managed-agent.jpg" alt="点击播放演示视频" width="720" />
  </a>
</p>

<p align="center"><i>👆 点击封面播放完整演示</i></p>

一句话构建一个可复用的云端短片导演，用于分镜设计、分镜图生成和视频创作：

- **[Qwen Code](https://github.com/QwenLM/qwen-code)** —— 理解需求并生成 Agent 配置
- **[阿里云百炼 CLI](https://github.com/modelstudioai/cli/)** —— 校验配置、预览变更并完成部署
- **[Managed Agent](https://bailian.console.aliyun.com/cn-beijing/?spm=a2ty07.github&tab=managed-agents#/managed-agents/quick-start)** —— 在云端运行导演角色及其 Skill 和工具

### 唯一的提示词

> _“帮我构建一个 managedagent 应用，能够实现短片拍摄，导演专家生成视频，然后也能进行设计对应的分镜图。”_

## 安装

**Agent 安装（推荐）**

把下面这句话发给你的 Agent，它会自行判断环境并完成安装与校验：

```text
请阅读：https://bailian.aliyun.com/cli/install.md 并按照说明为我安装阿里云百炼 CLI
```

**NPM 安装**

```bash
npm install -g bailian-cli
bl skill init
```

> 需要预先安装 Node.js >= 18.17。

**macOS/Linux 安装**

```bash
curl -fsSL https://bailian.aliyun.com/cli/install.sh | bash
```

> 无需预先安装 Node.js，安装脚本会自动安装 Bailian Skills。

**Windows 安装**

```powershell
irm https://bailian.aliyun.com/cli/install.ps1 | iex
```

> 无需预先安装 Node.js，安装脚本会自动安装 Bailian Skills。

## 快速开始

安装完成后，直接在 AI Agent 中描述你的任务，无需手动拼接命令。

| 场景             | 可以这样对 Agent 说                                                                     |
| ---------------- | --------------------------------------------------------------------------------------- |
| Managed Agent    | “帮我创建一个能够生成短片分镜和视频的 Managed Agent。”                                  |
| 图片和视频生成   | “生成一张穿着太空服的猫站在火星上的图片，再把它制作成一段视频。”                        |
| 语音识别         | “把这段音频转写成文字，专有名词识别不准的话帮我加上热词再试。”                          |
| 用量与额度       | “查看最近的模型用量、免费额度和限流情况。”                                              |
| 监控与告警       | “查看我的模型调用统计、失败明细和调用日志，并创建一条告警规则。”                        |
| 吞吐预留         | “查看我的吞吐预留及容量实例，并对容量进行扩缩、续订或释放，再等待操作完成。”            |
| 模型选型         | “推荐一个适合图片理解和智能客服的模型。”                                                |
| 模型评测         | “用这个 JSONL 文件建一个评测集并发布，然后用大模型评分维度评测 qwen-plus，给我看报告。” |
| 决策模型         | “用百炼决策模型给这张工单分流，并判断是否需要升级处理。”                                |
| 了解 Bailian CLI | “介绍一下 Bailian CLI 能帮我完成哪些任务，并根据我的需求推荐使用方式。”                 |

> 更多案例与使用场景：[阿里云百炼 CLI 官方主页](https://bailian.console.aliyun.com/cli?spm=a2ty07.github)

### 音乐生成

在[模型开通管理](https://bailian.console.aliyun.com/cn-beijing/settings/model-service-manage)单独开通 [HappyShrimp 2.0](https://help.aliyun.com/zh/model-studio/happyshrimp-music-generation-api-reference) 后，使用北京业务空间的 API Key 和专属域名。可用 `--base-url` 指定该域名。默认等待并保存 MP3。使用 `--lyrics` 自填歌词。参考创作和编辑都需要提供音频，可按顺序重复传入 `--audio`，最多三条已获授权的 MP3/WAV。

```bash
export DASHSCOPE_BASE_URL="https://<workspace-id>.cn-beijing.maas.aliyuncs.com"
bl music generate --prompt "安静的纯音乐" --async
bl task get --task-id "<task-id>" --output json
bl task download --task-id "<task-id>" --index 1 --out song.wav
bl music ref --audio ./demo.wav --prompt "参考音频1的节奏创作一首新曲"
bl music edit --audio ./demo.wav --prompt "把音频1改编为钢琴与弦乐合奏"
```

提交后使用同一业务空间查询。任务未完成时重复查询即可，重新提交会创建新的计费任务。下载链接有效期为 24 小时。

### 体验知识库

准备有效的 API Key 和工作空间后，先预览初始化计划：

```bash
bl knowledge init --workspace-id <workspace-id> --dry-run
```

知识库创建成功即持续按时计费，即使没有检索也一样。标准版一次性 720 小时额度由多个知识库共享，新用户开通后 30 天内有效；模型调用另计，当前账户剩余额度未知。查看计划与[计费规则](https://help.aliyun.com/zh/model-studio/billing-for-knowledge-base)，**确认本次操作后**，在同一命令中去掉 `--dry-run` 并添加 `--yes` 执行。

保留返回的 ID 和恢复记录。退出 CLI 或后续步骤失败不会停止计费；按返回的清理动作删除不再需要的知识库。检索及清理示例见 [Knowledge Studio 快速开始](packages/kscli/README.zh.md#快速开始)。知识库 Skill `bailian-knowledge` 通过 `bl skill init` 安装。

### Console 数据集与部署查询

```bash
bl dataset groups --page 1 --page-size 10 --output json
bl dataset version --dataset-group-id <组ID> --output json
bl dataset version --dataset-id <版本ID> --include-status --output json
bl file url --file-key <Console文件键> --output json
bl deploy instances --page 1 --page-size 10 --output json
```

先用 `dataset groups`（可加 `--name` 服务端筛选）获取 `records[].datasetGroupId`，再用 `dataset version --dataset-group-id <组ID>` 获取 `{result:[...]}`，其中包含 `result[].datasetId` 及可能返回的 `fileId`。查询详情用 `dataset version --dataset-id <版本ID>`，`--include-status` 仅详情模式可用。`--dataset-group-id` 与 `--dataset-id` 必选一个且不能同传。`fileId` 不是 `datasetId`，不能作为版本 ID 传入。组列表仅取一页，每组附带一条版本预览；`version --dataset-group-id` 不承诺返回全部版本，也不提供分页选项。原有 `dataset list` 的 API Key / `file_id` 语义保持不变。

以上只读命令使用 Console 鉴权。可选 `--workspace-id` 会在查询前解析对应空间的 Console 身份，解析失败即停止。`dataset version --dataset-id` 分开保留元信息与版本/任务状态，不推导校验成功或训练就绪；`file url` 仅解析下载地址；`deploy instances` 返回独立部署服务的单页数据（`records` 为列表、`items` 为总数），不是容量实例。原有 API Key 域的 `dataset get --file-id` 与 `deploy list` 保持不变。添加 `--dry-run` 可预览且不发送业务请求；框架更新检查和埋点遵循其配置。

### 模型评测

```bash
bl dataset create --name qa-evaluation --schema eval-chatml --file ./evaluation.jsonl --publish --output json
bl dataset version --dataset-id <版本ID> --follow --output json
bl eval target list --output json
bl eval task create --name qa-eval --target-id <模型ID> --scenario text-generation --dataset-id <版本ID> --dimension-ids <id,id> --dry-run
bl eval task get --task-id <任务ID> --follow --output json
bl eval report get --task-id <任务ID> --output json
bl eval ranking list --dimension-ids <id,id> --output json
```

评测集通过 `dataset create --schema eval-<格式>` 创建（Console 鉴权）：文件先在本地校验，再上传，由服务端一次性创建数据集组、首个版本并开始导入。加 `--publish` 会在导入完成后自动发布；不加则保持草稿，直到 `dataset publish --dataset-id`。评测任务只接受已发布的版本。`dataset groups --type evaluation` / `--scenario <scenario>` / `--non-empty` 可把 Console 数据集组列表收窄到评测集。

`bl eval` 覆盖评测对象、评测维度（评分器、版本与试运行）、自定义评测任务、报告与对比、基线、Case、人工标注、分桶与榜单。创建评测任务会在服务端发起模型推理，被评测模型与大模型评分维度都会产生费用；`task create` 及其他 `risk: high` 命令需要确认后执行。任意命令加 `--dry-run` 可预览请求，完整列表见 `bl eval --help`。

### RAG 音视频接入

`bl knowledge doc import --index-id <id> --doc-id <fileId>` 将历史文件导入已有库；`doc list --details` 查看文件级处理参数。支持音视频 parser、流式上传，以及检索/切片中的媒体来源展示。问答 JSON 将最终 answer 与 phases/tools/docs/usage/events 分开保存，quiet 只隐藏进度和过程提示，保留最终结果及完整 JSON 字段。参阅 [命令指南](https://github.com/modelstudioai/cli/blob/main/docs/knowledge/knowledge-cli-guide.md)。

## 模型用量、费用账单和免费额度

使用 `bl auth login --oauth` 登录。用量和账单通过 OpenAPI 查询，免费额度使用 Console 会话。用量和账单默认查询全部可见业务空间，指定单个空间请传 `--workspace-id`。

```sh
bl usage overview --days 7
bl usage models --days 7 --page 1 --page-size 20
bl billing details --days 7 --zero-filter true --page 2 --page-size 10
bl billing export --days 7 --zero-filter true --output-file ./billing.xlsx
bl benefit free-tier --quota-status all --page 1 --page-size 20
bl benefit free-tier free-quota-only --model qwen-plus --on --dry-run
```

这三条列表命令默认查询第 1 页，每页 20 条。模型用量每页最多 50 条，账单明细最多 20 条。查询较远的页面可能需要多次请求。翻页时保持时间范围、筛选、排序和每页条数不变。免费额度先筛选和排序，再分页。查询全部匹配结果时用 `--all` 代替分页参数。JSON 的 `items` 返回当前页，`pagination.hasMore` 表示是否还有下一页。

账单导出沿用 `billing details` 的筛选和排序，导出全部匹配行，不传分页参数。默认等待并保存到当前目录，可用 `--output-file` 指定新文件，已有文件不会被覆盖。只提交任务时用 `--async` 代替 `--output-file`。用 `bl billing export list` 查看最近任务，用 `bl billing export get --task-id <id>` 查询状态，加 `--output-file ./billing.xlsx` 可继续下载。

用完即停须指定范围（`--model` 或 `--all`）和方向（`--on` 或 `--off`）。确认后才将 `--dry-run` 换成 `--yes`。关闭后可能继续产生费用。

`usage stats` 和 `usage summary` 已停用，执行时仅提示迁移并以退出码 2 结束。查合计用 `usage overview`，查模型明细用 `usage models`。两者均需 OpenAPI 凭证，请显式传入 `--workspace-id` 保持原空间范围。原综合摘要中的免费额度请另用 `benefit free-tier` 查询。`usage free` 和 `usage freetier` 仍可用，建议迁移到 `benefit free-tier`。

## 稳定性全局研判

需要 Console 登录（`bl auth login --oauth` 或 `bl auth login --console`）。`monitor summary` 用一条只读命令跑完整条研判链路：总量、失败模型、逐模型根因定性、证据与分级待办。

```sh
bl monitor summary --days 30
bl monitor summary --days 7 --depth quick
bl monitor summary --days 30 --depth deep --top 8
bl monitor summary --days 7 --fail-on alert --output json
bl monitor summary --days 30 --out ./stability-report.json
```

`--depth quick` 只跑首层；`standard`（默认）加逐模型错误码构成、峰值日/峰值时段与交叉核对（告警覆盖、日志/投递开关、瞬时限流余量）；`deep` 再加失败日志采样，并在平台保留时回捞请求正文。`--model`、`--api-key-id`、`--channel`、`--source` 会收窄每一次取数。默认近 30 天（上限 31）、下钻失败模型前 5 个、峰值按 `+08:00` 对齐、4 路并行只读。

只给 `--sample` 不给 `--depth` 时自动按 `deep` 执行（会发 warning 说明，报告里 `analysis.depthPromoted` 记录）；`--sample` 与显式 `quick`/`standard` 同用会报用法错误。`--sample 0` 保留 deep 的补充证据，只跳过日志采样。

时间与其他 `monitor`/`log` 命令同口径，使用机器本地时区：不带偏移的 `--start-time`/`--end-time` 按本地时间解释，时间范围与峰值日/峰值时段都标出同一本地偏移，与日志里打印的调用时间对得上。需要绝对窗口时显式带偏移（或 `Z`）。`--start-time` 覆盖 `--days`，并发 warning 说明。`--api-key-id` 会同时收窄监控读取与两类日志采样；`--channel`/`--source` 收窄监控与审计读取（推理日志接口无这两个字段，报告会在证据缺口里说明）。`--concurrent` 约束所有并行阶段；日志采样固定串行以避开网关限流。

命令全程不写云资源：提额、建告警、开日志/投递只写进建议。缺数按 `unknown` + 原因码报告，不补零。审计日志最多回溯 168 小时；小时级 429 只用于相对峰值定位，可能欠采样；限流余量是当下 5 分钟瞬时值。定时巡检可用 `--fail-on warning|alert`：先输出报告，再以非零码退出。

`--out` 归档同一份 JSON 文档（text 模式亦然），且不覆盖已存在的文件。请求/响应正文仅在平台保留时包含，分享前请先检查文件内容。

## ParseX

通过业务空间专属 ParseX API 解析文档、音视频，并按 Schema 抽取结构化字段：

```bash
bl parsex parse submit --workspace-id <workspace-id> --file-url "https://example.com/document.pdf" --file-name document.pdf --output-file-format markdown --output json
bl parsex parse result --workspace-id <workspace-id> --biz-id <parse-biz-id> --follow --output json
bl parsex extract submit --workspace-id <workspace-id> --parsed-file-biz-id <parse-biz-id> --schema-file schema.json --output json
bl parsex extract result --workspace-id <workspace-id> --biz-id <extract-biz-id> --follow --output json
```

需要普通 API Key 和已获 ParseX 访问权限的业务空间。提交立即返回 `data.biz_id`，`result --follow` 等待完成。`schema.json` 为 JSON Schema 对象，例如 `{"type":"object","properties":{"title":{"type":"string"}}}`。`--file-url` 支持 HTTP(S) 地址和本地路径。本地文件上传到控制台 OSS，需控制台登录（`bl auth login --oauth`）。抽取还可复用保留期内的文档解析任务。处理配置、结果分片、OSS 凭证、dry-run 和轮询约定见 [ParseX 命令指南](docs/parsex.md)。

## 批量推理

```bash
bl batch convert --help
bl batch convert --file input.csv --output-file input.jsonl --model qwen-plus
bl batch create --file input.jsonl --dry-run
bl batch create --file input.jsonl
bl batch get --batch-id <id> --follow
bl batch download --batch-id <id> --csv
bl text chat --batch --model qwen-plus --message "你好" --timeout 3600
```

`--help` 提供 CSV、JSONL 和结果数据样例。`convert` 为本地转换，无需凭证；推理/任务命令使用模型 API Key。文件推理统一使用异步任务 `create → get → download`：`create` 上传/提交后返回任务 ID，不等待任务完成；通过 `get` 查询，完成后用 `download` 下载结果。转换/下载产物逐文件原子发布，不静默覆盖，部分下载失败可用 `--force` 重跑恢复。JSONL 是保真结果，CSV 为有损展示；导入 ID 请选择文本类型以保留前导零。Ctrl-C 仅停止本地轮询，不取消远端任务。

`text chat --batch` 发送单次同步请求并等待响应，不创建异步任务 ID。使用 `--message` 或 `--messages-file`；后者表示同一请求的对话上下文，不表示文件中的独立请求。请求总超时默认为 300 秒（`--timeout`：60–3600 秒）。超时、Ctrl-C、断线不保证服务端已取消执行。

同步 Batch Chat 强制非流式。`--batch` 优先于 `DASHSCOPE_BASE_URL` 和 Profile 中的地址。使用 Batch 地址或代理时可显式传入 `--base-url`。不支持显式指定实时地址、国际站或 Token Plan。Batch 可用范围和限制取决于服务与模型。dry-run 不调用业务 API、不写产物或目录，框架更新检查/遥测遵循其配置。

## 认证方式

### 阿里云 OAuth（推荐）

`bl auth login --oauth` 使用授权码与 PKCE 获取 OAuth 凭据，再置换 STS；STS 同时用于获取百炼 Console token 和签名调用 OpenAPI。`--console-site <domestic|international>` 选择站点（缺省 `domestic`）。正式 IAM 应用 ID 与授权/换票端点已按站点内置，线上首次登录无需任何端点参数：

```bash
bl auth login --oauth --config aliyun
```

IAM 重定向 URI 应登记为 `http://127.0.0.1:12345/oauth/callback`。NativeApp 本机回环回调允许随机端口，但协议、主机和路径必须一致；CLI 仅接受 `/oauth/callback`，不接受根路径或末尾额外的 `/`。

线上端点按显式参数 > 所选 Profile > 默认地址解析；之后可以复用已保存的应用 ID 和端点。`--dry-run` 仅展示计划，不打开浏览器、不读凭据文件、不换票。`--console-region <cn-beijing|ap-southeast-1>` 只决定写入 config.json 的 `console_region` 与控制台路由；OAuth 授权/换票端点仅由站点决定。缺省按站点推导：国内 `cn-beijing`，国际 `ap-southeast-1`。

国际站：`bl auth login --oauth --console-site international`。国际站预发与线上 IAM 应用均已获批，client ID 已内置；线上登录自动使用国际站 signin/oauth 域名，预发登录方式与国内一致。

SSH、容器等无法打开浏览器的环境可加 `--no-browser`：在电脑或手机上打开本次生成的链接并授权，再把地址栏中完整的回调 URL（含 `code` 和 `state`）粘回同一个 CLI 会话。回调地址为 `http://127.0.0.1:12345/oauth/callback`，不监听端口，浏览器提示连接失败是正常现象。只有 CLI 能关闭终端回显时才隐藏输入，否则会提醒回调 URL 可能被显示。通过 SSH 交互登录时，用 `ssh -t user@host 'bl auth login --oauth --no-browser'`；在 Docker 里，用 `docker exec -it` 分配 TTY。CLI 不会把回调 URL 保存到输入历史。这仍需人工授权，不是设备码登录或无人值守的 CI 鉴权。

```bash
bl auth login --oauth --config aliyun --no-browser
```

示例同样适用于首次登录；`--client-id` 与 `--authorization-url` 仅用于覆盖内置默认。

#### 国内预发控制面

用 `BAILIAN_PRE=1`（也接受 `true`）切换预发控制面：国内 `cn-beijing`，或配合 `--console-site international` 使用国际 `ap-southeast-1`；未设置、空值、`0` 或 `false` 使用线上。预发 Profile 独立保存在配置目录下的 `pre/`，不会复用线上控制台凭据或通用 AK/SK 环境变量。预发模式下 CLI 按规则改写已知 host（`dashscope` / `dashscope-intl` / `dashscope-us` → `pre-dashscope`，`batch.dashscope` → `pre-batch.dashscope`，`{workspace}.{region}.maas` → `{workspace}.{region}.pre-maas`），入口不再拦截命令；预发后端未就绪时按普通请求错误暴露。例外：`finetune rl` / `opd` 只把 API Key 交给沙箱内 SDK，SDK 使用自带的线上管理面网关，因此在 `BAILIAN_PRE` 下仍会打到线上。

```bash
BAILIAN_PRE=1 bl auth login --oauth --dry-run
BAILIAN_PRE=1 bl auth status
```

预发 OAuth 和已支持的 OpenAPI 端点自动选择。启用 Console 调用前，须确认预发 CLI 网关协议并设置 `BAILIAN_PRE_CONSOLE_GATEWAY`；使用原生浏览器登录还须确认登录页和回调可信源，并设置 `BAILIAN_PRE_CONSOLE_ORIGIN`。CLI 不改变 hosts/代理。未经确认的地域不会自动回退到线上 OpenAPI 端点。

阿里云 OAuth 凭据以**明文**存放在配置目录下独立的 `oauth/<session_ref>.json` 中，不写入主配置。文件采用原子写入；Unix 上目录和文件分别为 `0700` 和 `0600`，Windows 要求私有 ACL。不使用钥匙串或系统凭据服务，请勿共享或备份到不受保护的位置。旧加密会话不迁移，需要重新登录。Console 与 OpenAPI 共享 OAuth/STS 续期。`auth status` 仅展示当前配置，不在线验证或刷新；完整 `auth logout` 或 `auth logout --aliyun` 会撤销 RT，部分 `--console`/`--open-api` 退出仅停用对应域。OAuth 登录保留已有模型 API Key，不创建推理密钥、不初始化工作空间、不改 hosts/代理，也不自动开通付费服务。

### 控制台浏览器登录（兼容）

同一个 Profile 可以同时保存 API Key、Console 登录态和 OAuth。登录 OAuth 会保留可用的 Console Token。调用控制台时优先复用该 Token，缺失或已知失效时优先用可用的 OAuth 兑换，再尝试静态 AK/SK。

控制台能力命令（模型列表、应用列表、工作空间、账号用量与额度、限流提额、控制台直调）可使用此浏览器登录或上面的阿里云 OAuth。非预发环境下，Profile 缺少 Key 且已保存 OAuth 会话、Console 登录态或长期 AK/SK 时，首次执行必须使用普通 API Key 的内置命令会通过控制台网关创建并保存普通 API Key。已有 Key 和显式连接参数优先。Token Plan 等订阅计划推理不能使用 `--console`，请使用下面的 API Key 登录方式。

```bash
bl auth login --console
```

国际站请使用 `--console-site international`。

CLI 始终打印登录地址。若要自行选择浏览器，请保持命令运行，并在**同一台机器**的浏览器中打开地址：

```bash
bl auth login --console --no-browser --console-site international
```

浏览器拦截本地回调时，请检查控制台站点的本地网络权限，或尝试 Firefox。PNA 兼容响应头不能绕过 Chrome 的本地网络权限或 Safari 的混合内容限制。15 分钟内未收到回调会登录失败（退出码 5），不会视为成功。

如果已有有效的控制台 access token，可通过 stdin 导入，无需浏览器或本地回调服务。必须指定 token 实际所属的地域与站点；以下为 POSIX shell 示例：

```bash
bl auth login --console --token-stdin --console-site international --console-region ap-southeast-1 < /path/to/console-token.txt
```

输入只能是一个原始 token（不超过 64 KiB），不接受 JSON 或 `Bearer ...`；为避免凭证回显，不接受终端交互输入。请使用受保护的文件或可信管道，不要把 token 放进命令参数或 shell 历史，使用后清理临时凭证文件。CLI 校验通过才保存；失败时保留原凭证和激活的 Profile。加上 `--config <name>` 可在成功后写入并激活指定 Profile。此方式仅导入控制台会话，不创建模型 API Key。

### API Key

内置命令优先使用已有的 API Key。命令必须使用普通 API Key 且缺少 Key 时，CLI 可用当前 Profile 的 Console 登录态、OAuth 或静态 AK/SK 自动创建普通 API Key，保存到该 Profile 并提示。切换工作空间不会自动替换已有的 Key，跨空间使用时请确认 Key 有权访问目标空间。

自动创建时，CLI 依次读取命令支持的 `--workspace-id`、环境变量 `BAILIAN_WORKSPACE_ID` 和 Profile 的 `workspace_id`。指定空间后，CLI 在该空间创建 Key。实时推理从首次请求起就优先使用显式配置的 `base_url`，未指定时使用该空间的官方推理地址。无法确定目标空间时停止创建。未指定空间时使用当前 Console 空间，要求专属端点的命令会先提示配置空间。`--dry-run` 不会建 Key。

**国内站（北京）** 的云端 Skill 命令、MCP 服务管理命令（含 `bl mcp connect`）和 `bl mcp tool` 的所有子命令使用北京工作空间专属地址。CLI 依次读取 `--workspace-id`、环境变量 `BAILIAN_WORKSPACE_ID` 和生效 Profile 的 `workspace_id`。可用 `bl config set workspace_id <id>` 配置一次。工作空间 ID 优先于国内站官方模型地址。未指定 ID 时，可用已配置的北京工作空间专属地址。若只配置了 DashScope 公共地址，还需提供工作空间 ID。自定义代理地址保持不变。

使用百炼 API Key 查询云端 Skill，例如 `bl skill search --keyword pdf --type official`。用结果中的 `skill_code` 执行 `bl skill get --code <skill_code>`，可查看最新版本及本地安装路径。省略 `--type` 会同时检索官方 Skill 和当前工作空间的私有 Skill。`skill get` 默认读取最新版本包中 `mcp-config.json` 声明的 MCP 服务编码。只需元数据时，加 `--with-mcp false` 可跳过下载。

用 `bl skill add --code <skill_code> --agent cursor --scope project` 安装搜索到的 Skill。加 `--skill-version 1.0` 可固定版本。`bl skill list --scope project` 显示安装位置和状态。`bl skill update --code <skill_code> --scope project --diff --dry-run` 预览更新，去掉 `--dry-run` 后应用。`bl skill remove --code <skill_code> --agent cursor --scope project` 只移除该 Agent 的本地安装，可离线执行。

国内站的 `bl skill list` 默认合并 Skill OpenAPI（`store`）和公开 OSS Registry（`oss`）的查询结果。`bl skill search` 默认搜索云端目录。

`bl skill update` 和 `bl skill update --all` 都会更新所选范围内已安装的 Skill，先更新云端 Skill，再更新 OSS Skill。更新云端 Skill 需要北京工作空间的 API Key。所选范围内只安装了 OSS Skill 时，无需 API Key。

要限定 `list` 或 `update` 的来源，可用 `--source store` 或 `--code <skill_code>` 选择云端，用 `--source oss` 或 `--name <name>` 选择 OSS。`bl skill update --name all` 只更新已安装的 OSS Skill。

**国际站** 暂不支持 Skill OpenAPI。`bl skill list`、`bl skill search`、`bl skill update` 和 `bl skill update --all` 默认只使用公开 OSS Registry，无需 API Key。指定 `--source store`、`--type private` 或用 `--code` 访问云端时，CLI 会报错并提示如何使用 OSS。仍可用 `bl skill remove --code <skill_code>` 离线卸载。

`bl skill list` 按来源分行列出同名 Skill，分别显示各 Agent 的安装状态。默认输出 JSON，目录记录的 `source` 为 `store` 或 `oss`。合并列表中，没有安装记录的本地目录标记为 `local`，每个路径只列一次。`registry` 保留云端地址，新增的 `registries.store` 和 `registries.oss` 分别给出两个目录的地址。`updatedAt` 如有返回，表示 OSS 索引的更新时间。用 `bl skill list --status installed,outdated --output text` 可在表格的 `SOURCE` 列查看来源。

各站点均可用 `bl skill list --source oss` 浏览公开目录，或用 `bl skill search --source oss --keyword video` 搜索。执行 `get`、`add`、`update` 或 `remove` 时，用 `--name` 传入 OSS 中的 Skill 名称。例如，`bl skill add --name spark-video` 安装一个公开 Skill，`bl skill add --all` 安装公开 OSS Registry 中的全部 Skill。

运行 Skill 命令时，CLI 会检查所选来源中未固定版本的已安装项，并在 stderr 提示可用更新。检查会复用本次目录查询，版本信息缓存 24 小时，卸载时只读有效缓存。`bl skill update` 默认以文本表格列出各 Agent 的状态、原因和安装路径。遇到链接冲突时，查看 `REASON` 和 `INSTALLED_PATH` 即可定位路径。脚本可用 `--output json` 获取结构化报告。

国内站安装 Skill 时默认开通包内声明且尚未启用的 MCP 依赖，可能产生费用。使用 `--dry-run` 可预览开通计划。国际站执行 `bl skill add --name <name>` 或 `bl skill add --all` 时，CLI 会安装 OSS Skill，跳过 MCP 自动配置并发出警告。加 `--with-mcp false` 可跳过配置且不显示此警告。

默认情况下，`bl skill init`、`bl skill add` 和 `bl skill update` 会把 Skill 安装到 `~/.bailian/skills`，并链接到检测到的每个编程 Agent。如果只想保留在 `~/.bailian/skills`，执行 `bl config set --key skill_fanout --value false`；显式指定 `--agent <id>` 时仍会安装到该 Agent。

千问办公（QwenWork）使用 `~/.qwenworkcn/skills`。用 `bl skill add --name bailian-protocol,bailian-gen --agent qwenwork` 可只安装到千问办公。自动分发时，CLI 会保留千问办公独立安装的同名 Skill 并提示。

**MCP 路由** 取决于模型地址和 Profile。若使用国际站官方模型地址，或未配置模型地址且 Profile 属于国际站，MCP 管理命令和 `bl mcp tool` 子命令会在发送请求前报错。在这两种情况下，`bl mcp tools` 和 `bl mcp call` 须通过 `--url <endpoint>` 指定 MCP 会话端点。该端点会收到 API Key，请仅使用可信地址。国内站这两个命令默认使用模型 Base URL。

使用百炼普通 API Key 即可列出已启用的 MCP 服务（`bl mcp list`）、查看服务详情和工具（`bl mcp get --server <code>`），以及管理自定义服务（`bl mcp create`、`update`、`delete`）。可用 `--dry-run` 预览变更。删除自定义服务须执行 `bl mcp delete --server <code> --yes`。

可用自然语言查找工具，例如 `bl mcp tool search --query "查询订单" --limit 5`。推荐请求可能触发 OneKey 服务开通。已知服务编码时，可用 `bl mcp tool list --server <code>` 通过 OpenAPI 查看工具和入参定义。查询工具也可能触发 OneKey 服务开通。两个命令都支持用 `--dry-run` 在本地预览。要通过真实 MCP 会话查看工具，可用 `bl mcp tools --server <code>`。

通过 OpenAPI 调用工具可用 `bl mcp tool call --server <code> --tool getOrder --arg orderId=A123`。用 `--dry-run` 可预览参数。调用工具可能触发 OneKey 服务开通。通过 MCP 会话调用同一工具可用 `bl mcp call --target <code>.getOrder --arg orderId=A123`。两个命令都先取 `--json`，再按顺序应用 `--arg`，最后用 `--query` 的文本覆盖同名参数。

使用 `bl mcp activate --server <code,...>` 或 `bl mcp deactivate --server <code,...>` 可批量开通或停用官方和自定义服务，去重后最多 30 个。用 `--dry-run` 可预览变更。开通 OneKey 服务可能下单。停用自定义服务会保留已保存的配置。

用 `bl mcp connect --server <code> --transport streamable-http --agent cursor` 注册工作空间端点。接入时默认开通尚未启用的服务。用 `--and-activate=false` 可仅接入已启用的服务。项目级注册需在项目根目录加 `--scope project`。Agent 配置和备份可能含有 API Key。用 `bl mcp disconnect --server <code> --agent cursor` 可离线移除相同作用域的本地托管注册。

使用 `bl token-plan status --include-prices` 同时查看状态与公开报价。授权后使用 `--dry-run` 预览席位、续费、代扣和接入计划，可能读取远端状态。仅在核对目标及影响并明确同意后传 `--yes`。写后显示待核验时，先回查，勿盲目重试。

个人版密钥的 `--dry-run` 仅检查本地文件。重置时先运行 `bl token-plan key reset --secret-file <新文件>`，核对控制台账号、站点、密钥 ID 和保存位置。确认旧密钥立即失效的影响后，在原命令中添加 `--confirm-target <显示的确认码> --yes`。目标变化时，CLI 会停止重置。

| 任务           | 命令（在 `bl token-plan` 后使用）                                                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API Key        | `key get --include-derived` 列出个人版主、子密钥 ID。`key create` 和 `key reset` 默认操作主密钥。创建子密钥传 `--parent-key-id`，重置子密钥还需 `--child-key-id`。重置后旧密钥立即失效。                 |
| 密钥文件       | 个人版写入和团队版 `create-key` 均需 `--secret-file <新文件>`，创建时可传 `--name`（默认 `CLI`）和 `--description`。                                                                                     |
| 团队席位       | `list-seats` 默认取完分页。`add-member` 使用已知的 `--account-name`，服务端返回账号 ID。分配和回收用 `assign-seats`、`revoke-seats`，重复传 `--account-id`。回收只影响席位。                             |
| 邀请链接       | `invite link get/create/revoke` 需 `--org-id`。生成时指定 `--sso-source`、`--expire-type` 和 `--secret-file`。链接与密钥只写入新建的 0600 私有文件，Windows 请使用 WSL。                                 |
| 自动续费与代扣 | `autorenew periods` 查可选周期，`autorenew set --edition team --mode on --period 1M --dry-run` 预览。使用 `payment get`、`payment unbind` 查询和解除代扣，显式指定版本。                                 |
| 赠送额度       | `bl usage token-plan --output json` 查询个人版赠送额度，单位为 Credits。                                                                                                                                 |
| 接入           | `connect --agent codex --edition personal --model <模型> --preview` 预览。写入需指定 `--key-file <私有文件>` 并移除 `--preview`。可重复传 `--with-tools <权益码>` 查询指引。不会自动发起推理或安装工具。 |

使用 `bl token-plan catalog --anonymous --region cn-beijing` 只查公共目录。登录后可查看工具权益，加 `--include-models` 可核对供应商和规格。公开报价不代表本人到手价或购买资格，购买前请在 `buy` 链接核价，价格变化时停止确认。

登录后运行 `bl token-plan catalog --edition personal`，可按档位查看购买状态和原因。加 `--output json` 读取 `editions[].offers[].eligibility`。CLI 根据订阅档位、库存和报价预估，`purchasable` 为 `true` 表示可新购或升级，为 `null` 表示无法确认。请在购买页核对计费周期和最终资格。

运行 `bl token-plan catalog` 可免登录查询各版本模型数量、个人版价格和售卖状态。国内站个人版按月、季、年询价，月度 Credits 为控制台套餐卡片参考值，实际额度以 `status` 为准。用 `--edition team` 查看国内站单席月付、年付报价和每月额度。国际站团队版支持单席月付与年付美元询价，档位与额度采用已核对的商品配置，金额实时查询且不含税，账号税费以购买页为准。JSON 标注档位配置来源及核对日期。各周期均展示整期总价。JSON 的 `price` 保留月价，`prices` 按周期列出报价。加 `--include-models` 展开模型列表。实际成交价以控制台为准。

运行 `bl token-plan autorenew get` 只读查看个人版与团队版的自动续费状态和续费周期。可用 `--edition personal` 或 `--edition team` 单独查询。个人版还需要 Console 访问权限。`bl token-plan status --edition all` 的 `autoRenew` 字段包含相同结果，团队版到期时间按席位查看。查询不会改变续费设置或触发支付。

使用 OpenAPI 凭证运行 `bl token-plan account get` 查看当前账号在各组织和工作空间中的角色及成员状态。运行 `bl token-plan org get` 查看当前组织、所有者账号 ID 和单点登录方式。登录方式查询失败时仍保留组织信息。

运行 `bl token-plan status --edition all` 可用同一 OpenAPI 身份同时查询个人版和团队版（推荐 `bl auth login --oauth`）。JSON 中 `account` 和 `organization` 分别提供账号、组织及工作空间角色、单点登录方式。个人、席位和共享包额度分别展示。单侧失败时，JSON 中该版本为 `null`，查看 `partial` 和 `errors` 确认原因。省略 `--edition` 默认汇总可查范围。`checks` 提供判断依据和恢复指引，`warnings` 记录缺项。个人版按模型、工具和单位分别列出近 24 小时消耗，额度展示剩余量。团队版可用 `--tier standard --assignment assigned` 筛选席位，`mine` 仅在可核对时标记归属。

登录控制台后，运行 `bl token-plan status --edition personal` 查看个人订阅、额度与重置时间、赠送额度、工具权益和额外用量包。使用 `--output json` 时，可通过 `partial` 和 `errors` 判断哪些查询未成功。

只查用量时运行 `bl usage token-plan --output json`。`promoStatus` 为 `reported` 时读取剩余赠送额度 `promoRemainingCredits`，总额和已用量分别看 `promoTotalCredits`、`promoUsedCredits`，缺失值不能按零处理。个人版 `status` 将这些字段放在 `usage` 下。抵扣顺序为套餐内额度、赠送额度、额外用量包。赠送额度随套餐到期。

运行 `bl token-plan status --edition team` 分页汇总可见的有效席位，查看分配状态、剩余 Credits、周期结束和订阅到期时间。加 `--seat-id <id>` 只查看一个席位。团队版使用 OpenAPI 凭证（支持 `bl auth login --oauth`），默认在 `sharedPackages` 中单独汇总生效共享用量包的余额和最近周期结束时间。指定 `--seat-id` 时跳过共享包。查询不完整时检查 `partial` 和 `errors`。缺失额度显示为 `—`。

使用已有的普通 API Key 或 Token Plan 订阅 Key，都执行同一条命令：

```bash
bl auth login --api-key <API_KEY>
```

托管 Agent 用量查询使用工作空间 API Key 和 AgentStudio 端点。运行 `bl managed-agent usage summary --workspace-id <workspace-id> --dimension session --session-id <id>` 查询单个 Session 的累计用量。也可以通过 `BAILIAN_WORKSPACE_ID` 或 Profile 的 `workspace_id` 指定工作空间。其他地域的 AgentStudio 端点或自定义网关可通过 `--base-url` 指定，工作空间域名须与所选工作空间 ID 一致。`bl managed-agent usage trend --help` 可查看工作空间和 Agent 的趋势查询参数。

普通 Key 前往 [DashScope 控制台](https://bailian.console.aliyun.com/cn-beijing/?spm=a2ty07.github&tab=app#/api-key) 获取，Token Plan Key 前往 [订阅详情](https://bailian.console.aliyun.com/cn-beijing?spm=a2ty07.github&tab=plan#/efm/subscription/overview) 获取。

### 阿里云 OpenAPI AK/SK

Token Plan 的席位与成员管理及控制台换票需要 OpenAPI 凭据，可使用阿里云 AccessKey/STS 或阿里云 OAuth 会话。线上可运行配置引导（`bl auth login --open-api`），打开控制台引导页（[中国站](https://bailian.console.aliyun.com/aksk-guide) / [国际站](https://modelstudio.console.alibabacloud.com/aksk-guide)），或前往 [RAM 控制台](https://ram.console.aliyun.com/manage/ak) 获取 AccessKey。预发不提供浏览器引导，请显式提供预发 AccessKey 或使用阿里云 OAuth。无人值守的管控场景可通过环境变量注入 `BAILIAN_ACCESS_KEY_ID` / `BAILIAN_ACCESS_KEY_SECRET`（或 `ALIBABA_CLOUD_*`）；本机无浏览器时的交互式 OAuth 使用 `bl auth login --oauth --no-browser`，在其它设备授权后粘回完整回调 URL。

> 建议：创建 RAM 子账号并授予最小权限，避免使用主账号 AK/SK。

```bash
# 打开引导页（会打印引导地址与可粘贴的后续配置命令）
bl auth login --open-api

# 只打印引导地址与后续命令，不自动打开浏览器
bl auth login --open-api --no-browser

# 国际站引导页
bl auth login --open-api --console-site international --no-browser

# 若已有 AccessKey，直接配置
bl auth login --open-api --access-key-id LTAI5t... --access-key-secret ...
```

## 配置

```bash
# 查看当前配置
bl config show

# 查看全部配置档
bl config list

# 切换配置档
bl config use --name token-plan

# 将 CLI 界面切换为中文
bl config set --key language --value zh-CN
```

配置文件位置：`~/.bailian/config.json`

## 更新

```bash
bl update
```

`bl update` 将 CLI 升级至最新版本，升级时只同步已安装的 OSS Skill。国内站如需同时更新云端 Skill，可运行 `bl skill update`。每个版本的变更详情记录在 [CHANGELOG.zh.md](https://github.com/modelstudioai/cli/blob/main/CHANGELOG.zh.md)。

## 参与贡献

欢迎提 Issue、Feature Request 和 PR。开发环境搭建、仓库结构、新增/修改命令的工作流请见 [CONTRIBUTING.zh.md](https://github.com/modelstudioai/cli/blob/main/CONTRIBUTING.zh.md)。

欢迎扫码加入阿里云百炼 CLI 钉钉用户交流群，获取使用答疑、问题排查、Bug 反馈和使用经验交流支持。

<img src="https://raw.githubusercontent.com/modelstudioai/cli/main/assets/dingtalk-group.png" alt="阿里云百炼 CLI 钉钉用户交流群" width="240" />

## 相关链接

用 `bl memory library` 和 `bl memory rule` 管理应用记忆库与抽取规则，用 `bl memory entity` 定位用户。Memory 用户文档：[能力矩阵](https://github.com/modelstudioai/cli/blob/main/docs/memory/cli-matrix.md) · [命令指南](https://github.com/modelstudioai/cli/blob/main/docs/memory/memory-cli-guide.md)。

| 资源                       | 地址                                                                                                |
| :------------------------- | :-------------------------------------------------------------------------------------------------- |
| 阿里云百炼 CLI 官方主页    | https://bailian.console.aliyun.com/cli?spm=a2ty07.github                                            |
| DashScope API 文档         | https://help.aliyun.com/zh/model-studio/                                                            |
| 通义千问模型列表           | https://help.aliyun.com/zh/model-studio/getting-started/models                                      |
| 阿里云百炼控制台           | https://bailian.console.aliyun.com/?spm=a2ty07.github                                               |
| 获取 API Key               | https://bailian.console.aliyun.com/cn-beijing/?spm=a2ty07.github&tab=app#/api-key                   |
| 获取 Token Plan API Key    | https://bailian.console.aliyun.com/cn-beijing?spm=a2ty07.github&tab=plan#/efm/subscription/overview |
| 获取 AccessKey（配置引导） | https://bailian.console.aliyun.com/aksk-guide                                                       |
| 获取 AccessKey（RAM）      | https://ram.console.aliyun.com/manage/ak                                                            |
