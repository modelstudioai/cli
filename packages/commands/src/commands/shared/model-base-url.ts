import type { CredentialSource, LocalizedText } from "bailian-cli-core";

/** Name the input to fix, never the potentially sensitive address. */
export function invalidModelBaseUrlHint(source: CredentialSource): LocalizedText {
  const field =
    source === "flag" ? "--base-url" : source === "env" ? "DASHSCOPE_BASE_URL" : "base_url";
  return {
    "en-US": `Invalid model Base URL. Set ${field} to an absolute HTTP(S) URL.`,
    "zh-CN": `模型 Base URL 无效，请将 ${field} 设置为完整的 HTTP(S) 地址。`,
  };
}
