import { accessSync, constants, existsSync, readFileSync, writeFileSync } from "fs";
import { lookup } from "dns/promises";
import {
  defineCommand,
  detectOutputFormat,
  ensureConfigDir,
  getConfigDir,
  getConfigPath,
  maskToken,
  parseConfigFile,
  resolveConsoleGatewayCredential,
  resolveCredential,
  chatEndpoint,
  requestJson,
  type Config,
  type GlobalFlags,
} from "bailian-cli-core";
import { emitResult } from "../../output/output.ts";
import { CLI_VERSION } from "../../version.ts";
import { fetchLatestVersion, isNewerVersion } from "../../utils/update-checker.ts";
import { API_KEY_PAGE } from "../../urls.ts";

const MIN_NODE_VERSION = "22.12.0";
const NETWORK_TIMEOUT_MS = 5000;
const DNS_TIMEOUT_MS = 3000;

type CheckStatus = "pass" | "warn" | "fail" | "info";

interface DoctorCheck {
  id: string;
  name: string;
  status: CheckStatus;
  message: string;
  detail?: string;
}

interface DoctorReport {
  healthy: boolean;
  checks: DoctorCheck[];
  summary: { pass: number; warn: number; fail: number; info: number };
  fixes?: FixResult[];
}

function parseSemver(version: string): [number, number, number] {
  const parts = version
    .replace(/^v/, "")
    .split(".")
    .map((part) => Number(part));
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

function checkNodeVersion(): DoctorCheck {
  const current = process.versions.node;
  if (compareSemver(current, MIN_NODE_VERSION) < 0) {
    return {
      id: "node_version",
      name: "Node.js",
      status: "fail",
      message: `Node.js ${current} is below the required ${MIN_NODE_VERSION}`,
      detail: "Upgrade Node.js: https://nodejs.org",
    };
  }
  return {
    id: "node_version",
    name: "Node.js",
    status: "pass",
    message: `Node.js ${current}`,
  };
}

function checkCliVersion(): DoctorCheck {
  return {
    id: "cli_version",
    name: "CLI version",
    status: "info",
    message: `bl ${CLI_VERSION}`,
  };
}

async function checkCliUpdate(): Promise<DoctorCheck> {
  const latest = await fetchLatestVersion(3000);
  if (!latest) {
    return {
      id: "cli_update",
      name: "CLI update",
      status: "info",
      message: "Could not check for updates (registry unreachable)",
    };
  }
  if (isNewerVersion(latest, CLI_VERSION)) {
    return {
      id: "cli_update",
      name: "CLI update",
      status: "warn",
      message: `Update available: ${CLI_VERSION} → ${latest}`,
      detail: "Run: bl update",
    };
  }
  return {
    id: "cli_update",
    name: "CLI update",
    status: "pass",
    message: `Up to date (${CLI_VERSION})`,
  };
}

function checkConfigFile(): DoctorCheck {
  const path = getConfigPath();
  if (!existsSync(path)) {
    return {
      id: "config_file",
      name: "Config file",
      status: "warn",
      message: "Config file not found",
      detail: path,
    };
  }

  try {
    const raw = readFileSync(path, "utf-8");
    parseConfigFile(JSON.parse(raw));
    return {
      id: "config_file",
      name: "Config file",
      status: "pass",
      message: "Valid config file",
      detail: path,
    };
  } catch {
    return {
      id: "config_file",
      name: "Config file",
      status: "fail",
      message: "Config file is corrupted or invalid JSON",
      detail: path,
    };
  }
}

async function checkConfigDirWritable(): Promise<DoctorCheck> {
  const dir = getConfigDir();
  try {
    accessSync(dir, constants.W_OK);
    return {
      id: "config_dir",
      name: "Config directory",
      status: "pass",
      message: "Writable",
      detail: dir,
    };
  } catch {
    try {
      await ensureConfigDir();
      return {
        id: "config_dir",
        name: "Config directory",
        status: "pass",
        message: "Created and writable",
        detail: dir,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        id: "config_dir",
        name: "Config directory",
        status: "fail",
        message: "Config directory is not writable",
        detail: `${dir} (${message})`,
      };
    }
  }
}

function checkRegion(config: Config): DoctorCheck {
  return {
    id: "region",
    name: "Region",
    status: "info",
    message: config.region,
    detail: config.baseUrl,
  };
}

async function checkNetwork(baseUrl: string): Promise<DoctorCheck> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
  try {
    for (const method of ["HEAD", "GET"] as const) {
      try {
        const response = await fetch(baseUrl, { method, signal: controller.signal });
        return {
          id: "network",
          name: "API endpoint",
          status: "pass",
          message: `Reachable (${response.status} ${method})`,
          detail: baseUrl,
        };
      } catch {
        /* try next method */
      }
    }
    return {
      id: "network",
      name: "API endpoint",
      status: "fail",
      message: "Cannot reach API endpoint",
      detail: baseUrl,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function checkDashscopeAuth(config: Config): Promise<DoctorCheck> {
  try {
    const credential = await resolveCredential(config);
    return {
      id: "dashscope_auth",
      name: "DashScope API key",
      status: "pass",
      message: `Configured (${credential.source})`,
      detail: maskToken(credential.token),
    };
  } catch {
    return {
      id: "dashscope_auth",
      name: "DashScope API key",
      status: "warn",
      message: "Not configured",
      detail: `Set DASHSCOPE_API_KEY or run: bl auth login --api-key <key> (${API_KEY_PAGE})`,
    };
  }
}

async function checkConsoleAuth(config: Config): Promise<DoctorCheck> {
  try {
    const credential = await resolveConsoleGatewayCredential(config);
    return {
      id: "console_auth",
      name: "Console session",
      status: "pass",
      message: `Configured (${credential.source})`,
      detail: maskToken(credential.token),
    };
  } catch {
    return {
      id: "console_auth",
      name: "Console session",
      status: "info",
      message: "Not configured (optional)",
      detail: "Run: bl auth login --console",
    };
  }
}

async function checkApiKeyValid(config: Config): Promise<DoctorCheck> {
  let credential;
  try {
    credential = await resolveCredential(config);
  } catch {
    return {
      id: "api_key_valid",
      name: "API key validation",
      status: "info",
      message: "Skipped (no API key configured)",
    };
  }

  const testConfig = { ...config, apiKey: credential.token };
  try {
    await requestJson<unknown>(testConfig, {
      url: chatEndpoint(testConfig.baseUrl),
      method: "POST",
      timeout: Math.min(config.timeout, 15),
      body: {
        model: config.defaultTextModel ?? "qwen3.7-max",
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 1,
      },
    });
    return {
      id: "api_key_valid",
      name: "API key validation",
      status: "pass",
      message: "API key is valid",
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      id: "api_key_valid",
      name: "API key validation",
      status: "fail",
      message: "API key validation failed",
      detail: sanitizeDetail(message),
    };
  }
}

function checkTelemetry(config: Config): DoctorCheck {
  if (config.telemetry === false) {
    return {
      id: "telemetry",
      name: "Telemetry",
      status: "info",
      message: "Disabled (DO_NOT_TRACK=1 or config)",
    };
  }
  return {
    id: "telemetry",
    name: "Telemetry",
    status: "info",
    message: "Enabled",
    detail: "Set DO_NOT_TRACK=1 to disable",
  };
}

// --- New checks ---

function checkProxyEnv(): DoctorCheck {
  const vars: Record<string, string | undefined> = {
    HTTP_PROXY: process.env.HTTP_PROXY || process.env.http_proxy,
    HTTPS_PROXY: process.env.HTTPS_PROXY || process.env.https_proxy,
    NO_PROXY: process.env.NO_PROXY || process.env.no_proxy,
    ALL_PROXY: process.env.ALL_PROXY || process.env.all_proxy,
  };

  const active = Object.entries(vars).filter(([, v]) => v);
  if (active.length === 0) {
    return {
      id: "proxy_env",
      name: "Proxy",
      status: "info",
      message: "No proxy configured",
    };
  }

  const summary = active.map(([k, v]) => `${k}=${v}`).join(", ");
  return {
    id: "proxy_env",
    name: "Proxy",
    status: "info",
    message: `Proxy detected`,
    detail: summary,
  };
}

function checkTlsEnv(): DoctorCheck {
  const value = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  if (value === "0") {
    return {
      id: "tls_env",
      name: "TLS verification",
      status: "warn",
      message: "TLS certificate verification is DISABLED (MITM risk)",
      detail: "NODE_TLS_REJECT_UNAUTHORIZED=0 — remove this to restore security",
    };
  }
  return {
    id: "tls_env",
    name: "TLS verification",
    status: "pass",
    message: "Enabled",
  };
}

async function checkDnsResolution(baseUrl: string): Promise<DoctorCheck> {
  let hostname: string;
  try {
    hostname = new URL(baseUrl).hostname;
  } catch {
    return {
      id: "dns",
      name: "DNS resolution",
      status: "fail",
      message: "Invalid base URL",
      detail: baseUrl,
    };
  }

  try {
    const result = await Promise.race([
      lookup(hostname),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("DNS lookup timed out")), DNS_TIMEOUT_MS),
      ),
    ]);
    return {
      id: "dns",
      name: "DNS resolution",
      status: "pass",
      message: `${hostname} → ${result.address}`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      id: "dns",
      name: "DNS resolution",
      status: "fail",
      message: `Cannot resolve ${hostname}`,
      detail: message,
    };
  }
}

// --- Sanitize utility ---

/** Strip potential credentials from error detail strings. */
function sanitizeDetail(text: string): string {
  let sanitized = text
    .replace(/sk-[a-zA-Z0-9]{4,}/g, "sk-***")
    .replace(/Bearer\s+[^\s"']+/gi, "Bearer ***")
    .replace(/token[=:]\s*[^\s"'&]+/gi, "token=***");
  if (sanitized.length > 300) {
    sanitized = sanitized.slice(0, 297) + "...";
  }
  return sanitized;
}

// --- Fix utilities ---

interface FixResult {
  id: string;
  fixed: boolean;
  message: string;
}

async function autoFix(checks: DoctorCheck[]): Promise<FixResult[]> {
  const results: FixResult[] = [];

  for (const check of checks) {
    if (check.status !== "fail" && check.status !== "warn") continue;

    switch (check.id) {
      case "config_dir": {
        try {
          await ensureConfigDir();
          results.push({ id: "config_dir", fixed: true, message: "Created config directory" });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          results.push({
            id: "config_dir",
            fixed: false,
            message: `Cannot create config dir: ${msg}`,
          });
        }
        break;
      }
      case "config_file": {
        const path = getConfigPath();
        if (check.message.includes("corrupted")) {
          // Back up corrupted file and write fresh empty config
          try {
            const backup = path + ".bak";
            const raw = readFileSync(path, "utf-8");
            writeFileSync(backup, raw, { mode: 0o600 });
            writeFileSync(path, "{}\n", { mode: 0o600 });
            results.push({
              id: "config_file",
              fixed: true,
              message: `Reset config (backup: ${backup})`,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            results.push({ id: "config_file", fixed: false, message: `Cannot fix config: ${msg}` });
          }
        } else if (check.message.includes("not found")) {
          try {
            await ensureConfigDir();
            writeFileSync(path, "{}\n", { mode: 0o600 });
            results.push({ id: "config_file", fixed: true, message: "Created empty config file" });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            results.push({
              id: "config_file",
              fixed: false,
              message: `Cannot create config: ${msg}`,
            });
          }
        }
        break;
      }
      // Other fixable checks can be added here
      default:
        break;
    }
  }

  return results;
}

function summarize(checks: DoctorCheck[]): DoctorReport["summary"] {
  const summary = { pass: 0, warn: 0, fail: 0, info: 0 };
  for (const check of checks) {
    if (check.status === "pass") summary.pass++;
    else if (check.status === "warn") summary.warn++;
    else if (check.status === "fail") summary.fail++;
    else if (check.status === "info") summary.info++;
  }
  return summary;
}

async function runChecks(config: Config, flags: GlobalFlags): Promise<DoctorReport> {
  // Synchronous checks first
  const checks: DoctorCheck[] = [
    checkNodeVersion(),
    checkCliVersion(),
    checkConfigFile(),
    checkRegion(config),
    checkTelemetry(config),
    checkProxyEnv(),
    checkTlsEnv(),
  ];

  // Parallel async checks (no interdependencies)
  const asyncChecks: Promise<DoctorCheck>[] = [
    checkConfigDirWritable(),
    checkDashscopeAuth(config),
    checkConsoleAuth(config),
    checkCliUpdate(),
  ];

  if (!flags.skipNetwork) {
    asyncChecks.push(checkDnsResolution(config.baseUrl));
    asyncChecks.push(checkNetwork(config.baseUrl));
  }

  if (flags.checkApi) {
    asyncChecks.push(checkApiKeyValid(config));
  }

  const asyncResults = await Promise.all(asyncChecks);
  checks.push(...asyncResults);

  // Auto-fix if requested
  let fixes: FixResult[] | undefined;
  if (flags.fix) {
    fixes = await autoFix(checks);
  }

  const summary = summarize(checks);
  return {
    healthy: summary.fail === 0,
    checks,
    summary,
    ...(fixes && fixes.length > 0 ? { fixes } : {}),
  };
}

function statusSymbol(status: CheckStatus, isTTY: boolean): string {
  if (!isTTY) {
    return status === "pass"
      ? "[ok]"
      : status === "warn"
        ? "[warn]"
        : status === "fail"
          ? "[fail]"
          : "[info]";
  }
  const green = "\x1b[32m";
  const yellow = "\x1b[33m";
  const red = "\x1b[31m";
  const dim = "\x1b[2m";
  const reset = "\x1b[0m";
  switch (status) {
    case "pass":
      return `${green}✓${reset}`;
    case "warn":
      return `${yellow}!${reset}`;
    case "fail":
      return `${red}✗${reset}`;
    default:
      return `${dim}·${reset}`;
  }
}

function emitTextReport(report: DoctorReport): void {
  const isTTY = process.stderr.isTTY;
  const bold = isTTY ? "\x1b[1m" : "";
  const dim = isTTY ? "\x1b[2m" : "";
  const reset = isTTY ? "\x1b[0m" : "";

  process.stderr.write(`\n${bold}Bailian CLI Doctor${reset}\n\n`);

  for (const check of report.checks) {
    const symbol = statusSymbol(check.status, isTTY);
    let line = `  ${symbol} ${check.name}: ${check.message}`;
    if (check.detail) {
      line += ` ${dim}(${check.detail})${reset}`;
    }
    process.stderr.write(line + "\n");
  }

  process.stderr.write("\n");
  const { pass, warn, fail, info } = report.summary;
  process.stderr.write(`  ${pass} passed, ${warn} warnings, ${fail} failed, ${info} info\n\n`);

  // Print fix results if any
  if (report.fixes && report.fixes.length > 0) {
    process.stderr.write(`${bold}  Auto-fix results:${reset}\n`);
    for (const fix of report.fixes) {
      const icon = fix.fixed
        ? isTTY
          ? "\x1b[32m\u2713\x1b[0m"
          : "[fixed]"
        : isTTY
          ? "\x1b[31m\u2717\x1b[0m"
          : "[failed]";
      process.stderr.write(`    ${icon} ${fix.message}\n`);
    }
    process.stderr.write("\n");
  }

  if (!report.healthy) {
    process.stderr.write(
      "  Some checks failed. Fix the issues above and run `bl doctor` again.\n\n",
    );
  } else if (warn > 0) {
    process.stderr.write("  Environment looks usable, but there are warnings to review.\n\n");
  } else {
    process.stderr.write("  All critical checks passed.\n\n");
  }
}

export default defineCommand({
  name: "doctor",
  description: "Diagnose local environment, configuration, and connectivity",
  usage: "bl doctor [flags]",
  options: [
    {
      flag: "--skip-network",
      description: "Skip API endpoint connectivity check",
      type: "boolean",
    },
    {
      flag: "--check-api",
      description: "Validate API key with a minimal chat request (uses ~1 token)",
      type: "boolean",
    },
    {
      flag: "--fix",
      description: "Auto-fix recoverable issues (config dir, corrupted config)",
      type: "boolean",
    },
  ],
  examples: [
    "bl doctor",
    "bl doctor --output json",
    "bl doctor --check-api",
    "bl doctor --skip-network",
    "bl doctor --fix",
  ],
  async run(config: Config, flags: GlobalFlags) {
    const format = detectOutputFormat(config.output);
    const report = await runChecks(config, flags);

    if (format !== "text") {
      emitResult(report, format);
    } else {
      emitTextReport(report);
    }

    if (!report.healthy) {
      process.exit(1);
    }
  },
});
