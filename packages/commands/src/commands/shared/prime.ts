import type { Client, FlagsDef } from "bailian-cli-core";

export const PRIME_FLAGS = {
  prime: {
    type: "switch",
    description: {
      "en-US": "Use Prime mode on the selected endpoint",
      "zh-CN": "在所选地址使用 Prime 模式",
    },
  },
  workspaceId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Workspace ID for the default Prime endpoint (or set BAILIAN_WORKSPACE_ID)",
      "zh-CN": "默认 Prime Endpoint 使用的 Workspace ID（也可设置 BAILIAN_WORKSPACE_ID）",
    },
  },
} satisfies FlagsDef;

interface PrimeFlags {
  prime: boolean;
  workspaceId?: string;
  model?: string;
}

export function validatePrimeFlags(flags: PrimeFlags): string | undefined {
  if (flags.workspaceId && !flags.prime) {
    return "--workspace-id requires --prime.";
  }
  if (flags.prime && !flags.model) {
    return "--prime requires an explicit --model.";
  }
  return undefined;
}

export function resolvePrimeEndpoint(
  ctx: { client: Pick<Client, "baseUrl" | "baseUrlIsDefault"> },
  path: string,
): string {
  return ctx.client.baseUrl + path;
}
