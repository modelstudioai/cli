import type { CommandContext, ResolutionSources } from "bailian-cli-core";

/**
 * Runtime keeps `sources` / `controlSources` / `modelSources` on the invocation
 * object but hides them from the command type surface. Doctor needs the same
 * resolution authStage used, so read them here without widening CommandContext
 * for every command.
 */
export function doctorRuntimeSources(ctx: CommandContext): {
  sources?: ResolutionSources;
  controlSources?: ResolutionSources;
  /** Post-fallback model sources; only `authStage` sets them, so absent elsewhere. */
  modelSources?: ResolutionSources;
} {
  const runtime = ctx as CommandContext & {
    sources?: ResolutionSources;
    controlSources?: ResolutionSources;
    modelSources?: ResolutionSources;
  };
  return {
    sources: runtime.sources,
    controlSources: runtime.controlSources,
    modelSources: runtime.modelSources,
  };
}
