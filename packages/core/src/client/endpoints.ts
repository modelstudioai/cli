import { ONLINE_BATCH_DASHSCOPE_ORIGIN, workspaceMaaSOrigin } from "../config/control-plane.ts";
import { isSingaporeModelEndpoint } from "../config/model-endpoints.ts";
import { UsageError } from "../errors/base.ts";

// API path builders — return the path only; the Client prepends the
// credential's baseUrl. Commands never see baseUrl.
//
// Exception: workspace-scoped APIs (RAG admin plane, knowledge search/chat,
// memory) live on a per-workspace host, so their builders return an absolute
// URL — see `workspaceEndpoint`.
//
// Absolute online hosts are rewritten to pre-release forms by Client /
// resolveModelBaseUrlState when settings.preControlPlane is set — builders
// always emit the online spelling so unit tests stay env-independent.

/**
 * Workspace-scoped API host. Everything reached through the workspace gateway
 * (RAG admin plane, knowledge search/chat, memory) shares this host shape, so
 * it is spelled out exactly once here.
 */
function workspaceEndpoint(workspaceId: string, path: string, region?: string): string {
  return `${workspaceMaaSBaseUrl(workspaceId, region)}${path}`;
}

// ---- ParseX (workspace-scoped document/media parsing and extraction) ----
export function parsexBaseUrl(workspaceId: string): string {
  return workspaceEndpoint(workspaceId, "");
}

/** The shared credential resolver normalizes --base-url to an origin. */
export function parsexEndpoint(
  baseUrl: string,
  operation: "parse" | "extract",
  action: "submit" | "result",
): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new UsageError("Invalid ParseX base URL. / ParseX Base URL 无效。");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const servicePath = url.pathname.replace(/\/+$/, "");
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    servicePath
  ) {
    throw new UsageError(
      "ParseX base URL must be an HTTPS origin (HTTP is allowed only on loopback). / ParseX Base URL 必须为 HTTPS 源站（仅本机回环地址允许 HTTP）。",
    );
  }
  const defaultPath = url.hostname.endsWith(".cn-beijing.pre-maas.aliyuncs.com")
    ? "/api/v2/apps/pre-parse-x"
    : "/api/v2/apps/parse-x";
  return `${url.origin}${defaultPath}/${operation}/${action}`;
}

// ---- Chat (OpenAI Compatible) ----
export function chatPath(): string {
  return "/compatible-mode/v1/chat/completions";
}

// ---- Batch (OpenAI Compatible) ----
export function batchesPath(): string {
  return "/compatible-mode/v1/batches";
}
export function batchPath(batchId: string): string {
  return `${batchesPath()}/${encodeURIComponent(batchId)}`;
}
export function batchCancelPath(batchId: string): string {
  return `${batchPath(batchId)}/cancel`;
}
export function batchFileContentPath(fileId: string): string {
  return `/compatible-mode/v1/files/${encodeURIComponent(fileId)}/content`;
}
export function batchChatBaseUrl(): string {
  return ONLINE_BATCH_DASHSCOPE_ORIGIN;
}

// ---- Responses (OpenAI Compatible) ----
export function responsesPath(): string {
  return "/compatible-mode/v1/responses";
}

// ---- Decision model (TypeSafe System One, workspace-based host) ----
export function decisionPath(): string {
  return "/compatible-mode/v1/systemone";
}

// ---- Embeddings ----
/** OpenAI-compatible text embeddings. */
export function embeddingPath(): string {
  return "/compatible-mode/v1/embeddings";
}

/** Native multimodal embeddings. */
export function multimodalEmbeddingPath(): string {
  return "/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding";
}

// ---- Rerank (DashScope native) ----
export function rerankPath(): string {
  return "/api/v1/services/rerank/text-rerank/text-rerank";
}

// ---- Image Generation (DashScope) ----
/** Async image API used by wan2.6-t2i / wan2.6-image (T2I) and similar message-format models. */
export function imagePath(): string {
  return "/api/v1/services/aigc/image-generation/generation";
}

/** Sync multimodal API (qwen-image / wan2.7-image / z-image generate; also wan2.6-image edit). */
export function imageSyncPath(): string {
  return "/api/v1/services/aigc/multimodal-generation/generation";
}

/** Native multimodal generation path (OCR, qwen-mt-uni, image sync). Same as imageSyncPath. */
export function multimodalGenerationPath(): string {
  return imageSyncPath();
}

/** Legacy async text-to-image API (wan2.5/2.2/2.1-t2i, wanx-*-t2i). */
export function imageText2ImagePath(): string {
  return "/api/v1/services/aigc/text2image/image-synthesis";
}

/** Legacy async image-to-image / edit API (wan2.5-i2i, *imageedit*). */
export function image2ImagePath(): string {
  return "/api/v1/services/aigc/image2image/image-synthesis";
}

// ---- Music and Video Generation (DashScope) ----
export function musicGeneratePath(): string {
  return "/api/v1/services/aigc/music-generation/music-synthesis";
}

export function videoGeneratePath(): string {
  return "/api/v1/services/aigc/video-generation/video-synthesis";
}

/** POST /api/v1/services/aigc/image2video/video-synthesis — kf2v (first+last frame). */
export function image2videoPath(): string {
  return "/api/v1/services/aigc/image2video/video-synthesis";
}

// ---- Async Task Query ----
export function taskPath(taskId: string): string {
  return `/api/v1/tasks/${encodeURIComponent(taskId)}`;
}

// ---- Model Rate Limits (DashScope) ----
export function modelsLimitsPath(): string {
  return "/api/v1/models/limits";
}

// ---- Model Permissions (DashScope) ----
export function modelsPermissionsPath(): string {
  return "/api/v1/models/permissions";
}

// ---- Application (Agent / Workflow) ----
export function appCompletionPath(appId: string): string {
  return `/api/v1/apps/${encodeURIComponent(appId)}/completion`;
}

// ---- Memory (long-term memory v2, workspace-based host) ----
// The path builders below return the path portion only; wrap them in
// `memoryEndpoint` to get the URL the memory API is actually served on.

export function memoryEndpoint(workspaceId: string, path: string, region?: string): string {
  return workspaceEndpoint(workspaceId, path, region);
}

export function memoryLibraryPath(id?: string): string {
  const path = "/api/v2/apps/memory/libraries";
  return id === undefined ? path : path + "/" + encodeURIComponent(id);
}

export function memoryProjectPath(id?: string): string {
  const path = "/api/v2/apps/memory/memory_projects";
  return id === undefined ? path : path + "/" + encodeURIComponent(id);
}

export function memoryEntitiesPath(): string {
  return "/api/v2/apps/memory/entities";
}

export function memoryEntityPath(): string {
  return "/api/v2/apps/memory/entity";
}

export function memoryAddAsyncPath(): string {
  return "/api/v2/apps/memory/add-async";
}

/** GET /api/v2/apps/memory/events/{event_id} — async add task status (internal polling). */
export function memoryEventPath(eventId: string): string {
  return `/api/v2/apps/memory/events/${encodeURIComponent(eventId)}`;
}

export function memorySearchPath(): string {
  return "/api/v2/apps/memory/memory_nodes/search";
}

export function memoryListPath(): string {
  return "/api/v2/apps/memory/memory_nodes";
}

export function memoryNodePath(nodeId: string): string {
  return `/api/v2/apps/memory/memory_nodes/${encodeURIComponent(nodeId)}`;
}

/** GET /api/v2/apps/memory/skill/export/{memory_node_id} — skill memory export. */
export function memorySkillExportPath(nodeId: string): string {
  return `/api/v2/apps/memory/skill/export/${encodeURIComponent(nodeId)}`;
}

// ---- Speech Synthesis (TTS) ----
export function speechSynthesizePath(): string {
  return "/api/v1/services/audio/tts/SpeechSynthesizer";
}

// ---- Speech Recognition (ASR) ----
export function speechRecognizePath(): string {
  return "/api/v1/services/audio/asr/transcription";
}

// ---- Hot-word Vocabulary (ASR customization) ----
export function speechVocabularyPath(): string {
  return "/api/v1/services/audio/asr/customization";
}

// ---- Voice enrollment (TTS customization: clone / design) ----
export function speechVoiceCustomizationPath(): string {
  return "/api/v1/services/audio/tts/customization";
}

// ---- Memory Profile (long-term memory v2, workspace-based host) ----
export function profileSchemaPath(): string {
  return "/api/v2/apps/memory/profile_schemas";
}

export function profileSchemaItemPath(schemaId: string): string {
  return `/api/v2/apps/memory/profile_schemas/${encodeURIComponent(schemaId)}`;
}

export function userProfilePath(schemaId: string): string {
  return `${profileSchemaItemPath(schemaId)}/user_profile`;
}

/** PATCH /api/v2/apps/memory/profile_schemas/{id}/profile_values — value item add/update/delete. */
export function userProfileValuesPath(schemaId: string): string {
  return `${profileSchemaItemPath(schemaId)}/profile_values`;
}

// ---- Workspace-scoped MaaS endpoints (cn-beijing by default) ----

export function workspaceMaaSBaseUrl(workspaceId: string, region = "cn-beijing"): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(workspaceId)) {
    throw new UsageError(
      "Workspace ID must contain only letters, digits, hyphens or underscores. / Workspace ID 只能包含字母、数字、连字符或下划线。",
    );
  }
  return workspaceMaaSOrigin(workspaceId, region);
}

// ---- Knowledge Search (新版 RAG 检索, workspace-based host) ----

export function knowledgeSearchEndpoint(workspaceId: string): string {
  return workspaceEndpoint(workspaceId, "/api/v1/indices/knowledge/search");
}

// ---- Knowledge Chat (新版 RAG 问答, workspace-based host) ----

export function knowledgeChatEndpoint(workspaceId: string): string {
  return workspaceEndpoint(workspaceId, "/api/v2/apps/knowledge/chat");
}

// ---- Agent Security Center (AgentStudio, workspace-based host) ----
// AgentStudio shares the per-workspace host scheme with the RAG admin plane
// below, not the shared DashScope gateway. The region is fixed to cn-beijing
// per the backend — a full cloud region, a different namespace from the CLI's
// region (cn / us / intl), so it is never derived from it.

/** Per-workspace AgentStudio host (same shape as {@link ragEndpoint}'s host). */
export function agentStudioHost(workspaceId: string): string {
  return workspaceMaaSOrigin(workspaceId, "cn-beijing");
}

const SECURITY_PREFIX = "/api/v1/agentstudio/security";

// Security endpoints take an already-resolved AgentStudio host (origin) —
// normally agentStudioHost(workspaceId), or a non-gateway --base-url override
// for private / mock. See resolveSecurityHost in commands/security/shared.ts.

/** GET protection overview — fixed to the last 24 hours, no request params. */
export function securityOverviewEndpoint(host: string): string {
  return `${host}${SECURITY_PREFIX}/overview`;
}

/** GET alert list (agent_logs); filters / pagination go in the query string. */
export function securityAgentLogsEndpoint(host: string): string {
  return `${host}${SECURITY_PREFIX}/agent_logs`;
}

// ---- MCP Services (Streamable HTTP) ----
export function mcpWebSearchPath(): string {
  return "/api/v1/mcps/WebSearch/mcp";
}

export function mcpBaseUrl(workspaceId: string): string {
  return workspaceEndpoint(workspaceId, "");
}

export function mcpServersPath(serverCode?: string): string {
  const collection = "/api/v1/mcp/servers";
  return serverCode === undefined ? collection : `${collection}/${encodeURIComponent(serverCode)}`;
}

export function skillBaseUrl(workspaceId: string): string {
  return workspaceEndpoint(workspaceId, "");
}

export function skillsPath(skillId?: string): string {
  if (skillId !== undefined && (!skillId.trim() || skillId === "." || skillId === ".."))
    throw new UsageError("Invalid skill ID. / Skill ID 无效。");
  return skillId === undefined ? "/api/v1/skills" : `/api/v1/skills/${encodeURIComponent(skillId)}`;
}

// ---- Datasets / Fine-tune Files ----

/**
 * Upload endpoint — the OpenAI-compatible `/compatible-mode/v1/files`.
 *
 * We use the OpenAI-compatible path (not `/api/v1/files`) because it is the
 * only one that persists the `purpose` field. The DashScope-native
 * `/api/v1/files` silently drops `purpose`, so uploaded files show up in
 * `list`/`get` with an empty purpose. Files uploaded here still appear in the
 * `/api/v1/files` listing (with purpose intact), so list/get/delete keep using
 * the native endpoint below.
 *
 * Form fields: `file` (singular) + `purpose`. `descriptions` is NOT accepted
 * (the endpoint rejects unknown fields with HTTP 400).
 */
export function datasetUploadPath(): string {
  return "/compatible-mode/v1/files";
}

/** List (GET) endpoint — DashScope-native `/api/v1/files`. */
export function datasetListPath(): string {
  return "/api/v1/files";
}

/** Single-file get / delete endpoint. */
export function datasetFilePath(fileId: string): string {
  return `/api/v1/files/${encodeURIComponent(fileId)}`;
}

// ---- Fine-tune Jobs (DashScope /api/v1/fine-tunes) ----

/** Create (POST) and list (GET) endpoint. */
export function finetuneJobsPath(): string {
  return "/api/v1/fine-tunes";
}

/** Single-job get / delete endpoint. */
export function finetuneJobPath(jobId: string): string {
  return `/api/v1/fine-tunes/${encodeURIComponent(jobId)}`;
}

/** POST /api/v1/fine-tunes/{job_id}/cancel */
export function finetuneCancelPath(jobId: string): string {
  return `/api/v1/fine-tunes/${encodeURIComponent(jobId)}/cancel`;
}

/** GET /api/v1/fine-tunes/{job_id}/logs */
export function finetuneLogsPath(jobId: string): string {
  return `/api/v1/fine-tunes/${encodeURIComponent(jobId)}/logs`;
}

/** GET /api/v1/fine-tunes/fine-tunes-params — training hyper-parameter config. */
export function finetuneParamsPath(): string {
  return "/api/v1/fine-tunes/fine-tunes-params";
}

/** GET /api/v1/fine-tunes/preset-datasets — preset datasets available for mixing. */
export function finetunePresetDatasetsPath(): string {
  return "/api/v1/fine-tunes/preset-datasets";
}

/** GET /api/v1/fine-tunes/{job_id}/basic_metrics — training metrics. */
export function finetuneBasicMetricsPath(jobId: string): string {
  return `/api/v1/fine-tunes/${encodeURIComponent(jobId)}/basic_metrics`;
}

/** GET /api/v1/fine-tunes/{job_id}/checkpoints */
export function finetuneCheckpointsPath(jobId: string): string {
  return `/api/v1/fine-tunes/${encodeURIComponent(jobId)}/checkpoints`;
}

// ---- Custom Model Import (public DashScope host, region-aware host) ----

/**
 * OSS custom-model import jobs are served by the PUBLIC DashScope host with the
 * underscore path `/api/v1/custom_models/import` in BOTH regions; only the host
 * differs by region:
 *
 * - cn-beijing: `https://dashscope.aliyuncs.com`
 * - Singapore:  `https://dashscope-intl.aliyuncs.com`
 *
 * Live probing (2026-12) confirmed the underscore path exists on the public intl
 * host (HTTP 401 with a dummy key), while the hyphen spelling
 * `/api/v1/custom-models/import` — the form documented for the per-workspace MaaS
 * host — answers HTTP 404 on both the public intl host and the workspace host
 * (`https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com`). The CLI therefore
 * uses the public host + underscore path. The public host accepts workspace API
 * keys, so no workspace ID is needed. `modelBaseUrl` only selects the host; the
 * request credential is unchanged. Under BAILIAN_PRE, Client rewrites both public
 * hosts to pre-dashscope.
 */
const CUSTOM_MODEL_IMPORT_PATH = "/api/v1/custom_models/import";

/** Create (POST) and list (GET) endpoint; the host follows the model baseUrl region. */
export function customModelImportEndpoint(modelBaseUrl?: string): string {
  const host = isSingaporeModelEndpoint(modelBaseUrl)
    ? "https://dashscope-intl.aliyuncs.com"
    : "https://dashscope.aliyuncs.com";
  return `${host}${CUSTOM_MODEL_IMPORT_PATH}`;
}

/** Single-import-job get (GET) / delete (DELETE) endpoint, region-aware. */
export function customModelImportJobEndpoint(jobId: string, modelBaseUrl?: string): string {
  return `${customModelImportEndpoint(modelBaseUrl)}/${encodeURIComponent(jobId)}`;
}

/** GET /api/v1/fine-tunes/{job_id}/export/{checkpoint} */
export function finetuneExportPath(jobId: string, checkpoint: string): string {
  return `/api/v1/fine-tunes/${encodeURIComponent(jobId)}/export/${encodeURIComponent(checkpoint)}`;
}

// ---- Fine-tune MTU (training units, DashScope /api/v1/fine-tunes/mtu) ----

/** GET /api/v1/fine-tunes/mtu/specs — enabled training-unit specs. */
export function finetuneMtuSpecsPath(): string {
  return "/api/v1/fine-tunes/mtu/specs";
}

/** POST (purchase) and GET (list) endpoint for MTU prepaid instances. */
export function finetuneMtuInstancesPath(): string {
  return "/api/v1/fine-tunes/mtu/instances";
}

/**
 * GET /api/v1/fine-tunes/mtu/instances/{instance_id} — the path id is always
 * `mtu_instance_id` (generated at purchase time, always present), never the
 * NTM `instance_id` that only exists after the payment callback.
 */
export function finetuneMtuInstancePath(instanceId: string): string {
  return `/api/v1/fine-tunes/mtu/instances/${encodeURIComponent(instanceId)}`;
}

/** POST /api/v1/fine-tunes/mtu/instances/{instance_id}/{action} — scale | renew | unsubscribe. */
export function finetuneMtuInstanceActionPath(
  instanceId: string,
  action: "scale" | "renew" | "unsubscribe",
): string {
  return `${finetuneMtuInstancePath(instanceId)}/${action}`;
}

/** POST /api/v1/fine-tunes/mtu/usage-query — unified usage records API (records | total | summary). */
export function finetuneMtuUsageQueryPath(): string {
  return "/api/v1/fine-tunes/mtu/usage-query";
}

// ---- Model Compression (DashScope /api/v1/fine-tunes/compress) ----

/** GET /api/v1/fine-tunes/compress/templates */
export function finetuneCompressTemplatesPath(): string {
  return "/api/v1/fine-tunes/compress/templates";
}

/** Create (POST) and list (GET) endpoint. */
export function finetuneCompressJobsPath(): string {
  return "/api/v1/fine-tunes/compress/jobs";
}

/** Single-job get / delete endpoint. */
export function finetuneCompressJobPath(jobId: string): string {
  return `/api/v1/fine-tunes/compress/jobs/${encodeURIComponent(jobId)}`;
}

/** POST /api/v1/fine-tunes/compress/jobs/{job_id}/cancel */
export function finetuneCompressCancelPath(jobId: string): string {
  return `/api/v1/fine-tunes/compress/jobs/${encodeURIComponent(jobId)}/cancel`;
}

/** GET /api/v1/fine-tunes/compress/jobs/{job_id}/logs */
export function finetuneCompressLogsPath(jobId: string): string {
  return `/api/v1/fine-tunes/compress/jobs/${encodeURIComponent(jobId)}/logs`;
}

// ---- Model Deployments (DashScope /api/v1/deployments) ----

/** POST (create) and GET (list) endpoint. */
export function deploymentsPath(): string {
  return "/api/v1/deployments";
}

/**
 * Single-deployment endpoint:
 *   GET    — describe
 *   DELETE — destroy (must be STOPPED/FAILED)
 *
 * Note: rate-limit update has its own `/update` suffix endpoint, NOT a PUT
 * on this resource root. See `deploymentUpdateEndpoint`.
 */
export function deploymentPath(deployedModel: string): string {
  return `/api/v1/deployments/${encodeURIComponent(deployedModel)}`;
}

/** GET /api/v1/deployments/{deployed_model}/capacity-instances */
export function deploymentCapacityInstancesPath(code: string): string {
  return `${deploymentPath(code)}/capacity-instances`;
}

/** GET /api/v1/deployments/{deployed_model}/capacity-instances/{instance_id} */
export function deploymentCapacityInstancePath(code: string, id: string): string {
  return `${deploymentCapacityInstancesPath(code)}/${encodeURIComponent(id)}`;
}

/** PUT /api/v1/deployments/{deployed_model}/capacity-instances/{instance_id}/scale */
export function deploymentCapacityInstanceScalePath(code: string, id: string): string {
  return `${deploymentCapacityInstancePath(code, id)}/scale`;
}

/** PUT /api/v1/deployments/{deployed_model}/capacity-instances/{instance_id}/renew */
export function deploymentCapacityInstanceRenewPath(code: string, id: string): string {
  return `${deploymentCapacityInstancePath(code, id)}/renew`;
}

/** PUT /api/v1/deployments/{deployed_model}/capacity-instances/{instance_id}/auto-renew */
export function deploymentCapacityInstanceAutoRenewPath(code: string, id: string): string {
  return `${deploymentCapacityInstancePath(code, id)}/auto-renew`;
}

/** PUT /api/v1/deployments/{deployed_model}/update-overflowstrategy */
export function deploymentOverflowPath(code: string): string {
  return `${deploymentPath(code)}/update-overflowstrategy`;
}

/** GET /api/v1/deployments/{deployed_model}/capacity-operations/{operation_id} */
export function deploymentCapacityOperationPath(code: string, id: string): string {
  return `${deploymentPath(code)}/capacity-operations/${encodeURIComponent(id)}`;
}

/** PUT /api/v1/deployments/{deployed_model}/scale — capacity adjust. */
export function deploymentScalePath(deployedModel: string): string {
  return `${deploymentPath(deployedModel)}/scale`;
}

/**
 * PUT /api/v1/deployments/{deployed_model}/update — rate-limit update.
 * Body: at least one of `rpm_limit` / `tpm_limit`.
 */
export function deploymentUpdatePath(deployedModel: string): string {
  return `/api/v1/deployments/${encodeURIComponent(deployedModel)}/update`;
}

/** GET /api/v1/deployments/models — deployable models catalog. */
export function deploymentsModelsPath(): string {
  return "/api/v1/deployments/models";
}

/** GET /api/v1/deployments/model-routing/versions — model-routing version catalog. */
export function modelRoutingVersionsPath(): string {
  return "/api/v1/deployments/model-routing/versions";
}

// ---- RAG admin plane (knowledge base / data center / service management, workspace-based host) ----
// All admin endpoints go through this factory; path constants are centralized in
// RAG_PATHS to avoid per-endpoint boilerplate.

export function ragEndpoint(workspaceId: string, path: string): string {
  return workspaceEndpoint(workspaceId, path);
}

// ---- Sandbox control plane (workspace-based host, cn-beijing only) ----

/** AgentStudio workspace files; template uploads send source=sandbox_template. */
export function agentStudioFilesPath(): string {
  return "/api/v1/agentstudio/files";
}

/** Default Sandbox origin when no shared base URL was configured (cn-beijing only). */
export function sandboxBaseUrl(workspaceId: string): string {
  return workspaceMaaSOrigin(workspaceId, "cn-beijing");
}

/** Sandbox service prefix, appended to the selected origin just like AgentStudio SDK paths. */
export function sandboxApiPath(path: string): string {
  return `/api/v1/agentstudio/sandbox${path}`;
}

/** Build the default workspace-scoped absolute Sandbox control-plane URL. */
export function sandboxEndpoint(workspaceId: string, path: string): string {
  return sandboxBaseUrl(workspaceId) + sandboxApiPath(path);
}

export const SANDBOX_PATHS = {
  sandboxes: "/sandboxes",
  sandboxList: "/v2/sandboxes",
  templates: "/templates",
  templateCreate: "/v3/templates",
  templateList: "/v2/templates",
} as const;

export function sandboxInstancePath(sandboxId: string): string {
  return `${SANDBOX_PATHS.sandboxes}/${encodeURIComponent(sandboxId)}`;
}

export function sandboxInstanceActionPath(
  sandboxId: string,
  action: "connect" | "pause" | "resume",
): string {
  return `${sandboxInstancePath(sandboxId)}/${action}`;
}

export function sandboxTemplatePath(templateId: string): string {
  return `${SANDBOX_PATHS.templates}/${encodeURIComponent(templateId)}`;
}

export function sandboxTemplateBuildStatusPath(templateId: string, buildId: string): string {
  return `${sandboxTemplatePath(templateId)}/builds/${encodeURIComponent(buildId)}/status`;
}

export const RAG_PATHS = {
  // indices domain — knowledge bases / documents / chunks / import jobs.
  // Note: parameter naming is inconsistent across endpoints; see per-path comments.
  indexList: "/api/v1/indices/rag/index/list", // GET, pagination/filters go in the query string
  indexCreateV2: "/api/v1/indices/rag/index/create_v2", // POST
  indexUpdate: "/api/v1/indices/rag/index/update", // POST, index id parameter is named `id`
  indexDelete: "/api/v1/indices/rag/index/delete", // POST, body { index_id }
  indexMonitor: "/api/v1/indices/rag/index/monitor", // POST, second-precision string timestamps
  indexFileDetails: "/api/v1/indices/rag/list/index/file/details", // POST, camelCase pagination; max 10
  indexFiles: "/api/v1/indices/rag/index/files", // GET, page parameter is page_num
  indexDeleteFile: "/api/v1/indices/rag/index/delete_file", // POST, body { index_id, doc_ids }
  indexJobCreate: "/api/v1/indices/rag/index/job/create", // POST, body uses explicit sourceType and flat docIds/categoryIds; omitting sourceType can import the entire data center
  indexJobStatus: "/api/v1/indices/rag/index_job/status", // GET, both index_id and job_id required
  chunkList: "/api/v1/indices/rag/index/chunklist", // POST, body pageNum/pageSize
  chunkCreate: "/api/v1/indices/rag/index/chunk/create", // POST, parameter is pipelineId; rate limit 10 req/s, no chunk_id in response
  chunkUpdate: "/api/v1/indices/rag/index/chunk/update", // POST, parameter is pipelineId
  chunkDelete: "/api/v1/indices/rag/index/chunk/delete", // POST, at most 10 per request
  // agent domain — retrieval / chat services. The actual gateway prefix is rag/app/,
  // not rag/agent/ as the public API docs state — the wrong path returns console HTML
  // instead of an API response.
  agentList: "/api/v1/indices/rag/app/list", // POST, agent_scene required
  agentGet: "/api/v1/indices/rag/app/get", // POST
  agentCreate: "/api/v1/indices/rag/app/create", // POST
  agentUpdate: "/api/v1/indices/rag/app/update", // POST, config is only mutable on the beta draft
  agentDeploy: "/api/v1/indices/rag/app/deploy", // POST
  agentDelete: "/api/v1/indices/rag/app/delete", // POST, idempotent soft delete
  agentCopy: "/api/v1/indices/rag/app/copy", // POST
  // connector domain — data center (responses use requestId; cursor pagination via nextToken/maxResult)
  applyFileUploadLease: "/api/v1/connector/dash/applyFileUploadLease", // sizeBytes must be a string
  addFile: "/api/v1/connector/dash/addFile",
  addFilesFromAuthorizedOss: "/api/v1/connector/dash/addFilesFromAuthorizedOss",
  batchUpdateFileTag: "/api/v1/connector/dash/batchUpdateFileTag",
  listFile: "/api/v1/connector/dash/listFile", // categoryId required
  describeFile: "/api/v1/connector/dash/describeFile",
  deleteFile: "/api/v1/connector/dash/deleteFile",
  addConnector: "/api/v1/connector/dash/addConnector",
  getConnector: "/api/v1/connector/dash/getConnector",
  listCategory: "/api/v1/connector/dash/listCategory", // note: maxResult is singular
  addCategory: "/api/v1/connector/dash/addCategory",
  deleteCategory: "/api/v1/connector/dash/deleteCategory",
} as const;
