import type { AnyCommand, FlagDef } from "bailian-cli-core";
import type { CapabilityCommandSurface } from "bailian-cli-core";

/** Flag keys are camelCase in the definition and kebab-case on the command line. */
function toFlagName(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/**
 * Project the product command map into the surface the capability list is checked against:
 * which flags a path really requires and whether it is high-risk. Keeping this next to the
 * command map means the self-check always describes the installed command surface, never a
 * hand-maintained copy of it.
 */
export function buildCommandSurface(
  commands: Record<string, AnyCommand>,
): readonly CapabilityCommandSurface[] {
  return Object.entries(commands).map(([path, command]) => {
    // AnyCommand erases the per-command flags generic, so re-assert the definition shape here.
    const definitions = Object.entries(command.flags ?? {}) as [string, FlagDef][];
    const requiredFlags = definitions
      .filter(([, definition]) => definition.type !== "switch" && definition.required === true)
      .map(([name]) => toFlagName(name));
    return {
      path,
      requiredFlags,
      ...(command.risk ? { riskLevel: command.risk.level } : {}),
    };
  });
}
