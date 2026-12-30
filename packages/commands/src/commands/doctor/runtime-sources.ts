import type { CommandContext } from "bailian-cli-core";
import type { DoctorLocalContextOptions } from "./local-context.ts";

/** Only Doctor inspects the selected Profile and the effective model sources. */
export function doctorRuntimeSources(
  ctx: Pick<CommandContext, "settings">,
): DoctorLocalContextOptions {
  const runtime = ctx as DoctorLocalContextOptions;
  return {
    sources: runtime.sources,
    modelSources: runtime.modelSources,
  };
}
