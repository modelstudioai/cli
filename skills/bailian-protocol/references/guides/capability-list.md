# Capability list

Hand-maintained capability list for host-agent discovery under Capability reach (47 entries).
Single source of truth for list content in this skill.
Do not invent entries from memory; lay out only what is listed here.
T1 first-install tips stay in `INSTALL.md` / CLI `quickStartTasks` — this file does not redefine them.
**能力域** = owning domain skill for that row (relative link from this file).
Snapshot baseline: product doc §4.4 (2.11.0, 40 rows); rows below fold in changelog additions through 2.24.0 (new ids + purpose/changelog notes on changed rows).

## Full-pull section titles (hard)

When laying out the **full** capability picture, group **only** by 能力域. Section headings **must** use the fixed 展示名 below (row order = section order). Do **not** invent titles (e.g.「Agent 基础设施」「通用能力与平台管理」), merge domains, or invent extra categories.

| 能力域                | 展示名（固定）       |
| --------------------- | -------------------- |
| bailian-cli           | 平台与通用能力       |
| bailian-gen           | 多模态生成与理解     |
| bailian-web-search    | 联网搜索             |
| bailian-knowledge     | 知识库               |
| bailian-memory        | 个人记忆             |
| bailian-finetune      | 精调 / 数据集 / 部署 |
| bailian-opd           | 在线蒸馏 OPD         |
| bailian-managed-agent | Managed Agent        |
| bailian-sandbox       | 沙箱                 |

## Capability rows

| id        | name (zh) | 能力域                                       | purpose (zh)                                                   | entry                             | changelog                                                                                                    |
| --------- | --------- | -------------------------------------------- | -------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| text-chat | 文本对话  | [bailian-cli](../../../bailian-cli/SKILL.md) | 在命令行里和文本模型对话，可开思考、联网、内置工具与结构化输出 | bl text chat --message <你的问题> | 既有入口；1.15.0 Responses API；2.6.1 同步批量；2.8.3 内置联网；2.18.0 --builtin-tool；2.24.0 默认 qwen4-max |

| omni | 多模态对话 | [bailian-gen](../../../bailian-gen/SKILL.md) | 让模型看图、听音频，边聊边语音回答 | bl omni --message <你的问题> --image <图片路径> | 既有入口；2.9.0 默认模型变化 |
| vision | 视觉理解 | [bailian-gen](../../../bailian-gen/SKILL.md) | 让模型解析图片、图表、文档和长视频；可切 OCR 任务 | bl vision describe --image <图片路径> | 既有入口（1.1.0）；1.6.1 默认模型升级；2.18.0 --ocr-task |
| image-generate | 图片生成 | [bailian-gen](../../../bailian-gen/SKILL.md) | 用文字描述生成图片 | bl image generate --prompt <画面描述> | 既有入口；1.14.1 默认 Qwen-Image 3.0；2.7.2 auto 路由 |
| image-edit | 图片编辑 | [bailian-gen](../../../bailian-gen/SKILL.md) | 用文字指令编辑已有图片，支持多图合成 | bl image edit --image <图片路径> --prompt <编辑要求> | 既有入口；1.11.1 --function；2.7.2 auto 路由 |
| video-generate | 视频生成 | [bailian-gen](../../../bailian-gen/SKILL.md) | 用文字、图片或本地文件生成视频 | bl video generate --prompt <画面描述> | 既有入口；1.18.0 默认 Wan3.0、支持 --file；2.21.0 默认 HappyWan |
| video-ref | 参考生视频 | [bailian-gen](../../../bailian-gen/SKILL.md) | 用多张参考图生成视频，保持主体与场景稳定 | bl video ref --prompt <画面描述> --image <参考图> | 既有入口（1.1.0）；1.18.0 默认 Wan3.0；2.21.0 默认 HappyWan |
| video-edit | 视频编辑 | [bailian-gen](../../../bailian-gen/SKILL.md) | 用自然语言指令编辑视频，如风格转换、对象替换 | bl video edit --video <视频路径或URL> --prompt <编辑要求> | 既有入口（1.1.0） |
| video-retalk | 视频口型驱动 | [bailian-gen](../../../bailian-gen/SKILL.md) | 根据驱动音频生成人像口型视频 | bl video retalk --video <视频> --audio <音频> | 2.12.0 新增 |
| video-style | 视频风格转换 | [bailian-gen](../../../bailian-gen/SKILL.md) | 按预设风格转换视频（非提示词编辑） | bl video style --video <视频URL> --style <0-7> | 2.12.0 新增 |
| speech-synthesize | 语音合成 | [bailian-gen](../../../bailian-gen/SKILL.md) | 把文本合成为语音，多音色可选、可克隆 | bl speech synthesize --text <要朗读的文本> --voice <音色ID> | 既有入口；1.18.0 独立默认模型；2.12.0 默认 qwen-audio-3.1-tts-flash；`--voice` 必填 |
| speech-recognize | 语音识别 | [bailian-gen](../../../bailian-gen/SKILL.md) | 把音频转成文字，支持热词增强与热词表管理 | bl speech recognize --url <音频URL> | 既有入口；1.23.0 热词与 vocabulary 管理 |
| search-web | 联网搜索 | [bailian-web-search](../../../bailian-web-search/SKILL.md) | 搜索互联网实时信息，默认走模型内置搜索 | bl search web --query <搜索词> | 既有入口（1.1.0）；2.8.3 模型搜索模式为默认；2.24.0 默认文本模型随 qwen4-max |
| embedding | 向量嵌入 | [bailian-cli](../../../bailian-cli/SKILL.md) | 创建文本或多模态向量，供检索与相似度计算 | bl embedding create --text <文本> | 2.18.0 新增 |
| rerank | 结果重排序 | [bailian-cli](../../../bailian-cli/SKILL.md) | 对候选文档做文本或多模态重排序 | bl rerank --query <查询> --document <候选文档> | 2.18.0 新增 |
| batch | 异步批量推理 | [bailian-cli](../../../bailian-cli/SKILL.md) | 把大批请求提交为异步批量任务，跑完下载结果 | bl batch create --file <输入.jsonl> | 2.6.1 新增 |
| parsex | 文档解析与字段抽取 | [bailian-cli](../../../bailian-cli/SKILL.md) | 解析文档和音视频，或按 JSON Schema 抽取字段并附原文引用 | bl parsex parse submit --file-url <文档URL> | 2.7.0 新增 |
| decision | 决策模型推理 | [bailian-cli](../../../bailian-cli/SKILL.md) | 调用决策模型，一次返回选择、判断或打分结果 | bl decision --state <待判断内容> --questions <问题定义> | 2.2.2 新增 |
| eval | 模型评测 | [bailian-cli](../../../bailian-cli/SKILL.md) | 管理评测对象、维度、任务、报告与排行榜 | bl eval task list | 2.17.0 新增 |
| flow-agent | 调用百炼应用 | [bailian-cli](../../../bailian-cli/SKILL.md) | 在命令行里调用你在百炼建好的智能体或工作流 | bl flow-agent call --app-id <应用ID> --prompt <你的问题> | 2.10.0 新增组；2.9.0 app 组弃用、由它替换 |
| knowledge-search | 知识库检索与问答 | [bailian-knowledge](../../../bailian-knowledge/SKILL.md) | 对已建好的知识库做语义检索或多轮问答 | bl knowledge chat --message <你的问题> --agent-id <服务ID> | 1.6.0 新增；2.5.0 旧 retrieve 移除 |
| knowledge-manage | 知识库搭建与管理 | [bailian-knowledge](../../../bailian-knowledge/SKILL.md) | 建库、传文档、调切片、部署检索问答服务 | bl knowledge init | 1.16.0 全生命周期；2.6.0 init／目录同步／多媒体；2.22.0 service enable_* 布尔与 status 筛选 |
| memory | 记忆库 | [bailian-memory](../../../bailian-memory/SKILL.md) | 跨会话记住用户偏好与事实，支持本地归档同步与应用记忆库／规则管理 | bl memory add --user-id <用户ID> --content <要记住的内容> | 既有入口（1.1.0）；2.5.0 个人记忆 Skill；2.22.0 library／rule／entity 与 sync |
| finetune-sft | 监督微调 | [bailian-finetune](../../../bailian-finetune/SKILL.md) | 用自己的数据做 SFT／DPO／CPT／决策等训练，覆盖文本、语音、图像、视频模型 | bl finetune text create --base-model <基座模型> --datasets <数据集> | 1.5.0 新增；1.8.0 音频／图像；2.11.2 决策精调；2.13.0 预置数据集混训；2.23.0 Qwen-Audio-TTS／`finetune audio create` |

| finetune-rl | 强化学习训练 | [bailian-finetune](../../../bailian-finetune/SKILL.md) | 提交强化学习任务，用自己定的打分逻辑训练模型 | bl finetune rl run --help | 2.10.4 新增；复杂高风险入口，最小模板见 `--help` / `bailian-finetune` |
| finetune-opd | 在线蒸馏 | [bailian-opd](../../../bailian-opd/SKILL.md) | 用平台登记的教师模型做纯模型在线蒸馏 | bl finetune opd run --help | 2.10.4 新增；复杂高风险入口，最小模板见 `--help` / `bailian-opd` |
| finetune-compress | 模型量化压缩 | [bailian-finetune](../../../bailian-finetune/SKILL.md) | 对符合条件的全参调优模型做量化压缩 | bl finetune compress create --model <精调模型> --template-id <压缩模板> | 2.2.2 新增 |
| finetune-mtu | 训练单元 MTU | [bailian-finetune](../../../bailian-finetune/SKILL.md) | 查询、购买与管理预付费模型训练单元及用量 | bl finetune mtu specs | 2.18.2 新增 |
| deploy | 模型部署与容量 | [bailian-finetune](../../../bailian-finetune/SKILL.md) | 把模型部署为推理接入点，管理预付费容量、续费、闲时窗口与部署询价 | bl deploy text create --model-name <模型名> --display-name <展示名> | 1.5.0 新增；1.8.0 音频／图像；2.10.5 容量自动续费＋8 小时闲时；2.15.1 deploy price |
| deploy-router | 模型路由 | [bailian-finetune](../../../bailian-finetune/SKILL.md) | 给后付费模型配"效果优先／成本优先"路由 | bl deploy router create --name <名称> --route-version <版本> --strategy EFFECT_FIRST --candidates <模型ID,...> --dry-run | 2.10.5 新增；创建为高风险，入口用 `--dry-run` 预览；去掉 `--dry-run` 并确认后才会真实创建 |
| dataset | 数据集管理 | [bailian-finetune](../../../bailian-finetune/SKILL.md) | 上传、校验、查询、创建与发布训练／评测数据集，支持多模态压缩包 | bl dataset upload --file <训练数据.jsonl> | 1.5.0 新增；1.8.0 多模态校验；2.8.6 组／版本；2.11.2 generate／split；2.17.0 create／publish；2.23.0 tts-eval／tts 校验增强 |
| file | 临时文件上传 | [bailian-cli](../../../bailian-cli/SKILL.md) | 把本地文件传到临时存储换 URL，供模型调用引用 | bl file upload --file <本地文件> --model <目标模型> | 既有入口（1.1.0）；2.8.6 file url 解析 |
| model | 模型目录与示例代码 | [bailian-cli](../../../bailian-cli/SKILL.md) | 浏览搜索模型市场，拿指定模型的 SDK 调用示例 | bl model search --keyword <关键词> | 1.8.0 list；1.27.0 search／code |
| advisor | 模型推荐 | [bailian-cli](../../../bailian-cli/SKILL.md) | 用自然语言描述需求，推荐最合适的模型 | bl advisor recommend --message <你的需求> | 1.2.0 新增；2.6.1 推荐流程升级 |
| cmodel | 自定义模型导入 | [bailian-cli](../../../bailian-cli/SKILL.md) | 从 OSS 把自己的模型权重导入百炼 | bl cmodel import --base-model <基座模型> --weight-type lora --bucket <OSS桶> --object-key <目录前缀/> --dry-run | 2.8.0 新增；`--weight-type` 与以 `/` 结尾的 `--object-key` 必填；入口用 `--dry-run` 预览 |
| usage | 用量与免费额度 | [bailian-cli](../../../bailian-cli/SKILL.md) | 一屏查看免费额度、用量概览与订阅套餐额度 | bl usage summary | 1.3.0 新增；1.8.0 summary；1.15.0 套餐额度视图 |
| quota | 限流配额管理 | [bailian-cli](../../../bailian-cli/SKILL.md) | 查看和调整模型 QPM／TPM 限流 | bl quota list | 1.3.0 新增；1.15.1 update 更名 |
| permission | 模型授权管理 | [bailian-cli](../../../bailian-cli/SKILL.md) | 查看、授予和回收模型的推理／微调／部署授权 | bl permission list | 1.15.1 新增 |
| observability | 调用监控、日志与告警 | [bailian-cli](../../../bailian-cli/SKILL.md) | 看调用量、失败、耗时，查审计与推理日志，配告警 | bl monitor overview | 1.27.0 新增 monitor／log／alert |
| token-plan | Token Plan 席位管理 | [bailian-cli](../../../bailian-cli/SKILL.md) | 管理订阅席位、分配成员、为席位创建 API Key | bl token-plan list-seats | 1.5.0 新增；1.25.0 harness 权益额度 |
| agent-connect | 宿主 Agent 接入 | [bailian-cli](../../../bailian-cli/SKILL.md) | 一键把 Claude Code、Codex、Cursor 等宿主接到百炼模型 | bl config agent --agent <宿主名> --base-url <API地址> --api-key <API密钥> --model <默认模型> --dry-run | 1.10.0 config agent；2.0.0 mcp connect；2.3.0 Pi；`--model` 与 `--base-url`/`--region` 必填之一 |
| mcp | MCP 服务调用 | [bailian-cli](../../../bailian-cli/SKILL.md) | 列出、管理并调用百炼 MCP 市场上的工具 | bl mcp call --target <服务器.工具> --query <你的问题> | 1.2.0 新增；2.14.0 OpenAPI 工具搜索／调用与自定义服务 |
| connector | 连接器工具调用 | [bailian-cli](../../../bailian-cli/SKILL.md) | 查找工作空间连接器工具与已授权账号，查看入参并执行调用 | bl connector tools --query <关键词> | 2.15.0 新增 |
| managed-agent | Managed Agent 管理 | [bailian-managed-agent](../../../bailian-managed-agent/SKILL.md) | 用 agents.yaml 声明式管理 Agent 基础设施，运行会话、部署并查用量 | bl managed-agent apply | 1.11.0 新增；1.20.0 API；1.21.0 本地项目；2.4.0 记忆／Webhook；2.20.0 usage／知识库／记忆资源挂载 |
| sandbox | 沙箱实例与模板 | [bailian-sandbox](../../../bailian-sandbox/SKILL.md) | 创建代码解释器、浏览器等沙箱实例，管理模板 | bl sandbox create --template-id <模板ID> | 1.24.0 新增 |
| agents-security | Agent 安全防护 | [bailian-cli](../../../bailian-cli/SKILL.md) | 查看 Agent 安全防护总览与告警 | bl agents security overview --workspace-id <工作空间ID> | 1.28.0 新增 |
| pipeline | 多步任务流水线 | [bailian-cli](../../../bailian-cli/SKILL.md) | 用 YAML 定义多步任务并一次跑完 | bl pipeline run --file <流水线.yaml> | 既有入口（changelog 未单列新增，待确认） |
