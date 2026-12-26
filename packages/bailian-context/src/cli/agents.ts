import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  lstatSync,
  realpathSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { isDeepStrictEqual } from "node:util";
import { Catalog, digest } from "../v3/store.ts";
export { policy } from "../v3/host-policy.ts";
import { PCTX_SKILL_MD } from "./connectors.ts";
import { diagnostics } from "./codex-transcript.ts";

export const hosts = ["codex", "claude", "cursor", "qoder", "antigravity"];
export function canonical(raw: string) {
  const host = raw === "agy" ? "antigravity" : raw === "claude-code" ? "claude" : raw;
  if (!hosts.includes(host)) throw Error("Unknown host / 宿主无效");
  return host;
}
function root(host: string) {
  const custom =
    host === "codex"
      ? process.env.CODEX_HOME
      : host === "claude"
        ? process.env.CLAUDE_CONFIG_DIR
        : undefined;
  return custom
    ? resolve(custom)
    : join(homedir(), host === "antigravity" ? ".gemini/config" : "." + host);
}
export type Install = {
  token: string;
  dir: string;
  home: string;
  ownSkill?: boolean;
  ownMcp?: boolean;
  transcriptRoot?: string;
};
export function mcp(home: string, host?: string, token?: string) {
  return {
    command: "pctx",
    args: [
      "mcp-stdio",
      "--home",
      home,
      ...(host && token ? ["--host", host, "--binding", token] : []),
    ],
  };
}
type Data = Record<string, unknown>;
function object(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Invalid config / 配置格式错误");
  return value as Data;
}
function replace(file: string, body: string | undefined) {
  if (body === undefined) {
    unlinkSync(file);
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID();
  try {
    writeFileSync(tmp, body, { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
class Plan {
  changes = new Map<string, { before?: string; after?: string }>();
  edit(file: string, patch: (before?: string) => string | undefined) {
    for (let parent = file; dirname(parent) !== parent; parent = dirname(parent))
      if (
        !(process.platform === "darwin" && ["/tmp", "/var"].includes(parent)) &&
        lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()
      )
        throw Error("Symlink / 符号链接 " + parent);
    const before = existsSync(file) ? readFileSync(file, "utf8") : undefined;
    const after = patch(before);
    if (before !== after) this.changes.set(file, { before, after });
  }
  skill(dir: string, remove = false, owned = false) {
    this.edit(join(dir, "bailian-context", "SKILL.md"), (before) => {
      const previous =
        owned &&
        before !== undefined &&
        [
          "38faba06fc7e11a67c51647b6c6143ed2b4210b6464a6eaa9f0de2544fb16044",
          "c0547ce8f5a6d789302733c3ca392907a8cd28c6a3009d1687f533cc5b4dfa0f",
          "876c878aba90d726065e4b469e54b6b345cdfe3df63dea8b92ac7c30f49752ee",
          "40a0c3e31a635ab12ef3f160c244eb242d53b64fff39cc44af398dffbe53f837",
          "234e91cb381a728ac6605ebce266b8eb7ebfe5465ab6758532e9e74eda5a3b19",
          "1d233b615e008927386fc0e6ae53185ee44b5615b663df3223902d961a6098d7",
        ].includes(digest(before));
      if (before !== undefined && before !== PCTX_SKILL_MD && !previous) {
        if (remove) return before;
        throw Error("Existing skill / 已有同名 Skill");
      }
      return remove ? undefined : PCTX_SKILL_MD;
    });
  }
  json(file: string, patch: (config: Data) => void) {
    this.edit(file, (before) => {
      const data = before === undefined ? {} : object(JSON.parse(before));
      const original = JSON.stringify(data);
      patch(data);
      return JSON.stringify(data) === original ? before : JSON.stringify(data, null, 2) + "\n";
    });
  }
  apply(undo: (() => void)[]) {
    for (const [file, { before, after }] of this.changes) {
      if ((existsSync(file) ? readFileSync(file, "utf8") : undefined) !== before)
        throw Error("Concurrent edit / 配置已变化");
      replace(file, after);
      undo.unshift(() => replace(file, before));
    }
  }
}
export function sharedSkill(dir: string) {
  const plan = new Plan();
  plan.skill(resolve(dir));
  plan.apply([]);
  return [...plan.changes.keys()];
}
function configure(plan: Plan, host: string, install: Install, remove: boolean) {
  const { dir, token, home } = install;
  const cursor = host === "cursor",
    agy = host === "antigravity";
  if (!remove || install.ownSkill) {
    const before = plan.changes.size;
    plan.skill(join(dir, "skills"), remove, install.ownSkill);
    if (plan.changes.size !== before) install.ownSkill = true;
  }
  if (host === "codex") {
    plan.edit(join(dir, "config.toml"), (before) => {
      const block =
        "\n# pctx " +
        token +
        '\n[mcp_servers.pctx_managed]\ncommand = "pctx"\nargs = ' +
        JSON.stringify(mcp(home, host, token).args) +
        "\n";
      if (remove) return before?.replace(block, "");
      if (before?.includes(block)) return before;
      if (before?.includes("pctx_managed")) throw Error("MCP conflict / MCP 同名冲突");
      return (before ?? "") + block;
    });
  } else
    plan.json(
      host === "claude"
        ? join(homedir(), ".claude.json")
        : join(dir, agy ? "mcp_config.json" : "mcp.json"),
      (data) => {
        if (remove && (!install.ownMcp || !data.mcpServers)) return;
        const servers = object((data.mcpServers ??= {}));
        const entry = mcp(home, host, token);
        if (isDeepStrictEqual(servers["pctx-managed"], entry)) {
          if (remove) delete servers["pctx-managed"];
        } else if (!remove) {
          if ("pctx-managed" in servers) throw Error("MCP conflict / MCP 同名冲突");
          servers["pctx-managed"] = entry;
          install.ownMcp = true;
        }
      },
    );
  plan.json(
    join(dir, ["claude", "qoder"].includes(host) ? "settings.json" : "hooks.json"),
    (data) => {
      if (cursor && !remove) {
        if (data.version !== undefined && data.version !== 1)
          throw Error("Unsupported Cursor hooks version / 版本不支持");
        data.version = 1;
      }
      const key = agy ? "pctx-" + token : "hooks";
      if (remove && !data[key]) return;
      const hooks = object((data[key] ??= {}));
      if (agy && !remove) hooks.enabled = true;
      const events = cursor
        ? ["sessionStart", "beforeSubmitPrompt", "afterAgentResponse", "afterFileEdit", "stop"]
        : agy
          ? ["SessionStart", "PreInvocation", "PostToolUse", "Stop"]
          : ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"];
      for (const event of events) {
        const command =
          "pctx hook agent --host " +
          host +
          " --binding " +
          token +
          " --event " +
          event +
          " --store " +
          Buffer.from(home).toString("base64url");
        const action = { type: "command", command };
        const entry = cursor
          ? { command }
          : agy && event !== "PostToolUse"
            ? action
            : {
                ...(event === "PostToolUse"
                  ? {
                      matcher:
                        host === "codex" ? "apply_patch" : agy ? ".*" : "Write|Edit|MultiEdit",
                    }
                  : {}),
                hooks: [action],
              };
        const list = hooks[event] ?? [];
        if (!Array.isArray(list)) throw Error("Invalid hook / Hook 配置无效");
        const index = list.findIndex((item) => isDeepStrictEqual(item, entry));
        if (remove && index >= 0) list.splice(index, 1);
        if (!remove && index < 0) list.push(entry);
        if (list.length) hooks[event] = list;
        else delete hooks[event];
      }
      if (agy && remove && Object.keys(hooks).every((name) => name === "enabled")) delete data[key];
    },
  );
}
export function manage(
  store: Catalog,
  home: string,
  action: string,
  targets: string[],
  transcriptRoot?: string,
) {
  if (
    transcriptRoot !== undefined &&
    (action !== "connect" ||
      targets.length !== 1 ||
      !["codex", "claude", "qoder"].includes(targets[0]) ||
      !transcriptRoot ||
      !lstatSync(transcriptRoot).isDirectory())
  )
    throw Error("Choose a dedicated transcript directory / 请指定单个支持转录的宿主和独立目录");
  const undo: (() => void)[] = [];
  try {
    return store.atomic(() => {
      const plan = new Plan();
      const result = targets.map((raw) => {
        const host = canonical(raw);
        const prior = store.get<Install>("hostInstall", host);
        const detected = existsSync(root(host));
        if (!prior && action !== "connect")
          return { host, detected, status: "未配置 / disconnected" };
        const install: Install = prior ?? { token: randomUUID(), dir: root(host), home };
        if (transcriptRoot) {
          const approved = realpathSync(transcriptRoot);
          if (
            approved === dirname(approved) ||
            approved === realpathSync(homedir()) ||
            approved === realpathSync(home)
          )
            throw Error("Unsafe transcript root / 禁止授权整个用户目录或数据目录");
          if (install.transcriptRoot !== approved) {
            install.transcriptRoot = approved;
            store.put("hostGeneration", host, randomUUID());
            store.drop("hostHealth", host);
          }
        }
        const remove = action === "disconnect";
        const count = plan.changes.size;
        try {
          configure(plan, host, install, remove);
        } catch (error) {
          if (action === "doctor" || action === "list")
            return { host, detected, status: "异常 / error" };
          throw error;
        }
        const changed = count !== plan.changes.size;
        if (remove) {
          store.drop("hostInstall", host);
          store.put("legacyDenied", host, true);
        } else if (action === "connect" || action === "repair") {
          store.put("hostInstall", host, install);
          if (changed) store.drop("hostHealth", host);
        }
        const health = store.get<string>("hostHealth", host);
        const details =
          host === "codex" && ["doctor", "list"].includes(action)
            ? diagnostics(store, install.token)
            : undefined;
        return {
          diagnostics: details,
          host,
          detected,
          status: remove
            ? "已断开 / disconnected"
            : changed
              ? ["doctor", "list"].includes(action)
                ? "异常 / drift"
                : "已配置，待重启 / restart"
              : details?.unresolved && !health?.includes("unavailable")
                ? "存在未恢复的转录异常 / unresolved transcript"
                : (health ?? "已配置，未验证 / unverified"),
        };
      });
      if (["connect", "disconnect", "repair"].includes(action)) plan.apply(undo);
      return result;
    });
  } catch (error) {
    for (const restore of undo) restore();
    throw error;
  }
}
export async function choose() {
  const detected = hosts.filter((host) => existsSync(root(host)));
  if (!process.stdin.isTTY || !process.stdout.isTTY) return [];
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (
      await prompt.question(
        "Detected / 检测到 " +
          detected.join(", ") +
          "\nNew messages only. Auto archive may upload originals. 仅采集接入后新增内容，自动归档可能向百炼上传对话和文档原件。\nall 全部检测项 / " +
          hosts.join(",") +
          " 多选 / Enter 稍后 > ",
      )
    ).trim();
    return !answer
      ? []
      : answer === "all"
        ? detected
        : [...new Set(answer.split(/[,，\s]+/u).map(canonical))];
  } finally {
    prompt.close();
  }
}
