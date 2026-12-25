import { createCli } from "bailian-cli-runtime";
import { E2E_HARNESS_CLI_OPTIONS, E2E_HARNESS_IDENTITY } from "./identity.ts";
import { loadRouteCommands } from "./routes.ts";
import { withHarnessUpdateFixture } from "./update-fixture.ts";

interface RouteSpec {
  path: string;
  export: string;
}

function isInterruptAbort(reason: unknown): boolean {
  return (
    typeof reason === "object" &&
    reason !== null &&
    (reason as { exitCode?: unknown }).exitCode === 130
  );
}

/** Delay the first interrupt abort so a second Ctrl-C can arrive before cleanup. */
function installInterruptHold(): void {
  const holdMs = Number(process.env.BAILIAN_E2E_HOLD_INTERRUPT_MS ?? "");
  if (!Number.isFinite(holdMs) || holdMs <= 0) return;
  const originalAbort = Reflect.get(AbortController.prototype, "abort") as (
    this: AbortController,
    reason?: unknown,
  ) => void;
  let held = false;
  AbortController.prototype.abort = function (this: AbortController, reason?: unknown): void {
    if (!held && isInterruptAbort(reason)) {
      held = true;
      const timer = setTimeout(() => originalAbort.call(this, reason), Math.min(holdMs, 30_000));
      timer.unref();
      return;
    }
    originalAbort.call(this, reason);
  };
}

async function main(): Promise<void> {
  installInterruptHold();
  const raw = process.env.BAILIAN_E2E_ROUTES;
  if (!raw?.trim()) throw new Error("BAILIAN_E2E_ROUTES is required for commands E2E harness");
  const spec = JSON.parse(raw) as RouteSpec[];
  const routes = Object.fromEntries(spec.map(({ path, export: exportName }) => [path, exportName]));
  const commands = await loadRouteCommands(routes);
  await withHarnessUpdateFixture(() =>
    createCli(commands, { ...E2E_HARNESS_IDENTITY, ...E2E_HARNESS_CLI_OPTIONS }).run(),
  );
}

void main();
