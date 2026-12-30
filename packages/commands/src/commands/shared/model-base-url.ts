import type { ModelConnectionIssue, LocalizedText } from "bailian-cli-core";

export const unpairedEnvKeyHint: LocalizedText = {
  "en-US":
    "DASHSCOPE_API_KEY overrides the saved API key. Set DASHSCOPE_BASE_URL or unset DASHSCOPE_API_KEY to use the saved configuration.",
  "zh-CN":
    "环境变量 DASHSCOPE_API_KEY 优先于已保存的 API Key。请补齐 DASHSCOPE_BASE_URL，或取消设置 DASHSCOPE_API_KEY 以使用已保存的配置。",
};

/** Name the input to fix, never the potentially sensitive address. */
export function modelConnectionHint(problem: ModelConnectionIssue): LocalizedText {
  if (problem.issue === "unsupported_model_region") {
    return {
      "en-US": "Cannot derive a model Base URL for this region. Set the Base URL for your API key.",
      "zh-CN": "无法推导当前地域的模型 Base URL，请配置与 API Key 对应的地址。",
    };
  }
  const { issue, source } = problem;
  if (issue === "missing_model_base_url") {
    return source === "env"
      ? unpairedEnvKeyHint
      : {
          "en-US": "Provide --base-url together with --api-key.",
          "zh-CN": "使用 --api-key 时，请同时提供 --base-url。",
        };
  }
  const field =
    source === "flag" ? "--base-url" : source === "env" ? "DASHSCOPE_BASE_URL" : "base_url";
  return {
    "en-US": `Invalid model Base URL. Set ${field} to an absolute HTTP(S) URL.`,
    "zh-CN": `模型 Base URL 无效，请将 ${field} 设置为完整的 HTTP(S) 地址。`,
  };
}
