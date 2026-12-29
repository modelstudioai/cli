import {
  DEFAULT_LANGUAGE,
  describeAuthState,
  defineCommand,
  detectOutputFormat,
  formatOutput,
  maskToken,
  parseModelBaseUrl,
  resolveModelConnectionProvenance,
  type CredentialSource,
  type ResolutionSources,
} from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import { SECRET_KEYS, visibleConfig } from "./shared.ts";

function markActive(value: string, isActive: boolean, suffix: string): string {
  return isActive ? `${value}${suffix}` : value;
}

export default defineCommand({
  description: { "en-US": "Display current configuration", "zh-CN": "显示当前配置" },
  auth: "none",
  exampleArgs: ["", "--output json"],
  async run(ctx) {
    const { settings, localize } = ctx;
    const store = ctx.configStore;
    const file = store.read();
    const format = detectOutputFormat(settings.output);
    const activeSuffix = localize({
      "en-US": " (active)",
      "zh-CN": "（active）",
    });

    // auth:none — no credential flags; file + env match the dispatch resolution chain.
    const sources: ResolutionSources = {
      flags: {},
      file,
      env: process.env,
      configName: settings.configName,
      configPath: store.path,
    };
    const provenance = resolveModelConnectionProvenance(sources);

    const envApiKey = process.env.DASHSCOPE_API_KEY?.trim();
    const envBaseUrl = process.env.DASHSCOPE_BASE_URL?.trim();

    const result: Record<string, unknown> = {
      ...visibleConfig(file),
      language: file.language ?? DEFAULT_LANGUAGE,
      output: settings.output,
      timeout: settings.timeout,
      watermark: settings.watermark,
      skill_fanout: settings.skillFanout,
      config: settings.configName ?? "default",
      config_file: store.path,
    };

    // Keep field values machine-clean; decorate only for text output below.
    if (typeof file.api_key === "string") {
      result.api_key = maskToken(file.api_key);
    }

    if (envApiKey) {
      result.DASHSCOPE_API_KEY = maskToken(envApiKey);
    }

    // Keep the saved value separate from the locally resolved credential shown by auth status.
    const connection = describeAuthState(sources).apiKey;
    result.effective_base_url = connection?.baseUrl ?? null;
    if (!connection && envApiKey && !envBaseUrl) {
      result.model_connection_error = localize({
        "en-US": "Set DASHSCOPE_BASE_URL together with DASHSCOPE_API_KEY.",
        "zh-CN": "请同时设置 DASHSCOPE_BASE_URL 和 DASHSCOPE_API_KEY。",
      });
    }

    const envOrigin = parseModelBaseUrl(envBaseUrl);
    if (envOrigin) result.DASHSCOPE_BASE_URL = envOrigin;
    if ((envBaseUrl && !envOrigin) || (provenance.baseUrlSource === "config" && !file.base_url)) {
      result.model_connection_error = localize({
        "en-US": "Invalid model base URL. Use an absolute HTTP(S) URL.",
        "zh-CN": "模型 Base URL 无效，请提供完整的 HTTP(S) 地址。",
      });
    }

    for (const key of SECRET_KEYS) {
      if (key === "api_key") continue;
      if (typeof result[key] === "string") result[key] = maskToken(result[key] as string);
    }

    const active: { api_key?: CredentialSource; base_url?: CredentialSource } = {};
    if (connection) {
      active.api_key = connection.source;
      if (provenance.baseUrlSource) active.base_url = provenance.baseUrlSource;
    }

    if (format === "json") {
      result.active = active;
      ctx.output.result(result);
      return;
    }

    const payload = { ...result, active };

    // Text: append (active) to the winning layer's displayed value.
    if (typeof result.api_key === "string") {
      result.api_key = markActive(result.api_key, active.api_key === "config", activeSuffix);
    }
    if (typeof result.DASHSCOPE_API_KEY === "string") {
      result.DASHSCOPE_API_KEY = markActive(
        result.DASHSCOPE_API_KEY,
        active.api_key === "env",
        activeSuffix,
      );
    }
    if (typeof result.base_url === "string") {
      result.base_url = markActive(result.base_url, active.base_url === "config", activeSuffix);
    }
    if (typeof result.effective_base_url === "string" && !active.base_url) {
      result.effective_base_url = markActive(result.effective_base_url, true, activeSuffix);
    }
    if (typeof result.DASHSCOPE_BASE_URL === "string") {
      result.DASHSCOPE_BASE_URL = markActive(
        result.DASHSCOPE_BASE_URL,
        active.base_url === "env",
        activeSuffix,
      );
    }

    // Color after render so YAML does not escape ANSI into values.
    const rendered = formatOutput(result, format);
    ctx.output.result(payload, {
      text: rendered.replaceAll(activeSuffix, ansi(process.stdout).cyan(activeSuffix)),
    });
  },
});
