import { homedir } from "os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "path";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import {
  backup,
  currentAgentFilePlan,
  writeTextAtomic,
  writeTextExclusive,
  type AgentDef,
} from "./utils.ts";

const PROVIDER_KEY = "bailian-cli";
type CodexVersion = { major: number; minor: number; patch: number; prerelease: boolean };

function parseCodexVersion(value: string): CodexVersion | undefined {
  const match = /\b(?:v)?(\d+)\.(\d+)\.(\d+)(-[\da-z.-]+)?(?:\+[\da-z.-]+)?\b/i.exec(value);
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: Boolean(match[4]),
  };
}

function isWithin(directory: string, file: string): boolean {
  const path = relative(directory, file);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

function projectRoots(cwd: string): string[] {
  const roots = [cwd];
  let directory = cwd;
  while (true) {
    if (existsSync(join(directory, ".git")) || existsSync(join(directory, "package.json"))) {
      roots.push(directory);
    }
    const parent = dirname(directory);
    if (parent === directory) return roots;
    directory = parent;
  }
}

function installedCodexVersion(): CodexVersion | undefined {
  const windows = process.platform === "win32";
  const extensions = windows ? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    const directory = windows ? entry.replace(/^"|"$/g, "") : entry;
    const absolute = isAbsolute(directory);
    const searchDir = absolute ? directory : resolve(directory || ".");
    for (const extension of extensions) {
      const candidate = join(searchDir, `codex${extension}`);
      try {
        if (!statSync(candidate).isFile()) continue;
        if (!windows) accessSync(candidate, constants.X_OK);
      } catch {
        continue;
      }

      // Relative PATH entries may point at the current project. Treat the first
      // match as unknown rather than executing it or skipping ahead to another.
      if (!absolute) return undefined;
      try {
        // Check both the PATH entry and its target: either can be project-controlled.
        const cwd = process.cwd();
        const executable = realpathSync(candidate);
        const canonicalCwd = realpathSync(cwd);
        const lexicalRoots = projectRoots(cwd);
        const canonicalRoots = projectRoots(canonicalCwd);
        const roots = [...lexicalRoots, ...canonicalRoots];
        if (
          roots.some(
            (projectRoot) => isWithin(projectRoot, candidate) || isWithin(projectRoot, executable),
          )
        ) {
          return undefined;
        }
        if (windows && /\.cmd$/i.test(extension)) {
          const shim = readFileSync(candidate, "utf8");
          if (
            !/(?:%dp0%|%~dp0)[\\/]?node_modules[\\/]@openai[\\/]codex[\\/]bin[\\/]codex\.js/i.test(
              shim,
            )
          ) {
            return undefined;
          }
          const packagePath = join(searchDir, "node_modules", "@openai", "codex", "package.json");
          const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as {
            name?: unknown;
            version?: unknown;
          };
          return pkg.name === "@openai/codex" && typeof pkg.version === "string"
            ? parseCodexVersion(pkg.version)
            : undefined;
        }
        if (windows && !/\.exe$/i.test(extension)) return undefined;
        const output = execFileSync(executable, ["--version"], {
          encoding: "utf8",
          timeout: 3000,
          maxBuffer: 4096,
          windowsHide: true,
        });
        return parseCodexVersion(output);
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function supportsProviderAuth(version: CodexVersion): boolean {
  if (version.major > 0) return true;
  if (version.minor !== 118) return version.minor > 118;
  return version.patch > 0 || !version.prerelease;
}

// Token Plan may reuse its active immutable credential when the key has not changed.
function reusableCredential(
  auth: unknown,
  helperPath: string,
  expected: string,
): string | undefined {
  if (!auth || typeof auth !== "object" || !("command" in auth) || auth.command !== "node") return;
  if (!("args" in auth) || !Array.isArray(auth.args) || auth.args.length !== 2) return;
  const [helper, path] = auth.args;
  if (
    helper !== helperPath ||
    typeof path !== "string" ||
    dirname(path) !== dirname(helperPath) ||
    !/^bailian-cli-auth-[\da-f-]{36}\.json$/i.test(basename(path))
  )
    return;
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (
    info?.isFile() &&
    info.nlink === 1 &&
    (info.mode & 0o077) === 0 &&
    info.size === Buffer.byteLength(expected) &&
    readFileSync(path, "utf8") === expected
  )
    return path;
}

const AUTH_COMMAND_SOURCE = `import { readFileSync } from "node:fs";

const credentialPath = process.argv[2];
let credential;
try {
  if (!credentialPath) throw new Error("Missing credential path");
  credential = JSON.parse(readFileSync(credentialPath, "utf8"));
} catch {
  process.stderr.write("Bailian Codex provider credential is unavailable. Re-run bl config agent --agent codex.\\n");
  process.exit(1);
}

if (
  typeof credential !== "object" ||
  credential === null ||
  typeof credential.api_key !== "string" ||
  !credential.api_key.trim()
) {
  process.stderr.write("Bailian Codex provider credential is invalid. Re-run bl config agent --agent codex.\\n");
  process.exit(1);
}

process.stdout.write(credential.api_key);
`;

export default {
  label: "Codex",
  write({ baseUrl, apiKey, model, wireApi: wireApiParam, localize }) {
    const wireApi = wireApiParam === "chat" ? "chat" : "responses";
    const plan = currentAgentFilePlan();
    if (wireApi === "responses") {
      const checkVersion = () => {
        const version = installedCodexVersion();
        if (version && !supportsProviderAuth(version)) {
          throw new Error(
            localize?.({
              "en-US":
                "Provider authentication requires Codex >= 0.118.0. Upgrade Codex before configuring this provider.",
              "zh-CN": "provider 鉴权需要 Codex >= 0.118.0。请先升级 Codex 再配置此 provider。",
            }) ??
              "Provider authentication requires Codex >= 0.118.0. Upgrade Codex before configuring this provider.",
          );
        }
      };
      // Even `codex --version` can initialize ~/.codex on disk.
      if (plan) plan.beforeApply = checkVersion;
      else checkVersion();
    }
    const providerDir = join(homedir(), ".codex");
    const configPath = join(providerDir, "config.toml");
    const authCommandPath = join(providerDir, "bailian-cli-provider-auth.mjs");
    const warnings: string[] = [];

    // config.toml — merge into existing config so unrelated settings
    // (mcp_servers, approval_policy, other providers, ...) are preserved.
    let config: Record<string, unknown> = {};
    if (existsSync(configPath)) {
      try {
        config = parseToml(readFileSync(configPath, "utf-8")) as Record<string, unknown>;
      } catch {
        throw new Error(
          localize?.({
            "en-US": `Cannot read Codex config at ${configPath}. Fix the file before configuring the provider.`,
            "zh-CN": `无法读取 Codex 配置 ${configPath}。请修复该文件后重试。`,
          }) ??
            `Cannot read Codex config at ${configPath}. Fix the file before configuring the provider.`,
        );
      }
    }

    config.model_provider = PROVIDER_KEY;
    config.model = model;

    // wire_api — current Codex releases only load `wire_api = "responses"`
    // ("chat" is rejected at config load, see openai/codex discussion #7782).
    // "chat" remains an explicit opt-in for users pinned to legacy Codex
    // <= 0.80.0 (the Model Studio path for models without Responses support).
    if (wireApi === "chat") {
      warnings.push(
        localize?.({
          "en-US":
            "The chat protocol requires Codex <= 0.80.0. Its provider key is stored in config.toml; keep that file private.",
          "zh-CN":
            "chat 协议需要 Codex <= 0.80.0。该 provider 的密钥保存在 config.toml，请妥善保护此文件。",
        }) ??
          "The chat protocol requires Codex <= 0.80.0. Its provider key is stored in config.toml; keep that file private.",
      );
    }

    const providersValue = config.model_providers ?? {};
    if (
      typeof providersValue !== "object" ||
      providersValue === null ||
      Array.isArray(providersValue)
    ) {
      throw new Error(
        localize?.({
          "en-US": "Codex model_providers must be a table.",
          "zh-CN": "Codex 的 model_providers 必须是表。",
        }) ?? "Codex model_providers must be a table.",
      );
    }
    const providers = providersValue as Record<string, unknown>;
    const existingValue = providers[PROVIDER_KEY] ?? {};
    if (
      typeof existingValue !== "object" ||
      existingValue === null ||
      Array.isArray(existingValue)
    ) {
      throw new Error(
        localize?.({
          "en-US": "Codex model_providers.bailian-cli must be a table.",
          "zh-CN": "Codex 的 model_providers.bailian-cli 必须是表。",
        }) ?? "Codex model_providers.bailian-cli must be a table.",
      );
    }
    const existing = existingValue as Record<string, unknown>;
    const provider: Record<string, unknown> = {
      ...existing,
      name: PROVIDER_KEY,
      base_url: baseUrl,
      wire_api: wireApi,
    };
    // Provider auth is separate from Codex's global ChatGPT/API-key login.
    delete provider.env_key;
    delete provider.requires_openai_auth;
    delete provider.experimental_bearer_token;
    delete provider.auth;

    const credentialText = JSON.stringify({ api_key: apiKey }, null, 2) + "\n";
    const credentialPath =
      (plan?.hasKey
        ? reusableCredential(existing.auth, authCommandPath, credentialText)
        : undefined) ??
      join(providerDir, `bailian-cli-auth-${plan && !plan.hasKey ? "pending" : randomUUID()}.json`);
    if (wireApi === "chat") {
      provider.experimental_bearer_token = apiKey;
    } else {
      provider.auth = { command: "node", args: [authCommandPath, credentialPath] };
      (plan?.advisories ?? warnings).push(
        localize?.({
          "en-US":
            "Provider authentication requires Codex >= 0.118.0 and Node.js on PATH. If authentication fails, check Node.js and rerun bl config agent --agent codex.",
          "zh-CN":
            "provider 鉴权需要 Codex >= 0.118.0 且 PATH 中可找到 Node.js。鉴权失败时请检查 Node.js 并重新运行 bl config agent --agent codex。",
        }) ??
          "Provider authentication requires Codex >= 0.118.0 and Node.js on PATH. If authentication fails, check Node.js and rerun bl config agent --agent codex.",
      );
    }
    providers[PROVIDER_KEY] = provider;
    config.model_providers = providers;

    // A new immutable credential lets the config rename switch URL and key together.
    const configText = stringifyToml(config) + "\n";
    backup(configPath);
    if (wireApi === "chat") {
      writeTextAtomic(configPath, configText);
    } else if (plan) {
      plan.immutableFiles.set(authCommandPath, AUTH_COMMAND_SOURCE);
      plan.immutableFiles.set(credentialPath, credentialText);
      writeTextAtomic(configPath, configText);
    } else {
      try {
        writeTextExclusive(authCommandPath, AUTH_COMMAND_SOURCE);
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== "EEXIST" ||
          readFileSync(authCommandPath, "utf8") !== AUTH_COMMAND_SOURCE
        ) {
          throw error;
        }
      }

      writeTextExclusive(credentialPath, credentialText);
      try {
        writeTextAtomic(configPath, configText);
      } catch (error) {
        rmSync(credentialPath, { force: true });
        throw error;
      }
    }

    return {
      paths: wireApi === "chat" ? [configPath] : [configPath, credentialPath, authCommandPath],
      nextStep: "Run `codex` to start using Codex with DashScope.",
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  },
} satisfies AgentDef;
