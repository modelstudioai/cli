import { formatCommand, type Identity, type Settings } from "bailian-cli-core";

/** Doctor-only shell instructions. Never interpolate credentials into a report. */
function quoteArgument(value: string, platform: NodeJS.Platform): string {
  const plain = platform === "win32" ? /^[A-Za-z0-9_.-]+$/ : /^[A-Za-z0-9_./:@%+=,-]+$/;
  if (plain.test(value)) return value;
  if (platform === "win32") return "VALUE_REQUIRES_REENTRY";
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function doctorCommand(
  identity: Pick<Identity, "binName" | "commandInvocation">,
  path: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
): string {
  const rendered = args.map((argument) => quoteArgument(argument, platform)).join(" ");
  return formatCommand(identity, rendered ? `${path} ${rendered}` : path);
}

export function doctorProfileArgs(
  settings: Pick<Settings, "configName" | "recoveryConfigName">,
): string[] {
  const profile =
    settings.recoveryConfigName ??
    (settings.configName === "default" ? undefined : settings.configName);
  return profile ? ["--config", profile] : [];
}

/** Non-secret target flags accepted by diagnostic follow-up commands. */
export function doctorTargetArgs(
  settings: Partial<
    Pick<
      Settings,
      | "configName"
      | "recoveryConfigName"
      | "workspaceId"
      | "consoleRegion"
      | "consoleSite"
      | "consoleSwitchAgent"
    >
  >,
  options: { console?: boolean } = {},
): string[] {
  const args: string[] = [];
  if (settings.workspaceId) args.push("--workspace-id", settings.workspaceId);
  if (options.console) {
    if (settings.consoleRegion) args.push("--console-region", settings.consoleRegion);
    if (settings.consoleSite) args.push("--console-site", settings.consoleSite);
    if (settings.consoleSwitchAgent)
      args.push("--console-switch-agent", String(settings.consoleSwitchAgent));
  }
  args.push(...doctorProfileArgs(settings));
  return args;
}
