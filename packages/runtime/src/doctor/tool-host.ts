/**
 * Diagnostic tool host: the manifest whitelist is the only governance point.
 * Every call is validated against the target command's own flag definitions
 * and then dispatched in process through the runtime's auth + run stages.
 * Server errors pass through verbatim; only transport-level classification
 * (auth / timeout) is mapped to tool statuses.
 */
import {
  credentialFlagDefs,
  deriveDoctorToolManifest,
  evidenceQuery,
  indexToolManifest,
  isDoctorTool,
  type AnyCommand,
  type FlagsDef,
  type Identity,
  type LocalizedText,
  type ParamValidation,
  type ResolutionSources,
  type ToolCallRequest,
  type ToolCallResult,
  type ToolHost,
  type ToolManifestEntry,
} from "bailian-cli-core";
import { parseFlags } from "../args.ts";
import { invokeCommandInProcess, serializeToolArgs } from "./invoke.ts";

export interface DoctorToolHostOptions {
  /**
   * Command implementations keyed by commandPath.join(" "). When this is the
   * running product's full map, the host derives the agent surface from it
   * (see deriveDoctorToolManifest); a hand-picked map yields only the baseline.
   */
  commands: Readonly<Record<string, AnyCommand>>;
  identity: Identity;
  /** Parent invocation sources (credentials / profile / env inherited). */
  sources: ResolutionSources;
  localize: (text: LocalizedText) => string;
}

export function createDoctorToolHost(options: DoctorToolHostOptions): ToolHost {
  // Derived once per host: the baseline plus the product's read-only commands
  // that are actually registered under `commands`.
  // Baseline entries stay listed even when a narrow host omits their
  // implementation (the call then reports "tool not registered"); derived
  // entries only exist for commands the host actually registered.
  const manifest = deriveDoctorToolManifest(options.commands).filter(
    (entry) =>
      isDoctorTool(entry.tool) || options.commands[entry.commandPath.join(" ")] !== undefined,
  );
  const manifestByTool = indexToolManifest(manifest);

  function resolveCommand(
    tool: string,
  ): { entry: ToolManifestEntry; command: AnyCommand } | undefined {
    const entry = manifestByTool.get(tool);
    if (!entry) return undefined;
    const command = options.commands[entry.commandPath.join(" ")];
    return command ? { entry, command } : undefined;
  }

  function validateArgs(tool: string, args: Record<string, unknown>): ParamValidation {
    const resolved = resolveCommand(tool);
    if (!resolved) {
      return { ok: false, errors: [`unknown or unregistered tool: ${tool}`], resolvedArgs: {} };
    }
    const defs: FlagsDef = {
      ...credentialFlagDefs(resolved.command),
      ...resolved.command.flags,
    };
    try {
      const parsed = parseFlags(serializeToolArgs(args, defs), defs, options.localize);
      return { ok: true, resolvedArgs: parsed as Record<string, unknown> };
    } catch (error) {
      return {
        ok: false,
        errors: [error instanceof Error ? error.message : String(error)],
        resolvedArgs: {},
      };
    }
  }

  return {
    list(): readonly ToolManifestEntry[] {
      return manifest;
    },
    async validate(tool, args) {
      return validateArgs(tool, args);
    },
    async call(request: ToolCallRequest): Promise<ToolCallResult> {
      const resolved = resolveCommand(request.tool);
      if (!resolved) {
        return {
          tool: request.tool,
          status: "error",
          error: { code: "GENERAL", message: `tool not registered: ${request.tool}` },
          query: evidenceQuery(request.tool, request.args, request.window),
        };
      }
      const { entry, command } = resolved;
      const query = evidenceQuery(entry.commandPath.join(" "), request.args, request.window);
      const validation = validateArgs(request.tool, request.args);
      if (!validation.ok) {
        return {
          tool: request.tool,
          status: "error",
          error: { code: "USAGE", message: (validation.errors ?? []).join("; ") },
          query,
        };
      }
      const invoked = await invokeCommandInProcess({
        command,
        path: entry.commandPath,
        args: request.args,
        identity: options.identity,
        sources: options.sources,
        localize: options.localize,
      });
      if (!invoked.ok || invoked.error) {
        const failure = invoked.error!;
        const status =
          failure.exitCode === 3 ? "no_permission" : failure.exitCode === 5 ? "timeout" : "error";
        return {
          tool: request.tool,
          status,
          error: {
            code: failure.code,
            message: failure.message,
            ...(failure.apiCode ? { apiCode: failure.apiCode } : {}),
            ...(failure.requestId ? { requestId: failure.requestId } : {}),
          },
          query,
        };
      }
      const raw = invoked.result;
      const empty = Array.isArray(raw) && raw.length === 0;
      return { tool: request.tool, status: empty ? "no_data" : "ok", raw, query };
    },
  };
}
