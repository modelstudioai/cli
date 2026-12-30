import {
  BailianError,
  ExitCode,
  resolveApiKey,
  rewriteUrlForPre,
  type ResolutionSources,
  type CredentialSource,
  type CommandRisk,
  type FlagsDef,
  type LocalizedText,
} from "bailian-cli-core";
import type { RunContext } from "./middleware.ts";

/** Runtime-owned flag: commands declare risk, never their own confirmation flag. */
export const CONFIRMATION_FLAGS = {
  yes: {
    type: "switch",
    description: {
      "en-US": "Confirm this high-risk operation",
      "zh-CN": "确认执行此高风险操作",
    },
  },
} satisfies FlagsDef;

export function confirmationFlagDefs(command: { risk?: CommandRisk }): FlagsDef {
  return command.risk === undefined ? {} : CONFIRMATION_FLAGS;
}

export function confirmationHint(): LocalizedText {
  return {
    "en-US":
      "This command performs a high-risk operation. To continue, add --yes to the original command and re-run it.",
    "zh-CN": "此命令将执行高风险操作。如确认继续，请在原命令中添加 --yes 后重新执行。",
  };
}

interface ModelConfirmationTarget {
  config: string;
  base_url: string | null;
  api_key_source?: CredentialSource;
  resource_id?: string;
}

/** Local resolution only. Never provision a Key or assume trial before a workspace lookup. */
export function confirmationTarget(
  ctx: RunContext,
  sources?: ResolutionSources,
  fixedOrigin?: string,
): ModelConfirmationTarget | undefined {
  if (!sources) return;
  const resourceId = ctx.command.confirmationResourceId?.(ctx.flags);
  const target: ModelConfirmationTarget = {
    config: sources.configName ?? "default",
    base_url: null,
    ...(resourceId ? { resource_id: resourceId } : {}),
  };
  if (ctx.modelSources) {
    target.base_url = ctx.client.baseUrl;
    target.api_key_source = ctx.client.modelApiKeySource;
    return target;
  }
  try {
    const credential = resolveApiKey(sources, fixedOrigin);
    target.base_url = ctx.settings.preControlPlane
      ? rewriteUrlForPre(credential.baseUrl)
      : credential.baseUrl;
    target.api_key_source = credential.source;
  } catch (error) {
    // Credential/config errors remain the auth stage's responsibility after --yes.
    if (
      !(error instanceof BailianError) ||
      (error.exitCode !== ExitCode.AUTH && error.exitCode !== ExitCode.USAGE)
    )
      throw error;
  }
  return target;
}

interface ConfirmationRequiredErrorOptions {
  message: string;
  hint: string;
  plan?: unknown;
  target?: ModelConfirmationTarget;
  notices?: readonly { message: string }[];
}

/** Semantic runtime error consumed by both humans and Agent callers. */
export class ConfirmationRequiredError extends BailianError {
  private readonly confirmationDetails: Pick<
    ConfirmationRequiredErrorOptions,
    "plan" | "notices" | "target"
  >;
  constructor(options: ConfirmationRequiredErrorOptions) {
    super(options.message, ExitCode.CONFIRMATION_REQUIRED, options.hint);
    this.name = "ConfirmationRequiredError";
    this.confirmationDetails = {
      ...(options.target ? { target: options.target } : {}),
      ...(options.plan !== undefined ? { plan: options.plan } : {}),
      ...(options.notices !== undefined ? { notices: options.notices } : {}),
    };
  }

  override toJSON() {
    return {
      error: {
        code: this.exitCode,
        type: "requires_confirmation",
        message: this.message,
        hint: this.hint,
        ...this.confirmationDetails,
      },
    };
  }
}
