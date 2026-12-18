import { BailianError, ExitCode } from "bailian-cli-core";
import { workspaceApiSite, type WorkspaceApiTarget } from "../shared/workspace.ts";

export function resolveMcpProtocolTarget(
  target: Omit<WorkspaceApiTarget, "flags"> & { flags: { url?: string } },
) {
  if (!target.flags.url && workspaceApiSite(target) === "international") {
    throw new BailianError(
      target.localize({
        "en-US":
          "International sites have no default MCP endpoint. Pass --url only for a trusted MCP endpoint that can receive your API key.",
        "zh-CN": "国际站没有默认 MCP 端点。请用 --url 指定可信且可接收当前 API Key 的 MCP 端点。",
      }),
      ExitCode.USAGE,
    );
  }
  return undefined;
}

export const endpointFlag = {
  type: "string",
  valueHint: "<url>",
  description: {
    "en-US":
      "Trusted MCP endpoint that receives the API key. Required on international sites. Try Streamable HTTP first, then classic SSE at the same URL if initialization returns HTTP 404 or 405.",
    "zh-CN":
      "指定接收 API Key 的可信 MCP 端点，国际站必填。先尝试 Streamable HTTP，初始化返回 HTTP 404 或 405 时在同一 URL 上尝试传统 SSE。",
  },
} as const;

export function validateEndpoint(url?: string) {
  if (
    url !== undefined &&
    (!URL.canParse(url) || !["https:", "http:"].includes(new URL(url).protocol))
  ) {
    return {
      "en-US": "--url must be an absolute HTTP or HTTPS MCP endpoint.",
      "zh-CN": "--url 须为 HTTP 或 HTTPS 的 MCP 端点绝对地址。",
    };
  }
}
