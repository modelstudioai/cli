import type { AnyCommand, FlagsDef } from "bailian-cli-core";
import {
  DEFAULT_LANGUAGE,
  GLOBAL_FLAGS,
  UsageError,
  credentialFlagDefs,
  validateTimeout,
  visibleGlobalFlags,
} from "bailian-cli-core";
import type { CommandRegistry } from "./registry.ts";
import { assertRequiredFlags, parseFlags, parsePath } from "./args.ts";
import { confirmationFlagDefs } from "./confirm.ts";
import { createTranslator, type Translator } from "./i18n.ts";

/**
 * What an invocation resolves to — "what to do" expressed as data, not control
 * flow. A single pure function (`resolve`) produces one of these; `createCli`'s
 * dispatch switches on it. No scattered `argv.includes(...)` + `process.exit`.
 *  - version: print the version and stop.
 *  - help:    print help for `path` (root [] / a group / an explicit --help). Terminal.
 *  - run:     execute `command` with the already parsed and validated flags.
 *  - usageError: the path doesn't exist (or has unexpected args); render and stop.
 */
export type Resolution =
  | { kind: "version" }
  | { kind: "introspect"; path: string[] }
  | { kind: "help"; path: string[]; parsedFlags: Record<string, unknown> }
  | {
      kind: "run";
      path: string[];
      command: AnyCommand;
      rest: string[];
      parsedFlags: Record<string, unknown>;
      /** Opt-in positional values keyed by PositionalDef.name (empty when none). */
      positionals: Record<string, string>;
    }
  | { kind: "usageError"; error: UsageError; command?: AnyCommand };

/**
 * Classify argv into a {@link Resolution}. Pure over (argv, registry).
 * Match the command, then parse and validate all flags once. Help/version skip
 * required enforcement. Dispatch reuses the parsed flags instead of parsing again.
 */
export function resolve(
  argv: string[],
  registry: CommandRegistry,
  localize: Translator["localize"] = (text) => createTranslator(DEFAULT_LANGUAGE).localize(text),
): Resolution {
  let matchedCommand: AnyCommand | undefined;
  try {
    const { path, rest, hasHelpFlag, hasVersionFlag, hasIntrospectFlag } = parsePath(
      argv,
      localize,
    );
    const target = registry.locate(path);
    if (target.kind === "leaf") matchedCommand = target.command;

    if (target.kind === "unknown" && !hasVersionFlag && !hasHelpFlag) {
      return { kind: "usageError", error: target.error };
    }

    const definitions: FlagsDef =
      target.kind === "leaf"
        ? {
            ...visibleGlobalFlags(target.command),
            ...credentialFlagDefs(target.command),
            ...confirmationFlagDefs(target.command),
            ...target.command.flags,
          }
        : GLOBAL_FLAGS;
    const parsedFlags = parseFlags(rest, definitions, localize, { enforceRequired: false });
    let showHelp = hasHelpFlag;
    if (target.kind === "leaf" && !hasHelpFlag && !hasVersionFlag && !hasIntrospectFlag) {
      try {
        assertRequiredFlags(definitions, parsedFlags, localize);
      } catch (error) {
        const onlyGlobalFlags =
          target.hasChildren &&
          Object.entries(parsedFlags).every(
            ([key, value]) =>
              Object.hasOwn(GLOBAL_FLAGS, key) ||
              (definitions[key]?.type === "switch" && value === false),
          );
        if (!(error instanceof UsageError) || (rest.length !== 0 && !onlyGlobalFlags)) throw error;
        showHelp = true;
      }
    }

    if (parsedFlags.timeout !== undefined) {
      const timeoutError = validateTimeout(parsedFlags.timeout);
      if (timeoutError) throw new UsageError(localize(timeoutError));
    }

    // Opt-in positionals: a bare invocation still shows help; flags without the
    // required positional are a usage error (same policy as required flags).
    const positionals: Record<string, string> = {};
    if (target.kind === "leaf") {
      const positionalDefs = target.command.positionals ?? [];
      const positionalValues = target.positionalValues ?? [];
      positionalDefs.forEach((positional, index) => {
        const value = positionalValues[index];
        if (value !== undefined) positionals[positional.name] = value;
      });
      if (!showHelp && !hasHelpFlag && !hasVersionFlag && !hasIntrospectFlag) {
        const requiredCount = positionalDefs.filter(
          (positional) => positional.required !== false,
        ).length;
        if (positionalValues.length < requiredCount) {
          const missing = positionalDefs[positionalValues.length]!;
          if (rest.length === 0) showHelp = true;
          else
            throw new UsageError(
              localize({
                "en-US": `Missing required argument ${missing.valueHint}`,
                "zh-CN": `缺少必填参数 ${missing.valueHint}`,
              }),
            );
        }
      }
    }

    if (hasVersionFlag) return { kind: "version" };
    if (hasIntrospectFlag && target.kind !== "unknown") {
      return { kind: "introspect", path: target.matched };
    }

    switch (target.kind) {
      case "leaf":
        return showHelp
          ? { kind: "help", path: target.matched, parsedFlags }
          : {
              kind: "run",
              path: target.matched,
              command: target.command,
              rest,
              parsedFlags,
              positionals,
            };
      case "group":
        return { kind: "help", path: target.matched, parsedFlags };
      case "unknown":
        return { kind: "usageError", error: target.error };
    }
  } catch (error) {
    if (error instanceof UsageError) {
      return {
        kind: "usageError",
        error,
        ...(matchedCommand ? { command: matchedCommand } : {}),
      };
    }
    throw error;
  }
}
