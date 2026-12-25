import { scanPathHitsInProcess, type PathScanRequest } from "./path-scan.ts";

function validRequest(value: unknown): value is PathScanRequest {
  if (!value || typeof value !== "object") return false;
  const request = value as Partial<PathScanRequest>;
  return (
    typeof request.path === "string" &&
    typeof request.entry === "string" &&
    typeof request.npmPackage === "string" &&
    typeof request.platform === "string" &&
    Array.isArray(request.binNames) &&
    request.binNames.length <= 8 &&
    request.binNames.every(
      (name) => typeof name === "string" && name.length > 0 && name.length <= 64,
    ) &&
    typeof request.perDirTimeoutMs === "number" &&
    Number.isFinite(request.perDirTimeoutMs) &&
    typeof request.totalBudgetMs === "number" &&
    Number.isFinite(request.totalBudgetMs) &&
    (request.pathext === undefined || typeof request.pathext === "string")
  );
}

export function runPathScanWorker(): void {
  process.channel?.ref();
  let received = false;
  process.once("message", (value: unknown) => {
    if (received) return;
    received = true;
    if (!validRequest(value)) {
      process.exit(2);
    }
    const request = value;
    const send = (message: unknown) => {
      if (process.connected) process.send?.(message, () => process.exit(0));
    };
    void scanPathHitsInProcess(request, (path) => {
      if (process.connected) process.send?.({ type: "directory", path });
    }).then(
      (result) => send({ type: "result", result }),
      () =>
        send({
          type: "result",
          result: {
            hits: [],
            skipped: [],
            unexamined: request.path
              .split(request.platform === "win32" ? ";" : ":")
              .filter(Boolean),
            versions: {},
            targets: {},
            versionsComplete: false,
          },
        }),
    );
  });
}
