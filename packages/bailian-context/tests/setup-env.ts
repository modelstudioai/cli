// Scrub host automation/isolation env vars inherited from outer agent runners (e.g. Orca workers)
// so unit tests run against a deterministic clean environment unless explicitly stubbed via vi.stubEnv.
const HOST_AUTOMATION_ENV_KEYS = [
  "PCTX_HOME",
  "PCTX_PRODUCTION_HOME",
  "PCTX_ENV",
  "PCTX_EVAL",
  "PCTX_DISABLE_CAPTURE",
  "PCTX_ISOLATED",
  "PCTX_BATCH",
  "PCTX_AUTOMATION_SESSION",
  "ORCA_TASK_ID",
  "ORCA_DISPATCH_ID",
  "ORCA_WORKER_ID",
  "ORCA_WORKER",
  "ORCA_TERMINAL_HANDLE",
] as const;

for (const envKey of HOST_AUTOMATION_ENV_KEYS) {
  delete process.env[envKey];
}
