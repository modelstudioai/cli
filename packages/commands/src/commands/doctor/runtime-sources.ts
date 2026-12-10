import type { CommandContext, ResolutionSources } from "bailian-cli-core";

/**
 * Runtime keeps `sources` / `controlSources` on the invocation object but hides
 * them from the command type surface. Doctor needs the same resolution authStage
 * used, so read them here without widening CommandContext for every command.
 */
export function doctorRuntimeSources(ctx: CommandContext): {
  sources?: ResolutionSources;
  controlSources?: ResolutionSources;
} {
  const runtime = ctx as CommandContext & {
    sources?: ResolutionSources;
    controlSources?: ResolutionSources;
  };
  return { sources: runtime.sources, controlSources: runtime.controlSources };
}
