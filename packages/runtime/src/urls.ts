/**
 * User-facing Aliyun Bailian / Model Studio console URLs.
 *
 * Single source of truth for all `bailian.console.aliyun.com/*` references
 * across CLI source. Credential links follow the selected model region.
 */
import {
  DOCS_HOSTS,
  type DocLinkKey,
  type Language,
  classifyWorkspaceRegion,
  defaultConsoleRegion,
  hostnameOf,
  KNOWN_MODEL_BASE_URLS,
  type Settings,
} from "bailian-cli-core";

/** Root entry — generic console landing, region picker. */
export const BAILIAN_CONSOLE_ROOT = "https://bailian.console.aliyun.com";

export const INTERNATIONAL_CONSOLE_ROOT = "https://modelstudio.console.alibabacloud.com";

/** Default domestic console. */
export const BAILIAN_CONSOLE = `${BAILIAN_CONSOLE_ROOT}/cn-beijing`;

/** Separate activation for model families on the China site. */
export const MODEL_SERVICE_PAGE = `${BAILIAN_CONSOLE}/settings/model-service-manage`;

/** Direct deep link to API key management page. */
export const API_KEY_PAGE = `${BAILIAN_CONSOLE}/?tab=app#/api-key`;

/** Model Studio CLI docs sites: China and international consoles host mirrored doc trees. */
export const CLI_DOCS_CN = "https://docs.bailian.console.aliyun.com";
export const CLI_DOCS_INTL = "https://docs.modelstudio.console.alibabacloud.com";

function cliDocsLanguagePath(language: Language): "zh" | "en" {
  return language === "zh-CN" ? "zh" : "en";
}

/** CLI overview doc for the selected console site and UI language. */
export function cliOverviewDocPage(site: "domestic" | "international", language: Language): string {
  const host = site === "international" ? CLI_DOCS_INTL : CLI_DOCS_CN;
  return `${host}/${cliDocsLanguagePath(language)}/model-studio/cli/overview`;
}

/** Best-practice showcase doc (China site only). */
export function cliBestPracticesDocPage(language: Language): string {
  return `${CLI_DOCS_CN}/${cliDocsLanguagePath(language)}/model-studio/cli/best-practices`;
}

/** Looping visual for the sign-in result page, served by the CDN the design asset lives on. */
export const CLI_LOGIN_VISUAL_VIDEO =
  "https://cloud.video.taobao.com/vod/ZDumD_RRElpFgUpSx2B9uiwE5GV4THQUvOuWqKVMD1c.mp4";

/** OpenAPI AK/SK browser guide path on the Bailian / Model Studio console. */
export const AKSK_GUIDE_PATH = "/aksk-guide";

/** Build the OpenAPI AK/SK browser guide URL for a console origin. */
export function akskGuidePage(consoleOrigin: string): string {
  return `${consoleOrigin.replace(/\/$/, "")}${AKSK_GUIDE_PATH}`;
}

/** Running-time billing, shared trial allowance and model-call charges for RAG. */
export const KNOWLEDGE_BILLING_PAGE =
  "https://help.aliyun.com/zh/model-studio/billing-for-knowledge-base";

/** Direct deep link to the Token Plan subscription overview and API key entry. */
export const TOKEN_PLAN_PAGE = `${BAILIAN_CONSOLE_ROOT}/cn-beijing?tab=plan#/efm/subscription/overview`;

export interface CredentialTarget extends Pick<Settings, "consoleSite" | "consoleRegion"> {
  /** Explicit model origin only. The implicit Beijing default must not override a selected site. */
  baseUrl?: string;
  openApiRegion?: string;
}

export function isTokenPlanProfile(target: CredentialTarget & { configName?: string }): boolean {
  return (
    target.configName === "token-plan" ||
    KNOWN_MODEL_BASE_URLS["token-plan"].includes(target.baseUrl ?? "")
  );
}

/** The model endpoint can differ from the control plane. Only emit known regions. */
export function modelKeyPage(target: CredentialTarget & { configName?: string }): string {
  const host = hostnameOf(target.baseUrl);
  const endpointRegion =
    host === "dashscope-us.aliyuncs.com"
      ? "us-east-1"
      : host === "dashscope-intl.aliyuncs.com"
        ? "ap-southeast-1"
        : host === "dashscope.aliyuncs.com"
          ? "cn-beijing"
          : host?.match(
              /^(?:[a-z0-9_-]+\.)?([a-z0-9-]+)\.(?:(?:pre-)?maas|dashscope)\.aliyuncs\.com$/u,
            )?.[1];
  const region = endpointRegion ?? target.consoleRegion;
  const regionSite = region ? classifyWorkspaceRegion(region) : "unknown";
  const site =
    target.consoleSite ?? (regionSite === "international" ? "international" : "domestic");
  const selectedRegion = region && regionSite !== "unknown" ? region : defaultConsoleRegion(site);
  const plan = isTokenPlanProfile(target);
  if (site === "domestic" && selectedRegion === "cn-beijing")
    return plan ? TOKEN_PLAN_PAGE : API_KEY_PAGE;
  const root = site === "international" ? INTERNATIONAL_CONSOLE_ROOT : BAILIAN_CONSOLE_ROOT;
  return `${root}/${selectedRegion}/${plan ? "subscription/overview" : "model/settings/api-key"}`;
}

/** MCP marketplace detail page for a server code (e.g. WebSearch, market-cmapi00073529). */
export function mcpMarketplaceDetailPage(serverCode: string): string {
  return `${BAILIAN_CONSOLE}?tab=mcp#/mcp-market/detail/${serverCode}`;
}

/**
 * MCP marketplace detail for the built-in WebSearch server.
 * Users must activate (or re-activate for Streamable HTTP) before `search web` works.
 */
export const MCP_WEBSEARCH_PAGE = mcpMarketplaceDetailPage("WebSearch");

/** Voice TTS experience center — browse system and custom voices. */
export const VOICE_TTS_PAGE = "https://help.aliyun.com/zh/model-studio/cosyvoice-voice-list";

/**
 * Model telemetry doc — guides users to manually authorize the service-linked
 * roles (SLR) required by monitor / log delivery. The CLI only checks SLR
 * status and never creates roles on the user's behalf.
 */
export const MODEL_TELEMETRY_DOC =
  "https://docs.bailian.console.aliyun.com/zh/model-studio/model-telemetry";

/**
 * RL / OPD training docs (environment-preparation section) — guide users to
 * manually authorize the service-linked roles required by RL / OPD training.
 * The CLI only checks role status and never creates roles on the user's behalf.
 */
export const RL_TRAINING_DOC =
  "https://docs.bailian.console.aliyun.com/zh/model-studio/rl-training-overview#%E7%8E%AF%E5%A2%83%E5%87%86%E5%A4%87";
export const OPD_TRAINING_DOC =
  "https://docs.bailian.console.aliyun.com/zh/model-studio/opd-training-overview#%E7%8E%AF%E5%A2%83%E5%87%86%E5%A4%87";
/** OPD docs "模型与训练单元" section: published student/teacher pairs and the recommended MTU capacity. */
export const OPD_MODEL_MATRIX_DOC =
  "https://docs.bailian.console.aliyun.com/zh/model-studio/opd-training-overview#%E6%A8%A1%E5%9E%8B%E4%B8%8E%E8%AE%AD%E7%BB%83%E5%8D%95%E5%85%83";

/**
 * Aliyun billing console refund (unsubscribe) page for one prepaid instance.
 * Unsubscribing a prepaid PTU capacity instance is a billing action that has
 * no API; users complete it here with the account that placed the order.
 */
export function refundConsolePage(instanceId: string): string {
  return `https://billing-cost.console.aliyun.com/refund/refund?instanceId=${encodeURIComponent(instanceId)}`;
}

/** Aliyun support ticket entry — doctor handoff for unresolved server issues. */
export const SUPPORT_TICKET_URL = "https://smartservice.console.aliyun.com/service/create-ticket";

/** Model Studio error-code reference — doctor handoff for error explanation. */
export const ERROR_CODE_DOC_URL = "https://help.aliyun.com/zh/model-studio/error-code";
/**
 * Whitelisted reference docs for `monitor summary` recommendations and todos.
 * The rule engine only emits doc keys; these are the only URLs it may cite.
 */
export const MONITOR_SUMMARY_DOCS: Readonly<Record<DocLinkKey, string>> = {
  rate_limit: `${DOCS_HOSTS.cn}/rate-limit`,
  error_code: `${DOCS_HOSTS.cn}/error-code`,
  model_telemetry: `${DOCS_HOSTS.cn}/model-telemetry`,
  model_monitoring: `${DOCS_HOSTS.cn}/model-monitoring`,
  model_deployment: `${DOCS_HOSTS.cn}/model-deployment-introduction`,
  cloud_monitor:
    "https://help.aliyun.com/zh/cms/cloudmonitor-2-0/integrate-the-model-studio-metrics-and-logs-with-cloud-monitor",
};
