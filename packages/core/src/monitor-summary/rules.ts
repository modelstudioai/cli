/**
 * Single source of truth for the stability-summary rule engine: thresholds,
 * cause priority table, error-code markers and parameter-level rules.
 * Prose tables in docs/skills are human-readable mirrors of this file.
 */
import type { DocLinkKey, Localized, OwnerKey } from "./types.ts";

export const SUMMARY_THRESHOLDS = {
  /** Sporadic: failure share < 1% AND absolute failures < 100. */
  sporadicPercent: 0.01,
  sporadicAbs: 100,
  /** A sporadic model only enters todos when it holds >= 5% of all 429s. */
  todo429Share: 0.05,
  alertPercent: 0.05,
  alertAbs: 10_000,
  warnPercent: 0.01,
  warnAbs: 100,
  /** Audit logs reach back at most 168 hours. */
  auditMaxHours: 168,
  maxFailedModels: 5,
  todosMax: 8,
  actionStepsMin: 3,
  actionStepsMax: 6,
  /** Soft wall-clock budget per depth; the report still ships when exhausted. */
  deadlineMs: { quick: 30_000, standard: 120_000, deep: 300_000 },
} as const;

export type CauseKey =
  | "model_not_found"
  | "arrearage"
  | "not_activated"
  | "permission"
  | "audio_content"
  | "format"
  | "quota_exhausted"
  | "rate_overload"
  | "throttling_unspecified"
  | "platform_error"
  | "param_mismatch"
  | "url_endpoint"
  | "url_file"
  | "no_detail";

export interface CauseMeta {
  key: CauseKey;
  label: Localized;
  owner: OwnerKey;
  link: DocLinkKey;
  caution: Localized | null;
  fix: Localized;
}

/** Priority order: the first matching cause wins; only the top error code decides. */
export const CAUSE_META: readonly CauseMeta[] = [
  {
    key: "model_not_found",
    label: { "en-US": "Wrong model name / region", "zh-CN": "模型名/地域不对" },
    owner: "business_dev",
    link: "error_code",
    caution: {
      "en-US": "Give the closest catalog model name; never guess the account hash suffix.",
      "zh-CN": "给最接近的在售模型名，不要猜账号哈希后缀。",
    },
    fix: {
      "en-US": "Check the model name and region against the catalog and copy the full name.",
      "zh-CN": "对照模型目录核对模型名与地域，复制完整模型名。",
    },
  },
  {
    key: "arrearage",
    label: { "en-US": "Overdue payment / service suspended", "zh-CN": "欠费/服务停用" },
    owner: "finance",
    link: "error_code",
    caution: {
      "en-US": "Arrearage (400) means overdue payment; 429 does not.",
      "zh-CN": "Arrearage(400) 才是欠费；429 不是欠费。",
    },
    fix: {
      "en-US": "Settle the account balance, then re-run the same window to confirm recovery.",
      "zh-CN": "结清账户余额后重跑同窗口确认恢复。",
    },
  },
  {
    key: "not_activated",
    label: { "en-US": "Model not activated", "zh-CN": "未开通" },
    owner: "business_dev",
    link: "error_code",
    caution: {
      "en-US": "Changing request parameters cannot fix an unactivated model.",
      "zh-CN": "未开通改参数无效，不要建议调参。",
    },
    fix: {
      "en-US":
        "Activate the model for this account/workspace first; parameter changes are ineffective.",
      "zh-CN": "先为该账号/空间开通模型；改参数无效。",
    },
  },
  {
    key: "permission",
    label: { "en-US": "Permission or API key mismatch", "zh-CN": "权限或 API Key 不对" },
    owner: "platform_ops",
    link: "error_code",
    caution: null,
    fix: {
      "en-US": "Check the API key, its workspace binding and the model authorization.",
      "zh-CN": "核对 API Key、所属空间与模型授权。",
    },
  },
  {
    key: "audio_content",
    label: {
      "en-US": "Unusable audio content (no speech / empty audio)",
      "zh-CN": "音频内容不合格（无人声/空音频）",
    },
    owner: "business_dev",
    link: "error_code",
    caution: {
      "en-US": "Input material problem; do not change request parameters.",
      "zh-CN": "素材问题，不要建议改请求参数。",
    },
    fix: {
      "en-US": "Replace the audio material with a clip that contains speech.",
      "zh-CN": "更换为含人声的音频素材。",
    },
  },
  {
    key: "format",
    label: { "en-US": "Unsupported file format / encoding", "zh-CN": "文件格式/编码不支持" },
    owner: "business_dev",
    link: "error_code",
    caution: {
      "en-US": "Input material problem; do not change request parameters.",
      "zh-CN": "素材问题，不要建议改请求参数。",
    },
    fix: {
      "en-US": "Convert the file to a format the model supports.",
      "zh-CN": "转成模型支持的格式。",
    },
  },
  {
    key: "quota_exhausted",
    label: { "en-US": "Quota or TPM exhausted (throttling)", "zh-CN": "额度或 TPM 用尽（限流）" },
    owner: "platform_ops",
    link: "rate_limit",
    caution: {
      "en-US": "Quota increase / PTU are write actions; they stay recommendations for a human.",
      "zh-CN": "提额或 PTU 是写操作，只写进建议由人执行。",
    },
    fix: {
      "en-US":
        "Request a quota increase or evaluate PTU (human action); meanwhile shift peaks or use batch inference.",
      "zh-CN": "提额或评估 PTU（写操作，人执行）；同时错峰或改批量推理。",
    },
  },
  {
    key: "rate_overload",
    label: { "en-US": "Transient overload / rate exceeded", "zh-CN": "瞬时过载或超频（限流）" },
    owner: "business_dev",
    link: "rate_limit",
    caution: {
      "en-US": "Back off and shape traffic; do not recommend a quota increase.",
      "zh-CN": "退避重试、削峰；不要建议提额。",
    },
    fix: {
      "en-US": "Add exponential backoff, cap concurrency and shape the traffic peak.",
      "zh-CN": "加指数退避、限制并发并削峰。",
    },
  },
  {
    key: "throttling_unspecified",
    label: {
      "en-US": "Throttling or quota shortage (429 without an error code)",
      "zh-CN": "限流或额度不足（429，平台未返回错误码）",
    },
    owner: "platform_ops",
    link: "rate_limit",
    caution: {
      "en-US": "Use quota history and the 429 sub-code mix to tell quota exhaustion from overload.",
      "zh-CN": "用配额变更史与 429 子码构成区分额度触顶与瞬时过载。",
    },
    fix: {
      "en-US":
        "Check quota history for a recent reduction; without one, assume the default quota was hit and shift peaks or request an increase.",
      "zh-CN": "先查配额变更史有无下调；无下调多为默认配额触顶，错峰或提额。",
    },
  },
  {
    key: "platform_error",
    label: { "en-US": "Platform-side error", "zh-CN": "平台侧异常" },
    owner: "aliyun_support",
    link: "model_telemetry",
    caution: null,
    fix: {
      "en-US": "Collect requestIds and the 5xx window, then raise a support ticket.",
      "zh-CN": "收集 requestId 与 5xx 时间窗，提交工单。",
    },
  },
  {
    key: "param_mismatch",
    label: { "en-US": "Request parameter mismatch", "zh-CN": "请求参数不符" },
    owner: "business_dev",
    link: "error_code",
    caution: {
      "en-US":
        "InvalidParameter is only a category; rule out activation and material causes first.",
      "zh-CN": "InvalidParameter 只是错误类型，先排除未开通/素材语义。",
    },
    fix: {
      "en-US": "Check the parameter named by the error message against the model limits.",
      "zh-CN": "按报错指名的参数核对模型允许范围。",
    },
  },
  {
    key: "url_endpoint",
    label: { "en-US": "base_url / endpoint mismatch", "zh-CN": "base_url / 调用端点不匹配" },
    owner: "business_dev",
    link: "error_code",
    caution: {
      "en-US":
        '"url error, please check url" means model type vs endpoint, not a bad file address.',
      "zh-CN": "url error, please check url 是模型类型与端点不匹配，不是文件地址错。",
    },
    fix: {
      "en-US":
        "Use multimodal-generation for multimodal models and text-generation for text models; check the SDK version.",
      "zh-CN": "多模态走 multimodal-generation，纯文本走 text-generation；同时检查 SDK 版本。",
    },
  },
  {
    key: "url_file",
    label: { "en-US": "File URL problem", "zh-CN": "文件 URL 问题" },
    owner: "business_dev",
    link: "error_code",
    caution: {
      "en-US":
        "Lock the field by input modality; without a request body list candidates and say so.",
      "zh-CN": "按模型输入模态锁定字段；拿不到请求体时列出候选字段并声明。",
    },
    fix: {
      "en-US": "Check the URL field value and its reachability for the model input modality.",
      "zh-CN": "按模型输入模态核对 URL 字段取值与可访问性。",
    },
  },
  {
    key: "no_detail",
    label: { "en-US": "No platform error detail", "zh-CN": "平台无错误明细" },
    owner: "aliyun_support",
    link: "error_code",
    caution: {
      "en-US":
        "WebSocket: capture the handshake response headers and first error. Async tasks: query the task detail.",
      "zh-CN": "WebSocket 场景抓建连响应头与首个 error；异步任务场景查任务详情。",
    },
    fix: {
      "en-US":
        "WebSocket: reconnect and capture handshake headers plus the first error, checking model and auth headers. Async: query the task detail.",
      "zh-CN":
        "WebSocket：重连并抓建连响应头与首个 error，核对 URL 里的 model 与鉴权头；异步任务：查任务详情。",
    },
  },
];

export const CAUSE_BY_KEY: Readonly<Record<CauseKey, CauseMeta>> = Object.fromEntries(
  CAUSE_META.map((meta) => [meta.key, meta]),
) as Readonly<Record<CauseKey, CauseMeta>>;

export const OWNER_LABELS: Readonly<Record<OwnerKey, Localized>> = {
  business_dev: { "en-US": "Business engineering", "zh-CN": "业务研发" },
  platform_ops: { "en-US": "Platform operations", "zh-CN": "平台运维" },
  finance: { "en-US": "Finance / procurement", "zh-CN": "采购财务" },
  aliyun_support: { "en-US": "Alibaba Cloud support", "zh-CN": "阿里云技术支持" },
};

// ---------------------------------------------------------------------------
// Error-code markers
// ---------------------------------------------------------------------------

export const QUOTA_EXHAUSTED_MARKERS = [
  "Throttling.ResourceExhausted",
  "insufficient_quota",
  "Allocated quota exceeded",
] as const;

export const RATE_OVERLOAD_MARKERS = [
  "Throttling.ServiceOverloaded",
  "Requests rate limit exceeded",
] as const;

export const NOT_ACTIVATED_MARKERS = [
  "The product is not activated",
  "please confirm that you have activated",
] as const;

export const PERMISSION_CODES = [
  "InvalidApiKey",
  "AccessDenied",
  "Forbidden",
  "PermissionDenied",
] as const;

export const AUDIO_CODES = ["ASR_RESPONSE_HAVE_NO_WORDS"] as const;
export const AUDIO_MARKERS = ["have no audio"] as const;
export const FORMAT_CODES = ["UNSUPPORTED_FORMAT"] as const;
export const ARREARAGE_CODES = ["Arrearage", "OUT_OF_SERVICE"] as const;
export const URL_ENDPOINT_MARKERS = ["url error, please check url"] as const;
export const URL_FILE_MARKERS = [
  "The provided URL does not appear to be valid",
  "Wrong Content-Type of multimodal url",
] as const;

/** Input modality → URL fields to inspect when a file URL error is reported. */
export const MODALITY_URL_FIELDS: Readonly<Record<string, readonly string[]>> = {
  realtime_audio: ["base_url"],
  audio_file: ["audio_url", "file_urls"],
  video_only: ["video_url"],
  image_only: ["image_url"],
  text_only: ["base_url"],
};

/** Catalog `type` → modality key; unknown types list candidates instead of guessing. */
export const TYPE_TO_MODALITY: Readonly<Record<string, string>> = {
  Audio: "audio_file",
  Multimodal: "image_only",
  Text: "text_only",
};

export const MULTIMODAL_CANDIDATE_FIELDS = ["image_url", "video_url"] as const;

// ---------------------------------------------------------------------------
// Parameter-level rules (applied to sampled failures)
// ---------------------------------------------------------------------------

export interface ParamRule {
  code?: string;
  messageContains?: string;
  parameter: Localized | null;
  issue: Localized;
  fix: Localized;
}

export const PARAM_RULES: readonly ParamRule[] = [
  {
    code: "InvalidParameter",
    messageContains: "url",
    parameter: {
      "en-US": "image_url / video_url / audio_url / file_urls / base_url (by modality)",
      "zh-CN": "按模态锁定：image_url / video_url / audio_url / file_urls / base_url",
    },
    issue: {
      "en-US": "URL parameter does not match the model input modality or endpoint",
      "zh-CN": "URL 类参数与模型输入模态或调用端点不匹配",
    },
    fix: {
      "en-US":
        "Switch the field or endpoint by modality (multimodal-generation vs text-generation).",
      "zh-CN": "按模态换字段或换端点（多模态 multimodal-generation，纯文本 text-generation）。",
    },
  },
  {
    code: "InvalidParameter",
    messageContains: "max_tokens",
    parameter: "max_tokens",
    issue: {
      "en-US": "Value exceeds the model limit",
      "zh-CN": "超出模型允许范围",
    },
    fix: {
      "en-US": "Adjust to the catalog limit for this model.",
      "zh-CN": "按模型目录上限调整。",
    },
  },
  {
    code: "InvalidParameter",
    messageContains: "temperature",
    parameter: "temperature",
    issue: {
      "en-US": "Value outside the allowed range",
      "zh-CN": "取值超出模型允许范围",
    },
    fix: {
      "en-US": "Move the value into the allowed interval.",
      "zh-CN": "调整到模型允许区间。",
    },
  },
  {
    code: "ASR_RESPONSE_HAVE_NO_WORDS",
    parameter: null,
    issue: {
      "en-US": "Audio has no speech / is empty (material problem)",
      "zh-CN": "音频无人声/空音频（素材问题）",
    },
    fix: {
      "en-US": "Replace the material; do not change request parameters.",
      "zh-CN": "更换素材，不改请求参数。",
    },
  },
  {
    code: "UNSUPPORTED_FORMAT",
    parameter: null,
    issue: {
      "en-US": "File format / encoding unsupported (material problem)",
      "zh-CN": "文件格式/编码不支持（素材问题）",
    },
    fix: {
      "en-US": "Convert to a supported format; do not change request parameters.",
      "zh-CN": "转成模型支持格式，不改请求参数。",
    },
  },
];
