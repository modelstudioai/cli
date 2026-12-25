import { WORKSPACE_FLAG } from "./workspace.ts";
import type { Client, FlagsDef } from "bailian-cli-core";

export const PRIME_FLAGS = {
  prime: {
    type: "switch",
    description: {
      "en-US": "Use Prime mode on the selected endpoint",
      "zh-CN": "在所选地址使用 Prime 模式",
    },
  },
  ...WORKSPACE_FLAG,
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
