import { BailianError, type CommandContext, type DashScopeTaskResponse } from "bailian-cli-core";
import { MODEL_SERVICE_PAGE } from "bailian-cli-runtime";

type Localize = CommandContext["localize"];
const UNPURCHASED = "AccessDenied.Unpurchased";

export function activationNote(family: string) {
  return {
    "en-US": `Activate ${family} separately in Model Service Management (China site): ${MODEL_SERVICE_PAGE}`,
    "zh-CN": `请前往中国站「模型开通管理」单独开通 ${family}：${MODEL_SERVICE_PAGE}`,
  };
}

export const videoActivationNote = {
  "en-US": `Wan and Happy models require separate activation on the China site. Open Model Service Management: ${MODEL_SERVICE_PAGE}`,
  "zh-CN": `中国站 Wan 和 Happy 系列模型需分别开通。请前往「模型开通管理」：${MODEL_SERVICE_PAGE}`,
};

export function modelActivationHint(localize: Localize, code: string | undefined, model?: string) {
  if (code !== UNPURCHASED) return undefined;
  // A task ID alone does not identify which product the user purchased.
  if (!model) return localize(videoActivationNote);
  if (/^happyshrimp(?:-|$)/i.test(model)) return localize(activationNote("HappyShrimp"));
  if (/^happyhorse(?:-|$)/i.test(model)) return localize(activationNote("HappyHorse"));
  if (/^happywan(?:-|$)/i.test(model)) return localize(activationNote("HappyWan"));
  if (/^wanx?(?:\d|-|$)/i.test(model)) return localize(activationNote("Wan"));
  return undefined;
}

/** Attach an activation hint without changing the service error message. */
export function decorateModelError(error: unknown, localize: Localize, model?: string): unknown {
  if (!(error instanceof BailianError)) return error;
  const hint = modelActivationHint(localize, error.api?.apiCode, model);
  if (!hint) return error;
  if (error.hint?.includes(hint)) return error;
  return new BailianError(
    error.message,
    error.exitCode,
    [error.hint, hint].filter(Boolean).join("\n"),
    {
      api: error.api,
      cause: error.cause ?? error,
      rawResponse: error.rawResponse,
    },
  );
}

/** Keep the service error and any existing task recovery instructions intact. */
export function onModelError(localize: Localize, model?: string) {
  return (error: unknown): never => {
    throw decorateModelError(error, localize, model);
  };
}

/** A successful status lookup may return a FAILED task. Keep it a query result. */
export function taskActivationHint(
  localize: Localize,
  output: DashScopeTaskResponse["output"],
  model?: string,
) {
  if (output.task_status === "FAILED") return modelActivationHint(localize, output.code, model);
  return undefined;
}
