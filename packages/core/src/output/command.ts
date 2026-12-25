import type { Identity } from "../config/schema.ts";

type Invocation = Pick<Identity, "binName" | "commandInvocation"> | string;
export type CommandFormatter = (arguments_?: string) => string;
const COMMAND_PREFIX = "{{commandPrefix}}";

export interface ExecutableCommand {
  bin: string;
  path: string[];
  args: string[];
}

/** Build argv for shell:false consumers; never interpret a human-facing prefix. */
export function buildCommandInvocation(
  identity: Pick<Identity, "binName" | "commandInvocation">,
  path: readonly string[] = [],
  args: readonly string[] = [],
): ExecutableCommand {
  return {
    bin: identity.commandInvocation?.bin ?? identity.binName,
    path: [...(identity.commandInvocation?.path ?? []), ...path],
    args: [...args],
  };
}

/** Format a complete instruction at the point where the invocation is known. */
export function formatCommand(invocation: Invocation, arguments_ = ""): string {
  const prefix =
    typeof invocation === "string"
      ? invocation
      : [
          invocation.commandInvocation?.bin ?? invocation.binName,
          ...(invocation.commandInvocation?.path ?? []),
        ].join(" ");
  return arguments_ ? `${prefix} ${arguments_}` : prefix;
}

/** Characters every shell treats literally in an argument position. */
const PLAIN_ARGUMENT = /^[A-Za-z0-9_./:@%+=,-]+$/;
/** cmd.exe expands `%VAR%` and PowerShell splats `@name`, so Windows keeps a narrower set. */
const PLAIN_WINDOWS_ARGUMENT = /^[A-Za-z0-9_.-]+$/;
const UNSAFE_VALUE_PLACEHOLDER = "<value>";

/**
 * Quote one user-supplied argument for a human-facing shell command. Windows
 * has no quoting that both cmd.exe and PowerShell read literally, so a value
 * outside the plain set is shown as a placeholder rather than as something a
 * shell may expand.
 */
export function quoteShellArgument(value: string, platform: NodeJS.Platform): string {
  if (!value) return '""';
  const plain = platform === "win32" ? PLAIN_WINDOWS_ARGUMENT : PLAIN_ARGUMENT;
  if (plain.test(value)) return value;
  if (platform === "win32") return UNSAFE_VALUE_PLACEHOLDER;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Flags that pin the target a suggested command should act on. */
export interface CommandTargetSettings {
  workspaceId?: string;
  consoleRegion?: string;
  consoleSite?: "domestic" | "international";
  consoleSwitchAgent?: number;
  configName?: string;
  /**
   * The Profile selection needed to reproduce this run. `configName` normalizes
   * an explicit `--config default` away (it is indistinguishable from "no
   * selection"), so only this field can say "default was asked for while a named
   * Profile is active" — and a suggestion that drops it would act on that other
   * account instead of the one the report describes.
   */
  recoveryConfigName?: string;
}

/**
 * The `--config` pair that reproduces this run's Profile selection. Empty when
 * the default Profile is implied by the absence of a selection. Split out of
 * {@link commandTargetArgs} because a login instruction must not carry the
 * workspace flags that command does not accept.
 */
export function configTargetArgs(settings: CommandTargetSettings): string[] {
  const profile = targetProfile(settings);
  return profile ? ["--config", profile] : [];
}

/**
 * Raw `--flag value` pairs for the Console target and config profile the
 * current run resolved. Repeating a value that came from the config file is
 * harmless; omitting one that came from a flag would aim the suggested command
 * at the default target instead of the one the report describes.
 */
export function commandTargetArgs(
  settings: CommandTargetSettings,
  options: { console?: boolean } = {},
): string[] {
  const args: string[] = [];
  if (options.console) {
    if (settings.workspaceId) args.push("--workspace-id", settings.workspaceId);
    if (settings.consoleRegion) args.push("--console-region", settings.consoleRegion);
    if (settings.consoleSite) args.push("--console-site", settings.consoleSite);
    if (settings.consoleSwitchAgent)
      args.push("--console-switch-agent", String(settings.consoleSwitchAgent));
  }
  args.push(...configTargetArgs(settings));
  return args;
}

/**
 * The Profile a suggested command must run under, or `undefined` when the
 * default Profile is implied by the absence of a selection.
 */
function targetProfile(settings: CommandTargetSettings): string | undefined {
  if (settings.recoveryConfigName !== undefined) return settings.recoveryConfigName;
  return settings.configName && settings.configName !== "default" ? settings.configName : undefined;
}

/**
 * Format a complete instruction: a fixed command path plus the argument values
 * to repeat. Only the values go through shell quoting — the path is CLI-owned
 * text and must survive verbatim.
 */
export function formatCommandArgs(
  invocation: Invocation,
  commandPath: string,
  args: readonly string[],
  platform: NodeJS.Platform,
): string {
  const quoted = args.map((argument) => quoteShellArgument(argument, platform)).join(" ");
  return formatCommand(invocation, quoted ? `${commandPath} ${quoted}` : commandPath);
}

/** Reference used only in fixed CLI metadata, before the invocation is known. */
export function commandRef(arguments_ = ""): string {
  return formatCommand(COMMAND_PREFIX, arguments_);
}

/** Resolve fixed help/reference templates; never pass service or user-generated text. */
export function renderCommandText(text: string, invocation: Invocation): string {
  return text.split(COMMAND_PREFIX).join(formatCommand(invocation));
}
