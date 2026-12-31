// ---- Chat (OpenAI Compatible) ----

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ChatMessageContent[];
}

export type ChatMessageContent =
  | { type: "text"; text: string }
  /**
   * `min_pixels` / `max_pixels` are documented as siblings of `type` and
   * `image_url` on the OpenAI-compatible chat API (not nested inside
   * `image_url`, and not request-level). Bounds differ per model generation,
   * so they stay optional and unvalidated here: the service rejects values
   * outside the selected model's documented range.
   */
  | {
      type: "image_url";
      image_url: { url: string };
      min_pixels?: number;
      max_pixels?: number;
    }
  | { type: "input_audio"; input_audio: { data: string; format?: string } }
  | { type: "audio_url"; audio_url: { url: string } }
  | { type: "video"; video: string[] }
  | { type: "video_url"; video_url: { url: string } };

export interface ChatTool {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatResponseFormat {
  type: "json_object" | "json_schema";
  json_schema?: {
    name: string;
    schema?: Record<string, unknown>;
    strict?: boolean;
  };
}

/** Qwen-MT translation_options for Chat Completions. */
export interface TranslationOptions {
  source_lang: string;
  target_lang: string;
  terms?: Array<{ source: string; target: string }>;
  domains?: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stream?: boolean;
  tools?: ChatTool[];
  tool_choice?: "auto" | "none" | { type: "function"; function: { name: string } };
  enable_thinking?: boolean;
  thinking_budget?: number;
  enable_search?: boolean;
  enable_code_interpreter?: boolean;
  modalities?: string[];
  audio?: { voice: string; format?: string };
  stream_options?: { include_usage?: boolean };
  response_format?: ChatResponseFormat;
  translation_options?: TranslationOptions;
}

export interface ChatChoice {
  index: number;
  message: {
    role: "assistant";
    content: string | null;
    reasoning_content?: string | null;
    tool_calls?: Array<{
      id: string;
      type: "function";
      function: { name: string; arguments: string };
    }>;
  };
  finish_reason: string;
}

export interface ChatResponse {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: ChatChoice[];
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

// ---- Streaming (OpenAI SSE) ----

export interface StreamChoice {
  index: number;
  delta: {
    role?: string;
    content?: string | null;
    reasoning_content?: string | null;
    audio?: { data?: string; id?: string; expires_at?: number };
    tool_calls?: Array<{
      index: number;
      id?: string;
      type?: "function";
      function?: { name?: string; arguments?: string };
    }>;
  };
  finish_reason: string | null;
}

export interface StreamChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: StreamChoice[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

// ---- Responses (OpenAI Compatible) ----

/** Responses multimodal content parts (distinct from Chat Completions image_url parts). */
export type ResponsesInputContent =
  | { type: "input_text"; text: string }
  | { type: "input_image"; image_url: string };

export interface ResponsesInputMessage {
  role: "system" | "user" | "assistant";
  content: string | ResponsesInputContent[];
}

export interface ResponsesRequest {
  model: string;
  input: string | Array<ChatMessage | ResponsesInputMessage>;
  max_output_tokens?: number;
  temperature?: number;
  top_p?: number;
  stream?: boolean;
  tools?: Array<Record<string, unknown>>;
  enable_thinking?: boolean;
}

export interface ResponsesOutputContent {
  type: string;
  text?: string;
}

export interface ResponsesOutputItem {
  type: string;
  content?: ResponsesOutputContent[];
  [key: string]: unknown;
}

export interface ResponsesResponse {
  id: string;
  object: "response";
  status: string;
  output: ResponsesOutputItem[];
  [key: string]: unknown;
}

export interface ResponsesStreamEvent {
  type: string;
  delta?: string;
  [key: string]: unknown;
}

// ---- Text embeddings (OpenAI Compatible) ----

export interface TextEmbeddingRequest {
  model: string;
  input: string[];
  dimensions?: number;
  encoding_format?: "float" | "base64";
}

export interface TextEmbeddingResponse {
  object?: string;
  data: Array<{
    object?: string;
    embedding: number[];
    index: number;
  }>;
  model?: string;
  usage?: Record<string, unknown>;
  /** OpenAI-compatible responses often use `id` instead of `request_id`. */
  id?: string;
  request_id?: string;
}

// ---- Multimodal embeddings (DashScope native) ----

export type MultimodalEmbeddingContent = { text: string } | { image: string } | { video: string };

export interface MultimodalEmbeddingRequest {
  model: string;
  input: {
    contents: MultimodalEmbeddingContent[];
  };
  parameters?: {
    dimension?: number;
    enable_fusion?: boolean;
  };
}

export interface MultimodalEmbeddingResponse {
  output: {
    embeddings: Array<{
      embedding: number[];
      index?: number;
      type?: string;
    }>;
  };
  usage?: Record<string, unknown>;
  request_id?: string;
}

// ---- Rerank (DashScope native) ----

export type RerankDocumentInput = string | { text: string } | { image: string } | { video: string };

export type RerankQueryInput = string | { image: string };

export interface RerankRequest {
  model: string;
  input: {
    query: RerankQueryInput;
    documents: RerankDocumentInput[];
  };
  parameters?: {
    top_n?: number;
    return_documents?: boolean;
    instruct?: string;
    /** qwen3-vl video frame sampling rate in (0, 5]. */
    fps?: number;
  };
}

export interface RerankResultItem {
  index: number;
  relevance_score: number;
  document?: unknown;
}

export interface RerankResponse {
  output: {
    results: RerankResultItem[];
  };
  usage?: Record<string, unknown>;
  request_id?: string;
}

// ---- Image (DashScope) ----

export interface DashScopeImageRequest {
  model: string;
  input:
    | {
        messages: Array<{
          role: "user";
          content: Array<{ text?: string; image?: string }>;
        }>;
      }
    | {
        prompt: string;
        /** Required by image2image models such as wan2.5-i2i-preview. */
        images?: string[];
        negative_prompt?: string;
      }
    | {
        /** Required by wanx*-imageedit models. */
        function: string;
        prompt: string;
        base_image_url: string;
        mask_image_url?: string;
      };
  parameters?: {
    size?: string;
    n?: number;
    seed?: number;
    prompt_extend?: boolean;
    consistent_edit?: boolean;
    force_rgba?: boolean;
    prompt_extend_mode?: string;
    enable_thinking?: boolean;
    response_format?: string;
    watermark?: boolean;
    negative_prompt?: string;
    strength?: number;
  };
}

export interface DashScopeImageSyncResponse {
  output: {
    choices: Array<{
      finish_reason: string;
      message: {
        role: "assistant";
        content: Array<{ image: string; type: "image" }>;
      };
    }>;
    finished: boolean;
  };
  usage: {
    image_count: number;
  };
  request_id: string;
}

// ---- Native OCR (DashScope multimodal-generation) ----

/**
 * Built-in OCR tasks accepted by `parameters.ocr_options.task` on the native
 * multimodal-generation endpoint. The OpenAI-compatible chat completions API
 * has no equivalent parameter and can only imitate a task through a prompt.
 */
export type OcrBuiltinTask =
  | "advanced_recognition"
  | "key_information_extraction"
  | "table_parsing"
  | "document_parsing"
  | "formula_recognition"
  | "text_recognition"
  | "multi_lan";

/** Word-level geometry produced by `advanced_recognition`. */
export interface OcrWordsInfo {
  text?: string;
  /** Corner coordinates: [x1, y1, x2, y2, x3, y3, x4, y4]. */
  location?: number[];
  /** Oriented box: [center_x, center_y, width, height, angle]. */
  rotate_rect?: number[];
}

/**
 * Structured task payload. Only `key_information_extraction` and
 * `advanced_recognition` return it; the other tasks answer with plain text,
 * HTML or LaTeX inside `content[].text`. Unknown keys are preserved so a
 * service-side field addition does not fail parsing.
 */
export interface OcrResult {
  /** Extracted field name to value mapping. */
  kv_result?: Record<string, unknown>;
  /** Recognized words with their geometry. */
  words_info?: OcrWordsInfo[];
  [key: string]: unknown;
}

export interface NativeOcrRequest {
  model: string;
  input: {
    messages: Array<{
      role: "user";
      content: Array<{
        /** Image URL, `oss://` temporary URL or Base64 data URI. */
        image?: string;
        /** User instruction; combined with a task only on qwen3.5-ocr. */
        text?: string;
        /** Documented per model generation; forwarded without local bound checks. */
        min_pixels?: number;
        max_pixels?: number;
      }>;
    }>;
  };
  parameters: {
    ocr_options: { task: OcrBuiltinTask };
  };
}

/**
 * Synchronous native response envelope. It is intentionally *not* shaped like
 * a chat completion: `choices` lives under `output`, which is why callers must
 * branch on OCR mode when parsing.
 */
export interface NativeOcrResponse {
  output: {
    choices: Array<{
      finish_reason: string;
      message: {
        role: "assistant";
        content: Array<{ text?: string; ocr_result?: OcrResult }>;
      };
    }>;
  };
  usage?: Record<string, unknown>;
  request_id?: string;
  code?: string;
  message?: string;
}

// ---- Video (DashScope) ----

export interface DashScopeVideoRequest {
  model: string;
  input: {
    prompt: string;
    negative_prompt?: string;
    img_url?: string;
    first_frame_url?: string;
    last_frame_url?: string;
    media?: Array<{
      type:
        | "image"
        | "video"
        | "first_frame"
        | "last_frame"
        | "driving_audio"
        | "first_clip"
        | "file";
      url: string;
    }>;
  };
  parameters?: {
    reference_task_type?: "auto";
    resolution?: string;
    ratio?: string;
    duration?: number;
    prompt_extend?: boolean;
    watermark?: boolean;
    seed?: number;
  };
}

export interface DashScopeVideoRefRequest {
  model: string;
  input: {
    prompt: string;
    media: Array<{
      type: "reference_image" | "reference_video" | "reference_audio";
      url: string;
      reference_voice?: string;
    }>;
  };
  parameters?: {
    reference_task_type?: "reference";
    resolution?: string;
    ratio?: string;
    duration?: number;
    prompt_extend?: boolean;
    watermark?: boolean;
    seed?: number;
  };
}

export interface DashScopeVideoEditRequest {
  model: string;
  input: {
    prompt?: string;
    negative_prompt?: string;
    media: Array<{
      type: "video" | "reference_image";
      url: string;
    }>;
  };
  parameters?: {
    resolution?: string;
    ratio?: string;
    duration?: number;
    audio_setting?: "auto" | "origin";
    prompt_extend?: boolean;
    watermark?: boolean;
    seed?: number;
  };
}

/** VideoRetalk (bl video retalk) request body. */
export interface DashScopeVideoRetalkRequest {
  model: string;
  input: {
    video_url: string;
    audio_url: string;
    ref_image_url?: string;
  };
  parameters?: {
    video_extension?: boolean;
    query_face_threshold?: number;
  };
}

/** Video style transform (bl video style) request body. */
export interface DashScopeVideoStyleTransformRequest {
  model: string;
  input: {
    video_url: string;
  };
  parameters?: {
    style?: number;
    video_fps?: number;
    animate_emotion?: boolean;
    min_len?: number;
    use_SR?: boolean;
  };
}

// ---- Application (Agent / Workflow) ----

export interface AppCompletionRequest {
  input: {
    prompt?: string;
    session_id?: string;
    image_list?: string[];
    file_ids?: string[];
    biz_params?: Record<string, unknown>;
  };
  parameters?: {
    has_thoughts?: boolean;
    incremental_output?: boolean;
    rag_options?: {
      pipeline_ids?: string[];
      knowledge_base_ids?: string[];
    };
    memory_id?: string;
  };
  debug?: Record<string, unknown>;
}

export interface AppCompletionResponse {
  output: {
    text: string;
    finish_reason: string;
    session_id: string;
    thoughts?: Array<{
      thought: string;
      action_type: string;
      action_name: string;
      action: string;
      action_input_stream: string;
      action_input: string;
      response: string;
      observation: string;
    }>;
    doc_references?: Array<{
      index_id: string;
      title: string;
      doc_id: string;
      doc_name: string;
      text: string;
      images?: string[];
    }>;
  };
  usage: {
    models: Array<{
      model_id: string;
      input_tokens: number;
      output_tokens: number;
    }>;
  };
  request_id: string;
}

export interface AppStreamChunk {
  output: {
    text: string;
    finish_reason: string;
    session_id: string;
    thoughts?: AppCompletionResponse["output"]["thoughts"];
    doc_references?: AppCompletionResponse["output"]["doc_references"];
  };
  usage?: AppCompletionResponse["usage"];
  request_id: string;
}

// ---- Memory (DashScope v2) ----

/**
 * Multimodal message part. The memory API reference only documents `content`
 * as `string | array` without pinning the element shape, so this mirrors the
 * sibling Knowledge Chat contract (`KnowledgeChatContentPart`).
 */
export type MemoryContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

/** OpenAI-standard tool call item carried by an assistant message. */
export interface MemoryToolCall {
  id: string;
  type?: "function";
  function: { name: string; arguments?: string };
}

export interface MemoryMessage {
  role: "user" | "assistant" | "tool";
  content?: string | MemoryContentPart[];
  /** assistant 消息可携带的 OpenAI 标准 tool_calls */
  tool_calls?: MemoryToolCall[];
  /** role=tool 消息必带：对应 tool_calls 里的 id */
  tool_call_id?: string;
}

/** 记忆抽取策略版本：pro 开启 Rerank，lite 关闭（单价不同）。 */
export type MemoryPlanVersion = "pro" | "lite";

/** 记忆节点类型：observation 事实记忆 / skill 技能记忆。 */
export type MemoryType = "observation" | "skill";

export interface MemoryLibraryUpdate {
  name?: string;
  description?: string;
}

export interface MemoryLibraryCreate extends MemoryLibraryUpdate {
  name: string;
}

export interface MemoryLibrary extends MemoryLibraryCreate {
  memory_library_id: string;
  is_default: boolean;
  observation_count?: number;
  skill_count?: number;
  memory_entity_count?: number;
  user_profile_count?: number;
}

export interface MemoryRuleUpdate extends MemoryLibraryUpdate {
  memory_library_id?: string;
  plan_version?: MemoryPlanVersion;
  extract_scene?: MemoryExtractScene;
  support_multi_modal?: boolean;
  instruction_type?: "default" | "custom" | "";
  custom_instruction?: string;
  expired_in_days?: number;
  auto_refresh?: boolean;
}

export interface MemoryRuleCreate extends MemoryRuleUpdate {
  name: string;
  memory_type?: MemoryType;
}

export interface MemoryRule extends MemoryRuleUpdate {
  project_id: string;
  memory_library_id: string;
  name: string;
  memory_type: MemoryType;
  is_default: boolean;
}

export interface MemoryEntity {
  memory_library_id: string;
  entity_id: string;
  type: string;
  observation_count?: number;
  skill_count?: number;
  profile_count?: number;
  created_time?: string;
  updated_time?: string;
}

export interface MemoryPage {
  request_id: string;
  page_num: number;
  page_size: number;
  total: number;
}

export interface MemoryLibraryList extends MemoryPage {
  memory_libraries: MemoryLibrary[];
}
export interface MemoryRuleList extends MemoryPage {
  memory_projects: MemoryRule[];
}
export interface MemoryEntityList extends MemoryPage {
  memory_entities: MemoryEntity[];
}

export interface MemoryAddRequest {
  user_id: string;
  messages?: MemoryMessage[];
  custom_content?: string;
  profile_schema?: string;
  memory_library_id?: string;
  /** 消息抽取项目 ID 数组，最多五项；与 project_id 互斥 */
  project_ids?: string[];
  /** 自定义内容仅允许单个项目 */
  project_id?: string;
  extract_mode?: "profile_only";
  meta_data?: Record<string, unknown>;
  /** skill 三件套：skill 项目 + custom_content 时服务端强制，all-or-nothing */
  skill_name?: string;
  skill_description?: string;
  skill_tags?: string[];
}

/**
 * PENDING / RUNNING 是进行态；SUCCEEDED 是已验证的成功终态。
 * SUCCESS 仅为旧契约兼容值，本轮线上未出现。
 */
export type MemoryEventStatus =
  | "RUNNING"
  | "PENDING"
  | "SUCCEEDED"
  | "SUCCESS"
  | "FAILED"
  | "UNRECORDED";

/** 任务来源类型：一次 add-async 可能同时产生 observation/skill/user_profile/custom_observation/custom_skill event。 */
export type MemoryEventResourceType =
  | "observation"
  | "skill"
  | "user_profile"
  | "custom_observation"
  | "custom_skill";

/** 事件结果使用 snake_case；画像变更含属性 name，无 memory_node_id。 */
export interface MemoryEventResult {
  memory_type?: MemoryType | "user_profile";
  name?: string;
  /** ADD 时为添加内容，UPDATE 时为新内容，DELETE 时为旧内容 */
  content?: string;
  event?: "ADD" | "UPDATE" | "DELETE";
  /** observation/skill 时为记忆节点 id；user_profile 时不存在 */
  memory_node_id?: string;
  /** 仅 UPDATE 时存在：旧节点内容 */
  old_content?: string;
}

export interface MemoryEvent {
  created_at?: number;
  event_id?: string;
  event_type?: string;
  memory_library_id?: string;
  /** 执行任务的来源 id（project/profile 相应 id） */
  resource_id?: string;
  /** 已知值见 MemoryEventResourceType；保留未知服务端值 */
  resource_type?: string;
  /** 已知值见 MemoryEventStatus；未知状态继续轮询至超时 */
  status?: string;
  updated_at?: number;
  user_id?: string;
  /** 提交/运行中为空数组，完成后包含变更结果 */
  result?: MemoryEventResult[];
}

/** POST /add-async 响应：提交回执，events 初始均为 PENDING。 */
export interface MemoryAddAsyncResponse {
  request_id: string;
  event_id?: string;
  events?: MemoryEvent[];
}

/** GET /events/{event_id} 响应（CLI 内部轮询消费，不对外透出命令）。 */
export interface MemoryEventResponse {
  request_id: string;
  events?: MemoryEvent[];
}

export interface MemorySearchRequest {
  user_id: string;
  messages?: MemoryMessage[];
  top_k?: number;
  /** 最小相似度阈值，值域 [0,1] */
  min_score?: number;
  plan_version?: MemoryPlanVersion;
  memory_library_id?: string;
  /** 记忆片段规则 ID 数组，可多规则混合检索 */
  project_ids?: string[];
  /** @deprecated Use project_ids. */
  project_id?: string;
  /** 搜索筛选记忆类型；不传时服务端默认 ["observation"] */
  memory_types?: MemoryType[];
  /** @deprecated Use memory_types. */
  memory_type?: MemoryType;
}

export interface MemoryNode {
  memory_node_id: string;
  content: string;
  user_id?: string;
  meta_data?: Record<string, unknown>;
  /** 秒级 Unix 时间戳 */
  created_at?: number;
  /** 秒级 Unix 时间戳 */
  updated_at?: number;
  /** 记忆的相关时间（秒级）：如 5-01 记录“明天有会议”，这里是 5-02 */
  timestamp?: number;
  /** add/update 时指定的项目 ID，可能为空 */
  project_id?: string;
  memory_type?: string;
  /** 记忆节点状态（契约未给全枚举，示例为 "valid"） */
  status?: string;
  /** 搜索分数（仅 search 响应） */
  score?: number;
  /** 多模态信息描述 */
  media_desc?: string;
  /** 多模态资源链接列表 */
  media_urls?: string[];
  /** 存在时返回；元素结构尚未通过多模态实测 */
  multimodal_medias?: unknown[];
}

export interface MemorySearchResponse {
  request_id: string;
  /** 本次搜索生效的收费计划（回显） */
  plan_version?: MemoryPlanVersion;
  memory_nodes: MemoryNode[];
}

/** GET /memory_nodes/{id} 响应；skill content 保留 frontmatter。 */
export interface MemoryNodeDetailResponse {
  request_id: string;
  memory_node?: MemoryNode;
}

/** Skill export strips frontmatter from content and exposes its metadata separately. */
export interface MemorySkillExportResponse {
  request_id: string;
  memory_node?: MemoryNode & {
    skill_name?: string;
    skill_description?: string;
    skill_tags?: string[];
  };
}

export interface MemoryNodeListResponse {
  request_id: string;
  memory_nodes: MemoryNode[];
  total?: number;
  page_num?: number;
  page_size?: number;
}

export interface MemoryNodeUpdateRequest {
  custom_content: string;
  /** 非默认记忆库时必填（与控制台记忆库 ID 一致） */
  memory_library_id?: string;
  /** 用户自定义信息（增量更新） */
  meta_data?: Record<string, unknown>;
  /** skill 三件套：节点为 skill 类型时服务端强制，all-or-nothing */
  skill_name?: string;
  skill_description?: string;
  skill_tags?: string[];
}

// ---- Memory Profile (DashScope v2) ----

export type MemoryExtractScene = "efficient" | "intelligent";

export interface ProfileAttribute {
  name: string;
  /** 内部字段；true 时需要 default_value */
  immutable?: boolean;
  description?: string;
  default_value?: string;
}

export interface ProfileSchemaCreateRequest {
  extract_scene?: MemoryExtractScene;
  name: string;
  description?: string;
  attributes: ProfileAttribute[];
  memory_library_id?: string;
  plan_version?: MemoryPlanVersion;
}

export interface ProfileSchemaCreateResponse {
  request_id: string;
  profile_schema_id: string;
}

export interface ProfileSchemaSummary {
  extract_scene?: MemoryExtractScene;
  profile_schema_id: string;
  name: string;
  description?: string;
  plan_version?: MemoryPlanVersion;
}

export interface ProfileSchemaListResponse {
  request_id: string;
  profile_schemas?: ProfileSchemaSummary[];
  total?: number;
}

/** GetProfileSchema：属性带 attribute_id，是 UpdateProfileSchema 的操作句柄 */
export interface ProfileSchemaAttribute extends ProfileAttribute {
  attribute_id: string;
}

export interface ProfileSchemaDetailResponse {
  extract_scene?: MemoryExtractScene;
  plan_version?: MemoryPlanVersion;
  request_id: string;
  name?: string;
  description?: string;
  attributes?: ProfileSchemaAttribute[];
}

export interface ProfileSchemaAttributeOperation {
  /** 内部字段，仅 op=add 支持 */
  immutable?: boolean;
  op: "add" | "update" | "delete";
  /** op 为 update / delete 时必填 */
  attribute_id?: string;
  /** op 为 add 时必填 */
  name?: string;
  description?: string;
  default_value?: string | null;
}

export interface ProfileSchemaUpdateRequest {
  extract_scene?: MemoryExtractScene;
  name?: string;
  description?: string;
  attributes_operations?: ProfileSchemaAttributeOperation[];
  memory_library_id?: string;
  plan_version?: MemoryPlanVersion;
}

/** need_detail 模式下的单个画像值项。 */
export interface UserProfileValueItem {
  item_id?: number;
  status?: string;
  value?: string;
}

/** GetUserProfile 的属性：value 未提取时字段缺失；need_detail 时返回 value_items 列表 */
export interface UserProfileAttribute {
  id: string;
  name: string;
  description?: string;
  value?: string;
  value_items?: UserProfileValueItem[];
}

/** GetUserProfile 两种模式均为 snake_case，JSON 输出原样透传。 */
export interface UserProfileResponse {
  request_id: string;
  profile?: {
    schema_name?: string;
    schema_description?: string;
    attributes?: UserProfileAttribute[];
  };
}

/** PATCH /profile_schemas/{id}/profile_values 请求体（画像值项增删改）。 */
export interface UserProfileValueUpdateRequest {
  /** 实体 ID，用户画像场景传 user_id */
  entity_id: string;
  attribute_id: string;
  op_type: "add" | "update" | "delete";
  /** op_type 为 update/delete 时必填 */
  item_id?: number;
  /** op_type 为 add/update 时使用 */
  value?: string;
  memory_library_id?: string;
}

// ---- Knowledge Search (新版 RAG 检索 API, agent_id-based) ----

export interface KnowledgeSearchRequest {
  kb_search_configs?: Array<{ id: string; search_filters?: unknown[] }>;
  query: string;
  agent_id: string;
  /** "beta" targets the debug draft; a numeric version targets that published version; defaults to the latest published version */
  agent_version?: string;
  images?: string[];
}

export interface KnowledgeSearchResponse {
  code: string;
  status_code: number;
  request_id: string;
  data: {
    total: number;
    cost_time: number;
    nodes: Array<{
      score: number;
      text: string;
      metadata: {
        content?: string;
        title?: string;
        doc_id?: string;
        doc_name?: string;
        doc_url?: string;
        pipeline_id?: string;
        workspace_id?: string;
        page_number?: number | number[];
        image_url?: string | string[];
        video_url?: string[];
        audio_url?: string[];
        clip_start_time?: number;
        clip_end_time?: number;
        clip_description?: string;
        audio_segments?: Array<Record<string, unknown>>;
        [key: string]: unknown;
        _knowledge_type?: string;
        _citation_index?: number;
        _score?: number;
      };
    }>;
  };
}

// ---- Knowledge Chat (新版 RAG 问答 SSE API, agent_id-based) ----

export type KnowledgeChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface KnowledgeChatMessage {
  role: "user" | "assistant" | "tool";
  tool_call_id?: string;
  tool_calls?: unknown[];
  [key: string]: unknown;
  content: string | KnowledgeChatContentPart[];
}

export interface KnowledgeChatRequest {
  input: {
    messages: KnowledgeChatMessage[];
    request_id?: string;
  };
  parameters: {
    agent_options: {
      agent_id: string;
      session_files?: string[];
      enable_cache_control?: boolean;
      /** "beta" targets the debug draft; a numeric version targets that published version; defaults to the latest published version */
      agent_version?: string;
      user?: {
        user_id?: string;
        workspace_id?: string;
      };
    };
  };
  stream: boolean;
}

export interface KnowledgeChatStreamChunk {
  output?: {
    request_id?: string;
    choices?: Array<{
      message?: {
        role?: string;
        content?: string | KnowledgeChatContentPart[];
        tool_calls?: unknown[];
        additional_kwargs?: {
          extra_json?: Record<string, unknown> | string;
          [key: string]: unknown;
        };
        extra?: { group?: string; step_change?: string; step?: string; [key: string]: unknown };
        [key: string]: unknown;
      };
      finish_reason?: string;
      [key: string]: unknown;
    }>;
    [key: string]: unknown;
  };
  usage?: Record<string, unknown>;
  code?: string | number;
  message?: string;
  request_id?: string;
  [key: string]: unknown;
}

// ---- Speech Synthesis / TTS (DashScope) ----

export interface DashScopeTTSRequest {
  model: string;
  input: {
    text: string;
    voice?: string;
    duration?: number;
    speaker_timbre?: string;
    speaker_prosody?: string;
    speech_mode?: "prosody" | "similarity";
    format?: "mp3" | "pcm" | "wav" | "opus";
    sample_rate?: number;
    volume?: number;
    rate?: number;
    pitch?: number;
    seed?: number;
    language_hints?: string[];
    instruction?: string;
    enable_ssml?: boolean;
  };
}

export interface DashScopeTTSResponse {
  output: {
    audio: { url: string; expires_at?: string };
    finish_reason?: string;
  };
  usage?: Record<string, unknown>;
  request_id: string;
}

export interface DashScopeTTSStreamChunk {
  output: {
    audio: { data?: string; url?: string; expires_at?: string };
    finish_reason?: string;
  };
  usage?: Record<string, unknown>;
  request_id?: string;
}

// ---- Audio content generation (qwen-audio-*-tts-next) ----

export interface AudioGenerationReference {
  audio_url?: string;
  audio_data?: string;
}

export interface AudioGenerationRequest {
  model: string;
  input: {
    text_prompt: string;
    references?: AudioGenerationReference[];
    format?: "wav" | "mp3" | "pcm";
    sample_rate?: number;
    channels?: number;
    volume?: number;
    rate?: number;
    seed?: number;
    enable_aigc_tag?: boolean;
    enable_cbr?: boolean;
    bit_rate?: number;
    quality?: number;
  };
}

export interface AudioGenerationResponse {
  output: {
    audio: {
      url?: string;
      data?: string;
      id?: string;
      expires_at?: string;
      duration?: number;
    };
  };
  usage?: Record<string, unknown>;
  request_id?: string;
  code?: string;
  message?: string;
}

// ---- Speech Recognition / ASR (DashScope) ----

/** Context-enhancement message for async ASR `input.context` / sync Flash `input.messages`. */
export interface AsrContextMessage {
  role: "user" | "assistant";
  content: Array<{ type: "input_text" | "text"; text: string }>;
}

export interface DashScopeASRRequest {
  model: string;
  input: {
    file_urls?: string[];
    file_url?: string;
    /** Context enhancement for async filetrans (array of chat-style messages). */
    context?: AsrContextMessage[];
  };
  parameters?: {
    channel_id?: number[];
    /** Classic async models (fun-asr / paraformer / qwen-audio filetrans, etc.) */
    language_hints?: string[];
    /** qwen3-asr-flash-filetrans* uses singular `language` */
    language?: string;
    diarization_enabled?: boolean;
    speaker_count?: number;
    vocabulary_id?: string;
    /** Instant hot words (word → weight); takes effect on Qwen-Audio-3.0-ASR-Flash series. */
    vocabulary?: Record<string, number>;
  };
}

export interface DashScopeASRTranscriptionItem {
  file_url?: string;
  transcription_url?: string;
  subtask_status?: string;
  code?: string;
  message?: string;
}

export interface DashScopeASRTaskResult {
  output: {
    task_id: string;
    task_status: "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED" | "UNKNOWN";
    /** Multi-file async results (fun-asr / paraformer / qwen-audio filetrans, etc.) */
    results?: DashScopeASRTranscriptionItem[];
    /** Singular result returned by qwen3-asr-flash-filetrans* on success */
    result?: {
      transcription_url?: string;
    };
    task_metrics?: {
      TOTAL: number;
      SUCCEEDED: number;
      FAILED: number;
    };
    code?: string;
    message?: string;
  };
  usage?: Record<string, unknown>;
  request_id: string;
}

// ---- Async Task (DashScope) ----

export interface DashScopeAsyncResponse {
  output: {
    task_id: string;
    task_status: string;
  };
  request_id: string;
}

/** Image translation (qwen-mt-image) request body. */
export interface ImageTranslationRequest {
  model: string;
  input: {
    image_url: string;
    source_lang: string;
    target_lang: string;
    ext?: {
      domainHint?: string;
      terminologies?: Array<{ src: string; tgt: string }>;
      config?: { imageSegment?: boolean };
    };
  };
}

/** File multimodal translation (qwen-mt-uni) request body. */
export interface QwenMtUniRequest {
  model: string;
  input: {
    fileUrl: string;
    target_lang: string;
    source_lang?: string;
    ext?: {
      format_hint?: string;
      domainHint?: string;
      glossary?: Array<{ src: string; tgt: string }>;
      sensitives?: string[];
      config?: { imageSegment?: boolean };
    };
  };
}

/** Business result envelope returned by qwen-mt-uni tasks. */
export interface QwenMtUniOutputData {
  FileType?: string;
  TranslatedFileUrl?: string;
  TranslatedTexts?: string | string[];
}

export interface DashScopeTaskResponse {
  output: {
    task_id: string;
    task_status:
      | "PENDING"
      | "RUNNING"
      | "SUCCEEDED"
      | "FAILED"
      | "UNKNOWN"
      | "CANCELED"
      | "PRE-PROCESSING"
      | "POST-PROCESSING"
      | "SUSPENDED";
    finished?: boolean;
    task_metrics?: {
      TOTAL?: number;
      SUCCEEDED?: number;
      FAILED?: number;
    };
    // Image generation (wan2.x) returns choices
    choices?: Array<{
      finish_reason: string;
      message: {
        role: "assistant";
        content: Array<{ image: string; type: "image" }>;
      };
    }>;
    // Some models return results array
    results?: Array<{ url: string }>;
    // HappyShrimp returns MP3 and WAV links, with optional lyrics.
    audio_url?: string;
    raw_audio_url?: string;
    title?: string;
    lyrics?: string;
    timed_lyrics?: Array<{
      text: string;
      start_ms: number;
      end_ms: number;
      confidence?: number;
      estimated?: boolean;
    }>;
    // Video generation returns video_url
    video_url?: string;
    // video-style-transform returns output_video_url
    output_video_url?: string;
    // Image translation (qwen-mt-image) returns image_url
    image_url?: string;
    // qwen-mt-uni business envelope (exact casing)
    Success?: boolean;
    Code?: number | string;
    Message?: string;
    RequestId?: string;
    Data?: QwenMtUniOutputData;
    submit_time?: string;
    scheduled_time?: string;
    end_time?: string;
    code?: string;
    message?: string;
  };
  usage?: Record<string, unknown>;
  request_id: string;
}
