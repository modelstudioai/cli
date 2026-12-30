import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const temporary: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture(workspaceId?: string, region = "cn-beijing") {
  const apiOrigin = workspaceId ? `https://${workspaceId}.${region}.maas.aliyuncs.com` : origin;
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
    DASHSCOPE_BASE_URL: apiOrigin,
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
        const files = {
          "SKILL.md": `---\nname: ${name}\ndescription: Public fixture\n---\n`,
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
  const publicOnly = await run(["update", "--all", "--dry-run"], {
    ...noKey,
    DASHSCOPE_BASE_URL: "invalid-address",
  });
  expect(publicOnly.exitCode, publicOnly.stderr).toBe(0);
  expect(JSON.parse(publicOnly.stdout).results).toEqual([]);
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
    expect(result.exitCode, result.stderr).toBe(3);
    expect(result.stderr).toMatch(/API key/i);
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

test.each([["--name", "reader"], ["--all"]])(
  "international OSS install skips MCP by default for %s",
  async (...selector) => {
    const { run, requests, state } = fixture("ws-sg", "ap-southeast-1");
    state.manifest = JSON.stringify({ finance: { serverCode: "market-finance" } });
    const result = await run(["add", ...selector], {
      DASHSCOPE_API_KEY: "",
      DASHSCOPE_BASE_URL: "https://ws-sg.ap-southeast-1.maas.aliyuncs.com",
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      summary: { succeeded: 1 },
      mcp_dependency_status: "disabled",
    });
    expect(requests.some((path) => path.includes("/mcp/"))).toBe(false);
  },
);

test("international OSS install activates MCP only on explicit opt-in", async () => {
  const { run, requests, state } = fixture("ws-sg", "ap-southeast-1");
  state.manifest = JSON.stringify({ finance: { serverCode: "market-finance" } });
  const args = ["add", "--name", "reader"];
  const env = { DASHSCOPE_BASE_URL: "https://ws-sg.ap-southeast-1.maas.aliyuncs.com" };
  const installed = await run(args, env);
  expect(installed.exitCode, installed.stderr).toBe(0);
  expect(requests.some((path) => path.includes("/mcp/"))).toBe(false);
  const optedIn = await run([...args, "--with-mcp", "true"], env);
  expect(optedIn.exitCode, optedIn.stderr).toBe(0);
  expect(requests).toContain("/api/v1/mcp/servers/market-finance/activate");
});

test("OSS install checks MCP on the international origin only when enabled", async () => {
  const { run, requests, state } = fixture("ws-sg", "ap-southeast-1");
  state.manifest = JSON.stringify({ finance: { serverCode: "market-finance" } });
  const args = ["add", "--name", "reader"];
  const env = { DASHSCOPE_BASE_URL: "https://ws-sg.ap-southeast-1.maas.aliyuncs.com" };
  const preview = await run([...args, "--with-mcp", "true", "--dry-run"], env);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(requests).toContain("/api/v1/mcp/servers/market-finance");
  expect(state.active.has("market-finance")).toBe(false);
  requests.length = 0;
  const offline = await run([...args, "--with-mcp", "false"], { ...env, DASHSCOPE_API_KEY: "" });
  expect(offline.exitCode, offline.stderr).toBe(0);
  expect(JSON.parse(offline.stdout).mcp_dependency_status).toBe("disabled");
  expect(requests.every((path) => !path.includes("/mcp/"))).toBe(true);
});

test("OSS dependency activation uses the paired gateway over the environment workspace", async () => {
  const { run, requests, state } = fixture("ws-install");
  state.manifest = JSON.stringify({ finance: { serverCode: "market-finance" } });
  const result = await run(["add", "--name", "reader"], {
    BAILIAN_WORKSPACE_ID: "ws-other",
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(requests).toContain("/api/v1/mcp/servers/market-finance/activate");
  expect(state.active.has("market-finance")).toBe(true);
  expect(JSON.parse(result.stdout).mcp_dep_results).toMatchObject([
    { code: "market-finance", status: "succeeded" },
  ]);
});

test.each([["--name", "reader"], ["--all"]])(
  "OSS %s installs without MCP when only an ordinary Key is set",
  async (...selector) => {
    const { run, requests, home } = fixture();
    const result = await run(["add", ...selector], { DASHSCOPE_BASE_URL: "" });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(existsSync(join(home, "config", "skills", "reader", "SKILL.md"))).toBe(true);
    expect(requests).toEqual(["/index.json", "/reader/skill.tar.br"]);
    expect(result.stderr).not.toContain("MCP_CREDENTIALS_MISSING");
  },
);

test.each([["--name", "reader"], ["--all"]])(
  "OSS %s installs with an invalid saved Base URL and no MCP dependencies",
  async (...selector) => {
    const { home, run, requests } = fixture();
    mkdirSync(join(home, "config"), { recursive: true });
    writeFileSync(
      join(home, "config", "config.json"),
      JSON.stringify({
        base_url: "bad?secret=private-value",
        api_key: "sk-oss-saved",
      }),
    );
    const result = await run(["add", ...selector], {
      DASHSCOPE_API_KEY: "",
      DASHSCOPE_BASE_URL: "",
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(existsSync(join(home, "config", "skills", "reader", "SKILL.md"))).toBe(true);
    expect(requests).toEqual(["/index.json", "/reader/skill.tar.br"]);
    expect(result.stderr).not.toMatch(/MCP_|private-value|sk-oss-saved/);
  },
);

test.each([false, true])(
  "OSS installs with a legacy region (MCP dependencies: %s)",
  async (dependencies) => {
    const { home, run, requests, state } = fixture();
    if (dependencies)
      state.manifest = JSON.stringify({ finance: { serverCode: "market-finance" } });
    mkdirSync(join(home, "config"), { recursive: true });
    writeFileSync(
      join(home, "config", "config.json"),
      JSON.stringify({
        api_key: "sk-oss-legacy-example",
        console_region: "cn-shanghai",
      }),
    );
    const env = { DASHSCOPE_API_KEY: "", DASHSCOPE_BASE_URL: "" };
    const args = ["add", "--name", "reader"];
    const installed = await run(args, env);
    expect(installed.exitCode, installed.stderr).toBe(0);
    expect(existsSync(join(home, "config", "skills", "reader", "SKILL.md"))).toBe(true);
    expect(requests).toEqual(["/index.json", "/reader/skill.tar.br"]);
    if (dependencies) {
      expect(JSON.parse(installed.stdout)).toMatchObject({
        mcp_dependency_status: "skipped",
        mcp_dep_results: [{ reason: "unsupported_model_region" }],
      });
      expect(installed.stderr).toContain("Base URL");
      const enabled = await run([...args, "--with-mcp", "true"], env);
      expect(enabled.exitCode).toBe(3);
      expect(enabled.stderr).toContain("Base URL");
    } else expect(installed.stderr).not.toContain("MCP_");
    const cloud = await run(["add", "--code", id], env);
    expect(cloud.exitCode).toBe(2);
    expect(cloud.stderr).toContain("Unsupported model region");
    expect(requests.every((path) => !path.startsWith("/api/"))).toBe(true);
  },
);

test("OSS skips optional MCP with an invalid Base URL but explicit activation and cloud fail", async () => {
  const { run, requests, state, home } = fixture();
  state.manifest = JSON.stringify({ finance: { serverCode: "market-finance" } });
  const env = { DASHSCOPE_BASE_URL: "invalid?secret=private-value" };
  const args = ["add", "--name", "reader"];
  const result = await run(args, env);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(existsSync(join(home, "config", "skills", "reader", "SKILL.md"))).toBe(true);
  expect(JSON.parse(result.stdout)).toMatchObject({
    mcp_dependency_status: "skipped",
    mcp_dep_results: [{ code: "market-finance", status: "skipped", reason: "invalid_base_url" }],
  });
  expect(result.stderr).toContain("MCP_INVALID_BASE_URL");
  const enabled = await run([...args, "--with-mcp", "true"], env);
  expect(enabled.exitCode).toBe(3);
  expect(enabled.stderr).toContain("Base URL");
  const cloud = await run(["add", "--code", id], env);
  expect(cloud.exitCode).not.toBe(0);
  expect(cloud.stderr).toContain("Base URL");
  expect(requests.every((path) => !path.startsWith("/api/"))).toBe(true);
  expect(result.stderr + enabled.stderr + cloud.stderr).not.toContain("private-value");
});

test("OSS skips optional MCP with an unpaired key but explicit activation and cloud still fail", async () => {
  const { run, requests, state } = fixture();
  state.manifest = JSON.stringify({ finance: { serverCode: "market-finance" } });
  const env = { DASHSCOPE_BASE_URL: "" };
  const args = ["add", "--name", "reader"];
  const result = await run(args, env);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    mcp_dependency_status: "skipped",
    mcp_dep_results: [
      {
        code: "market-finance",
        status: "skipped",
        reason: "missing_credentials",
        skills: ["reader"],
      },
    ],
  });
  expect(result.stderr).toContain("DASHSCOPE_BASE_URL");
  const enabled = await run([...args, "--with-mcp", "true"], env);
  expect(enabled.exitCode).toBe(3);
  expect(enabled.stderr).toContain("DASHSCOPE_BASE_URL");
  const cloud = await run(["add", "--code", id], env);
  expect(cloud.exitCode).toBe(3);
  expect(requests.every((path) => !path.startsWith("/api/"))).toBe(true);
});

test("OSS fan-out reads the same manifest, supports explicit credentials and keeps installation available without a key", async () => {
  const { home, run, requests, state } = fixture();
  state.manifest = JSON.stringify({ finance: { serverCode: "market-finance" } });
  const args = ["add", "--name", "reader"];
  const offline = await run(args, { DASHSCOPE_API_KEY: "" });
  expect(offline.exitCode, offline.stderr).toBe(0);
  expect(JSON.parse(offline.stdout)).toMatchObject({
    summary: { succeeded: 1 },
    mcp_dep_results: [{ code: "market-finance", status: "skipped" }],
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
