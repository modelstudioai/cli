import type { CapabilityCatalog, CapabilityEntry } from "bailian-cli-core";
import pkg from "../../package.json" with { type: "json" };

/**
 * Full capability snapshot — the single source of truth for the CLI capability reach layer.
 *
 * Maintenance rules (see docs/agents/capability-reach.md):
 * - one entry is one capability type; several subcommands under the same capability share
 *   one id, so first use is recorded only once
 * - `id` is stable across versions: the display name may be reworded per release while the
 *   id stays, and accounting and dedup key on the id
 * - `commandPath` must be a path that really exists in packages/cli/src/commands.ts; the
 *   runtime fills in the bin prefix for the installed version, so `bl` is not written here
 * - `argTemplate` holds placeholders only, never a real resource id, credential or user content
 * - array order is display order; `t1Rank` marks the fixed 5 items of the first-install
 *   overview, which product signs off
 * - not every changelog line becomes an entry: global flags, fixes and internal changes are
 *   excluded, deprecated entries are removed from the snapshot, and a changed purpose is
 *   attached to the existing entry with a `changeNote` rather than a new entry
 */
const entries: readonly CapabilityEntry[] = [
  {
    id: "text-chat",
    name: { "en-US": "Text chat", "zh-CN": "文本对话" },
    summary: {
      "en-US":
        "Talk to text models in the terminal, with thinking, web search and structured output",
      "zh-CN": "在命令行里和文本模型对话，可开思考、联网与结构化输出",
    },
    commandPath: "text chat",
    argTemplate: "--message <question>",
    matchPrefixes: ["text"],
    t1Rank: 1,
  },
  {
    id: "embedding",
    name: { "en-US": "Embeddings", "zh-CN": "向量生成" },
    summary: {
      "en-US": "Create text or multimodal vectors for retrieval and clustering",
      "zh-CN": "生成文本或多模态向量，用于检索与聚类",
    },
    commandPath: "embedding create",
    argTemplate: "--text <text>",
    matchPrefixes: ["embedding"],
  },
  {
    id: "rerank",
    name: { "en-US": "Reranking", "zh-CN": "文档重排序" },
    summary: {
      "en-US": "Rerank candidate documents by relevance, text or multimodal",
      "zh-CN": "按相关性给候选文档重排序，支持文本与多模态",
    },
    commandPath: "rerank",
    argTemplate: "--query <question> --document <candidate>",
    matchPrefixes: ["rerank"],
  },
  {
    id: "omni",
    name: { "en-US": "Omni conversation", "zh-CN": "多模态对话" },
    summary: {
      "en-US": "Let the model see images and hear audio, and answer with voice",
      "zh-CN": "让模型看图、听音频，边聊边语音回答",
    },
    commandPath: "omni",
    argTemplate: "--message <question> --image <path>",
    matchPrefixes: ["omni"],
  },
  {
    id: "vision",
    name: { "en-US": "Vision understanding", "zh-CN": "视觉理解" },
    summary: {
      "en-US": "Parse images, charts, documents and long videos",
      "zh-CN": "让模型解析图片、图表、文档和长视频",
    },
    commandPath: "vision describe",
    argTemplate: "--image <path>",
    matchPrefixes: ["vision"],
  },
  {
    id: "image-generate",
    name: { "en-US": "Image generation", "zh-CN": "图片生成" },
    summary: {
      "en-US": "Generate images from a text description",
      "zh-CN": "用文字描述生成图片",
    },
    commandPath: "image generate",
    argTemplate: "--prompt <description>",
    matchPrefixes: ["image generate"],
    t1Rank: 2,
  },
  {
    id: "image-edit",
    name: { "en-US": "Image editing", "zh-CN": "图片编辑" },
    summary: {
      "en-US": "Edit existing images with text instructions, including multi-image composition",
      "zh-CN": "用文字指令编辑已有图片，支持多图合成",
    },
    commandPath: "image edit",
    argTemplate: "--image <path> --prompt <instruction>",
    // Image translation also edits an existing image, so it belongs here; generation has its own, more specific prefix.
    matchPrefixes: ["image edit", "image translate"],
  },
  {
    id: "video-generate",
    name: { "en-US": "Video generation", "zh-CN": "视频生成" },
    summary: {
      "en-US": "Generate video from text, images or local files",
      "zh-CN": "用文字、图片或本地文件生成视频",
    },
    commandPath: "video generate",
    argTemplate: "--prompt <description>",
    // Catch-all for the video group: task get / download / retalk / style all count as the video-generation type.
    matchPrefixes: ["video"],
    t1Rank: 3,
  },
  {
    id: "video-ref",
    name: { "en-US": "Reference-to-video", "zh-CN": "参考生视频" },
    summary: {
      "en-US": "Generate video from reference images while keeping subject and scene stable",
      "zh-CN": "用多张参考图生成视频，保持主体与场景稳定",
    },
    commandPath: "video ref",
    argTemplate: "--prompt <description> --image <reference>",
    matchPrefixes: ["video ref"],
  },
  {
    id: "video-edit",
    name: { "en-US": "Video editing", "zh-CN": "视频编辑" },
    summary: {
      "en-US": "Edit video with natural language, such as style transfer or object replacement",
      "zh-CN": "用自然语言指令编辑视频，如风格转换、对象替换",
    },
    commandPath: "video edit",
    argTemplate: "--video <path-or-url> --prompt <instruction>",
    matchPrefixes: ["video edit"],
  },
  {
    id: "speech-synthesize",
    name: { "en-US": "Speech synthesis", "zh-CN": "语音合成" },
    summary: {
      "en-US": "Turn text into speech with selectable voices and cloning",
      "zh-CN": "把文本合成为语音，多音色可选、可克隆",
    },
    commandPath: "speech synthesize",
    argTemplate: "--text <text> --voice <voice-id>",
    // Catch-all for the speech group: voice management and synthesis are one capability type.
    matchPrefixes: ["speech"],
  },
  {
    id: "speech-recognize",
    name: { "en-US": "Speech recognition", "zh-CN": "语音识别" },
    summary: {
      "en-US": "Transcribe audio to text, with hotwords and vocabulary management",
      "zh-CN": "把音频转成文字，支持热词增强与热词表管理",
    },
    commandPath: "speech recognize",
    argTemplate: "--url <audio-url>",
    // The "hotwords" promised in the purpose text live under the vocabulary group, so they must count as the same type's first use.
    matchPrefixes: ["speech recognize", "speech vocabulary"],
    t1Rank: 4,
  },
  {
    id: "search-web",
    name: { "en-US": "Web search", "zh-CN": "联网搜索" },
    summary: {
      "en-US": "Search live information on the web, model built-in search by default",
      "zh-CN": "搜索互联网实时信息，默认走模型内置搜索",
    },
    commandPath: "search web",
    argTemplate: "--query <query>",
    matchPrefixes: ["search"],
  },
  {
    id: "batch",
    name: { "en-US": "Batch inference", "zh-CN": "异步批量推理" },
    summary: {
      "en-US": "Submit large request sets as async batch jobs and download the results",
      "zh-CN": "把大批请求提交为异步批量任务，跑完下载结果",
    },
    commandPath: "batch create",
    argTemplate: "--file <input.jsonl>",
    matchPrefixes: ["batch"],
  },
  {
    id: "parsex",
    name: { "en-US": "Document parsing", "zh-CN": "文档解析与字段抽取" },
    summary: {
      "en-US":
        "Parse documents and audio/video, or extract fields by JSON Schema with source citations",
      "zh-CN": "解析文档和音视频，或按 JSON Schema 抽取字段并附原文引用",
    },
    commandPath: "parsex parse submit",
    argTemplate: "--file-url <document-url>",
    matchPrefixes: ["parsex"],
  },
  {
    id: "decision",
    name: { "en-US": "Decision model", "zh-CN": "决策模型推理" },
    summary: {
      "en-US": "Call a decision model to return a choice, a judgement or a score in one pass",
      "zh-CN": "调用决策模型，一次返回选择、判断或打分结果",
    },
    commandPath: "decision",
    argTemplate: "--state <text> --questions-file <definition.json>",
    matchPrefixes: ["decision"],
  },
  {
    id: "flow-agent",
    name: { "en-US": "Call Bailian apps", "zh-CN": "调用百炼应用" },
    summary: {
      "en-US": "Call the agents and workflows you built in Bailian from the command line",
      "zh-CN": "在命令行里调用你在百炼建好的智能体或工作流",
    },
    commandPath: "flow-agent call",
    argTemplate: "--app-id <app-id> --prompt <question>",
    // The deprecated app group forwards to the same capability, so old scripts running it count here too.
    matchPrefixes: ["flow-agent", "app"],
  },
  {
    id: "knowledge-search",
    name: { "en-US": "Knowledge retrieval", "zh-CN": "知识库检索与问答" },
    summary: {
      "en-US": "Run semantic search or multi-turn Q&A over a knowledge base you already built",
      "zh-CN": "对已建好的知识库做语义检索或多轮问答",
    },
    commandPath: "knowledge chat",
    argTemplate: "--message <question> --agent-id <service-id>",
    matchPrefixes: ["knowledge search", "knowledge chat"],
  },
  {
    id: "knowledge-manage",
    name: { "en-US": "Knowledge base setup", "zh-CN": "知识库搭建与管理" },
    summary: {
      "en-US": "Create collections, upload documents, tune chunks and deploy retrieval services",
      "zh-CN": "建库、传文档、调切片、部署检索问答服务",
    },
    commandPath: "knowledge init",
    // High risk: show the preview form only, so the list never offers a copyable line that creates resources.
    argTemplate: "--name <collection-name> --dry-run",
    // Catch-all for the knowledge group: creating collections, uploading documents, tuning chunks and deploying services are this one type.
    matchPrefixes: ["knowledge"],
  },
  {
    id: "memory",
    name: { "en-US": "Memory store", "zh-CN": "记忆库" },
    summary: {
      "en-US": "Remember user preferences and facts across sessions and recall them later",
      "zh-CN": "跨会话记住用户偏好与事实，随时召回",
    },
    commandPath: "memory add",
    argTemplate: "--user-id <user-id> --content <text>",
    matchPrefixes: ["memory"],
  },
  {
    id: "finetune-sft",
    name: { "en-US": "Supervised fine-tuning", "zh-CN": "监督微调" },
    summary: {
      "en-US":
        "Train with your own data using SFT, DPO or CPT across text, speech, image and video models",
      "zh-CN": "用自己的数据做 SFT／DPO／CPT 训练，覆盖文本、语音、图像、视频模型",
    },
    commandPath: "finetune text create",
    argTemplate: "--base-model <model> --datasets <dataset>",
    // Catch-all for the finetune group: audio/image/video fine-tuning plus job queries and exports all belong to supervised fine-tuning.
    matchPrefixes: ["finetune"],
  },
  {
    id: "finetune-rl",
    name: { "en-US": "Reinforcement learning", "zh-CN": "强化学习训练" },
    summary: {
      "en-US": "Submit a reinforcement learning job trained with your own scoring logic",
      "zh-CN": "提交强化学习任务，用自己定的打分逻辑训练模型",
    },
    commandPath: "finetune rl run",
    argTemplate: "--config-file <job.yaml> --dry-run",
    // The more specific prefix wins: run / get / list / watch / logs / cancel share one first-use record.
    matchPrefixes: ["finetune rl"],
  },
  {
    id: "finetune-opd",
    name: { "en-US": "Online distillation", "zh-CN": "在线蒸馏" },
    summary: {
      "en-US": "Distill a student model from a teacher model registered on the platform",
      "zh-CN": "用平台登记的教师模型做纯模型在线蒸馏",
    },
    commandPath: "finetune opd run",
    argTemplate: "--base-model <model> --teacher-model <teacher> --datasets <dataset> --dry-run",
    matchPrefixes: ["finetune opd"],
  },
  {
    id: "finetune-compress",
    name: { "en-US": "Model quantization", "zh-CN": "模型量化压缩" },
    summary: {
      "en-US": "Quantize eligible full-parameter tuned models",
      "zh-CN": "对符合条件的全参调优模型做量化压缩",
    },
    commandPath: "finetune compress create",
    argTemplate: "--model <tuned-model> --template-id <template>",
    matchPrefixes: ["finetune compress"],
  },
  {
    id: "finetune-mtu",
    name: { "en-US": "Training units", "zh-CN": "预付费训练单元" },
    summary: {
      "en-US": "Check purchasable training-unit specs, hold instances and report their usage",
      "zh-CN": "查询可购训练单元规格、持有实例并汇报消耗",
    },
    commandPath: "finetune mtu specs",
    argTemplate: "--output json",
    matchPrefixes: ["finetune mtu"],
  },
  {
    id: "deploy",
    name: { "en-US": "Model deployment", "zh-CN": "模型部署与容量" },
    summary: {
      "en-US":
        "Deploy a model as an inference endpoint and manage prepaid capacity, renewal and idle windows",
      "zh-CN": "把模型部署为推理接入点，管理预付费容量、续费与闲时窗口",
    },
    commandPath: "deploy text create",
    argTemplate: "--model-name <model> --dry-run",
    matchPrefixes: ["deploy"],
  },
  {
    id: "deploy-router",
    name: { "en-US": "Model routing", "zh-CN": "模型路由" },
    summary: {
      "en-US": "Route postpaid models by quality-first or cost-first strategy",
      "zh-CN": "给后付费模型配“效果优先／成本优先”路由",
    },
    commandPath: "deploy router create",
    argTemplate:
      "--name <router-name> --route-version <version> --strategy <EFFECT_FIRST|COST_FIRST> --candidates <model-id,...> --dry-run",
    // High-risk billing command: the list shows only the preview form, never a copyable line that goes straight to RUNNING.
    matchPrefixes: ["deploy router"],
  },
  {
    id: "dataset",
    name: { "en-US": "Dataset management", "zh-CN": "数据集管理" },
    summary: {
      "en-US": "Upload, validate and query training datasets, including multimodal archives",
      "zh-CN": "上传、校验、查询训练数据集，支持多模态压缩包",
    },
    commandPath: "dataset upload",
    argTemplate: "--file <training-data.jsonl>",
    matchPrefixes: ["dataset"],
  },
  {
    id: "eval",
    name: { "en-US": "Model evaluation", "zh-CN": "模型评测" },
    summary: {
      "en-US": "Build evaluation sets, dimensions and tasks, then compare reports and rankings",
      "zh-CN": "建评测集与评测维度，跑评测任务并对比报告与排行榜",
    },
    commandPath: "eval task create",
    argTemplate: "--name <task> --target-id <model> --dimension-ids <ids> --dry-run",
    matchPrefixes: ["eval"],
  },
  {
    id: "file",
    name: { "en-US": "Temporary file upload", "zh-CN": "临时文件上传" },
    summary: {
      "en-US": "Upload a local file to temporary storage and get a URL for model calls",
      "zh-CN": "把本地文件传到临时存储换 URL，供模型调用引用",
    },
    commandPath: "file upload",
    argTemplate: "--file <local-file> --model <model>",
    matchPrefixes: ["file"],
  },
  {
    id: "model",
    name: { "en-US": "Model catalog", "zh-CN": "模型目录与示例代码" },
    summary: {
      "en-US": "Browse and search the model marketplace and get SDK samples for a model",
      "zh-CN": "浏览搜索模型市场，拿指定模型的 SDK 调用示例",
    },
    commandPath: "model search",
    argTemplate: "--keyword <keyword>",
    matchPrefixes: ["model"],
  },
  {
    id: "advisor",
    name: { "en-US": "Model recommendation", "zh-CN": "模型推荐" },
    summary: {
      "en-US": "Describe your need in natural language and get the best-fitting model",
      "zh-CN": "用自然语言描述需求，推荐最合适的模型",
    },
    commandPath: "advisor recommend",
    argTemplate: "--message <requirement>",
    matchPrefixes: ["advisor"],
  },
  {
    id: "cmodel",
    name: { "en-US": "Custom model import", "zh-CN": "自定义模型导入" },
    summary: {
      "en-US": "Import your own model weights from OSS into Bailian",
      "zh-CN": "从 OSS 把自己的模型权重导入百炼",
    },
    commandPath: "cmodel import",
    argTemplate:
      "--base-model <model> --weight-type <lora|full> --bucket <bucket> --object-key <path>",
    matchPrefixes: ["cmodel"],
  },
  {
    id: "usage",
    name: { "en-US": "Usage and free quota", "zh-CN": "用量与免费额度" },
    summary: {
      "en-US": "See free quota, usage overview and subscription plan allowance in one screen",
      "zh-CN": "一屏查看免费额度、用量概览与订阅套餐额度",
    },
    commandPath: "usage summary",
    argTemplate: "",
    matchPrefixes: ["usage"],
    t1Rank: 5,
  },
  {
    id: "quota",
    name: { "en-US": "Rate limits", "zh-CN": "限流配额管理" },
    summary: {
      "en-US": "View and adjust model QPM and TPM limits",
      "zh-CN": "查看和调整模型 QPM／TPM 限流",
    },
    commandPath: "quota list",
    argTemplate: "",
    matchPrefixes: ["quota"],
  },
  {
    id: "permission",
    name: { "en-US": "Model permissions", "zh-CN": "模型授权管理" },
    summary: {
      "en-US": "View, grant and revoke inference, fine-tuning and deployment permissions",
      "zh-CN": "查看、授予和回收模型的推理／微调／部署授权",
    },
    commandPath: "permission list",
    argTemplate: "",
    matchPrefixes: ["permission"],
  },
  {
    id: "observability",
    name: { "en-US": "Monitoring and alerts", "zh-CN": "调用监控、日志与告警" },
    summary: {
      "en-US":
        "Check call volume, failures and latency, read audit and inference logs, configure alerts",
      "zh-CN": "看调用量、失败、耗时，查审计与推理日志，配告警",
    },
    commandPath: "monitor overview",
    argTemplate: "--days <days>",
    matchPrefixes: ["monitor", "log", "alert"],
  },
  {
    id: "token-plan",
    name: { "en-US": "Token Plan seats", "zh-CN": "Token Plan 席位管理" },
    summary: {
      "en-US": "Manage subscription seats, assign members and create API keys per seat",
      "zh-CN": "管理订阅席位、分配成员、为席位创建 API Key",
    },
    commandPath: "token-plan list-seats",
    argTemplate: "",
    matchPrefixes: ["token-plan"],
  },
  {
    id: "agent-connect",
    name: { "en-US": "Host agent connection", "zh-CN": "宿主 Agent 接入" },
    summary: {
      "en-US": "Point Claude Code, Codex, Cursor and other hosts at Bailian models in one step",
      "zh-CN": "一键把 Claude Code、Codex、Cursor 等宿主接到百炼模型",
    },
    commandPath: "config agent",
    // This command needs a secret, so the list points at --help instead of offering a copyable key line.
    argTemplate: "--help",
  },
  {
    id: "mcp",
    name: { "en-US": "MCP tools", "zh-CN": "MCP 服务调用" },
    summary: {
      "en-US": "List and call tools from the Bailian MCP marketplace",
      "zh-CN": "列出并调用百炼 MCP 市场上的工具",
    },
    commandPath: "mcp call",
    argTemplate: "--target <server.tool> --query <question>",
    matchPrefixes: ["mcp"],
  },
  {
    id: "managed-agent",
    name: { "en-US": "Managed Agent", "zh-CN": "Managed Agent 管理" },
    summary: {
      "en-US":
        "Manage agent infrastructure declaratively with agents.yaml, run sessions and deployments",
      "zh-CN": "用 agents.yaml 声明式管理 Agent 基础设施，运行会话与部署",
    },
    commandPath: "managed-agent apply",
    // High risk: apply creates or mutates cloud resources directly, so the list shows the preview only.
    argTemplate: "--dry-run",
    matchPrefixes: ["managed-agent"],
  },
  {
    id: "sandbox",
    name: { "en-US": "Sandbox instances", "zh-CN": "沙箱实例与模板" },
    summary: {
      "en-US": "Create code-interpreter or browser sandboxes and manage templates",
      "zh-CN": "创建代码解释器、浏览器等沙箱实例，管理模板",
    },
    commandPath: "sandbox create",
    argTemplate: "--template-id <template-id>",
    matchPrefixes: ["sandbox"],
  },
  {
    id: "agents-security",
    name: { "en-US": "Agent security", "zh-CN": "Agent 安全防护" },
    summary: {
      "en-US": "Review the agent security overview and its alerts",
      "zh-CN": "查看 Agent 安全防护总览与告警",
    },
    commandPath: "agents security overview",
    argTemplate: "--workspace-id <workspace-id>",
    matchPrefixes: ["agents"],
  },
  {
    id: "pipeline",
    name: { "en-US": "Multi-step pipeline", "zh-CN": "多步任务流水线" },
    summary: {
      "en-US": "Define a multi-step task in YAML or JSON and run it in one go",
      "zh-CN": "用 YAML 或 JSON 定义多步任务并一次跑完",
    },
    commandPath: "pipeline run",
    argTemplate: "--file <pipeline.yaml>",
    matchPrefixes: ["pipeline"],
  },
];

/** The snapshot version is hard-locked to the installed CLI: an upgrade swaps the snapshot, and the delta comes from diffing old against new. */
export const capabilityCatalog: CapabilityCatalog = {
  version: pkg.version,
  entries,
};
