import {
  DEFAULT_LANGUAGE,
  buildOutputSettings,
  buildSources,
  resolveUpdateMode,
  type LocalizedText,
  type ResolutionSources,
} from "bailian-cli-core";
import { createTranslator } from "../i18n.ts";
import { createOutputReporter } from "../output/reporter.ts";
import { decideReachSurfaceFor, presentReachClaim } from "./render.ts";
import { CapabilityReachService } from "./service.ts";

/**
 * Hidden entry installers use to render reach, shaped like `--bailian-first-install-report`:
 * the env var and the single argument must both be present, and either one alone is just
 * a normal run. It bypasses middleware, never reads credentials and never sends telemetry;
 * it only renders and records.
 */
export const CAPABILITY_REACH_ARGUMENT = "--bailian-capability-reach";
export const CAPABILITY_REACH_ENV = "BAILIAN_CAPABILITY_REACH";

export type CapabilityReachLaunchTrigger = "t1" | "t3";

const SUPPORTED_TRIGGERS: readonly CapabilityReachLaunchTrigger[] = ["t1", "t3"];

export function parseCapabilityReachLaunch(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): CapabilityReachLaunchTrigger | undefined {
  if (env[CAPABILITY_REACH_ENV] !== "1") return undefined;
  if (argv.length !== 1) return undefined;
  const [argument] = argv;
  if (!argument?.startsWith(`${CAPABILITY_REACH_ARGUMENT}=`)) return undefined;
  const trigger = argument.slice(CAPABILITY_REACH_ARGUMENT.length + 1);
  return SUPPORTED_TRIGGERS.includes(trigger as CapabilityReachLaunchTrigger)
    ? (trigger as CapabilityReachLaunchTrigger)
    : undefined;
}

export function isCapabilityReachLaunch(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return parseCapabilityReachLaunch(argv, env) !== undefined;
}

export interface CapabilityReachLaunchDeps {
  /** Service built from the catalog a product entry injected. Products without a catalog do not enable reach, so this entry stays silent. */
  service: CapabilityReachService;
  commandPrefix: string;
  env?: NodeJS.ProcessEnv;
}

/** A broken config must not fail an install: fall back to the default language and output settings when it cannot be read. */
function readSourcesSafely(env: NodeJS.ProcessEnv): ResolutionSources {
  try {
    return buildSources({}, () => {}, undefined);
  } catch {
    return { flags: {}, env, file: {} };
  }
}

/**
 * Render one install-time reach. Returns whether this hidden launch was handled
 * (false for an ordinary run). Every internal exception is swallowed: better to
 * suggest nothing than to fail an install or upgrade.
 *
 * T1 is only claimed when this launch can actually reach a human. npm captures
 * lifecycle-script output by default, so an install-time marker or silent run delivers
 * nothing — the opportunity is parked instead of burned, and the first real command
 * delivers it. T3 keeps its own claim rules (update mode tiers, delta diff).
 */
export function runCapabilityReachLaunch(
  argv: readonly string[],
  deps: CapabilityReachLaunchDeps,
): boolean {
  const env = deps.env ?? process.env;
  const trigger = parseCapabilityReachLaunch(argv, env);
  if (!trigger) return false;

  try {
    const sources = readSourcesSafely(env);
    const translator = createTranslator(sources.file.language ?? DEFAULT_LANGUAGE);
    const localize = (text: LocalizedText) => translator.localize(text);
    const settings = buildOutputSettings(sources);
    const reporter = createOutputReporter({
      localize,
      commandPrefix: deps.commandPrefix,
      hasCommand: () => false,
      settings,
    });
    const { service } = deps;
    if (trigger === "t1" && decideReachSurfaceFor(settings, env) !== "terminal") {
      service.deferInstall();
      return true;
    }
    const claim =
      trigger === "t1" ? service.claimInstall() : service.claimUpdates(resolveUpdateMode(sources));
    presentReachClaim(reporter.output, settings, claim, service.readCommand);
  } catch {
    /* Reach failure never changes the install result */
  }
  return true;
}
