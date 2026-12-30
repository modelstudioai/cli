import type { RunContext } from "./middleware.ts";
import { ConfirmationRequiredError, confirmationHint, confirmationTarget } from "./confirm.ts";

export function deferWarningsForConfirmation(context: RunContext): boolean {
  return Boolean(
    context.command.prepare &&
    context.command.risk &&
    !context.confirmed &&
    !context.settings.dryRun,
  );
}

export function emitPendingWarnings(context: RunContext): void {
  for (const warning of context.flagWarnings ?? []) context.output.warning(warning);
}

/** Keep resources acquired for planning scoped to this invocation. */
export async function runPreparedCommand(context: RunContext): Promise<void> {
  const warnings = context.flagWarnings ?? [];
  const deferWarnings = deferWarningsForConfirmation(context);
  if (!deferWarnings) emitPendingWarnings(context);
  if (!context.command.prepare) return context.command.run(context);
  let preparation;
  try {
    preparation = await context.command.prepare({ ...context, prepared: undefined });
  } catch (error) {
    // A failed preview has no confirmation envelope to carry the pending notices.
    if (deferWarnings) emitPendingWarnings(context);
    throw error;
  }
  try {
    const notices = preparation.notices.map((notice) => ({
      ...notice,
      message: context.localize(notice.message),
    }));
    if (context.settings.dryRun) {
      if (preparation.renderDryRun) return preparation.renderDryRun();
      context.output.result({ plan: preparation.preview, risk: preparation.risk, notices });
      return;
    }
    if (preparation.risk && !context.confirmed) {
      throw new ConfirmationRequiredError({
        message: context.localize(preparation.risk.message),
        hint: context.localize(confirmationHint()),
        plan: preparation.preview,
        target: confirmationTarget(context, context.modelSources),
        notices: [
          ...warnings.map(({ code, message }) => ({ code, message: context.localize(message) })),
          ...notices,
        ],
      });
    }
    if (deferWarnings) emitPendingWarnings(context);
    for (const notice of notices) {
      context.output.warning({
        code: notice.code,
        message: notice.message,
        ...(notice.url ? { details: { url: notice.url } } : {}),
      });
    }
    context.prepared = preparation.data;
    await context.command.run(context);
  } finally {
    preparation.dispose?.();
  }
}
