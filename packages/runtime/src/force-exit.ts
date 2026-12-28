import { getGlobalDispatcher } from "undici";

/**
 * Bound before forcing `process.exit` on affected Windows Node when residual
 * handles remain. Past the sub-50ms Windows libuv race window on builds before
 * the upstream fix (24.20+ / 26.7+). See issue #356.
 */
export const NODE_EXIT_FORCE_MS = 100;

/** Cap for awaiting undici `close()` so a stuck in-flight request cannot hang exit. */
export const NODE_DISPATCHER_CLOSE_TIMEOUT_MS = 100;

function parseNodeVersion(version: string): [number, number, number] {
  const core = String(version).split("+")[0]!.split("-")[0]!.trim();
  const parts = core.split(".").map((segment) => {
    const value = Number(segment);
    return Number.isFinite(value) ? value : 0;
  });
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/**
 * True on Windows Node builds that can assert UV_HANDLE_CLOSING when
 * `process.exit` runs immediately after fetch (nodejs/node#56645, fixed in
 * 24.20.0 and 26.7.0). Node 22 and below do not reproduce; 23–25 and early 26 do.
 */
export function needsWindowsLibuvExitGrace(
  platform: NodeJS.Platform = process.platform,
  nodeVersion: string = process.versions.node,
): boolean {
  if (platform !== "win32") return false;
  const [major, minor] = parseNodeVersion(nodeVersion);
  if (major < 23) return false;
  if (major === 23 || major === 25) return true;
  if (major === 24) return minor < 20;
  if (major === 26) return minor < 7;
  return false;
}

/**
 * Success-path terminate after optional Windows libuv grace. Bun and unaffected
 * Node exit immediately; affected Windows Node best-effort closes the undici
 * dispatcher (time-bounded) then waits {@link NODE_EXIT_FORCE_MS} before
 * `process.exit`.
 */
export async function forceExitAfterGrace(code: number): Promise<never> {
  if (process.versions.bun || !needsWindowsLibuvExitGrace()) {
    process.exit(code);
    return undefined as never;
  }

  // Set before awaiting close so a drained loop still reports the intended code.
  process.exitCode = code;

  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Bound close(): in-flight work on the global dispatcher must not delay the
    // force-exit timer below. Keep the timeout referenced so a pending close
    // without other handles cannot drain the loop before that timer is armed.
    await Promise.race([
      getGlobalDispatcher().close(),
      new Promise<void>((resolve) => {
        closeTimer = setTimeout(resolve, NODE_DISPATCHER_CLOSE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    // Closing the pool must not block exit.
  } finally {
    if (closeTimer !== undefined) clearTimeout(closeTimer);
  }

  // Keep the timer referenced so residual handles cannot hang forever, and do
  // not return until it fires so callers that await exit observe termination.
  await new Promise<void>((resolve) => {
    setTimeout(() => {
      process.exit(code);
      resolve();
    }, NODE_EXIT_FORCE_MS);
  });
  return undefined as never;
}
