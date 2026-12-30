import type { ModelConnectionIssue, LocalizedText } from "bailian-cli-core";

/** Only login has just verified and saved a replacement Key and endpoint. */
export const unpairedEnvKeyHint: LocalizedText = {
  "en-US":
    "DASHSCOPE_API_KEY overrides the saved API key. Set DASHSCOPE_BASE_URL or unset DASHSCOPE_API_KEY to use the saved configuration.",
  "zh-CN":
    "环境变量 DASHSCOPE_API_KEY 优先于已保存的 API Key。请补齐 DASHSCOPE_BASE_URL，或取消设置 DASHSCOPE_API_KEY 以使用已保存的配置。",
};

/** Separate the short verdict from the action so Doctor can wrap the latter.
 * Name the input to fix, never the potentially sensitive address. */
export function modelConnectionGuidance(problem: ModelConnectionIssue) {
  if (problem.issue === "unsupported_model_region") {
    return {
      headline: {
        "en-US": "Cannot derive a Base URL for this region",
        "zh-CN": "无法推导当前地域的模型 Base URL",
      },
      suggestion: {
        "en-US": "Set the Base URL for your API key in the current profile (base_url).",
        "zh-CN": "请在当前 Profile 中配置与 API Key 对应的 Base URL（base_url）。",
      },
    };
  }
  const { issue, source } = problem;
  if (issue === "missing_model_base_url") {
    return {
      headline: {
        "en-US": "API key is missing its Base URL",
        "zh-CN": "模型 API Key 缺少配套的 Base URL",
      },
      suggestion:
        source === "env"
          ? {
              "en-US": "Set DASHSCOPE_BASE_URL alongside DASHSCOPE_API_KEY.",
              "zh-CN": "请为 DASHSCOPE_API_KEY 补齐 DASHSCOPE_BASE_URL。",
            }
          : {
              "en-US": "Provide --base-url together with --api-key.",
              "zh-CN": "使用 --api-key 时，请同时提供 --base-url。",
            },
    };
  }
  const field =
    source === "flag" ? "--base-url" : source === "env" ? "DASHSCOPE_BASE_URL" : "base_url";
  return {
    headline: { "en-US": "Invalid model Base URL", "zh-CN": "模型 Base URL 无效" },
    suggestion: {
      "en-US": `Set ${field} to an absolute HTTP(S) URL.`,
      "zh-CN": `请将 ${field} 设置为完整的 HTTP(S) 地址。`,
    },
  };
}

export function modelConnectionHint(problem: ModelConnectionIssue): LocalizedText {
  const { headline, suggestion } = modelConnectionGuidance(problem);
  return {
    "en-US": `${headline["en-US"]}. ${suggestion["en-US"]}`,
    "zh-CN": `${headline["zh-CN"]}。${suggestion["zh-CN"]}`,
  };
}
