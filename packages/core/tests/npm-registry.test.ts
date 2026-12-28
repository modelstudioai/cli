import * as fs from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  DEFAULT_NPM_REGISTRY_BASE,
  encodeNpmPackageName,
  npmGlobalInstallCommand,
  npmRegistryRequestUrl,
  resolveNpmRegistry,
} from "../src/index.ts";
import { enterIsolatedHome, type IsolatedHomeHandle } from "./helpers/isolation.ts";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

let isolation: IsolatedHomeHandle;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  isolation = enterIsolatedHome();
  env = {
    HOME: isolation.home,
    USERPROFILE: isolation.home,
    npm_config_globalconfig: join(isolation.home, "global.npmrc"),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(fs.readFileSync).mockReset();
  vi.unstubAllEnvs();
  isolation.restore();
});

test("无配置时回落官方源且返回末尾带 / 的 URL", () => {
  expect(resolveNpmRegistry({ env })).toBe(DEFAULT_NPM_REGISTRY_BASE);
});

test("user npmrc 优先于 global npmrc，env 优先于两者", () => {
  fs.writeFileSync(env.npm_config_globalconfig!, "registry=https://global.example/npm/\n");
  expect(resolveNpmRegistry({ env })).toBe("https://global.example/npm/");
  fs.writeFileSync(join(isolation.home, ".npmrc"), "registry=https://registry.npmmirror.com\n");
  expect(resolveNpmRegistry({ env })).toBe("https://registry.npmmirror.com/");
  env.npm_config_registry = "https://session.example/npm";
  expect(resolveNpmRegistry({ env })).toBe("https://session.example/npm/");
});

test("默认调用读取当前进程的标准 env", () => {
  vi.stubEnv("npm_config_registry", "https://registry.npmmirror.com");
  expect(resolveNpmRegistry()).toBe("https://registry.npmmirror.com/");
});

test("兼容大写 env，同名键按 Object.entries 顺序后写覆盖", () => {
  const upperFirst: NodeJS.ProcessEnv = {
    HOME: isolation.home,
    USERPROFILE: isolation.home,
    npm_config_globalconfig: join(isolation.home, "global.npmrc"),
    NPM_CONFIG_REGISTRY: "https://upper.example",
    npm_config_registry: "https://lower.example",
  };
  expect(resolveNpmRegistry({ env: upperFirst })).toBe("https://lower.example/");

  const lowerFirst: NodeJS.ProcessEnv = {
    HOME: isolation.home,
    USERPROFILE: isolation.home,
    npm_config_globalconfig: join(isolation.home, "global.npmrc"),
    npm_config_registry: "https://lower.example",
    NPM_CONFIG_REGISTRY: "https://upper.example",
  };
  expect(resolveNpmRegistry({ env: lowerFirst })).toBe("https://upper.example/");

  env.NPM_CONFIG_REGISTRY = "https://upper-only.example";
  expect(resolveNpmRegistry({ env })).toBe("https://upper-only.example/");
});

test("显式 userconfig 和 globalconfig 支持大写 env 与 HOME 路径", () => {
  env.NPM_CONFIG_USERCONFIG = "~/custom.npmrc";
  delete env.npm_config_globalconfig;
  env.NPM_CONFIG_GLOBALCONFIG = join(isolation.home, "custom-global.npmrc");
  fs.writeFileSync(env.NPM_CONFIG_GLOBALCONFIG, "registry=https://global.example\n");
  fs.writeFileSync(join(isolation.home, "custom.npmrc"), "registry=https://user.example\n");
  fs.writeFileSync(join(isolation.home, ".npmrc"), "registry=https://ignored.example\n");
  expect(resolveNpmRegistry({ env })).toBe("https://user.example/");
  fs.writeFileSync(join(isolation.home, "custom.npmrc"), "");
  expect(resolveNpmRegistry({ env })).toBe("https://global.example/");
});

test("npmrc 支持注释、引号、重复键与环境变量插值", () => {
  env.MIRROR_HOST = "registry.npmmirror.com";
  fs.writeFileSync(
    join(isolation.home, ".npmrc"),
    '# registry=https://ignored.example\r\n; registry=https://ignored.example\r\nregistry=https://first.example\r\nregistry = "https://${MIRROR_HOST}/npm///" ; 注释\r\n',
  );
  expect(resolveNpmRegistry({ env })).toBe("https://registry.npmmirror.com/npm/");
  fs.writeFileSync(join(isolation.home, ".npmrc"), "registry=https://last.example/npm/ # 注释\n");
  expect(resolveNpmRegistry({ env })).toBe("https://last.example/npm/");
});

test.each([
  [" https://REGISTRY.example:443/npm/// ", "https://registry.example/npm/"],
  ["http://localhost:4873/repository/npm", "http://localhost:4873/repository/npm/"],
  ["https://registry.example/", "https://registry.example/"],
])("规范化 URL %s 并保留路径前缀", (registry, expected) => {
  env.npm_config_registry = registry;
  expect(resolveNpmRegistry({ env })).toBe(expected);
});

test.each([
  "not-a-url",
  "//registry.example",
  "file:///tmp/npm",
  "ftp://registry.example",
  "https://registry.example/?token=hidden",
  "https://registry.example/#fragment",
  "https://username:password@registry.example",
  "https://registry.example/space path",
  "https://${MISSING_HOST}",
])("非法 env registry %s 继续使用 user npmrc", (registry) => {
  env.npm_config_registry = registry;
  fs.writeFileSync(join(isolation.home, ".npmrc"), "registry=https://user.example\n");
  expect(resolveNpmRegistry({ env })).toBe("https://user.example/");
});

test("user npmrc 大写 Registry= 与 npm 一样被忽略", () => {
  fs.writeFileSync(env.npm_config_globalconfig!, "registry=https://global.example/npm/\n");
  fs.writeFileSync(join(isolation.home, ".npmrc"), "Registry=https://upper.example/npm/\n");
  expect(resolveNpmRegistry({ env })).toBe("https://global.example/npm/");
  fs.writeFileSync(join(isolation.home, ".npmrc"), "registry=https://user.example/npm/\n");
  expect(resolveNpmRegistry({ env })).toBe("https://user.example/npm/");
});

test("空 env 不遮蔽 user npmrc，非法 user registry 继续使用 global", () => {
  env.npm_config_registry = "  ";
  fs.writeFileSync(join(isolation.home, ".npmrc"), "registry=https://user.example\n");
  expect(resolveNpmRegistry({ env })).toBe("https://user.example/");
  fs.writeFileSync(env.npm_config_globalconfig!, "registry=https://global.example\n");
  fs.writeFileSync(join(isolation.home, ".npmrc"), "registry=invalid\n");
  expect(resolveNpmRegistry({ env })).toBe("https://global.example/");
});

test("env 与 user 都非法时回落 global，三层都非法时回落官方", () => {
  env.npm_config_registry = "not-a-url";
  fs.writeFileSync(join(isolation.home, ".npmrc"), "registry=also-invalid\n");
  fs.writeFileSync(env.npm_config_globalconfig!, "registry=https://global.example\n");
  expect(resolveNpmRegistry({ env })).toBe("https://global.example/");
  fs.writeFileSync(env.npm_config_globalconfig!, "registry=still-invalid\n");
  expect(resolveNpmRegistry({ env })).toBe(DEFAULT_NPM_REGISTRY_BASE);
});

test("不读取项目 .npmrc、产品专属 env、scope 或 section 配置", () => {
  const project = join(isolation.home, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(join(project, ".npmrc"), "registry=https://project.example\n");
  fs.writeFileSync(
    join(isolation.home, ".npmrc"),
    "@scope:registry=https://scope.example\n[section]\nregistry=https://section.example\n",
  );
  env.BAILIAN_NPM_REGISTRY = "https://product.example";
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
  expect(resolveNpmRegistry({ env })).toBe(DEFAULT_NPM_REGISTRY_BASE);
  expect(cwd).not.toHaveBeenCalled();
});

test("npmrc 仅接受小写键名，section 之后的顶层键不再读取", () => {
  fs.writeFileSync(env.npm_config_globalconfig!, "registry=https://global.example/npm/\n");
  fs.writeFileSync(
    join(isolation.home, ".npmrc"),
    "Registry=https://cased.example/npm\n[other]\nregistry=https://section.example\n",
  );
  // Uppercase Registry= is ignored (npm 11+); keys after a section are ignored too.
  expect(resolveNpmRegistry({ env })).toBe("https://global.example/npm/");
  fs.writeFileSync(
    join(isolation.home, ".npmrc"),
    "registry=https://user.example/npm\n[other]\nregistry=https://section.example\n",
  );
  expect(resolveNpmRegistry({ env })).toBe("https://user.example/npm/");
});

test("npmrc 支持 ${VAR?} 可选插值，缺变量时得到空串并视为非法后继续下一层", () => {
  fs.writeFileSync(env.npm_config_globalconfig!, "registry=https://global.example\n");
  fs.writeFileSync(join(isolation.home, ".npmrc"), "registry=https://${MISSING_HOST?}\n");
  expect(resolveNpmRegistry({ env })).toBe("https://global.example/");
  env.MIRROR_HOST = "registry.npmmirror.com";
  fs.writeFileSync(join(isolation.home, ".npmrc"), "registry=https://${MIRROR_HOST?}\n");
  expect(resolveNpmRegistry({ env })).toBe("https://registry.npmmirror.com/");
});

test("env registry 支持 ${VAR} / ${VAR?} 插值，未展开占位符继续下一层", () => {
  env.MIRROR_HOST = "registry.npmmirror.com";
  env.npm_config_registry = "https://${MIRROR_HOST}/npm///";
  expect(resolveNpmRegistry({ env })).toBe("https://registry.npmmirror.com/npm/");

  env.npm_config_registry = "https://${MISSING_HOST}/npm";
  fs.writeFileSync(join(isolation.home, ".npmrc"), "registry=https://user.example\n");
  expect(resolveNpmRegistry({ env })).toBe("https://user.example/");

  env.npm_config_registry = "https://${MISSING_HOST?}";
  expect(resolveNpmRegistry({ env })).toBe("https://user.example/");
  env.npm_config_registry = "https://${MIRROR_HOST?}/npm";
  expect(resolveNpmRegistry({ env })).toBe("https://registry.npmmirror.com/npm/");
});

test("发现 URL 与安装提示共用 resolver base，scoped 包名只编码第一个斜杠", () => {
  env.npm_config_registry = "https://registry.npmmirror.com/npm";
  expect(encodeNpmPackageName("bailian-cli")).toBe("bailian-cli");
  expect(encodeNpmPackageName("@scope/cli")).toBe("@scope%2fcli");
  expect(npmRegistryRequestUrl("bailian-cli", "latest", resolveNpmRegistry({ env }))).toBe(
    "https://registry.npmmirror.com/npm/bailian-cli/latest",
  );
  expect(npmRegistryRequestUrl("@scope/cli", "packument", resolveNpmRegistry({ env }))).toBe(
    "https://registry.npmmirror.com/npm/@scope%2fcli",
  );
  expect(npmGlobalInstallCommand("bailian-cli", "1.2.3", resolveNpmRegistry({ env }))).toBe(
    'npm install -g bailian-cli@1.2.3 --registry="https://registry.npmmirror.com/npm/"',
  );
});

test("不可读 user npmrc 降级 global，所有文件不可读时回落官方", () => {
  const read = vi.mocked(fs.readFileSync).mockImplementation((file) => {
    if (String(file) === env.npm_config_globalconfig) return "registry=https://global.example\n";
    throw Object.assign(new Error("不可读"), { code: "EACCES" });
  });
  expect(resolveNpmRegistry({ env })).toBe("https://global.example/");
  read.mockImplementation(() => {
    throw new Error("不可读");
  });
  expect(resolveNpmRegistry({ env })).toBe(DEFAULT_NPM_REGISTRY_BASE);
});

test.each(["env", "user"])("global npmrc 默认路径跟随 %s prefix", (source) => {
  delete env.npm_config_globalconfig;
  const prefix = join(isolation.home, "npm-prefix");
  fs.mkdirSync(join(prefix, "etc"), { recursive: true });
  fs.writeFileSync(join(prefix, "etc", "npmrc"), "registry=https://prefix.example\n");
  if (source === "env") env.npm_config_prefix = prefix;
  else fs.writeFileSync(join(isolation.home, ".npmrc"), `prefix=${prefix}\n`);
  expect(resolveNpmRegistry({ env })).toBe("https://prefix.example/");
});

test("user npmrc 可指定 globalconfig 路径", () => {
  delete env.npm_config_globalconfig;
  fs.writeFileSync(join(isolation.home, ".npmrc"), "globalconfig=${HOME}/other.npmrc\n");
  fs.writeFileSync(join(isolation.home, "other.npmrc"), "registry=https://other.example\n");
  expect(resolveNpmRegistry({ env })).toBe("https://other.example/");
});

test.each([
  ["linux", "/opt/node/bin/node", "/opt/node/etc/npmrc"],
  ["win32", "C:\\node\\node.exe", "C:\\node\\etc\\npmrc"],
] as const)("%s 默认 globalconfig 从 Node 安装前缀推导", (platform, execPath, globalFile) => {
  delete env.npm_config_globalconfig;
  const read = vi.mocked(fs.readFileSync).mockImplementation((file) => {
    if (String(file) === globalFile) return "registry=https://platform.example\n";
    throw new Error("没有文件");
  });
  expect(resolveNpmRegistry({ env, execPath, platform })).toBe("https://platform.example/");
  expect(read).toHaveBeenCalledWith(globalFile, "utf8");
});
