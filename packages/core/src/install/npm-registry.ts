import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

/** 仅在没有有效 npm registry 配置时使用的官方源。不含尾斜杠，兼容既有 `NPM_REGISTRY` 导出。 */
export const DEFAULT_NPM_REGISTRY = "https://registry.npmjs.org";

/** 发现请求使用的官方源 base，末尾带 `/`。 */
export const DEFAULT_NPM_REGISTRY_BASE = `${DEFAULT_NPM_REGISTRY}/`;

export interface NpmRegistryOptions {
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  platform?: NodeJS.Platform;
}

export type NpmRegistryResource = "latest" | "packument";

/**
 * 对齐 npm `@npmcli/config` 的 `loadEnv`：
 * 键名匹配 `npm_config_` 时忽略大小写，截掉前缀后把中间 `_` 换成 `-` 再小写归一；
 * 同一配置名多次出现时按 `Object.entries` 顺序后写覆盖。
 */
function readNpmConfigEnv(env: NodeJS.ProcessEnv): Map<string, string> {
  const conf = new Map<string, string>();
  for (const [envKey, envVal] of Object.entries(env)) {
    if (envVal === undefined || envVal === "") continue;
    if (!/^npm_config_/i.test(envKey)) continue;
    let key = envKey.slice("npm_config_".length);
    if (!key.startsWith("//")) {
      key = key.replace(/(?!^)_/g, "-").toLowerCase();
    }
    conf.set(key, envVal);
  }
  return conf;
}

/**
 * 读取 npm_config_* 值，并按 npm `parseField` 做 `${VAR}` / `${VAR?}` 插值。
 * 插值后仍残留占位符的值视为非法，由下一层继续解析。
 */
function npmConfigEnvValue(
  npmEnv: Map<string, string>,
  name: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const raw = npmEnv.get(name)?.trim();
  if (!raw) return undefined;
  return expandEnv(raw, env).trim() || undefined;
}

/** 对齐 npm 的 `${VAR}` / `${VAR?}` 插值；未定义且非可选时保留原占位符。 */
function expandEnv(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/\$\{([^}?]+)(\?)?\}/g, (placeholder, name: string, optional?: string) => {
    if (env[name] !== undefined) return env[name] ?? "";
    return optional ? "" : placeholder;
  });
}

/** 只读取顶层标量；scope、认证字段和 INI section 内容都不参与全局更新源解析。 */
function readNpmConfig(file: string, env: NodeJS.ProcessEnv): Map<string, string> {
  const config = new Map<string, string>();
  try {
    const content = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    let inSection = false;
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith(";")) continue;
      if (line.startsWith("[")) {
        inSection = true;
        continue;
      }
      if (inSection) continue;
      // npm ignores mixed-case keys such as `Registry=`; only lowercase names apply.
      const matched = /^(registry|prefix|globalconfig)\s*=\s*(.*)$/.exec(line);
      if (!matched) continue;
      let value = matched[2].trim();
      if (value.startsWith('"') || value.startsWith("'")) {
        const end = value.indexOf(value[0], 1);
        if (end < 0) continue;
        value = value.slice(1, end);
      } else {
        value = value
          .replace(/(?<!\\)[;#].*$/, "")
          .replace(/\\([;#])/g, "$1")
          .trim();
      }
      config.set(matched[1], expandEnv(value, env));
    }
  } catch {
    // 缺失、无权限或不可读的 npmrc 不应阻断更新检查。
  }
  return config;
}

/** 合法则返回末尾带 `/` 的 origin+pathname；非法返回 null，交给下一层。 */
function tryNormalizeRegistry(value: string): string | null {
  try {
    const trimmed = value.trim();
    const url = new URL(trimmed);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      /\s|\$\{/.test(trimmed)
    ) {
      return null;
    }
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}/`;
  } catch {
    return null;
  }
}

function firstValidRegistry(candidates: Array<string | undefined>): string {
  for (const candidate of candidates) {
    if (!candidate) continue;
    const normalized = tryNormalizeRegistry(candidate);
    if (normalized) return normalized;
  }
  return DEFAULT_NPM_REGISTRY_BASE;
}

/**
 * env registry > user npmrc > global npmrc > 官方回落。
 * 某一层缺失或非法时继续解析下一层。
 * 不执行 npm 子进程、不读取项目 .npmrc，不引入产品或 scope 专属配置。
 * 可注入系统上下文以便隔离测试；默认读取当前进程的 npm 标准配置。
 */
export function resolveNpmRegistry(options: NpmRegistryOptions = {}): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const paths = platform === "win32" ? win32 : posix;
  const home = (platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();
  const npmEnv = readNpmConfigEnv(env);
  const configPath = (value: string): string =>
    value.startsWith("~/") || value.startsWith("~\\") ? paths.join(home, value.slice(2)) : value;
  const user = readNpmConfig(
    configPath(npmConfigEnvValue(npmEnv, "userconfig", env) ?? paths.join(home, ".npmrc")),
    env,
  );
  const executableDir = paths.dirname(options.execPath ?? process.execPath);
  const prefix =
    npmConfigEnvValue(npmEnv, "prefix", env) ||
    user.get("prefix") ||
    env.PREFIX ||
    (platform === "win32" ? executableDir : paths.dirname(executableDir));
  const globalConfig =
    npmConfigEnvValue(npmEnv, "globalconfig", env) ||
    user.get("globalconfig") ||
    paths.join(configPath(prefix), "etc", "npmrc");
  return firstValidRegistry([
    npmConfigEnvValue(npmEnv, "registry", env),
    user.get("registry"),
    readNpmConfig(configPath(globalConfig), env).get("registry"),
  ]);
}

/** scoped 包名编码为 npm Registry path 段；无 scope 则原样返回。 */
export function encodeNpmPackageName(npmPackage: string): string {
  return npmPackage.replace("/", "%2f");
}

/** 拼接发现 URL。`registryBase` 必须已带尾 `/`。 */
export function npmRegistryRequestUrl(
  npmPackage: string,
  resource: NpmRegistryResource,
  registryBase: string = resolveNpmRegistry(),
): string {
  const encoded = encodeNpmPackageName(npmPackage);
  return resource === "latest" ? `${registryBase}${encoded}/latest` : `${registryBase}${encoded}`;
}

/**
 * 用户可见的全局安装/恢复命令。带上 resolver 的 registry，避免项目 `.npmrc` 改写安装源。
 * `runInstall` 仍不传 `--registry`，由 npm 自己读配置。
 */
export function npmGlobalInstallCommand(
  npmPackage: string,
  version: string,
  registryBase: string = resolveNpmRegistry(),
): string {
  // Quote the registry so shells on Windows and POSIX keep the URL intact.
  return `npm install -g ${npmPackage}@${version} --registry=${JSON.stringify(registryBase)}`;
}
