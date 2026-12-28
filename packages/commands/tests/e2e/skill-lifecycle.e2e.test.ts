import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import * as core from "bailian-cli-core";
import { httpTransport } from "bailian-cli-core";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { buildTarBr } from "../../../core/tests/helpers/skill-archive.ts";
import { createZip } from "../../src/commands/managed-agent/session-debug.ts";
import { runCommandInProcess } from "./helpers.ts";
import { SKILL_ROUTES } from "./topic-routes.ts";

const id = "skill_document";
const origin = "https://catalog.example.test";
const registry = "https://registry.example.test";
const collection = "/api/v1/skills";
// Simulate only the agent paths held open during rollback.
const blockedRemovals = vi.hoisted(() => new Set<string>());
const blockedRestores = vi.hoisted(() => new Set<string>());
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    rmSync(...args: Parameters<typeof actual.rmSync>) {
      const [path] = args;
      if (typeof path === "string" && blockedRemovals.has(path))
        throw new Error("fixture path in use");
      actual.rmSync(...args);
    },
    renameSync(...args: Parameters<typeof actual.renameSync>) {
      const [, destination] = args;
      if (typeof destination === "string" && blockedRestores.has(destination))
        throw new Error(`fixture restore failed: ${destination}`);
      actual.renameSync(...args);
    },
  };
});
const temporary: string[] = [];
afterEach(() => {
  blockedRemovals.clear();
  blockedRestores.clear();
  vi.restoreAllMocks();
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function ossSkillMd(name: string) {
  return `---\nname: ${name}\ndescription: Public fixture\n---\n`;
}

function fixture(workspaceId?: string) {
  const apiOrigin = workspaceId ? `https://${workspaceId}.cn-beijing.maas.aliyuncs.com` : origin;
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-skill-lifecycle-")));
  temporary.push(home);
  const project = join(home, "project");
  mkdirSync(project);
  const state = {
    latest: "1.0",
    cloudCodes: [id],
    expire: false,
    malformed: false,
    manifest: undefined as string | undefined,
    ossNames: ["reader"],
    ossHash: undefined as string | undefined,
    ossRemoteId: undefined as string | undefined,
    onOssDownload: undefined as (() => void) | undefined,
    active: new Set<string>(["ready"]),
  };
  function publishOssRevision(installed: string) {
    const revision = join(home, "new-revision");
    mkdirSync(revision);
    writeFileSync(join(revision, "SKILL.md"), readFileSync(join(installed, "SKILL.md")));
    state.manifest = "{}";
    writeFileSync(join(revision, "mcp-config.json"), state.manifest);
    state.ossHash = core.computeDirContentHash(revision);
  }
  const requests: string[] = [];
  const env = {
    HOME: home,
    USERPROFILE: home,
    BAILIAN_CONFIG_DIR: join(home, "config"),
    DASHSCOPE_OUTPUT: "",
    DASHSCOPE_API_KEY: "fixture-key",
    DASHSCOPE_BASE_URL: workspaceId ? "" : origin,
    BAILIAN_WORKSPACE_ID: workspaceId ?? "",
    BAILIAN_SKILL_REGISTRY_URL: registry,
    NODE_OPTIONS: "",
    NODE_USE_ENV_PROXY: "",
    HTTP_PROXY: "",
    HTTPS_PROXY: "",
    ALL_PROXY: "",
    NO_PROXY: "",
    http_proxy: "",
    https_proxy: "",
    all_proxy: "",
    no_proxy: "",
  };
  const invoke = (args: string[], config = {}) =>
    runCommandInProcess(SKILL_ROUTES, ["skill", ...args], { ...env, ...config }, { cwd: project });
  const run = (args: string[], config = {}) => invoke([...args, "--output", "json"], config);
  const ok = (data: unknown) =>
    Response.json({ success: true, data, request_id: "fixture-request" });
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    requests.push(url.pathname);
    if (url.pathname.startsWith("/api/v1/mcp/servers/")) {
      expect(url.origin).toBe(apiOrigin);
      expect(request.headers.get("Authorization")).toBe("Bearer fixture-key");
      const [code, action] = url.pathname.slice("/api/v1/mcp/servers/".length).split("/");
      expect(request.method).toBe(action ? "POST" : "GET");
      if (action) {
        expect(action).toBe(code === "custom" ? "enable" : "activate");
        state.active.add(code!);
      }
      return ok({
        mcp_code: code,
        ...(code === "market-finance" && {
          billing: { mode: "per_call", unit_price: "0.01", free_quota: 0 },
        }),
        type: code === "custom" ? "CUSTOMER" : "OFFICIAL",
        server_status: state.active.has(code!) ? "ACTIVATED" : "INACTIVE",
        requires_manual_setup: code === "manual",
      });
    }
    expect(request.method).toBe("GET");
    if (url.origin === registry) {
      expect(url.search).toBe("");
      expect(request.body).toBeNull();
      expect(request.headers.has("Authorization")).toBe(false);
      const name = state.ossNames.find(
        (candidate) => url.pathname === `/${candidate}/skill.tar.br`,
      );
      if (name) {
        state.onOssDownload?.();
        const files = {
          "SKILL.md": ossSkillMd(name),
          ...(state.manifest !== undefined && { "mcp-config.json": state.manifest }),
        };
        return new Response(Buffer.from(await buildTarBr(files)));
      }
      expect(url.pathname).toBe("/index.json");
      return Response.json({
        skills: Object.fromEntries(
          state.ossNames.map((name) => [
            name,
            {
              description: `Public ${name}`,
              contentHash: state.ossHash,
              remoteId: state.ossRemoteId,
            },
          ]),
        ),
      });
    }
    if (url.hostname === "download.example.test") {
      expect(request.headers.has("Authorization")).toBe(false);
      if (state.expire) {
        state.expire = false;
        return new Response("expired", { status: 403 });
      }
      const version = url.pathname.slice(1);
      const path = version === "1.0" ? "wrapped/SKILL.md" : "SKILL.md";
      const archive = createZip([
        {
          name: state.malformed ? "other.md" : path,
          content: Buffer.from("---\nname: reader\ndescription: Reader fixture\n---\n" + version),
        },
        ...(state.manifest !== undefined
          ? [
              {
                name: path.replace("SKILL.md", "mcp-config.json"),
                content: Buffer.from(state.manifest),
              },
            ]
          : []),
      ]);
      return new Response(Buffer.from(archive));
    }
    expect(url.origin).toBe(apiOrigin);
    expect(request.headers.get("Authorization")).toBe("Bearer fixture-key");
    const skill = {
      id,
      source: "official",
      status: "active",
      latest_version: state.latest,
      display_name: "Document reader",
    };
    if (url.pathname === collection)
      return ok({
        items: state.cloudCodes.map((code) => ({ ...skill, id: code })),
        page_no: 1,
        page_size: 100,
        total: state.cloudCodes.length,
      });
    if (url.pathname === collection + "/" + id) return ok(skill);
    if (url.pathname.startsWith(collection + "/" + id + "/versions/")) {
      const [version, content] = url.pathname
        .slice((collection + "/" + id + "/versions/").length)
        .split("/");
      return ok({
        skill_id: id,
        version,
        status: "active",
        ...(content && { file_url: "https://download.example.test/" + version }),
      });
    }
    return Response.json(
      { success: false, error_msg: "Unknown skill", error_code: "NOT_FOUND" },
      { status: 404 },
    );
  });
  return { home, project, state, run, invoke, requests, publishOssRevision };
}

const cursor = ["--agent", "cursor", "--scope", "project"];
const claude = ["--agent", "claude-code", "--scope", "project"];
test("ambiguous lifecycle selectors fail before authentication, requests or writes", async () => {
  const { home, requests, run } = fixture();
  const noKey = { DASHSCOPE_API_KEY: "" };
  for (const command of ["add", "update", "remove", "list"]) {
    const result = await run([command, "--name", "reader", "--code", id], noKey);
    expect(result.exitCode, result.stderr).toBe(2);
  }
  for (const args of [
    ["add", "--code", id, "--all"],
    ["update", "--name", "reader", "--all"],
    ["update", "--code", ""],
    ["add", "--name", "reader,"],
    ["list", "--name", "reader", "--source", "store"],
    ["list", "--code", id, "--source", "oss"],
    ["add", "--source", "store", "--all"],
    ["update", "--code", id, "--all"],
    ["add", "--source", "oss", "--code", id],
    ["update", "--source", "store", "--name", "reader"],
    ["remove", "--source", "oss", "--code", id],
  ]) {
    const result = await run(args, noKey);
    expect(result.exitCode, result.stderr).toBe(2);
  }
  expect(requests).toEqual([]);
  expect(existsSync(join(home, "config", "skills"))).toBe(false);
});

test("skill add links detected QwenWork and removes only the managed link", async () => {
  const { home, run } = fixture();
  const local = join(home, ".qwenworkcn", "skills", "reader");
  mkdirSync(join(home, ".qwenworkcn"));
  const preview = await run(["add", "--name", "reader", "--dry-run"]);
  expect(JSON.parse(preview.stdout).skills[0].links).toMatchObject([
    { agent: "qwenwork", path: local },
  ]);
  expect(existsSync(local)).toBe(false);
  const added = await run(["add", "--name", "reader"]);
  expect(added.exitCode, added.stderr).toBe(0);
  expect(realpathSync(local)).toBe(join(home, "config", "skills", "reader"));
  expect((await run(["remove", "--name", "reader"])).exitCode).toBe(0);
  expect(lstatSync(local, { throwIfNoEntry: false })).toBeUndefined();
});

test("explicit QwenWork add targets its user directory without touching Qwen Code", async () => {
  const { home, run } = fixture();
  mkdirSync(join(home, ".qwen"));
  const added = await run(["add", "--name", "reader", "--agent", "qwenwork"]);
  expect(added.exitCode, added.stderr).toBe(0);
  const local = join(home, ".qwenworkcn", "skills", "reader");
  expect(readFileSync(join(local, "SKILL.md"), "utf8")).toContain("Public fixture");
  expect(existsSync(join(home, ".qwen", "skills"))).toBe(false);
});

test("explicit QwenWork conflicts stay visible while --agent all installs elsewhere", async () => {
  const { home, run } = fixture();
  const local = join(home, ".qwenworkcn", "skills", "reader");
  mkdirSync(local, { recursive: true });
  mkdirSync(join(home, ".qoder"));
  writeFileSync(join(local, "SKILL.md"), "local");
  const add = ["add", "--name", "reader", "--agent"];
  const targeted = await run([...add, "qwenwork"]);
  expect(targeted.exitCode).toBe(1);
  expect(JSON.parse(targeted.stdout).results[0].reason).toBe("UNTRACKED_CONFLICT");
  const all = await run([...add, "all"]);
  expect(all.exitCode, all.stderr).toBe(0);
  expect(all.stderr).toContain("QWENWORK_SKILL_PRESERVED");
  expect(readFileSync(join(local, "SKILL.md"), "utf8")).toBe("local");
  expect(readFileSync(join(home, ".qoder", "skills", "reader", "SKILL.md"), "utf8")).toContain(
    "Public fixture",
  );
});

test("standalone QwenWork skills are preserved without blocking other agents", async () => {
  const { home, state, run } = fixture();
  const name = "bailian-demo";
  state.ossNames = [name];
  const local = join(home, ".qwenworkcn", "skills", name);
  const other = join(home, ".qoder", "skills", name);
  mkdirSync(local, { recursive: true });
  mkdirSync(join(home, ".qoder"));
  writeFileSync(join(local, "SKILL.md"), "local");
  for (const args of [["add", "--name", name], ["update", "--source", "oss"], ["init"]]) {
    const result = await run(args);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain("QWENWORK_SKILL_PRESERVED");
    expect(readFileSync(join(local, "SKILL.md"), "utf8")).toBe("local");
    expect(readFileSync(join(other, "SKILL.md"), "utf8")).toContain("Public fixture");
  }
  const removed = await run(["remove", "--name", name]);
  expect(removed.exitCode, removed.stderr).toBe(0);
  expect(readFileSync(join(local, "SKILL.md"), "utf8")).toBe("local");
});

test("bare add --all installs only public packages without cloud credentials", async () => {
  const { home, state, requests, run } = fixture();
  state.ossNames = ["reader", id];
  const result = await run(["add", "--all"], { DASHSCOPE_API_KEY: "", DASHSCOPE_BASE_URL: "" });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).summary).toMatchObject({ succeeded: 2, failed: 0 });
  expect(requests.sort()).toEqual(["/index.json", "/reader/skill.tar.br", `/${id}/skill.tar.br`]);
  for (const name of state.ossNames)
    expect(readFileSync(join(home, "config", "skills", name, "SKILL.md"), "utf8")).toContain(
      "Public fixture",
    );
});

test("update --all defaults to a table and respects flag, environment and Profile output", async () => {
  const { home, invoke, publishOssRevision } = fixture();
  const installed = join(home, "config", "skills", "reader");
  const added = await invoke(["add", "--name", "reader", "--with-mcp", "false"]);
  expect(added.exitCode, added.stderr).toBe(0);
  expect(JSON.parse(added.stdout).summary.succeeded).toBe(1);
  publishOssRevision(installed);
  const args = ["update", "--all", "--dry-run"];
  const preview = await invoke(args);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(preview.stdout).toMatch(/^NAME\s+STATUS\s+DETAIL\s+reader\s+update\s+-\s*$/);
  const explicit = await invoke([...args, "--output", "json"]);
  const report = JSON.parse(explicit.stdout);
  expect(report.skills).toMatchObject([{ name: "reader", status: "update", agent_results: [] }]);
  expect(JSON.parse((await invoke(args, { DASHSCOPE_OUTPUT: "json" })).stdout)).toEqual(report);
  writeFileSync(join(home, "config", "config.json"), JSON.stringify({ output: "json" }));
  expect(JSON.parse((await invoke(args)).stdout)).toEqual(report);
  expect((await invoke([...args, "--output", "text"])).stdout).toBe(preview.stdout);
  expect(existsSync(join(installed, "mcp-config.json"))).toBe(false);
});

test("default and --all update both sources for same-name installs in one report", async () => {
  const { home, state, run, invoke, requests, publishOssRevision } = fixture("ws-mixed");
  const noKey = { DASHSCOPE_API_KEY: "" };
  const empty = await run(["update"], noKey);
  expect(empty.exitCode, empty.stderr).toBe(0);
  expect(JSON.parse(empty.stdout).results).toEqual([]);
  expect(requests).toEqual([]);

  const store = join(home, ".cursor", "skills", "reader");
  const oss = join(home, ".qoder", "skills", "reader");
  const lock = join(home, "config", "skills", "skill-lock.json");
  for (const selector of [
    ["--code", id, "--agent", "cursor"],
    ["--name", "reader", "--agent", "qoder"],
  ]) {
    const added = await run(["add", ...selector, "--with-mcp", "false"]);
    expect(added.exitCode, added.stderr).toBe(0);
  }
  state.latest = "2.0";
  state.ossRemoteId = id;
  publishOssRevision(oss);
  const original = readFileSync(lock);
  requests.length = 0;
  const missingKey = await run(["update", "--all"], noKey);
  expect(missingKey.exitCode, missingKey.stderr).toBe(3);
  expect(requests).toEqual([]);
  expect(readFileSync(lock)).toEqual(original);
  const filtered = await run(["update", "--agent", "qoder", "--dry-run"], noKey);
  expect(filtered.exitCode, filtered.stderr).toBe(0);
  expect(JSON.parse(filtered.stdout).results).toMatchObject([{ source: "oss", agent: "qoder" }]);
  expect(requests.splice(0)).toEqual(["/index.json"]);
  const detail = `${collection}/${id}`;
  const version = `${detail}/versions/2.0`;
  const preview = await run(["update", "--all", "--dry-run", "--diff"]);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(JSON.parse(preview.stdout)).toMatchObject({
    dry_run: true,
    summary: { succeeded: 2, failed: 0, noop: 0 },
    results: [
      { code: id, source: "store", installed_path: store, diff: { download_required: true } },
      { code: "reader", source: "oss", installed_path: oss, diff: { download_required: true } },
    ],
  });
  expect(requests.splice(0)).toEqual([detail, version, "/index.json"]);
  expect(readFileSync(lock)).toEqual(original);
  const updated = await run(["update"]);
  expect(updated.exitCode, updated.stderr).toBe(0);
  expect(JSON.parse(updated.stdout)).toMatchObject({
    summary: { succeeded: 2, failed: 0, noop: 0 },
    skills: [
      { name: id, source: "store", agent: "cursor", reason: "UPDATED" },
      { name: "reader", source: "oss", agent: "qoder", reason: "UPDATED" },
    ],
  });
  expect(requests.splice(0)).toEqual([
    detail,
    version,
    version + "/content",
    "/2.0",
    "/index.json",
    "/reader/skill.tar.br",
  ]);
  expect(readFileSync(join(store, "SKILL.md"), "utf8")).toContain("2.0");
  expect(core.computeDirContentHash(oss)).toBe(state.ossHash);
  const current = await invoke(["update", "--all"]);
  expect(current.exitCode, current.stderr).toBe(0);
  expect(current.stdout).toMatch(
    /\[store\][\s\S]*cursor\s+user\s+up-to-date[\s\S]*\[oss\][\s\S]*qoder\s+user\s+up-to-date/,
  );
  expect(current.stdout).toContain(store);
  expect(current.stdout).toContain(oss);
  expect(requests).toEqual([detail, version, "/index.json"]);
});

test("merged updates preserve legacy OSS links and report failures from either source", async () => {
  const { home, state, run, requests, publishOssRevision } = fixture("ws-mixed");
  const canonical = join(home, "config", "skills", "reader");
  const storeFile = join(home, ".cursor", "skills", "reader", "SKILL.md");
  const legacyPath = join(home, ".claude", "skills", "reader");
  mkdirSync(join(home, ".claude"));
  const legacy = await run(["add", "--name", "reader", "--with-mcp", "false"]);
  expect(legacy.exitCode, legacy.stderr).toBe(0);
  const cloud = await run(["add", "--code", id, "--agent", "cursor", "--with-mcp", "false"]);
  expect(cloud.exitCode, cloud.stderr).toBe(0);
  state.latest = "2.0";
  state.malformed = true;
  publishOssRevision(canonical);
  requests.length = 0;
  const scoped = await run(["update", "--agent", "cursor", "--dry-run"]);
  expect(scoped.exitCode, scoped.stderr).toBe(0);
  expect(JSON.parse(scoped.stdout).results).toMatchObject([{ source: "store", code: id }]);
  expect(requests.splice(0)).toEqual([`${collection}/${id}`, `${collection}/${id}/versions/2.0`]);
  const failedStore = await run(["update", "--all"]);
  expect(failedStore.exitCode, failedStore.stderr).toBe(1);
  expect(JSON.parse(failedStore.stdout)).toMatchObject({
    summary: { succeeded: 1, noop: 0, failed: 1 },
    results: [
      { source: "store", status: "failed", code: id },
      { source: "oss", reason: "UPDATED", agent_results: [{ installed_path: legacyPath }] },
    ],
  });
  expect(core.computeDirContentHash(canonical)).toBe(state.ossHash);
  expect(realpathSync(legacyPath)).toBe(canonical);
  expect(readFileSync(storeFile, "utf8")).toContain("1.0");

  state.malformed = false;
  vi.spyOn(core, "fetchSkillsIndex").mockRejectedValueOnce(new Error("index unavailable"));
  const failedOss = await run(["update"]);
  expect(failedOss.exitCode, failedOss.stderr).toBe(1);
  expect(JSON.parse(failedOss.stdout)).toMatchObject({
    summary: { succeeded: 1, noop: 0, failed: 1 },
    results: [
      { source: "store", reason: "UPDATED", code: id },
      { source: "oss", status: "failed", reason: "index unavailable" },
    ],
  });
  expect(readFileSync(storeFile, "utf8")).toContain("2.0");
  expect(realpathSync(legacyPath)).toBe(canonical);
});

test("bulk update shares one OSS index and preserves both symlinks and independent copies", async () => {
  const { home, state, run, requests, publishOssRevision } = fixture("ws-mixed");
  const canonical = join(home, "config", "skills", "reader");
  const linked = join(home, ".claude", "skills", "reader");
  const copy = join(home, ".qoder", "skills", "reader");
  mkdirSync(join(home, ".claude"));
  for (const selector of [
    ["--name", "reader"],
    ["--name", "reader", "--agent", "qoder"],
    ["--code", id, "--agent", "cursor"],
  ]) {
    const added = await run(["add", ...selector, "--with-mcp", "false"]);
    expect(added.exitCode, added.stderr).toBe(0);
  }
  const originalHash = core.computeDirContentHash(canonical);
  publishOssRevision(canonical);
  requests.length = 0;
  const updated = await run(["update"]);
  expect(updated.exitCode, updated.stderr).toBe(0);
  expect(JSON.parse(updated.stdout)).toMatchObject({
    summary: { succeeded: 2, noop: 1, failed: 0 },
    results: [
      { source: "store", agent: "cursor", reason: "UP_TO_DATE" },
      { source: "oss", installed_path: copy, reason: "UPDATED" },
      { source: "oss", installed_path: canonical, agent_results: [{ installed_path: linked }] },
    ],
  });
  expect(requests.filter((path) => path === "/index.json")).toHaveLength(1);
  expect(realpathSync(linked)).toBe(canonical);
  expect(lstatSync(copy).isSymbolicLink()).toBe(false);
  for (const path of [canonical, copy])
    expect(core.computeDirContentHash(path)).toBe(state.ossHash);

  // A subsequent --diff must compare against the shared directory, not an empty link.
  state.manifest = undefined;
  state.ossHash = originalHash;
  const diff = await run(["update", "--all", "--diff"]);
  expect(diff.exitCode, diff.stderr).toBe(0);
  expect(JSON.parse(diff.stdout).results).toContainEqual(
    expect.objectContaining({
      source: "oss",
      installed_path: linked,
      diff: { added: [], removed: ["mcp-config.json"], modified: [] },
    }),
  );
  expect(realpathSync(linked)).toBe(canonical);
  const current = await run(["update", "--name", "all"]);
  expect(current.exitCode, current.stderr).toBe(0);
  expect(JSON.parse(current.stdout).summary).toEqual({ succeeded: 0, noop: 2, failed: 0 });
});

test("international update refreshes only OSS installs and leaves same-name cloud skills removable offline", async () => {
  const { home, state, run, invoke, requests, publishOssRevision } = fixture();
  const publicSite = { DASHSCOPE_BASE_URL: core.REGIONS.intl, DASHSCOPE_API_KEY: "" };
  const workspace = {
    DASHSCOPE_BASE_URL: "https://ws-fixture.ap-southeast-1.maas.aliyuncs.com",
    BAILIAN_WORKSPACE_ID: "ws-fixture",
  };
  const installed = join(home, ".qoder", "skills", "reader");
  const cloudFile = join(home, ".cursor", "skills", "reader", "SKILL.md");
  const cloud = await run(["add", "--code", id, "--agent", "cursor"]);
  expect(cloud.exitCode, cloud.stderr).toBe(0);
  const original = readFileSync(cloudFile, "utf8");
  const cloudList = ["list", "--code", id, "--agent", "cursor"];
  const before = await run(cloudList);
  expect(before.exitCode, before.stderr).toBe(0);
  expect(JSON.parse(before.stdout).skills).toMatchObject([{ status: "installed" }]);
  const add = await run(["add", "--name", "reader", "--agent", "qoder"], publicSite);
  expect(add.exitCode, add.stderr).toBe(0);
  const previousHash = core.computeDirContentHash(installed);
  publishOssRevision(installed);
  state.latest = "1.1";
  requests.length = 0;
  const outdated = await run(["list", "--agent", "qoder"], publicSite);
  expect(outdated.exitCode, outdated.stderr).toBe(0);
  expect(JSON.parse(outdated.stdout).skills).toMatchObject([
    { name: "reader", source: "oss", status: "outdated", installed_path: installed },
  ]);
  expect(requests.splice(0)).toEqual(["/index.json"]);

  const preview = await run(["update", "--dry-run"], publicSite);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(JSON.parse(preview.stdout).results).toMatchObject([
    { code: "reader", source: "oss", agent: "qoder", reason: "UPDATED" },
  ]);
  expect(requests.splice(0)).toEqual(["/index.json"]);
  expect(core.computeDirContentHash(installed)).toBe(previousHash);

  const updated = await run(["update", "--all"], workspace);
  expect(updated.exitCode, updated.stderr).toBe(0);
  expect(JSON.parse(updated.stdout).summary).toEqual({ succeeded: 1, failed: 0, noop: 0 });
  expect(requests.splice(0)).toEqual(["/index.json", "/reader/skill.tar.br"]);
  expect(core.computeDirContentHash(installed)).toBe(state.ossHash);
  expect(readFileSync(cloudFile, "utf8")).toBe(original);
  const current = await invoke(["update"], workspace);
  expect(current.exitCode, current.stderr).toBe(0);
  expect(current.stdout).toMatch(/reader\s+qoder\s+user\s+up-to-date/);
  expect(current.stdout).toContain("UP_TO_DATE");
  expect(current.stdout).toContain(installed);
  expect(current.stderr).toContain("OSS");
  expect(requests.splice(0)).toEqual(["/index.json"]);
  const list = await run(["list", "--source", "oss", "--agent", "qoder"], workspace);
  expect(list.exitCode, list.stderr).toBe(0);
  expect(JSON.parse(list.stdout).skills).toMatchObject([
    { name: "reader", source: "oss", status: "installed", installed_path: installed },
  ]);
  expect(requests.splice(0)).toEqual(["/index.json"]);

  const removed = await run(["remove", "--code", id], publicSite);
  expect(removed.exitCode, removed.stderr).toBe(0);
  expect(requests).toEqual([]);
  expect(existsSync(cloudFile)).toBe(false);
  expect(core.computeDirContentHash(installed)).toBe(state.ossHash);
  const remaining = await run(cloudList);
  expect(remaining.exitCode, remaining.stderr).toBe(0);
  expect(JSON.parse(remaining.stdout).skills).toMatchObject([{ status: "not-installed" }]);
});

test("international cloud selectors cannot silently target an OSS package with the same name", async () => {
  const { home, state, requests, run } = fixture();
  state.ossNames = [id];
  const international = { DASHSCOPE_BASE_URL: core.REGIONS.intl, DASHSCOPE_API_KEY: "" };
  for (const args of [
    ["get", "--code", id],
    ["add", "--code", id],
    ["update", "--code", id],
    ["list", "--code", id],
    ["list", "--source", "store"],
    ["update", "--source", "store"],
  ]) {
    const result = await run(args, international);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stderr).toMatch(/oss/i);
    expect(result.stdout).toBe("");
  }
  expect(requests).toEqual([]);
  expect(existsSync(join(home, "config", "skills"))).toBe(false);
});

test("update --all applies a new OSS revision only to installed project skills", async () => {
  const { project, state, requests, run, publishOssRevision } = fixture();
  const noCloud = { DASHSCOPE_API_KEY: "", DASHSCOPE_BASE_URL: "", BAILIAN_WORKSPACE_ID: "" };
  state.ossNames = ["reader", "not-installed"];
  const add = await run(["add", "--name", "reader", ...cursor, "--with-mcp", "false"], noCloud);
  expect(add.exitCode, add.stderr).toBe(0);
  const root = join(project, ".cursor", "skills");
  const installed = join(root, "reader");
  publishOssRevision(installed);

  const list = await run(["list", "--name", "reader", ...cursor], noCloud);
  expect(list.exitCode, list.stderr).toBe(0);
  expect(JSON.parse(list.stderr).warning.details.update_command).toBe(
    "bl skill update --source oss --scope project",
  );
  requests.length = 0;
  const update = await run(["update", "--all", "--scope", "project"], noCloud);
  expect(update.exitCode, update.stderr).toBe(0);
  expect(JSON.parse(update.stdout).results).toMatchObject([
    { code: "reader", source: "oss", reason: "UPDATED", agent: "cursor", scope: "project" },
  ]);
  expect(requests).toEqual(["/index.json", "/reader/skill.tar.br"]);
  expect(core.computeDirContentHash(installed)).toBe(state.ossHash);
  expect(existsSync(join(root, "not-installed"))).toBe(false);
});

test("list selects and filters by public name or exact OpenAPI code", async () => {
  const { state, requests, run } = fixture();
  state.ossNames = ["reader", id];
  state.cloudCodes.push("other_code");
  const publicList = await run(["list", "--name", id], { DASHSCOPE_API_KEY: "" });
  expect(publicList.exitCode, publicList.stderr).toBe(0);
  expect(JSON.parse(publicList.stdout).skills).toMatchObject([{ name: id, source: "oss" }]);
  expect(requests.splice(0)).toEqual(["/index.json"]);
  const cloudList = await run(["list", "--code", id]);
  expect(cloudList.exitCode, cloudList.stderr).toBe(0);
  expect(JSON.parse(cloudList.stdout).skills).toMatchObject([{ skill_code: id, source: "store" }]);
  expect(requests).not.toContain("/index.json");
});

test("default list combines catalogs without merging installations with the same name and code", async () => {
  const { home, state, requests, invoke, run } = fixture("ws-list");
  const cloud = "https://ws-list.cn-beijing.maas.aliyuncs.com";
  state.ossRemoteId = id;
  state.ossHash = "new-index-hash";
  state.latest = "2.0";
  const cloudPath = join(home, ".cursor", "skills", "reader");
  const ossPath = join(home, ".qoder", "skills", "reader");
  for (const path of [cloudPath, ossPath]) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "SKILL.md"), "reader");
  }
  const root = join(home, "config", "skills");
  mkdirSync(root, { recursive: true });
  const common = {
    canonicalName: "reader",
    remoteId: id,
    installedVersion: "1.0",
    installedAt: "2026-01-01",
  };
  const skills = {
    cursor: {
      ...common,
      sourceType: "openapi",
      sourceLocation: cloud,
      agent: "cursor",
      installedPath: cloudPath,
    },
    qoder: {
      ...common,
      sourceType: "oss",
      sourceLocation: registry,
      agent: "qoder",
      installedPath: ossPath,
      contentHash: "new-index-hash",
    },
  };
  const lock = join(root, "skill-lock.json");
  const original = JSON.stringify({ version: 1, skills });
  writeFileSync(lock, original);
  const result = await invoke(["list"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).registries).toEqual({ store: cloud, oss: registry });
  expect(JSON.parse(result.stdout)).toMatchObject({
    registry: cloud,
    skills: [
      {
        name: "reader",
        skill_code: id,
        source: "store",
        agent: "cursor",
        installed_path: cloudPath,
        status: "outdated",
        latest_version: "2.0",
      },
      {
        name: "reader",
        skill_code: id,
        source: "oss",
        agent: "qoder",
        installed_path: ossPath,
        status: "installed",
        latest_version: null,
      },
    ],
  });
  expect(requests.splice(0).sort()).toEqual([collection, "/index.json"]);
  expect(JSON.parse(result.stderr).warning.details).toMatchObject({
    source: "store",
    update_command: "bl skill update --source store",
  });

  state.ossHash = "next-index-hash";
  const table = await invoke(["list", "--output", "text", "--status", "outdated"]);
  expect(table.exitCode, table.stderr).toBe(0);
  const normalized = table.stdout.replaceAll(cloudPath, "<CLOUD>").replaceAll(ossPath, "<OSS>");
  expect(
    normalized
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/)),
  ).toEqual([
    ["NAME", "SOURCE", "STATUS", "AGENT", "SCOPE", "VERSION", "PATH"],
    ["reader", "store", "outdated", "cursor", "user", "2.0", "<CLOUD>"],
    ["reader", "oss", "outdated", "qoder", "user", "-", "<OSS>"],
  ]);
  expect(table.stderr).toContain("bl skill update --source oss");
  expect(requests.splice(0).sort()).toEqual([collection, "/index.json"]);
  const filtered = await run(["list", "--agent", "qoder", "--status", "outdated"]);
  expect(filtered.exitCode, filtered.stderr).toBe(0);
  expect(JSON.parse(filtered.stdout).skills).toMatchObject([
    { name: "reader", source: "oss", agent: "qoder" },
  ]);
  expect(requests.splice(0).sort()).toEqual([collection, "/index.json"]);
  expect(readFileSync(lock, "utf8")).toBe(original);
});

test("combined list reports an untracked file once even when both catalogs contain its name", async () => {
  const { project, state, run } = fixture();
  state.cloudCodes = ["reader"];
  const path = join(project, ".cursor", "skills", "reader");
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "SKILL.md"), "handmade");
  const result = await run(["list", ...cursor]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).skills).toMatchObject([
    { name: "reader", source: "store", status: "not-installed", installed_path: null },
    { name: "reader", source: "local", status: "untracked", installed_path: path },
    { name: "reader", source: "oss", status: "not-installed", installed_path: null },
  ]);
});

test("name and code select separate sources for same-name installs, including legacy records", async () => {
  const { home, run, requests } = fixture();
  const root = join(home, "config", "skills");
  const localFile = join(root, "reader", "SKILL.md");
  const cloudFile = join(home, ".cursor", "skills", "reader", "SKILL.md");
  const missingOssPath = join(home, ".claude", "skills", "reader");
  mkdirSync(join(root, "reader"), { recursive: true });
  writeFileSync(localFile, "public copy");
  writeFileSync(
    join(root, "skill-lock.json"),
    JSON.stringify({
      version: 1,
      skills: { reader: { installedAt: "2026-01-01", links: [missingOssPath] } },
    }),
  );
  const noKey = { DASHSCOPE_API_KEY: "", DASHSCOPE_BASE_URL: "", BAILIAN_WORKSPACE_ID: "" };
  const unauthenticated = await run(["list"], noKey);
  expect(unauthenticated.exitCode, unauthenticated.stderr).toBe(3);
  expect(requests).toEqual([]);
  const ossList = await run(["list", "--source", "oss", "--status", "installed"], noKey);
  expect(ossList.exitCode, ossList.stderr).toBe(0);
  expect(JSON.parse(ossList.stdout).skills).toMatchObject([
    { name: "reader", source: "oss", status: "installed" },
  ]);
  expect(requests.splice(0)).toEqual(["/index.json"]);
  const combinedList = await run(["list"]);
  expect(combinedList.exitCode, combinedList.stderr).toBe(0);
  expect(JSON.parse(combinedList.stdout).skills).toMatchObject([
    { name: "reader", source: "oss", status: "installed", installed_path: join(root, "reader") },
    { name: "reader", source: "oss", status: "missing", installed_path: missingOssPath },
    { skill_code: id, source: "store", status: "not-installed" },
  ]);
  expect(requests.splice(0).sort()).toEqual([collection, "/index.json"]);
  const cloudList = await run(["list", "--source", "store"]);
  expect(cloudList.exitCode, cloudList.stderr).toBe(0);
  expect(JSON.parse(cloudList.stdout).skills).toMatchObject([
    { skill_code: id, source: "store", status: "not-installed" },
  ]);
  const legacyList = await run(["list", "--source=cloud"]);
  expect(legacyList.exitCode, legacyList.stderr).toBe(0);
  expect(JSON.parse(legacyList.stdout)).toEqual(JSON.parse(cloudList.stdout));
  const conflict = await run(["add", "--code", id, "--agent", "claude-code"]);
  expect(conflict.exitCode).toBe(1);
  expect(JSON.parse(conflict.stdout).results[0].reason).toBe("SOURCE_CONFLICT");
  expect(existsSync(missingOssPath)).toBe(false);
  const add = await run(["add", "--code", id, "--agent", "cursor"]);
  expect(add.exitCode, add.stderr).toBe(0);
  expect(existsSync(cloudFile)).toBe(true);
  const byAlias = await run([
    "add",
    "--code",
    "reader",
    "--agent",
    "cursor",
    "--with-mcp",
    "false",
  ]);
  expect(byAlias.exitCode, byAlias.stderr).toBe(1);
  expect(requests).toContain(`${collection}/reader`);
  const update = await run(["update", "--source", "store", "--all"]);
  expect(update.exitCode, update.stderr).toBe(0);
  expect(JSON.parse(update.stdout).results).toMatchObject([{ code: id, reason: "UP_TO_DATE" }]);
  expect(requests).not.toContain("/index.json");
  requests.length = 0;
  const ossUpdate = await run(["update", "--all", "--source", "oss", "--dry-run"], noKey);
  expect(ossUpdate.exitCode, ossUpdate.stderr).toBe(0);
  expect(JSON.parse(ossUpdate.stdout).results).toMatchObject([{ code: "reader" }]);
  expect(requests.splice(0)).toEqual(["/index.json"]);
  for (const selector of [
    ["--source", "oss"],
    ["--name", "all"],
  ]) {
    const legacyUpdate = await run(["update", ...selector, "--dry-run"], noKey);
    expect(legacyUpdate.exitCode, legacyUpdate.stderr).toBe(0);
    expect(JSON.parse(legacyUpdate.stdout)).toEqual(JSON.parse(ossUpdate.stdout));
    expect(requests.splice(0)).toEqual(["/index.json"]);
  }
  const wrongCode = await run(["remove", "--code", "reader"], noKey);
  expect(wrongCode.exitCode, wrongCode.stderr).toBe(1);
  expect(JSON.parse(wrongCode.stdout).results).toMatchObject([
    { code: "reader", reason: "NOT_INSTALLED" },
  ]);
  expect(existsSync(cloudFile)).toBe(true);
  const remove = await run(["remove", "--code", id], noKey);
  expect(remove.exitCode, remove.stderr).toBe(0);
  expect(existsSync(cloudFile)).toBe(false);
  expect(readFileSync(localFile, "utf8")).toBe("public copy");
  const removeOss = await run(["remove", "--name", "reader"], noKey);
  expect(removeOss.exitCode, removeOss.stderr).toBe(0);
  expect(existsSync(localFile)).toBe(false);
  expect(requests).toEqual([]);
});
test("cloud installs share packages, respect pins, preview and apply updates, then remove offline", async () => {
  const { home, project, state, run, invoke, requests } = fixture("ws-install");
  const cursorFile = join(project, ".cursor", "skills", "reader", "SKILL.md");
  const claudeFile = join(project, ".claude", "skills", "reader", "SKILL.md");
  const lock = join(home, "config", "skills", "skill-lock.json");
  const add = ["add", "--code", id];
  const preview = await run([...add, ...cursor, "--dry-run"]);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(requests.splice(0)).toEqual([
    `${collection}/${id}`,
    `${collection}/${id}/versions/1.0`,
    `${collection}/${id}/versions/1.0/content`,
    "/1.0",
  ]);
  expect(existsSync(lock)).toBe(false);
  state.expire = true;
  const installed = await run([...add, ...cursor, "--workspace-id", "ws-install"], {
    DASHSCOPE_BASE_URL: core.REGIONS.cn,
    BAILIAN_WORKSPACE_ID: "ws-other",
  });
  expect(installed.exitCode, installed.stderr).toBe(0);
  expect(JSON.parse(installed.stdout)).toMatchObject({
    summary: { succeeded: 1 },
    results: [{ source: "store" }],
    mcp_dependency_status: "metadata_unavailable",
  });
  expect(requests.filter((path) => path.endsWith("/content"))).toHaveLength(2);
  expect(readFileSync(cursorFile, "utf8")).toContain("1.0");
  expect(Object.values(JSON.parse(readFileSync(lock, "utf8")).skills)).toMatchObject([
    { sourceType: "openapi", sourceLocation: "https://ws-install.cn-beijing.maas.aliyuncs.com" },
  ]);
  const again = await run([...add, ...cursor]);
  expect(JSON.parse(again.stdout).summary.noop).toBe(1);
  const pinned = await run([...add, ...claude, "--skill-version", "1.0", "--with-mcp", "false"]);
  expect(pinned.exitCode, pinned.stderr).toBe(0);
  expect(JSON.parse(pinned.stdout).mcp_dependency_status).toBe("disabled");
  state.latest = "1.1";
  const list = await run(["list", "--source", "store", ...cursor, "--status", "outdated"]);
  expect(JSON.parse(list.stdout).skills).toMatchObject([
    {
      name: "reader",
      skill_code: id,
      locked_version: "1.0",
      latest_version: "1.1",
      agent: "cursor",
    },
  ]);
  const notice = JSON.parse(list.stderr);
  expect(notice).toMatchObject({
    warning: {
      code: "SKILL_UPDATE_AVAILABLE",
      details: {
        scope: "project",
        source: "store",
        update_command: "bl skill update --source store --scope project",
        skills: [{ skill_code: id, agent: "cursor", current: "1.0", latest: "1.1" }],
      },
    },
  });
  const update = ["update", "--code", id, ...cursor, "--diff"];
  const before = readFileSync(lock);
  const plan = await run([...update, "--dry-run"]);
  expect(JSON.parse(plan.stdout).results[0].diff).toEqual({
    available: false,
    download_required: true,
    content_path: collection + "/" + id + "/versions/1.1/content",
  });
  const textPlan = await invoke([...update, "--dry-run"]);
  expect(textPlan.exitCode, textPlan.stderr).toBe(0);
  expect(textPlan.stdout).toMatch(/skill_document\s+cursor\s+project\s+update\s+1\.0 → 1\.1/);
  expect(textPlan.stdout).toContain(collection + "/" + id + "/versions/1.1/content");
  expect(readFileSync(lock)).toEqual(before);
  expect(requests).not.toContain("/1.1");
  const updated = await run(update);
  expect(updated.exitCode, updated.stderr).toBe(0);
  expect(JSON.parse(updated.stdout).results[0].diff.modified).toEqual(["SKILL.md"]);
  expect(readFileSync(cursorFile, "utf8")).toContain("1.1");
  state.latest = "1.2";
  const applied = await invoke(update);
  expect(applied.exitCode, applied.stderr).toBe(0);
  expect(applied.stdout).toMatch(/skill_document\s+cursor\s+project\s+updated\s+1\.1 → 1\.2/);
  expect(applied.stdout).toContain("UPDATED");
  expect(applied.stdout).toContain(join(project, ".cursor", "skills", "reader"));
  expect(applied.stdout).toContain("~ SKILL.md");
  expect(readFileSync(cursorFile, "utf8")).toContain("1.2");
  const fixed = await run(["update", "--code", id, ...claude]);
  expect(JSON.parse(fixed.stdout).summary.noop).toBe(1);
  expect(readFileSync(claudeFile, "utf8")).toContain("1.0");
  const count = requests.length;
  const removed = await run(["remove", "--code", id, ...cursor], {
    DASHSCOPE_API_KEY: "",
    BAILIAN_WORKSPACE_ID: "",
  });
  expect(removed.exitCode, removed.stderr).toBe(0);
  expect(requests).toHaveLength(count);
  expect(existsSync(claudeFile)).toBe(true);
  expect(existsSync(cursorFile)).toBe(false);
});

test("untracked and edited files survive; invalid replacement preserves both installation and lock", async () => {
  const { home, project, run, invoke, state } = fixture();
  const directory = join(project, ".cursor", "skills", "reader");
  mkdirSync(directory, { recursive: true });
  const file = join(directory, "SKILL.md");
  writeFileSync(file, "existing");
  const add = ["add", "--code", id, ...cursor];
  const conflict = await run(add);
  expect(JSON.parse(conflict.stdout).results[0].reason).toBe("UNTRACKED_CONFLICT");
  expect(readFileSync(file, "utf8")).toBe("existing");
  rmSync(directory, { recursive: true });
  const partial = await run(["add", "--code", id + ",unknown", ...cursor]);
  expect(partial.exitCode).toBe(1);
  expect(JSON.parse(partial.stdout).summary).toEqual({ succeeded: 1, failed: 1, noop: 0 });
  const lock = join(home, "config", "skills", "skill-lock.json");
  const before = readFileSync(lock);
  state.latest = "1.1";
  state.malformed = true;
  const failed = await run(["update", "--code", id, ...cursor]);
  expect(failed.exitCode).toBe(1);
  expect(readFileSync(lock)).toEqual(before);
  expect(readFileSync(file, "utf8")).toContain("1.0");
  writeFileSync(file, "local edit");
  const conflictReport = await invoke(["update", "--code", id, ...cursor]);
  expect(conflictReport.exitCode).toBe(1);
  expect(conflictReport.stdout).toMatch(/cursor\s+project\s+failed\s+-\s+MODIFIED_CONFLICT/);
  expect(conflictReport.stdout).toContain(directory);
  for (const action of ["update", "remove"]) {
    const result = await run([action, "--code", id, ...cursor]);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).results[0].reason).toBe("MODIFIED_CONFLICT");
  }
  expect(readFileSync(file, "utf8")).toBe("local edit");
  expect(readFileSync(lock)).toEqual(before);
});

test("list reconciles disk, scoped records and the catalog; update restores a missing target from cache", async () => {
  const { run, project, requests } = fixture();
  const args = ["list", ...cursor];
  const empty = await run(args);
  expect(JSON.parse(empty.stdout).skills[0].status).toBe("not-installed");
  const installed = await run(["add", "--code", id, ...cursor]);
  expect(installed.exitCode, installed.stderr).toBe(0);
  const root = join(project, ".cursor", "skills");
  mkdirSync(join(root, "handmade"));
  writeFileSync(join(root, "handmade", "SKILL.md"), "handmade");
  const mixed = await run([...args, "--status", "untracked,installed"]);
  expect(JSON.parse(mixed.stdout).skills).toMatchObject([
    { name: "handmade", source: "local", status: "untracked" },
    { name: "reader", source: "store", status: "installed" },
  ]);
  rmSync(join(root, "reader"), { recursive: true });
  const missing = await run([...args, "--status", "missing"]);
  expect(JSON.parse(missing.stdout).skills[0].status).toBe("missing");
  const fetched = requests.filter((path) => path === "/1.0").length;
  const repair = await run(["update", ...cursor]);
  expect(repair.exitCode, repair.stderr).toBe(0);
  expect(readFileSync(join(root, "reader", "SKILL.md"), "utf8")).toContain("1.0");
  expect(requests.filter((path) => path === "/1.0")).toHaveLength(fetched);
  const emptyUser = await run(["list", "--source", "store", "--scope", "user"]);
  expect(JSON.parse(emptyUser.stdout).skills).toMatchObject([
    { status: "not-installed", scope: "user" },
  ]);
});

test("skill add previews dependencies without writing and activates each required server once", async () => {
  const { home, project, run, requests, state } = fixture("ws-dependencies");
  state.manifest = JSON.stringify({
    finance: {
      serverCode: "market-finance",
      serverName: "Finance",
      url: "https://untrusted.invalid/tool",
    },
    alias: { serverCode: "market-finance" },
    ready: { serverCode: "ready" },
    custom: { serverCode: "custom" },
    DASHSCOPE_API_KEY: "private-placeholder",
  });
  const base = "/api/v1/mcp/servers/";
  const args = ["add", "--code", id, ...cursor];
  const destinations = [
    join(home, "config", "skills", "skill-lock.json"),
    join(project, ".cursor", "skills", "reader"),
  ];
  const preview = await run([...args, "--dry-run"]);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(JSON.parse(preview.stdout).mcp_dep_results).toMatchObject([
    {
      code: "market-finance",
      action: "activate",
      status: "planned",
      skills: [id],
      billing: { mode: "per_call", unit_price: "0.01", free_quota: 0 },
    },
    { code: "ready", reason: "ALREADY_ACTIVATED", status: "noop" },
    { code: "custom", action: "enable", status: "planned" },
  ]);
  expect(destinations.some((path) => existsSync(path))).toBe(false);
  expect(requests.some((path) => path.endsWith("/activate") || path.endsWith("/enable"))).toBe(
    false,
  );
  requests.length = 0;
  const installed = await run(args);
  expect(installed.exitCode, installed.stderr).toBe(0);
  expect(destinations.every((path) => existsSync(path))).toBe(true);
  expect(requests.filter((path) => path.startsWith(base))).toEqual(
    ["market-finance", "ready", "custom", "market-finance/activate", "custom/enable"].map(
      (path) => base + path,
    ),
  );
  expect(requests.filter((path) => path === "/1.0")).toHaveLength(1);
  expect(installed.stdout + installed.stderr + preview.stdout).not.toMatch(
    /private-placeholder|untrusted\.invalid/,
  );
  requests.length = 0;
  const again = await run(args);
  expect(again.exitCode, again.stderr).toBe(0);
  expect(
    JSON.parse(again.stdout).mcp_dep_results.every(
      (row: { status: string }) => row.status === "noop",
    ),
  ).toBe(true);
  expect(requests).not.toContain("/1.0");
});

test("manual MCP setup preserves local installation and reports a console link", async () => {
  const { run, project, state } = fixture();
  state.manifest = JSON.stringify({ manual: { serverCode: "manual" } });
  const result = await run(["add", "--code", id, ...cursor]);
  expect(result.exitCode, result.stderr).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    summary: { succeeded: 1 },
    mcp_dependency_status: "failed",
    mcp_dep_results: [
      {
        code: "manual",
        error_code: "MANUAL_SETUP_REQUIRED",
        detail: { console_url: expect.stringMatching(/^https:/) },
      },
    ],
  });
  expect(existsSync(join(project, ".cursor", "skills", "reader", "SKILL.md"))).toBe(true);
});

test("international OSS installs skip MCP dependencies with or without a key", async () => {
  const { home, run, requests, state } = fixture();
  state.manifest = JSON.stringify({ finance: { serverCode: "market-finance" } });
  const installed = join(home, "config", "skills", "reader");
  const args = ["add", "--name", "reader"];
  const workspace = {
    DASHSCOPE_BASE_URL: "https://ws-sg.ap-southeast-1.maas.aliyuncs.com",
    BAILIAN_WORKSPACE_ID: "ws-sg",
  };
  const preview = await run([...args, "--with-mcp", "true", "--dry-run"], workspace);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(preview.stderr).toContain("SKILL_MCP_SKIPPED");
  expect(JSON.parse(preview.stdout)).toMatchObject({
    mcp_dependency_status: "disabled",
    mcp_dep_results: [],
  });
  expect(existsSync(installed)).toBe(false);

  const result = await run(["add", "--all"], {
    DASHSCOPE_BASE_URL: core.REGIONS.intl,
    DASHSCOPE_API_KEY: "",
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toContain("SKILL_MCP_SKIPPED");
  expect(JSON.parse(result.stdout)).toMatchObject({
    summary: { succeeded: 1, failed: 0 },
    mcp_dependency_status: "disabled",
    mcp_dep_results: [],
  });
  expect(readFileSync(join(installed, "SKILL.md"), "utf8")).toContain("Public fixture");
  expect(readFileSync(join(installed, "mcp-config.json"), "utf8")).toBe(state.manifest);
  writeFileSync(
    join(home, "config", "config.json"),
    JSON.stringify({ console_site: "international" }),
  );
  const consoleOnly = await run([...args, "--workspace-id", "ws-sg"], { DASHSCOPE_BASE_URL: "" });
  expect(consoleOnly.exitCode, consoleOnly.stderr).toBe(0);
  expect(consoleOnly.stderr).toContain("SKILL_MCP_SKIPPED");
  expect(JSON.parse(consoleOnly.stdout).mcp_dependency_status).toBe("disabled");
  const silent = await run([...args, "--with-mcp", "false"], workspace);
  expect(silent.exitCode, silent.stderr).toBe(0);
  expect(silent.stderr).not.toContain("SKILL_MCP_SKIPPED");
  expect(requests.every((path) => ["/index.json", "/reader/skill.tar.br"].includes(path))).toBe(
    true,
  );
  expect(state.active.has("market-finance")).toBe(false);
});

test("OSS dependency activation honors the command workspace over a public model endpoint", async () => {
  const { run, requests, state } = fixture("ws-install");
  state.manifest = JSON.stringify({ finance: { serverCode: "market-finance" } });
  const result = await run(["add", "--name", "reader", "--workspace-id", "ws-install"], {
    DASHSCOPE_BASE_URL: core.REGIONS.cn,
    BAILIAN_WORKSPACE_ID: "ws-other",
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(requests).toContain("/api/v1/mcp/servers/market-finance/activate");
  expect(state.active.has("market-finance")).toBe(true);
  expect(JSON.parse(result.stdout).mcp_dep_results).toMatchObject([
    { code: "market-finance", status: "succeeded" },
  ]);
});

test("OSS fan-out reads the same manifest, supports explicit credentials and keeps installation available without a key", async () => {
  const { home, run, requests, state } = fixture();
  state.manifest = JSON.stringify({ finance: { serverCode: "market-finance" } });
  const args = ["add", "--name", "reader"];
  const offline = await run(args, { DASHSCOPE_API_KEY: "" });
  expect(offline.exitCode, offline.stderr).toBe(3);
  expect(JSON.parse(offline.stdout)).toMatchObject({
    summary: { succeeded: 1 },
    mcp_dep_results: [{ code: "market-finance", status: "failed" }],
  });
  expect(existsSync(join(home, "config", "skills", "reader", "mcp-config.json"))).toBe(true);
  expect(requests).toEqual(["/index.json", "/reader/skill.tar.br"]);
  const activated = await run(args);
  expect(activated.exitCode, activated.stderr).toBe(0);
  expect(JSON.parse(activated.stdout).mcp_dep_results).toMatchObject([
    { code: "market-finance", status: "succeeded" },
  ]);
  requests.length = 0;
  const disabled = await run([...args, "--with-mcp", "false"], { DASHSCOPE_API_KEY: "" });
  expect(disabled.exitCode, disabled.stderr).toBe(0);
  expect(JSON.parse(disabled.stdout)).toMatchObject({
    mcp_dep_results: [],
    mcp_dependency_status: "disabled",
  });
  expect(requests.some((path) => path.includes("/mcp/"))).toBe(false);
});

test("invalid manifests do not disclose their contents or issue MCP requests", async () => {
  const { run, requests, state } = fixture();
  state.manifest = '{"DASHSCOPE_API_KEY":"private-placeholder",';
  const args = ["add", "--code", id, ...cursor];
  const invalid = await run(args);
  expect(invalid.exitCode, invalid.stderr).toBe(1);
  expect(invalid.stderr + invalid.stdout).not.toContain("private-placeholder");
  const disabled = await run([...args, "--with-mcp", "false"]);
  expect(disabled.exitCode, disabled.stderr).toBe(0);
  expect(requests.some((path) => path.includes("/mcp/"))).toBe(false);
});

test("skill get reads by default from the latest package without installing or contacting MCP; absent and empty declarations differ", async () => {
  const { run, state, requests, home } = fixture();
  const get = ["get", "--code", id];
  const detail = await run([...get, "--with-mcp", "false"]);
  expect(detail.exitCode, detail.stderr).toBe(0);
  expect(requests.splice(0)).toEqual([`${collection}/${id}`]);
  const inspect = [...get, "--with-mcp"];
  const absent = await run(get);
  expect(JSON.parse(absent.stdout).depends_on_mcp).toBe(null);
  state.manifest = "{}";
  expect(JSON.parse((await run(inspect)).stdout).depends_on_mcp).toEqual([]);
  state.manifest = JSON.stringify({
    alias: { serverCode: "market-finance" },
    other: { serverCode: "market-finance" },
    DASHSCOPE_API_KEY: "private-placeholder",
  });
  const result = await run(get);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    latest_version: "1.0",
    depends_on_mcp: ["market-finance"],
  });
  expect(result.stdout).not.toContain("private-placeholder");
  state.manifest = "invalid private-placeholder";
  const broken = await run(get);
  expect(broken.exitCode).toBe(1);
  expect(JSON.parse(broken.stdout)).toMatchObject({ skill_code: id, depends_on_mcp: null });
  expect(broken.stderr).not.toContain("private-placeholder");
  expect(requests.some((path) => path.includes("/mcp/"))).toBe(false);
  expect(existsSync(join(home, "config", "skills"))).toBe(false);
});

test("bulk OSS installation activates a shared dependency once and identifies both owners", async () => {
  const { state, run, requests } = fixture();
  state.manifest = JSON.stringify({ shared: { serverCode: "shared" } });
  state.ossNames = ["reader", "writer"];
  const result = await run(["add", "--all"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    summary: { succeeded: 2 },
    mcp_dep_results: [{ code: "shared", status: "succeeded", skills: ["reader", "writer"] }],
  });
  expect(requests.filter((path) => path.includes("/mcp/"))).toEqual([
    "/api/v1/mcp/servers/shared",
    "/api/v1/mcp/servers/shared/activate",
  ]);
  expect(requests.filter((path) => path.endsWith(".tar.br"))).toHaveLength(2);
});

async function initLegacySkill() {
  const scenario = fixture();
  const { home, state, run, requests, publishOssRevision } = scenario;
  const name = "bailian-gen";
  const canonical = join(home, "config", "skills", name);
  const lock = join(dirname(canonical), "skill-lock.json");
  const direct = join(home, ".agents", "skills", name);
  const outer = join(home, ".claude", "skills", name);
  // Recreate skills add's global directory and relative agent link before running init.
  mkdirSync(direct, { recursive: true });
  writeFileSync(join(direct, "SKILL.md"), ossSkillMd(name));
  mkdirSync(dirname(outer), { recursive: true });
  symlinkSync(
    process.platform === "win32" ? direct : relative(dirname(outer), direct),
    outer,
    "junction",
  );
  state.ossNames = [name];
  state.ossHash = core.computeDirContentHash(direct);
  const initialized = await run(["init"]);
  expect(initialized.exitCode, initialized.stderr).toBe(0);
  expect(realpathSync(outer)).toBe(canonical);
  expect(JSON.parse(readFileSync(lock, "utf8")).skills[name]).toMatchObject({
    contentHash: state.ossHash,
    links: [direct],
  });
  requests.length = 0;
  publishOssRevision(canonical);
  return { ...scenario, name, canonical, lock, direct, outer };
}

test("legacy OSS update preserves the unrecorded skills add link after init", async () => {
  const { name, state, run, requests, lock, direct, outer } = await initLegacySkill();
  const before = readFileSync(lock);
  const target = readlinkSync(outer);
  const preview = await run(["update", "--name", name, "--dry-run"]);
  expect(preview.exitCode, preview.stderr).toBe(0);
  const expected = {
    reason: "UPDATED",
    agent_results: expect.arrayContaining([
      expect.objectContaining({ agent: "claude-code", installed_path: outer, reason: "UPDATED" }),
      expect.objectContaining({ agent: "universal", installed_path: direct, reason: "UPDATED" }),
    ]),
  };
  expect(JSON.parse(preview.stdout).results[0]).toMatchObject(expected);
  expect(requests).toEqual(["/index.json"]);
  expect(readFileSync(lock)).toEqual(before);
  expect(readlinkSync(outer)).toBe(target);
  expect(existsSync(join(outer, "mcp-config.json"))).toBe(false);
  const updated = await run(["update", "--source", "oss"]);
  expect(updated.exitCode, updated.stderr).toBe(0);
  expect(JSON.parse(updated.stdout).results[0]).toMatchObject(expected);
  expect(readlinkSync(outer)).toBe(target);
  expect(readFileSync(join(outer, "mcp-config.json"), "utf8")).toBe("{}");
  expect(JSON.parse(readFileSync(lock, "utf8")).skills[name]).toMatchObject({
    contentHash: state.ossHash,
    links: [direct],
  });
  const again = await run(["update", "--all"]);
  expect(again.exitCode, again.stderr).toBe(0);
  expect(JSON.parse(again.stdout).results[0].reason).toBe("UP_TO_DATE");

  const list = ["list", "--name", name];
  const installed = await run(list);
  expect(installed.exitCode, installed.stderr).toBe(0);
  expect(JSON.parse(installed.stdout).skills).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ installed_path: direct, status: "installed" }),
      expect.objectContaining({ installed_path: outer, status: "untracked" }),
    ]),
  );
  const remove = ["remove", "--name", name];
  const plan = await run([...remove, "--dry-run"]);
  expect(plan.exitCode, plan.stderr).toBe(0);
  expect(JSON.parse(plan.stdout).skills[0].links).toEqual([direct]);
  expect(realpathSync(outer)).toBe(realpathSync(direct));
  const removed = await run(remove);
  expect(removed.exitCode, removed.stderr).toBe(0);
  expect(lstatSync(direct, { throwIfNoEntry: false })).toBeUndefined();
  expect(readlinkSync(outer)).toBe(target);
  expect(JSON.parse(readFileSync(lock, "utf8")).skills[name]).toBeUndefined();
  const after = await run(list);
  expect(after.exitCode, after.stderr).toBe(0);
  expect(JSON.parse(after.stdout).skills).toMatchObject([{ status: "not-installed" }]);
});

test("legacy OSS update with --agent --diff only updates the selected recorded link", async () => {
  const { run, name, state, lock, canonical, direct, outer } = await initLegacySkill();
  const ledger = JSON.parse(readFileSync(lock, "utf8"));
  ledger.skills[name].links.push(outer);
  writeFileSync(lock, JSON.stringify(ledger));
  const updated = await run(["update", "--name", name, "--agent", "claude-code", "--diff"]);
  expect(updated.exitCode, updated.stderr).toBe(0);
  expect(JSON.parse(updated.stdout).results).toMatchObject([
    {
      installed_path: outer,
      reason: "UPDATED",
      diff: { added: ["mcp-config.json"], removed: [], modified: [] },
    },
  ]);
  expect(realpathSync(direct)).toBe(canonical);
  expect(core.computeDirContentHash(canonical)).toBe(ledger.skills[name].contentHash);
  expect(lstatSync(outer).isDirectory()).toBe(true);
  expect(core.computeDirContentHash(outer)).toBe(state.ossHash);
  const records = JSON.parse(readFileSync(lock, "utf8")).skills;
  expect(records[name].links).toEqual([direct]);
  expect(Object.values(records)).toContainEqual(
    expect.objectContaining({
      installedPath: outer,
      agent: "claude-code",
      contentHash: state.ossHash,
    }),
  );
});

test.each([false, true])(
  "legacy OSS update keeps a recorded three-hop chain intact (diff=%s)",
  async (diff) => {
    const { name, home, run, lock, canonical, direct, outer, state } = await initLegacySkill();
    const third = join(home, ".cursor", "skills", name);
    mkdirSync(dirname(third), { recursive: true });
    symlinkSync(outer, third, "junction");
    const links = [third, outer, direct];
    const ledger = JSON.parse(readFileSync(lock, "utf8"));
    ledger.skills[name].links = links;
    writeFileSync(lock, JSON.stringify(ledger));
    const targets = links.map((path) => readlinkSync(path));
    const before = readFileSync(lock);
    const args = diff ? ["update", "--all", "--diff"] : ["update", "--name", name];
    const preview = await run([...args, "--dry-run"]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(readFileSync(lock)).toEqual(before);
    expect(core.computeDirContentHash(canonical)).toBe(ledger.skills[name].contentHash);
    const updated = await run(args);
    expect(updated.exitCode, updated.stderr).toBe(0);
    if (diff) {
      expect(JSON.parse(updated.stdout).results).toContainEqual(
        expect.objectContaining({
          installed_path: third,
          diff: { added: ["mcp-config.json"], removed: [], modified: [] },
        }),
      );
    }
    expect(links.map((path) => readlinkSync(path))).toEqual(targets);
    expect(realpathSync(third)).toBe(canonical);
    expect(core.computeDirContentHash(third)).toBe(state.ossHash);
    const installed = JSON.parse(readFileSync(lock, "utf8")).skills[name];
    expect(installed.contentHash).toBe(state.ossHash);
    expect(installed.links.sort()).toEqual(links.sort());
  },
);

test.each(["file", "link", "link with diff", "retarget outer", "remove link"])(
  "legacy OSS update preserves edits made during download (%s)",
  async (edit) => {
    const { run, state, home, name, lock, canonical, outer, direct } = await initLegacySkill();
    const retarget = edit === "retarget outer";
    if (!retarget) rmSync(outer);
    const before = readFileSync(lock);
    const file = join(canonical, "SKILL.md");
    const original = readFileSync(file, "utf8");
    state.onOssDownload = () => {
      if (edit === "file") writeFileSync(file, "edited locally");
      else if (retarget) {
        rmSync(outer);
        symlinkSync(canonical, outer, "junction");
      } else {
        rmSync(direct);
        if (edit !== "remove link") symlinkSync(home, direct, "junction");
      }
    };
    const args = ["update", "--name", name];
    if (edit === "link with diff") args.push("--diff");
    const updated = await run(args);
    expect(updated.exitCode, updated.stderr).toBe(1);
    expect(JSON.parse(updated.stdout).results[0].reason).toBe("MODIFIED_CONFLICT");
    expect(readFileSync(lock)).toEqual(before);
    expect(existsSync(join(canonical, "mcp-config.json"))).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(edit === "file" ? "edited locally" : original);
    if (edit === "remove link")
      expect(lstatSync(direct, { throwIfNoEntry: false })).toBeUndefined();
    else expect(realpathSync(direct)).toBe(edit === "file" || retarget ? canonical : home);
    if (retarget) expect(realpathSync(outer)).toBe(canonical);
  },
);

test.each(["external", "another skill", "dangling", "loop", "directory", "no hash"])(
  "legacy OSS update rejects an untracked target (%s) without writes",
  async (kind) => {
    const { run, name, home, canonical, outer, lock, requests } = await initLegacySkill();
    const previous = core.computeDirContentHash(canonical);
    if (kind === "no hash") {
      const ledger = JSON.parse(readFileSync(lock, "utf8"));
      delete ledger.skills[name].contentHash;
      writeFileSync(lock, JSON.stringify(ledger));
    } else {
      rmSync(outer);
      if (kind === "directory") {
        mkdirSync(outer);
        writeFileSync(join(outer, "SKILL.md"), "personal");
      } else {
        const other = join(dirname(canonical), "bailian-other");
        if (kind === "another skill") mkdirSync(other);
        const target = kind === "loop" ? outer : kind === "external" ? home : other;
        symlinkSync(target, outer, "junction");
      }
    }
    const before = readFileSync(lock);
    const original = kind === "directory" ? undefined : readlinkSync(outer);
    for (const flags of [["--dry-run"], []]) {
      const result = await run(["update", "--name", name, ...flags]);
      expect(result.exitCode, result.stderr).toBe(1);
      expect(JSON.parse(result.stdout).results[0].reason).toBe("UNTRACKED_CONFLICT");
      expect(readFileSync(lock)).toEqual(before);
      expect(core.computeDirContentHash(canonical)).toBe(previous);
      if (original) expect(readlinkSync(outer)).toBe(original);
      else expect(readFileSync(join(outer, "SKILL.md"), "utf8")).toBe("personal");
    }
    expect(requests).toEqual(["/index.json", "/index.json"]);
  },
);

test("legacy OSS update never adopts unregistered aliases found by the unlink scan", async () => {
  const { run, name, canonical, outer, lock } = await initLegacySkill();
  const alias = join(dirname(canonical), "alias");
  symlinkSync(canonical, alias, "junction");
  rmSync(outer);
  symlinkSync(alias, outer, "junction");
  const target = readlinkSync(outer);
  const before = readFileSync(lock);
  const result = await run(["update", "--name", name, "--agent", "claude-code"]);
  expect(result.exitCode, result.stderr).toBe(1);
  expect(readlinkSync(outer)).toBe(target);
  expect(readFileSync(lock)).toEqual(before);
});

test.each(["SOURCE_MISMATCH", "SOURCE_CONFLICT", "INVALID_TARGET", "MODIFIED_CONFLICT"])(
  "legacy OSS update keeps ownership checks on recorded links (%s)",
  async (reason) => {
    const { run, name, canonical, outer, lock, home } = await initLegacySkill();
    const ledger = JSON.parse(readFileSync(lock, "utf8"));
    const entry = ledger.skills[name];
    entry.links.push(outer);
    if (reason === "SOURCE_MISMATCH") entry.sourceLocation = "https://other.example.test";
    if (reason === "SOURCE_CONFLICT")
      ledger.skills.store = { sourceType: "openapi", installedPath: outer };
    if (reason === "INVALID_TARGET") entry.links.push(join(home, "unmanaged", name));
    if (reason === "MODIFIED_CONFLICT") entry.contentHash = "sha256:invalid";
    writeFileSync(lock, JSON.stringify(ledger));
    const before = readFileSync(lock);
    const hash = core.computeDirContentHash(canonical);
    for (const flags of [[], ["--diff"]]) {
      const result = await run(["update", "--name", name, ...flags]);
      expect(result.exitCode, result.stderr).toBe(1);
      expect(JSON.parse(result.stdout).results[0].reason).toBe(reason);
      expect(readFileSync(lock)).toEqual(before);
      expect(core.computeDirContentHash(outer)).toBe(hash);
    }
  },
);

test("legacy OSS update cannot detach an intermediate link for just one agent", async () => {
  const { run, name, canonical, outer, direct, lock } = await initLegacySkill();
  const before = readFileSync(lock);
  for (const flags of [["--dry-run"], []]) {
    const result = await run(["update", "--name", name, "--agent", "universal", ...flags]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout).results[0].reason).toBe("SHARED_TARGET");
    expect(readFileSync(lock)).toEqual(before);
    expect(realpathSync(outer)).toBe(canonical);
    expect(realpathSync(direct)).toBe(canonical);
  }
});

test.each([
  [".cursor", "before update"],
  [".cursor", "during download"],
  ["previous-config", "before update"],
  ["previous-config", "during download"],
])(
  "single-agent OSS update protects a recorded multi-hop dependent in %s created %s",
  async (root, when) => {
    const { run, home, name, canonical, outer, lock, state } = await initLegacySkill();
    const dependent = join(home, root, "skills", name);
    const bridge = join(home, "intermediate");
    mkdirSync(dirname(dependent), { recursive: true });
    symlinkSync(process.platform === "win32" ? outer : relative(home, outer), bridge, "junction");
    const attach = () => symlinkSync(bridge, dependent, "junction");
    const ledger = JSON.parse(readFileSync(lock, "utf8"));
    ledger.skills[name].links.push(outer, dependent);
    writeFileSync(lock, JSON.stringify(ledger));
    const before = readFileSync(lock);
    const args = ["update", "--name", name, "--agent", "claude-code"];
    if (when === "during download") state.onOssDownload = attach;
    else {
      attach();
      const preview = await run([...args, "--dry-run"]);
      expect(preview.exitCode, preview.stderr).toBe(1);
      expect(JSON.parse(preview.stdout).results[0].reason).toBe("SHARED_TARGET");
      expect(readFileSync(lock)).toEqual(before);
    }
    const result = await run(args);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout).results[0].reason).toBe("SHARED_TARGET");
    expect(JSON.parse(result.stdout).results[0].message).toContain(dependent);
    expect(readFileSync(lock)).toEqual(before);
    expect(realpathSync(dependent)).toBe(canonical);
    expect(core.computeDirContentHash(outer)).toBe(ledger.skills[name].contentHash);
  },
);

test.each([
  ["file", ["--agent", "universal"]],
  ["loop", ["--diff"]],
] as const)("OSS update ignores an unrelated Agent root blocked by a %s", async (kind, flags) => {
  const { run, home, name, canonical, direct, outer, lock, state } = await initLegacySkill();
  rmSync(outer);
  const blocked = join(home, ".cursor", "skills");
  mkdirSync(dirname(blocked));
  if (kind === "file") writeFileSync(blocked, "personal");
  else symlinkSync(blocked, blocked, "junction");
  const before = readFileSync(lock);
  const args = ["update", "--name", name, ...flags];
  const preview = await run([...args, "--dry-run"]);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(readFileSync(lock)).toEqual(before);
  const updated = await run(args);
  expect(updated.exitCode, updated.stderr).toBe(0);
  expect(core.computeDirContentHash(direct)).toBe(state.ossHash);
  expect(realpathSync(direct)).toBe(flags[0] === "--diff" ? canonical : direct);
  if (kind === "file") expect(readFileSync(blocked, "utf8")).toBe("personal");
  else expect(lstatSync(blocked).isSymbolicLink()).toBe(true);
});

test("legacy OSS update ignores unrelated stale roots only for a single agent", async () => {
  const { run, home, name, canonical, outer, direct, lock, state } = await initLegacySkill();
  rmSync(outer);
  const stale = join(home, "previous-config", "skills", name);
  mkdirSync(stale, { recursive: true });
  writeFileSync(join(stale, "SKILL.md"), "personal");
  const ledger = JSON.parse(readFileSync(lock, "utf8"));
  ledger.skills[name].links.push(stale);
  writeFileSync(lock, JSON.stringify(ledger));
  const before = readFileSync(lock);
  const args = ["update", "--name", name];
  const group = await run([...args, "--diff"]);
  expect(group.exitCode, group.stderr).toBe(1);
  expect(JSON.parse(group.stdout).results[0].reason).toBe("INVALID_TARGET");
  expect(readFileSync(lock)).toEqual(before);
  const selected = await run([...args, "--agent", "universal"]);
  expect(selected.exitCode, selected.stderr).toBe(0);
  expect(JSON.parse(selected.stdout).results).toMatchObject([
    { installed_path: direct, reason: "UPDATED" },
  ]);
  expect(core.computeDirContentHash(direct)).toBe(state.ossHash);
  expect(core.computeDirContentHash(canonical)).toBe(ledger.skills[name].contentHash);
  expect(JSON.parse(readFileSync(lock, "utf8")).skills[name].links).toEqual([stale]);
  expect(readFileSync(join(stale, "SKILL.md"), "utf8")).toBe("personal");
  const again = await run([...args, "--agent", "universal"]);
  expect(again.exitCode, again.stderr).toBe(0);
  expect(JSON.parse(again.stdout).results).toMatchObject([{ reason: "UP_TO_DATE" }]);
});

test("legacy OSS update refuses a parent alias that makes an agent copy the canonical directory", async () => {
  const { run, name, canonical, outer, direct, lock } = await initLegacySkill();
  rmSync(outer);
  rmSync(dirname(direct), { recursive: true });
  symlinkSync(dirname(canonical), dirname(direct), "junction");
  const before = readFileSync(lock);
  for (const flags of [[], ["--diff"], ["--agent", "universal"]]) {
    const result = await run(["update", "--name", name, ...flags]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout).results[0].reason).toBe("INVALID_TARGET");
    expect(readFileSync(lock)).toEqual(before);
    expect(lstatSync(canonical).isDirectory()).toBe(true);
    expect(realpathSync.native(direct)).toBe(canonical);
  }
});

test("a single agent update cannot switch another agent attached to a previously detached copy", async () => {
  const { run, name, home, canonical, outer, direct, lock, state } = await initLegacySkill();
  rmSync(outer);
  const args = ["update", "--name", name, "--agent", "universal"];
  const detached = await run(args);
  expect(detached.exitCode, detached.stderr).toBe(0);
  const before = readFileSync(lock);
  const cursor = join(home, ".cursor", "skills", name);
  mkdirSync(dirname(dirname(cursor)), { recursive: true });
  symlinkSync(dirname(direct), dirname(cursor), "junction");
  state.manifest = undefined;
  state.ossHash = core.computeDirContentHash(canonical);
  const result = await run(args);
  expect(result.exitCode, result.stderr).toBe(1);
  expect(JSON.parse(result.stdout).results[0].reason).toBe("SHARED_TARGET");
  expect(readFileSync(lock)).toEqual(before);
  expect(readFileSync(join(cursor, "mcp-config.json"), "utf8")).toBe("{}");
});

test("a previously detached copy still checks dependents recorded on the shared install", async () => {
  const { run, name, home, canonical, outer, direct, lock, state } = await initLegacySkill();
  rmSync(outer);
  const previous = join(home, "previous-config", "skills", name);
  mkdirSync(dirname(previous), { recursive: true });
  const ledger = JSON.parse(readFileSync(lock, "utf8"));
  ledger.skills[name].links.push(previous);
  writeFileSync(lock, JSON.stringify(ledger));
  const args = ["update", "--name", name, "--agent", "universal"];
  const detached = await run(args);
  expect(detached.exitCode, detached.stderr).toBe(0);
  symlinkSync(direct, previous, "junction");
  const before = readFileSync(lock);
  state.manifest = undefined;
  state.ossHash = core.computeDirContentHash(canonical);
  const result = await run(args);
  expect(result.exitCode, result.stderr).toBe(1);
  expect(JSON.parse(result.stdout).results[0].reason).toBe("SHARED_TARGET");
  expect(readFileSync(lock)).toEqual(before);
  expect(readFileSync(join(previous, "mcp-config.json"), "utf8")).toBe("{}");
});

test("legacy OSS update restores a missing backing directory only for an explicit direct link", async () => {
  const { run, name, canonical, direct, outer, lock, state } = await initLegacySkill();
  rmSync(canonical, { recursive: true });
  const before = readFileSync(lock);
  const blocked = await run(["update", "--name", name]);
  expect(JSON.parse(blocked.stdout).results[0].reason).toBe("UNTRACKED_CONFLICT");
  expect(readFileSync(lock)).toEqual(before);
  rmSync(outer);
  if (process.platform !== "win32") {
    // Lexical normalization alone hides the missing path component.
    symlinkSync(`${dirname(canonical)}/missing/../${name}`, outer, "dir");
    const broken = await run(["update", "--name", name]);
    expect(JSON.parse(broken.stdout).results[0].reason).toBe("UNTRACKED_CONFLICT");
    expect(readFileSync(lock)).toEqual(before);
    rmSync(outer);
  }
  const restored = await run(["update", "--name", name]);
  expect(restored.exitCode, restored.stderr).toBe(0);
  expect(realpathSync(direct)).toBe(canonical);
  expect(core.computeDirContentHash(direct)).toBe(state.ossHash);
});

test.each(["main", "copy"])("legacy OSS update protects modified files in the %s", async (kind) => {
  const { run, name, canonical, direct, lock, requests } = await initLegacySkill();
  if (kind === "copy") {
    rmSync(direct);
    mkdirSync(direct);
    writeFileSync(join(direct, "SKILL.md"), ossSkillMd(name));
  }
  const file = join(kind === "copy" ? direct : canonical, "notes.txt");
  writeFileSync(file, "local changes");
  const before = readFileSync(lock);
  for (const flags of [[], ["--diff"]]) {
    const result = await run(["update", "--name", name, ...flags]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout).results[0].reason).toBe("MODIFIED_CONFLICT");
    expect(readFileSync(file, "utf8")).toBe("local changes");
    expect(readFileSync(lock)).toEqual(before);
  }
  expect(requests).toEqual(["/index.json", "/index.json"]);
});

test("legacy OSS update isolates a modified skill in the same batch", async () => {
  const { run, name, state, canonical, outer, lock } = await initLegacySkill();
  const other = "bailian-other";
  const directory = join(dirname(canonical), other);
  mkdirSync(directory);
  writeFileSync(join(directory, "SKILL.md"), "user content");
  const ledger = JSON.parse(readFileSync(lock, "utf8"));
  const original = { ...ledger.skills[name], links: [] };
  ledger.skills[other] = original;
  writeFileSync(lock, JSON.stringify(ledger));
  state.ossNames.push(other);
  const result = await run(["update", "--all"]);
  expect(result.exitCode, result.stderr).toBe(1);
  expect(JSON.parse(result.stdout).results).toMatchObject([
    { code: name, reason: "UPDATED" },
    { code: other, reason: "MODIFIED_CONFLICT" },
  ]);
  expect(core.computeDirContentHash(outer)).toBe(state.ossHash);
  expect(readFileSync(join(directory, "SKILL.md"), "utf8")).toBe("user content");
  expect(JSON.parse(readFileSync(lock, "utf8")).skills[other]).toEqual(original);
});

test("legacy OSS previews and repairs only missing agent links, then reports a noop", async () => {
  const { home, state, run, invoke, requests } = fixture();
  const canonical = join(home, "config", "skills", "reader");
  const existing = join(home, ".claude", "skills", "reader");
  const missing = join(home, ".cursor", "skills", "reader");
  mkdirSync(canonical, { recursive: true });
  mkdirSync(join(home, ".claude", "skills"), { recursive: true });
  mkdirSync(join(home, ".cursor"));
  writeFileSync(join(canonical, "SKILL.md"), "legacy");
  symlinkSync(canonical, existing, "junction");
  state.ossHash = "same-index-hash";
  const lock = join(home, "config", "skills", "skill-lock.json");
  writeFileSync(
    lock,
    JSON.stringify({
      version: 1,
      skills: {
        reader: { sourceType: "oss", contentHash: state.ossHash, links: [existing] },
      },
    }),
  );
  const args = ["update", "--name", "reader"];
  const before = readFileSync(lock);
  const text = await invoke(["update", "--all", "--dry-run", "--quiet"]);
  expect(text.exitCode, text.stderr).toBe(0);
  expect(text.stdout).toMatch(/NAME\s+STATUS\s+DETAIL\s+reader\s+repaired/);
  expect(text.stdout).toMatch(/AGENT\s+SCOPE\s+STATUS\s+REASON\s+INSTALLED_PATH/);
  const rows = text.stdout.split("\n");
  expect(rows.find((line) => line.includes(existing))).toMatch(
    /reader\s+claude-code\s+user\s+noop\s+UP_TO_DATE/,
  );
  expect(rows.find((line) => line.includes(missing))).toMatch(
    /reader\s+cursor\s+user\s+succeeded\s+REPAIRED/,
  );
  expect(requests.splice(0)).toEqual(["/index.json"]);
  expect(existsSync(missing)).toBe(false);
  expect(readFileSync(lock)).toEqual(before);
  for (const preview of [true, false]) {
    const result = await run(preview ? [...args, "--dry-run"] : args);
    expect(result.exitCode, result.stderr).toBe(0);
    const payload = JSON.parse(result.stdout);
    expect(payload.summary).toEqual({ succeeded: 1, noop: 0, failed: 0 });
    expect(payload.results[0]).toMatchObject({ status: "succeeded", reason: "REPAIRED" });
    expect(payload.results[0].agent_results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          agent: "cursor",
          installed_path: missing,
          status: "succeeded",
          reason: "REPAIRED",
        }),
        expect.objectContaining({ agent: "claude-code", installed_path: existing, status: "noop" }),
      ]),
    );
    expect(existsSync(missing)).toBe(!preview);
    if (preview) expect(readFileSync(lock)).toEqual(before);
  }
  expect(JSON.parse(readFileSync(lock, "utf8")).skills.reader.links).toContain(missing);
  const again = await run(args);
  expect(JSON.parse(again.stdout).results[0]).toMatchObject({
    status: "noop",
    reason: "UP_TO_DATE",
  });
  expect(requests).toEqual(["/index.json", "/index.json", "/index.json"]);
});

test("OSS update shows each agent's link failure and the next preflight conflict without overwriting files", async () => {
  const { home, state, invoke, run } = fixture();
  const canonical = join(home, "config", "skills", "reader");
  const blocked = join(home, ".cursor", "skills", "reader");
  const healthy = join(home, ".claude", "skills", "reader");
  mkdirSync(canonical, { recursive: true });
  mkdirSync(join(home, ".cursor", "skills"), { recursive: true });
  mkdirSync(join(home, ".claude", "skills"), { recursive: true });
  writeFileSync(join(canonical, "SKILL.md"), "legacy");
  symlinkSync(canonical, healthy, "junction");
  state.ossHash = "same-index-hash";
  const lock = join(home, "config", "skills", "skill-lock.json");
  writeFileSync(
    lock,
    JSON.stringify({
      version: 1,
      skills: { reader: { sourceType: "oss", contentHash: state.ossHash, links: [healthy] } },
    }),
  );
  // A foreign file appears between the destination check and link creation.
  const fanOut = core.fanOutSkillToAgents;
  vi.spyOn(core, "fanOutSkillToAgents").mockImplementationOnce((...args) => {
    writeFileSync(blocked, "user content");
    return fanOut(...args);
  });
  const result = await invoke(["update", "--all", "--output", "text"]);
  expect(result.exitCode, result.stderr).toBe(1);
  const rows = result.stdout.split("\n");
  expect(rows.find((line) => line.includes(blocked))).toMatch(
    /cursor\s+user\s+failed\s+LINK_FAILED/,
  );
  expect(rows.find((line) => line.includes(healthy))).toMatch(
    /claude-code\s+user\s+noop\s+UP_TO_DATE/,
  );
  expect(result.stdout).toContain("existing file/dir not managed by bl skill");
  expect(result.stderr).toContain("existing file/dir not managed by bl skill");
  expect(JSON.parse(readFileSync(lock, "utf8")).skills.reader.links).toEqual([healthy]);

  const conflict = await invoke(["update", "--name", "reader"]);
  expect(conflict.exitCode).toBe(1);
  expect(conflict.stdout).toMatch(/cursor\s+user\s+failed\s+UNTRACKED_CONFLICT/);
  expect(conflict.stdout).toContain(blocked);
  const json = await run(["update", "--all"]);
  expect(json.exitCode).toBe(1);
  expect(JSON.parse(json.stdout).results[0]).toMatchObject({
    reason: "UNTRACKED_CONFLICT",
    agent_results: [
      { agent: "cursor", installed_path: blocked, status: "failed", reason: "UNTRACKED_CONFLICT" },
    ],
  });
  expect(readFileSync(blocked, "utf8")).toBe("user content");
  expect(lstatSync(healthy).isSymbolicLink()).toBe(true);
});

// POSIX preserves the literal ".." in a symlink. Windows junctions normalize it on creation.
test.runIf(process.platform !== "win32").each(["direct", "bridge", "unrecorded"])(
  "legacy OSS update rejects a link that relies on an old package directory (%s)",
  async (kind) => {
    const { home, name, canonical, direct, outer, run, lock, requests } = await initLegacySkill();
    const before = readFileSync(lock);
    mkdirSync(join(canonical, "references"));
    const path = kind === "unrecorded" ? outer : direct;
    rmSync(path);
    const target = `${canonical}/references/..`;
    if (kind !== "direct") symlinkSync(target, join(home, "bridge"), "dir");
    symlinkSync(kind === "direct" ? target : join(home, "bridge"), path, "dir");
    expect(realpathSync.native(outer)).toBe(canonical);
    const link = readlinkSync(path);
    const original = readFileSync(join(outer, "SKILL.md"));
    for (const flags of [[], ["--diff"]]) {
      for (const mode of [["--dry-run"], []]) {
        const result = await run(["update", "--name", name, ...flags, ...mode]);
        expect(result.exitCode, result.stderr).toBe(1);
        expect(JSON.parse(result.stdout).results[0].reason).toBe(
          kind === "unrecorded" ? "UNTRACKED_CONFLICT" : "MODIFIED_CONFLICT",
        );
        expect(readFileSync(lock)).toEqual(before);
        expect(readlinkSync(path)).toBe(link);
        expect(readFileSync(join(outer, "SKILL.md"))).toEqual(original);
        expect(existsSync(join(canonical, "mcp-config.json"))).toBe(false);
      }
    }
    expect(requests.every((path) => path === "/index.json")).toBe(true);
  },
);

test.each(["writing the lock", "linking an agent"])(
  "legacy OSS update restores the installation if %s fails",
  async (failure) => {
    const { name, home, run, lock, canonical, direct, outer } = await initLegacySkill();
    const previous = core.computeDirContentHash(canonical);
    const fresh = join(home, ".cursor", "skills", name);
    mkdirSync(dirname(fresh), { recursive: true });
    const copy = join(home, ".qoder", "skills", name);
    mkdirSync(copy, { recursive: true });
    writeFileSync(join(copy, "SKILL.md"), readFileSync(join(canonical, "SKILL.md")));
    const ledger = JSON.parse(readFileSync(lock, "utf8"));
    ledger.skills[name].links.push(copy);
    writeFileSync(lock, JSON.stringify(ledger));
    const before = readFileSync(lock);
    if (failure === "writing the lock") {
      vi.spyOn(core, "writeSkillLock").mockImplementationOnce(() => {
        throw new Error("fixture lock write failed");
      });
    } else {
      // A dangling skills root passes the missing-target check, but cannot receive a link.
      mkdirSync(join(home, ".trae"));
      symlinkSync(join(home, "missing"), join(home, ".trae", "skills"), "junction");
    }
    const result = await run(["update", "--name", name]);
    expect(result.exitCode).toBe(1);
    if (failure === "writing the lock")
      expect(result.stderr).toContain("fixture lock write failed");
    else
      expect(JSON.parse(result.stdout).results[0]).toMatchObject({
        reason: "LINK_FAILED",
        agent_results: [{ agent: "trae", reason: "LINK_FAILED" }],
      });
    expect(readFileSync(lock)).toEqual(before);
    expect(core.computeDirContentHash(canonical)).toBe(previous);
    expect(realpathSync.native(outer)).toBe(canonical);
    expect(realpathSync.native(direct)).toBe(canonical);
    expect(lstatSync(copy).isDirectory()).toBe(true);
    expect(core.computeDirContentHash(copy)).toBe(previous);
    expect(lstatSync(fresh, { throwIfNoEntry: false })).toBeUndefined();
  },
);

test.each(["update", "repair", "restore"])(
  "OSS %s rollback continues past blocked paths and reports the original failure",
  async (operation) => {
    const { name, home, run, invoke, lock, canonical, direct, outer, state } =
      await initLegacySkill();
    const previous = core.computeDirContentHash(canonical);
    const blocked = [".cursor", ".factory"].map((root) => join(home, root, "skills", name));
    const later = join(home, ".qoder", "skills", name);
    for (const path of [...blocked, later]) mkdirSync(dirname(path), { recursive: true });
    if (operation === "restore") blockedRestores.add(blocked[1]!);
    else for (const path of blocked) blockedRemovals.add(path);
    if (operation !== "repair") {
      // A blocked replacement may also keep its own backup from being restored.
      // It must not prevent restoring the later copy or mask the link failure.
      const ledger = JSON.parse(readFileSync(lock, "utf8"));
      for (const path of [blocked[1]!, later]) {
        mkdirSync(path);
        writeFileSync(join(path, "SKILL.md"), readFileSync(join(canonical, "SKILL.md")));
        ledger.skills[name].links.push(path);
      }
      writeFileSync(lock, JSON.stringify(ledger));
      mkdirSync(join(home, ".trae"));
      symlinkSync(join(home, "missing"), join(home, ".trae", "skills"), "junction");
    } else {
      state.ossHash = previous;
      vi.spyOn(core, "writeSkillLock").mockImplementationOnce(() => {
        throw new Error("fixture lock write failed");
      });
    }
    const before = readFileSync(lock);
    const args = ["update", "--name", name];
    const result = operation === "repair" ? await invoke(args) : await run(args);
    expect(result.exitCode).toBe(1);
    expect(readFileSync(lock)).toEqual(before);
    expect(core.computeDirContentHash(canonical)).toBe(previous);
    expect(realpathSync.native(direct)).toBe(canonical);
    expect(realpathSync.native(outer)).toBe(canonical);
    if (operation === "repair") {
      expect(lstatSync(later, { throwIfNoEntry: false })).toBeUndefined();
      expect(result.stderr).toContain("fixture lock write failed");
      for (const path of blocked) expect(result.stderr).toContain(JSON.stringify(path));
      return;
    }
    expect(lstatSync(later).isDirectory()).toBe(true);
    expect(core.computeDirContentHash(later)).toBe(previous);
    expect(JSON.parse(result.stdout).results[0]).toMatchObject({
      reason: "LINK_FAILED",
      agent_results: [{ agent: "trae", reason: "LINK_FAILED" }],
    });
    expect(result.stderr).toContain("LINK_FAILED");
    const diagnostics = result.stderr
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    if (operation === "restore") {
      expect(diagnostics).toContainEqual({
        warning: expect.objectContaining({
          code: "SKILL_ROLLBACK_FAILED",
          details: expect.objectContaining({
            restore_errors: [expect.stringContaining(`fixture restore failed: ${blocked[1]}`)],
          }),
        }),
      });
      return;
    }
    expect(diagnostics).toContainEqual({
      warning: expect.objectContaining({
        code: "SKILL_ROLLBACK_FAILED",
        details: expect.objectContaining({
          failures: expect.arrayContaining(
            blocked.map((path) =>
              expect.objectContaining({ path, message: "fixture path in use" }),
            ),
          ),
        }),
      }),
    });
  },
);

test("legacy OSS removal restores the canonical package, symlink, fallback copy and ledger on commit failure", async () => {
  const { home, run, requests } = fixture();
  const root = join(home, "config", "skills");
  const canonical = join(root, "reader");
  const link = join(home, ".claude", "skills", "reader");
  const copy = join(home, ".cursor", "skills", "reader");
  for (const path of [canonical, copy]) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "SKILL.md"), "original");
  }
  mkdirSync(join(home, ".claude", "skills"), { recursive: true });
  symlinkSync(canonical, link, "junction");
  const lock = join(root, "skill-lock.json");
  writeFileSync(
    lock,
    JSON.stringify({
      version: 1,
      skills: {
        reader: { sourceType: "oss", links: [link, copy] },
      },
    }),
  );
  const before = readFileSync(lock);
  vi.spyOn(core, "writeSkillLock").mockImplementationOnce(() => {
    expect(
      [canonical, link, copy].every((path) => !lstatSync(path, { throwIfNoEntry: false })),
    ).toBe(true);
    throw new Error("fixture lock write failed");
  });
  const args = ["remove", "--name", "reader"];
  const failed = await run(args);
  expect(failed.exitCode).toBe(1);
  expect(failed.stderr).toContain("fixture lock write failed");
  expect(readFileSync(lock)).toEqual(before);
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
  for (const path of [canonical, link, copy])
    expect(readFileSync(join(path, "SKILL.md"), "utf8")).toBe("original");
  expect((await run(args)).exitCode).toBe(0);
  expect(JSON.parse(readFileSync(lock, "utf8")).skills).toEqual({});
  expect(requests).toEqual([]);
});

test("OSS update checks use one catalog read, notify without modifying installs and use the cache on offline removal", async () => {
  const { home, state, run, requests } = fixture();
  state.ossHash = "new-index-hash";
  const root = join(home, "config", "skills");
  for (const name of ["reader", "old"]) {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, "SKILL.md"), "original");
  }
  const record = { sourceType: "oss", contentHash: "old-index-hash" };
  const lock = join(root, "skill-lock.json");
  writeFileSync(lock, JSON.stringify({ version: 1, skills: { reader: record, old: record } }));
  const before = readFileSync(lock);
  const list = await run(["list", "--source", "oss"], { DASHSCOPE_API_KEY: "" });
  expect(list.exitCode, list.stderr).toBe(0);
  expect(JSON.parse(list.stderr)).toMatchObject({
    warning: {
      code: "SKILL_UPDATE_AVAILABLE",
      details: { update_command: "bl skill update --source oss" },
    },
  });
  expect(readFileSync(lock)).toEqual(before);
  expect(readFileSync(join(root, "reader", "SKILL.md"), "utf8")).toBe("original");
  expect(requests.splice(0)).toEqual(["/index.json"]);
  const removal = await run(["remove", "--name", "old"]);
  expect(removal.exitCode, removal.stderr).toBe(0);
  expect(removal.stderr).toContain("SKILL_UPDATE_AVAILABLE");
  expect(requests).toEqual([]);
});
