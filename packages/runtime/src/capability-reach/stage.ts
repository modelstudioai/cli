import { configDirExists } from "bailian-cli-core";
import type { Middleware, RunContext } from "../middleware.ts";
import { decideReachSurfaceFor, presentReachClaim } from "./render.ts";
import type { ReachSurface } from "./render.ts";

/** The read entries never trigger reach themselves, otherwise every list lookup would burn an opportunity. */
const REACH_COMMAND_ROOT = "capability";

/**
 * Which surface, if any, may deliver a reach opportunity.
 *
 * The machine channel is only useful to a host that follows the skill contract, so the marker
 * goes out for declared agents. A plain script or an unattributed run has nobody to read it, so
 * the opportunity stays **unclaimed** — an unobserved suggestion must not burn the one chance a
 * later host session or interactive terminal still has.
 */
export function decideReachSurface(ctx: RunContext): ReachSurface {
  return decideReachSurfaceFor(ctx.settings, process.env);
}

/**
 * Reach point that runs after a successful command.
 *
 * It only runs when `next()` returns normally: a failed command, an interrupt, or a
 * high-risk confirmation gate never consumes the "first successful use of this
 * capability type" opportunity. dry-run and read-only planning do not either.
 */
export function emitCapabilityReach(ctx: RunContext): void {
  const service = ctx.capabilityReach;
  if (!service) return;
  if (ctx.command.prepare || ctx.settings.dryRun) return;
  if (ctx.path[0] === REACH_COMMAND_ROOT) return;
  if (decideReachSurface(ctx) === "silent") {
    // Nobody can see a suggestion here, so no opportunity is claimed. The diff baseline is still
    // worth keeping up to date — but only inside a config directory the user already has, because
    // a plain script run must not create CLI state from nothing.
    if (configDirExists()) service.initBaseline();
    return;
  }

  try {
    // A parked T1 wins this occasion: one command delivers at most one trigger. Skipping the
    // T2 claim below leaves that opportunity untouched, so the next successful command still
    // gets its "first use of this capability type" and the push cap is never exceeded.
    if (service.hasDeferredInstall()) {
      const parked = service.claimInstall();
      service.clearDeferredInstall();
      if (parked.status === "granted") {
        presentReachClaim(ctx.output, ctx.settings, parked, service.readCommand);
        return;
      }
      // Lost against a concurrent surface: that one already delivered it, so carry on with T2.
    }

    const firstUse = service.claimFirstUse(ctx.path.join(" "));
    if (firstUse.status === "granted") {
      presentReachClaim(ctx.output, ctx.settings, firstUse, service.readCommand);
      return;
    }
    // Proactive terminal printing of the upgrade delta happens only on `notify`.
    // On `automatic` the delta is left to the read entry, so a host session can still
    // claim that same undelivered delta.
    if (ctx.settings.updateMode !== "notify") return;
    const updates = service.claimUpdates(ctx.settings.updateMode);
    presentReachClaim(ctx.output, ctx.settings, updates, service.readCommand);
  } catch {
    /* Reach is additive polish: no exception here may change the command's exit code or result. */
  }
}

export const capabilityReachStage: Middleware = async (ctx, next) => {
  await next();
  emitCapabilityReach(ctx);
};
