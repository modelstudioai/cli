// Runtime framework for bailian-cli products. Agnostic to which commands exist:
// each entrypoint (bl / rag / …) injects its own command set via createCli().

// Entrypoint factory + identity
export { createCli, registerInterruptHandler, runToExit } from "./create-cli.ts";
export { buildCommandSchema, serializeCommandSchema } from "./introspect.ts";
export type { CommandSchema, CommandSchemaNode } from "./introspect.ts";
export type { Cli, CliOptions } from "./create-cli.ts";
export {
  DEFAULT_FLUSH_TIMEOUT_MS,
  flushOutput,
  INTERRUPT_FLUSH_TIMEOUT_MS,
  retainLateStdoutError,
  trackStreamWrites,
  type FlushOutputOptions,
} from "./output/flush.ts";

// Command Pack product policy
export type {
  CommandPackCredentialAccess,
  CommandPackDefinition,
  CommandPackPolicy,
} from "./command-packs/types.ts";

// Command routing
export { CommandRegistry } from "./registry.ts";
export type { Command, FlagDef, LocateResult } from "./registry.ts";
export { resolve } from "./resolve.ts";
export type { Resolution } from "./resolve.ts";
export { compose, type RunContext, type Middleware } from "./middleware.ts";

// Arg parsing
export { parsePath, parseFlags } from "./args.ts";
export type { ParsePathResult } from "./args.ts";

// Process-level setup / error handling
export { setupProxyFromEnv } from "./proxy.ts";
export {
  credentialGuidance,
  handleError,
  normalizeError,
  openApiPasteCommand,
} from "./error-handler.ts";
export { CLI_VERSION } from "./version.ts";

// Console URLs referenced by commands (e.g. auth/status, banner)
export {
  BAILIAN_CONSOLE_ROOT,
  INTERNATIONAL_CONSOLE_ROOT,
  isTokenPlanProfile,
  BAILIAN_CONSOLE,
  API_KEY_PAGE,
  MODEL_SERVICE_PAGE,
  AKSK_GUIDE_PATH,
  akskGuidePage,
  cliOverviewDocPage,
  cliBestPracticesDocPage,
  CLI_LOGIN_VISUAL_VIDEO,
  KNOWLEDGE_BILLING_PAGE,
  TOKEN_PLAN_PAGE,
  MCP_WEBSEARCH_PAGE,
  mcpMarketplaceDetailPage,
  VOICE_TTS_PAGE,
  MODEL_TELEMETRY_DOC,
  RL_TRAINING_DOC,
  OPD_TRAINING_DOC,
  OPD_MODEL_MATRIX_DOC,
  refundConsolePage,
  SUPPORT_TICKET_URL,
  ERROR_CODE_DOC_URL,
  MONITOR_SUMMARY_DOCS,
} from "./urls.ts";

// Output facilities consumed by commands
export { formatTable } from "./output/table.ts";
export {
  renderBoxTable,
  renderTableHeader,
  renderGauge,
  type BoxTableOptions,
  type BarColumn,
  type GaugeCell,
} from "./output/box-table.ts";
export { createProgressBar } from "./output/progress.ts";
export { printWelcomeBanner, printQuickStart } from "./output/banner.ts";
export { maybeShowStatusBar } from "./output/status-bar.ts";
export { displayWidth, padEnd } from "./output/cjk-width.ts";
export {
  ansi,
  isTerminal,
  supportsColor,
  type AnsiStyles,
  type TextStyle,
} from "./output/color.ts";

// Utility facilities consumed by commands
export { abortable, abortableSleep, poll } from "./utils/polling.ts";
export {
  deriveDestIdentity,
  downloadFile,
  formatBytes,
  preflightPublishDest,
  preflightPublishDirectory,
  publishFile,
  PublishFileError,
  throwAsPublishDownloadError,
  type PublishAncestorIdentity,
  type PublishDestIdentity,
  type PublishFailureStage,
  type PublishFileOptions,
  type PublishSource,
} from "./utils/download.ts";
export {
  runConcurrent,
  getConcurrency,
  downloadParallel,
  createAsyncLimiter,
  type AsyncLimiter,
} from "./utils/concurrent.ts";
export { resolveImageSize } from "./utils/image-size.ts";
export {
  blockAutoInstall,
  checkForUpdate,
  clearPinnedVersion,
  compareVersion,
  fetchBinaryLatestStableVersion,
  fetchLatestStableVersion,
  fetchLatestVersion,
  getPendingUpdateNotification,
  getPendingUpdatePlan,
  isPrerelease,
  NPM_PACKAGE,
  NPM_REGISTRY,
  pinRecordStatus,
  readPinnedVersion,
  recordInstalledVersion,
  resolveStableInstallTarget,
  selectLatestStable,
  writePinnedVersion,
} from "./utils/update-checker.ts";
export { npmPackageRestoreCommand, performNpmPackageUpdate } from "./utils/npm-package-update.ts";
export {
  ensureBinaryPathEntries,
  fetchBinaryChannelVersion,
  fetchBinaryChannelManifest,
  getBinaryBinRoot,
  getBinaryCurrentPath,
  getBinaryShareRoot,
  getBinaryVersionsDir,
  isValidUpdateTargetVersion,
  normalizeBinaryVersion,
  performBinaryUpdate,
  pruneBinaryVersions,
  readCurrentVersionDir,
  resolveBinaryDownloadSpec,
  switchCurrentToVersion,
} from "./utils/binary-update.ts";
export {
  BOOL_FLAG_WATERMARK,
  BOOL_FLAG_PROMPT_EXTEND_CLI_TRUE,
  BOOL_FLAG_PROMPT_EXTEND_IMAGE_GENERATE,
  BOOL_FLAG_PROMPT_EXTEND_API_DEFAULT,
} from "./utils/flag-descriptions.ts";

// Pipeline subsystem consumed by pipeline commands
export { initPipelineSteps } from "./pipeline/init.ts";
export { executePipeline, streamPipelineEvents } from "./pipeline/executor.ts";
export { collectPipelineIssues, collectPipelineHints } from "./pipeline/validation.ts";
export type { PipelineDefinition, PipelineLifecycleEvent } from "./pipeline/types.ts";

export { createOutputReporter } from "./output/reporter.ts";
export type { OutputReporter, OutputReporterOptions, OutputWriter } from "./output/reporter.ts";

// Diagnostic (doctor) support: in-process invocation + manifest tool host
export {
  invokeCommandInProcess,
  serializeToolArgs,
  createDoctorToolHost,
  type InvokeCommandOptions,
  type InvokedCommandResult,
  type InvokedCommandError,
  type DoctorToolHostOptions,
} from "./doctor/index.ts";
