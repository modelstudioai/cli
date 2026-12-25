import { httpTransport } from "bailian-cli-core";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import {
  BailianError,
  type Client,
  ExitCode,
  UsageError,
  type CommandOutput,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";

const PLAYGROUND_PACKAGE = "@openagentpack/playground";
const execFileAsync = promisify(execFile);
const DEFAULT_PORT = 4848;
const PLAYGROUND_URL_PATTERN = /running at http:\/\/localhost:(\d+)/i;

export interface PlaygroundLaunchOptions {
  port?: number;
  open: boolean;
  file?: string;
  project?: string;
  agent?: string;
  surface: "preview" | "workbench";
  client: Client;
  settings: Settings;
  output: CommandOutput;
  localize: (message: LocalizedText) => string;
}

interface Launcher {
  command: string;
  args: string[];
  version?: string;
  fetched: boolean;
}

interface ExistingPlayground {
  version: string;
  pid: number;
  projectId?: string;
}

interface PlaygroundProjectSummary {
  status?: string;
  agents?: Array<{ agent?: { id?: string } }>;
}

export interface PlaygroundBrowserTarget {
  url: string;
  warning?: string;
}

export async function launchManagedAgentPlayground(
  options: PlaygroundLaunchOptions,
): Promise<void> {
  if (options.settings.output === "json") {
    throw new UsageError(
      options.localize({
        "en-US": "Managed Agent Workbench requires text output for its interactive process.",
        "zh-CN": "托管 Agent Workbench 的交互进程需要 text 输出模式。",
      }),
      options.localize({
        "en-US": "Use --output text to launch Workbench, or --dry-run for a JSON preview.",
        "zh-CN": "使用 --output text 启动 Workbench，或使用 --dry-run 获取 JSON 预览。",
      }),
    );
  }
  assertSupportedNodeVersion();
  const port = options.port ?? DEFAULT_PORT;
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new BailianError(`Invalid --port '${port}'.`, ExitCode.USAGE);
  }
  const sourcePath = resolve(
    options.surface === "workbench" ? (options.project ?? ".") : (options.file ?? "agents.yaml"),
  );
  const projectId = createHash("sha256").update(sourcePath).digest("hex").slice(0, 16);
  const launcher = await resolveLauncher();
  const existing = await probeExistingPlayground(port);
  if (existing) {
    const reusable =
      existing.projectId === projectId &&
      (launcher.version === undefined || existing.version === launcher.version);
    if (reusable) {
      options.output.result(
        { url: `http://localhost:${port}`, port, surface: options.surface, pid: existing.pid },
        {
          text: options.localize({
            "en-US": `Workbench already running at http://localhost:${port} (pid ${existing.pid}).`,
            "zh-CN": `Workbench 已在 http://localhost:${port} 运行（pid ${existing.pid}）。`,
          }),
        },
      );
      await openPlaygroundSurface(port, options.surface, options.agent, options.open, options);
      return;
    }
    const released = await replaceExistingPlayground(existing, port, options);
    if (!released) {
      throw new BailianError(
        `Could not stop the existing Workbench process (pid ${existing.pid}) on port ${port}.`,
        ExitCode.GENERAL,
        "Stop it manually or choose another --port.",
      );
    }
  }

  const environment = buildPlaygroundEnvironment(options, port, sourcePath);
  if (launcher.fetched) {
    options.output.info({
      "en-US": `Fetching ${PLAYGROUND_PACKAGE} (first run may take a moment)...`,
      "zh-CN": `正在获取 ${PLAYGROUND_PACKAGE}（首次运行可能需要片刻）...`,
    });
  }
  // This native interactive sidecar keeps its terminal protocol in text mode.
  // JSON was rejected before launcher resolution or any process/browser action.
  const child = spawn(launcher.command, launcher.args, {
    env: environment,
    stdio: ["inherit", "pipe", "inherit"],
  });
  const removeSignalForwarding = forwardSignals(child);
  try {
    const readyPort = await waitForPlaygroundReady(child, port, 30_000, projectId);
    if (readyPort === null) {
      throw new BailianError(
        `Workbench did not become ready in time. Check the logs above, then open http://localhost:${port}.`,
        ExitCode.GENERAL,
      );
    }
    options.output.result(
      { url: `http://localhost:${readyPort}`, port: readyPort, surface: options.surface },
      {
        text: options.localize({
          "en-US": `Workbench ready at http://localhost:${readyPort}`,
          "zh-CN": `Workbench 已就绪：http://localhost:${readyPort}`,
        }),
      },
    );
    await openPlaygroundSurface(readyPort, options.surface, options.agent, options.open, options);
    const exitCode = await waitForChildExit(child);
    if (exitCode !== 0) {
      throw new BailianError(`Workbench exited with code ${exitCode}.`, ExitCode.GENERAL);
    }
  } finally {
    removeSignalForwarding();
  }
}

export function playgroundBrowserTargetFromSummary(
  baseUrl: string,
  summary: PlaygroundProjectSummary,
  requestedAgent?: string,
): PlaygroundBrowserTarget {
  if (summary.status !== "valid") return { url: baseUrl };
  const agentIds = (summary.agents ?? [])
    .map((entry) => entry.agent?.id?.trim())
    .filter((agentId): agentId is string => Boolean(agentId));
  const requested = requestedAgent?.trim();
  if (requested) {
    if (agentIds.includes(requested)) {
      return { url: `${baseUrl}/agents/${encodeURIComponent(requested)}/preview` };
    }
    return {
      url: baseUrl,
      warning: `Agent '${requested}' was not found. Opening the project Workbench instead.`,
    };
  }
  if (agentIds.length === 1) {
    return { url: `${baseUrl}/agents/${encodeURIComponent(agentIds[0]!)}/preview` };
  }
  if (agentIds.length > 1) {
    return {
      url: baseUrl,
      warning:
        "This project declares multiple Agents. Opening the Workbench; rerun with --agent <id> for Preview.",
    };
  }
  return { url: baseUrl };
}

function assertSupportedNodeVersion(): void {
  const majorVersion = Number(process.versions.node.split(".")[0]);
  if (Number.isFinite(majorVersion) && majorVersion >= 22) return;
  throw new BailianError(
    "Managed Agent Workbench requires Node.js 22 or later.",
    ExitCode.USAGE,
    "Upgrade Node.js for Workbench; other Bailian CLI commands continue to support Node.js 18.17+.",
  );
}

export async function resolveLauncher(): Promise<Launcher> {
  const explicit =
    process.env.BAILIAN_MANAGED_AGENT_PLAYGROUND_BIN?.trim() ||
    process.env.AGENTS_PLAYGROUND_BIN?.trim();
  if (explicit) {
    if (!existsSync(explicit)) {
      throw new BailianError(
        `Configured Workbench binary does not exist: ${explicit}`,
        ExitCode.USAGE,
      );
    }
    return { command: process.execPath, args: [explicit], fetched: false };
  }

  const requestedVersion = process.env.BAILIAN_MANAGED_AGENT_PLAYGROUND_VERSION?.trim() || "latest";
  const { stdout } = await execFileAsync(
    "npm",
    [
      "view",
      `${PLAYGROUND_PACKAGE}@${requestedVersion}`,
      "version",
      "--json",
      "--prefer-online",
      "--fetch-retries=0",
      "--fetch-timeout=10000",
    ],
    { timeout: 15_000, maxBuffer: 1024 * 1024 },
  );
  let resolvedVersion: unknown;
  try {
    resolvedVersion = JSON.parse(stdout);
  } catch {
    resolvedVersion = undefined;
  }
  if (
    typeof resolvedVersion !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?(?:\+[\da-zA-Z.-]+)?$/.test(resolvedVersion)
  ) {
    throw new BailianError(
      "npm did not return a single valid Playground version. Specify an exact version or dist-tag. / npm 未返回唯一有效的 Playground 版本号。请指定精确版本或 dist-tag。",
      ExitCode.GENERAL,
    );
  }

  const installed = resolveInstalledPlayground();
  if (installed?.version === resolvedVersion) return installed;

  const monorepoBinary = findLocalPlaygroundBin(process.cwd());
  if (
    monorepoBinary &&
    readPlaygroundVersion(resolve(dirname(monorepoBinary), "../../package.json")) ===
      resolvedVersion
  ) {
    return {
      command: process.execPath,
      args: [monorepoBinary],
      version: resolvedVersion,
      fetched: false,
    };
  }

  return {
    command: "npx",
    args: ["-y", `${PLAYGROUND_PACKAGE}@${resolvedVersion}`],
    version: resolvedVersion,
    fetched: true,
  };
}

function readPlaygroundVersion(manifestPath: string): string | undefined {
  try {
    return (JSON.parse(readFileSync(manifestPath, "utf8")) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

function resolveInstalledPlayground(): Launcher | undefined {
  try {
    const require = createRequire(import.meta.url);
    const packageJsonPath = require.resolve(`${PLAYGROUND_PACKAGE}/package.json`);
    const manifest = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
      version?: string;
      bin?: string | Record<string, string>;
    };
    const relativeBinary =
      typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.["agents-playground"];
    if (!relativeBinary) return undefined;
    const binaryPath = resolve(dirname(packageJsonPath), relativeBinary);
    if (!existsSync(binaryPath)) return undefined;
    return {
      command: process.execPath,
      args: [binaryPath],
      version: manifest.version,
      fetched: false,
    };
  } catch {
    return undefined;
  }
}

function findLocalPlaygroundBin(startDirectory: string): string | undefined {
  let directory = startDirectory;
  for (let depth = 0; depth < 10; depth += 1) {
    const candidate = resolve(directory, "packages/playground/dist/bin/playground.js");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}

function buildPlaygroundEnvironment(
  options: PlaygroundLaunchOptions,
  port: number,
  sourcePath: string,
): NodeJS.ProcessEnv {
  const credential = options.client.exportApiCredential();
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    AGENTS_PLAYGROUND_TOKEN: randomBytes(32).toString("hex"),
  };
  if (options.surface === "workbench") {
    delete environment.AGENTS_CONFIG_PATH;
    environment.AGENTS_PROJECT_ROOT = sourcePath;
  } else {
    delete environment.AGENTS_PROJECT_ROOT;
    environment.AGENTS_CONFIG_PATH = sourcePath;
  }
  if (credential) environment.DASHSCOPE_API_KEY = credential.token;
  const baseUrl = options.client.baseUrl.replace(/\/+$/, "");
  environment.BAILIAN_BASE_URL = baseUrl.endsWith("/api/v1/agentstudio")
    ? baseUrl
    : `${baseUrl}/api/v1/agentstudio`;
  const workspaceId = options.client.modelWorkspaceId;
  if (workspaceId) environment.BAILIAN_WORKSPACE_ID = workspaceId;
  else delete environment.BAILIAN_WORKSPACE_ID;
  return environment;
}

async function waitForPlaygroundReady(
  child: ChildProcess,
  fallbackPort: number,
  timeoutMs: number,
  expectedProjectId: string,
): Promise<number | null> {
  let port = fallbackPort;
  let outputBuffer = "";
  child.stdout?.on("data", (chunk: Buffer | string) => {
    process.stdout.write(chunk);
    outputBuffer += chunk.toString();
    const match = outputBuffer.match(PLAYGROUND_URL_PATTERN);
    if (match?.[1]) port = Number(match[1]);
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (child.exitCode !== null) return null;
    try {
      const response = await httpTransport.fetch(`http://localhost:${port}/health`, {
        signal: AbortSignal.timeout(1_000),
      });
      const body = response.ok
        ? ((await response.json()) as { playground?: { project_id?: string } })
        : undefined;
      if (body?.playground?.project_id === expectedProjectId) return port;
    } catch {
      // Not ready yet.
    }
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 300));
  }
  return null;
}

async function probeExistingPlayground(port: number): Promise<ExistingPlayground | null> {
  try {
    const response = await httpTransport.fetch(`http://localhost:${port}/health`, {
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      playground?: { version?: string; pid?: number; project_id?: string };
    };
    if (!body.playground?.pid) return null;
    return {
      version: body.playground.version ?? "unknown",
      pid: body.playground.pid,
      projectId: body.playground.project_id,
    };
  } catch {
    return null;
  }
}

async function replaceExistingPlayground(
  existing: ExistingPlayground,
  port: number,
  options: Pick<PlaygroundLaunchOptions, "output">,
): Promise<boolean> {
  options.output.info({
    "en-US": `Replacing Workbench v${existing.version} (pid ${existing.pid}) on port ${port}...`,
    "zh-CN": `正在替换端口 ${port} 上的 Workbench v${existing.version}（pid ${existing.pid}）...`,
  });
  try {
    process.kill(existing.pid, "SIGTERM");
  } catch {
    return true;
  }
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 100));
    if (!(await probeExistingPlayground(port))) return true;
  }
  return false;
}

async function openPlaygroundSurface(
  port: number,
  surface: "preview" | "workbench",
  requestedAgent: string | undefined,
  shouldOpen: boolean,
  options: Pick<PlaygroundLaunchOptions, "output">,
): Promise<void> {
  if (!shouldOpen) return;
  const target =
    surface === "workbench"
      ? { url: `http://localhost:${port}` }
      : await resolvePlaygroundBrowserTarget(port, requestedAgent);
  if (target.warning)
    options.output.warning({
      message: {
        "en-US": target.warning,
        "zh-CN": requestedAgent?.trim()
          ? `未找到 Agent '${requestedAgent.trim()}'。将打开项目 Workbench。`
          : "此项目声明了多个 Agent。将打开 Workbench；使用 --agent <id> 重新运行以打开 Preview。",
      },
    });
  openBrowser(target.url, options);
}

async function resolvePlaygroundBrowserTarget(
  port: number,
  requestedAgent?: string,
): Promise<PlaygroundBrowserTarget> {
  const baseUrl = `http://localhost:${port}`;
  try {
    const response = await httpTransport.fetch(`${baseUrl}/api/project`, {
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return { url: baseUrl };
    return playgroundBrowserTargetFromSummary(
      baseUrl,
      (await response.json()) as PlaygroundProjectSummary,
      requestedAgent,
    );
  } catch {
    return { url: baseUrl };
  }
}

function openBrowser(url: string, options: Pick<PlaygroundLaunchOptions, "output">): void {
  const command =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  const args = process.platform === "win32" ? ["", url] : [url];
  try {
    spawn(command, args, {
      stdio: "ignore",
      detached: true,
      shell: process.platform === "win32",
    }).unref();
  } catch {
    options.output.warning({
      message: {
        "en-US": `Could not open a browser automatically. Visit ${url}`,
        "zh-CN": `无法自动打开浏览器。请访问 ${url}`,
      },
    });
  }
}

function forwardSignals(child: ChildProcess): () => void {
  const forwardInterrupt = () => child.kill("SIGINT");
  const forwardTerminate = () => child.kill("SIGTERM");
  process.on("SIGINT", forwardInterrupt);
  process.on("SIGTERM", forwardTerminate);
  return () => {
    process.off("SIGINT", forwardInterrupt);
    process.off("SIGTERM", forwardTerminate);
  };
}

function waitForChildExit(child: ChildProcess): Promise<number> {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolveExit, rejectExit) => {
    child.once("exit", (exitCode) => resolveExit(exitCode ?? 0));
    child.once("error", rejectExit);
  });
}
