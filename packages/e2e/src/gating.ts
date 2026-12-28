import { getApiKeyLoginKind, modelGateway, normalizeModelBaseUrl } from "bailian-cli-core";
import { hasConsoleSeedCredential } from "./isolation.ts";

/** 显式开启后才跑真实网络 E2E */
export function isBailianE2EEnabled(): boolean {
  return process.env.BAILIAN_E2E === "1";
}

/** Resolve the origin for fixture reads just as a CLI using the paired environment does. */
export function liveModelOrigin(): string {
  return normalizeModelBaseUrl(process.env.DASHSCOPE_BASE_URL);
}

/** State files for sync/init require a workspace label, unlike ordinary inference. */
export function liveModelWorkspaceId(): string | undefined {
  return isDashScopeE2EReady() && process.env.DASHSCOPE_BASE_URL?.trim()
    ? modelGateway(liveModelOrigin()).workspaceId
    : undefined;
}

export function isDashScopeE2EReady(): boolean {
  if (!isBailianE2EEnabled()) return false;
  const key = process.env.DASHSCOPE_API_KEY?.trim();
  return (
    !!key && (!!process.env.DASHSCOPE_BASE_URL?.trim() || getApiKeyLoginKind(key) === "token-plan")
  );
}

/** Console-gateway 命令 E2E 就绪检查：静态 access_token 或 OAuth 会话缓存的 console token。 */
export function isConsoleE2EReady(): boolean {
  if (!isBailianE2EEnabled()) return false;
  return hasConsoleSeedCredential();
}

/** OpenAPI AK/SK 真实 E2E 就绪检查：只使用 `.env` / 进程环境中的完整凭证对。 */
export function isOpenApiE2EReady(): boolean {
  if (!isBailianE2EEnabled()) return false;
  return Boolean(
    process.env.ALIBABA_CLOUD_ACCESS_KEY_ID?.trim() &&
    process.env.ALIBABA_CLOUD_ACCESS_KEY_SECRET?.trim(),
  );
}

/** 语音与图像（可设 `BAILIAN_E2E_MEDIA=0` 跳过） */
export function isBailianE2EMediaEnabled(): boolean {
  if (process.env.BAILIAN_E2E_MEDIA === "0") return false;
  return isBailianE2EEnabled();
}

export function isSpeechGenerateE2EReady(): boolean {
  return isBailianE2EMediaEnabled() && isDashScopeE2EReady();
}

/** 文生视频 / 图生视频等（耗时长，默认关闭） */
export function isBailianE2EVideoEnabled(): boolean {
  return isBailianE2EEnabled() && process.env.BAILIAN_E2E_VIDEO === "1";
}

/** 知识检索 E2E 就绪 */
export function isSearchE2EReady(): boolean {
  if (!isDashScopeE2EReady()) return false;
  return !!process.env.BAILIAN_E2E_SEARCH_AGENT_ID?.trim();
}

/** 知识问答 E2E 就绪 */
export function isChatE2EReady(): boolean {
  if (!isDashScopeE2EReady()) return false;
  return !!process.env.BAILIAN_E2E_CHAT_AGENT_ID?.trim();
}

/** Knowledge admin commands (kb/doc/chunk/service/category/file) E2E readiness */
export function isKbAdminE2EReady(): boolean {
  return isDashScopeE2EReady() && !!process.env.DASHSCOPE_BASE_URL?.trim();
}

/** connector has no delete API, so live artifacts cannot be cleaned up — only enable explicitly for a full manual regression */
export function isConnectorE2EReady(): boolean {
  return isKbAdminE2EReady() && process.env.BAILIAN_E2E_CONNECTOR === "1";
}

/**
 * 记忆库 fixture（memory / memory profile live 闭环）
 *
 * 记忆 API 没有「列出记忆库」接口，ID 只能从控制台抄，因此必须显式配置；
 * 另外记忆服务需要在账号上单独开通，未开通时服务端返回 ServiceNotOpened。
 */
export function isMemoryE2EReady(): boolean {
  return (
    isDashScopeE2EReady() &&
    !!process.env.BAILIAN_E2E_MEMORY_LIBRARY_ID?.trim() &&
    !!process.env.DASHSCOPE_BASE_URL?.trim()
  );
}

/**
 * skill 记忆 fixture（skill 抽取 live 闭环）
 *
 * skill 类型的 project 无法通过 CLI 创建（项目管理接口非对客），且 skill 抽取
 * 仅对加白账号开放，因此需要在控制台预置 skill 项目后通过
 * BAILIAN_E2E_MEMORY_SKILL_PROJECT_ID 注入；未配置时 skill live 用例整体跳过。
 */
export function isMemorySkillE2EReady(): boolean {
  return isMemoryE2EReady() && !!process.env.BAILIAN_E2E_MEMORY_SKILL_PROJECT_ID?.trim();
}

// ---- Long-lived knowledge fixtures (created manually in the console; the CLI
// cannot create table/image-type bases or multimodal services itself) ----

/** 表格型知识库 fixture（chunk --field live 闭环） */
export function isTableKbE2EReady(): boolean {
  return isKbAdminE2EReady() && !!process.env.BAILIAN_E2E_TABLE_INDEX_ID?.trim();
}

/** 图片型知识库 fixture（图片 chunk 回读） */
export function isImageKbE2EReady(): boolean {
  return isKbAdminE2EReady() && !!process.env.BAILIAN_E2E_IMAGE_INDEX_ID?.trim();
}

/** 多模态检索服务 fixture（search --image live） */
export function isMultimodalSearchE2EReady(): boolean {
  return isKbAdminE2EReady() && !!process.env.BAILIAN_E2E_IMAGE_SEARCH_AGENT_ID?.trim();
}

/** 多模态问答服务 fixture（chat --image live） */
export function isMultimodalChatE2EReady(): boolean {
  return isKbAdminE2EReady() && !!process.env.BAILIAN_E2E_IMAGE_CHAT_AGENT_ID?.trim();
}

/** 表格库检索服务 fixture（表格行召回 live） */
export function isTableSearchE2EReady(): boolean {
  return isKbAdminE2EReady() && !!process.env.BAILIAN_E2E_TABLE_SEARCH_AGENT_ID?.trim();
}

/** 已授权 OSS bucket fixture（doc import-oss live；需提前在 RAM 授权并放好固定测试文件） */
export function isOssImportE2EReady(): boolean {
  return (
    isKbAdminE2EReady() &&
    !!process.env.BAILIAN_E2E_OSS_BUCKET?.trim() &&
    !!process.env.BAILIAN_E2E_OSS_REGION?.trim() &&
    !!process.env.BAILIAN_E2E_OSS_KEY?.trim()
  );
}

/** RAG ingestion is expensive: ordinary live/media/video gates never enable this journey. */
export function isRagMediaWriteE2EReady(): boolean {
  return (
    isKbAdminE2EReady() &&
    process.env.BAILIAN_E2E_RAG_MEDIA_WRITE === "1" &&
    !!process.env.BAILIAN_E2E_RAG_MEDIA_FILE?.trim() &&
    !!process.env.BAILIAN_E2E_RAG_MEDIA_RUN_ID?.trim() &&
    ["upload", "existing-file"].includes(process.env.BAILIAN_E2E_RAG_MEDIA_PATH ?? "")
  );
}
