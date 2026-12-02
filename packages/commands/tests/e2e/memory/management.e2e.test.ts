import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { httpTransport } from "bailian-cli-core";
import { afterAll, beforeAll, beforeEach, afterEach, expect, test, vi } from "vite-plus/test";
import { runCommandInProcess, runCommandE2e } from "../helpers.ts";
import { MEMORY_MANAGEMENT_ROUTES as routes } from "../topic-routes.ts";

const library = {
  memory_library_id: "lib",
  name: "travel",
  is_default: true,
  description: "rail preferences",
};
const rule = {
  memory_library_id: "lib",
  project_id: "project",
  name: "rail",
  memory_type: "observation",
  is_default: true,
};
const entity = { memory_library_id: "lib", entity_id: "u/1", type: "user", profile_count: 0 };
const stats = {
  observation_count: 0,
  skill_count: 0,
  memory_entity_count: 0,
  user_profile_count: 0,
};
const meta = { total: 12, page_size: 1, page_num: 2 };
const scope = ["--library-id", "lib"];
const project = ["--project-id", "project"];
const located = [...scope, ...project];
const scopeQuery = { memory_library_id: "lib" };
const folder = mkdtempSync(join(tmpdir(), "bl-management-test-"));
const env = {
  BAILIAN_CONFIG_DIR: folder,
  DASHSCOPE_API_KEY: "fixture-key",
  BAILIAN_WORKSPACE_ID: "ws-test",
  HTTP_PROXY: "",
  HTTPS_PROXY: "",
  http_proxy: "",
  https_proxy: "",
  NODE_OPTIONS: "",
};
const prefix = "/api/v2/apps/memory/";
const calls: {
  method?: string;
  path: string;
  query: Record<string, string>;
  body?: unknown;
  authorization?: string;
}[] = [];
let status = 200,
  payload: unknown;
const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString();
  const url = new URL(req.url!, "http://localhost");
  calls.push({
    method: req.method,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    body: raw ? JSON.parse(raw) : undefined,
    authorization: req.headers.authorization,
  });
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
});
let origin: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("missing loopback port");
  origin = "http://127.0.0.1:" + address.port;
});
beforeEach(() => {
  calls.length = 0;
  status = 200;
  payload = { request_id: "rid" };
  writeFileSync(join(folder, "config.json"), JSON.stringify({ language: "en-US" }));
  const fetch = httpTransport.fetch;
  vi.spyOn(httpTransport, "fetch").mockImplementation((input, init) => {
    const target = new URL(input instanceof Request ? input.url : input);
    expect(target.origin).toBe("https://ws-test.cn-beijing.maas.aliyuncs.com");
    return fetch(new URL(target.pathname + target.search, origin), init);
  });
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(folder, { recursive: true, force: true });
});
const run = (path: string, args: string[], format = "json") =>
  runCommandInProcess(routes, ["memory", ...path.split(" "), ...args, "--output", format], env);

type Case = {
  path: string;
  args: string[];
  method: string;
  endpoint: string;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
  response: Record<string, unknown>;
};
const cases: Case[] = [
  {
    path: "library create",
    args: ["--name", "travel"],
    method: "POST",
    endpoint: "libraries",
    body: { name: "travel" },
    response: library,
  },
  {
    path: "library list",
    args: ["--keyword", "rail &", "--page", "2", "--page-size", "1"],
    method: "GET",
    endpoint: "libraries",
    query: { keyword: "rail &", page_num: "2", page_size: "1" },
    response: { ...meta, memory_libraries: [library] },
  },
  {
    path: "library get",
    args: ["--library-id", "a/b%", "--statistics"],
    method: "GET",
    endpoint: "libraries/a%2Fb%25",
    query: { need_statistics: "true" },
    response: { ...library, ...stats },
  },
  {
    path: "library update",
    args: [...scope, "--description", ""],
    method: "PATCH",
    endpoint: "libraries/lib",
    body: { description: "" },
    response: library,
  },
  {
    path: "library delete",
    args: scope,
    method: "DELETE",
    endpoint: "libraries/lib",
    response: {},
  },
  {
    path: "rule create",
    args: [...scope, "--name", "r", "--instruction-type", "custom"],
    method: "POST",
    endpoint: "memory_projects",
    body: { ...scopeQuery, name: "r", instruction_type: "custom" },
    response: rule,
  },
  {
    path: "rule list",
    args: [...scope, "--memory-type", "skill"],
    method: "GET",
    endpoint: "memory_projects",
    query: { ...scopeQuery, memory_type: "skill" },
    response: { ...meta, memory_projects: [] },
  },
  {
    path: "rule get",
    args: [...scope, "--project-id", "a/b%"],
    method: "GET",
    endpoint: "memory_projects/a%2Fb%25",
    query: scopeQuery,
    response: rule,
  },
  {
    path: "rule update",
    args: [...located, "--auto-refresh", "false", "--expired-in-days", "-1", "--description", ""],
    method: "PATCH",
    endpoint: "memory_projects/project",
    body: { ...scopeQuery, auto_refresh: false, expired_in_days: -1, description: "" },
    response: rule,
  },
  {
    path: "rule delete",
    args: located,
    method: "DELETE",
    endpoint: "memory_projects/project",
    query: scopeQuery,
    response: {},
  },
  {
    path: "entity list",
    args: [...scope, "--entity-type", "user", "--keyword", "u", "--page", "2"],
    method: "GET",
    endpoint: "entities",
    query: { ...scopeQuery, entity_type: "user", keyword: "u", page_num: "2" },
    response: { ...meta, memory_entities: [entity] },
  },
  {
    path: "entity get",
    args: [...scope, "--entity-id", "u/1"],
    method: "GET",
    endpoint: "entity",
    query: { ...scopeQuery, entity_id: "u/1" },
    response: entity,
  },
];
test.each(cases)(
  "$path previews without transport and sends one authenticated request",
  async (entry) => {
    payload = { ...entry.response, request_id: "rid" };
    const preview = await run(entry.path, [...entry.args, "--dry-run"]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    const data = JSON.parse(preview.stdout);
    expect(data.method).toBe(entry.method);
    expect(data.request).toEqual(entry.body);
    const url = new URL(data.endpoint);
    expect(url.pathname).toBe(prefix + entry.endpoint);
    expect(Object.fromEntries(url.searchParams)).toEqual(entry.query ?? {});
    expect(calls).toHaveLength(0);
    const result = await run(entry.path, [
      ...entry.args,
      ...(entry.method === "DELETE" ? ["--yes"] : []),
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(payload);
    expect(calls).toEqual([
      {
        method: entry.method,
        path: prefix + entry.endpoint,
        query: entry.query ?? {},
        body: entry.body,
        authorization: "Bearer fixture-key",
      },
    ]);
  },
);

test.each(["library delete", "rule delete"])(
  "%s rejects missing, empty and whitespace IDs even when confirmed",
  async (path) => {
    const ids = path === "rule delete" ? [...scope, ...project] : scope;
    for (let pos = 0; pos < ids.length; pos += 2)
      for (const value of [undefined, "", "  "]) {
        const args = [...ids];
        args.splice(pos, 2, ...(value === undefined ? [] : [ids[pos]!, value]));
        const result = await run(path, [...args, "--yes"]);
        expect(result.exitCode, result.stderr).toBe(2);
      }
    expect(calls).toHaveLength(0);
  },
);
test.each(["library delete", "rule delete"])(
  "%s requires confirmation and preserves a gateway rejection",
  async (path) => {
    const args = path === "library delete" ? scope : located;
    const confirm = await run(path, args);
    expect(confirm.exitCode, confirm.stderr).toBe(7);
    expect(confirm.stderr).toContain("requires_confirmation");
    expect(calls).toHaveLength(0);
    status = 403;
    payload = {
      code: "PermissionDenied",
      message: "forbidden on gateway",
      request_id: "rid-denied",
    };
    const denied = await run(path, [...args, "--yes"]);
    expect(denied.exitCode).toBe(1);
    expect(denied.stderr).toContain("PermissionDenied");
    expect(denied.stderr).toContain("rid-denied");
    expect(denied.stderr).toContain("403");
    expect(calls).toHaveLength(1);
    if (path === "rule delete") {
      status = 404;
      payload = {
        code: "MemoryProjectNotFound",
        message: "original rule error",
        request_id: "rid-missing",
      };
      const missing = await run(path, [...args, "--yes"]);
      expect(missing.exitCode).toBe(1);
      expect(JSON.parse(missing.stderr).error).toMatchObject({
        http_status: 404,
        api_code: "MemoryProjectNotFound",
        message: "original rule error",
        request_id: "rid-missing",
      });
      expect(calls).toHaveLength(2);
    }
  },
);

test.each([
  ["--custom-instruction", "new", "custom_instruction"],
  ["--custom-instruction", "", "custom_instruction"],
  ["--instruction-type", "default", "instruction_type"],
  ["--instruction-type", "", "instruction_type"],
])("rule update preserves %s=%j", async (flag, value, key) => {
  const result = await run("rule update", [...project, flag, value]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(calls.map((entry) => entry.body)).toEqual([{ [key]: value }]);
});
test("skill creation and minimal observation creation leave defaults to the gateway", async () => {
  for (const args of [
    [],
    ["--memory-type", "skill", "--plan-version", "pro", "--extract-scene", "intelligent"],
  ]) {
    const result = await run("rule create", ["--name", "r", ...args]);
    expect(result.exitCode, result.stderr).toBe(0);
  }
  expect(calls.map((entry) => entry.body)).toEqual([
    { name: "r" },
    { name: "r", memory_type: "skill", plan_version: "pro", extract_scene: "intelligent" },
  ]);
});
test.each([
  ["library delete", ["--library-id", "..", "--yes"]],
  ["rule delete", [...scope, "--project-id", ".", "--yes"]],
  ["library update", scope],
  ["rule update", located],
  ["rule update", [...project, "--memory-type", "skill"]],
  ["library create", ["--name", "  "]],
  ["rule create", ["--name", "x".repeat(33)]],
  ["library create", ["--name", "n", "--description", "x".repeat(129)]],
  ["rule create", ["--name", "n", "--description", "x".repeat(513)]],
  ...[
    ["--plan-version", "lite"],
    ["--instruction-type", "custom"],
    ["--extract-scene", "efficient"],
  ].map((args) => ["rule create", ["--name", "n", "--memory-type", "skill", ...args]]),
  ["rule update", [...project, "--plan-version", "lite", "--support-multi-modal", "true"]],
  ["rule create", ["--name", "n", "--plan-version", "lite", "--extract-scene", "intelligent"]],
  ...["0", "181", "1.5", "-2"].map((n) => ["rule update", [...project, "--expired-in-days", n]]),
  ["rule create", ["--name", "n", "--is-default", "true"]],
  ["library update", [...scope, "--is-default", "true"]],
  ["entity list", ["--entity-type", "agent"]],
  ["entity get", ["--entity-id", "user"]],
  ...["library list", "rule list", "entity list"].flatMap((path) =>
    [
      ["--page", "0"],
      ["--page", "2001"],
      ["--page-size", "101"],
      ["--page", "1.5"],
      ["--page-size", "0"],
    ].map((args) => [path, args]),
  ),
] as [string, string[]][])("%s rejects invalid fields %j before transport", async (path, args) => {
  const result = await run(path, args);
  expect(result.exitCode, result.stderr).toBe(2);
  expect(calls).toHaveLength(0);
});

test.each(["en-US", "zh-CN"])(
  "renders %s help, descriptions, empty pages and zero counts",
  async (language) => {
    writeFileSync(join(folder, "config.json"), JSON.stringify({ language }));
    const zh = language === "zh-CN";
    for (const entry of cases) {
      const result = await run(entry.path, ["--help"]);
      expect(result.exitCode, result.stderr).toBe(0);
      const help = result.stdout + result.stderr;
      expect(help).toContain("bl memory " + entry.path);
      expect(help).toContain("--workspace-id");
      if (entry.path.endsWith("create")) expect(help).toContain(zh ? "建议填写" : "recommended");
      if (entry.path.endsWith("delete")) expect(help).toContain("--yes");
    }
    payload = { ...library, ...stats };
    let view = await run("library get", [...scope, "--statistics"], "text");
    expect(view.stdout).toContain("rail preferences");
    expect(view.stdout).toContain(zh ? "（默认）" : "(default)");
    for (const name of zh
      ? ["观察节点", "技能节点", "实体", "画像"]
      : ["Observations", "Skills", "Entities", "Profiles"])
      expect(view.stdout).toContain(name + " 0");
    payload = { ...meta, memory_entities: [entity] };
    view = await run("entity list", [], "text");
    expect(view.stdout).toContain("[u/1] user");
    expect(view.stdout).toContain(zh ? "画像 0" : "Profiles 0");
    expect(view.stdout).not.toContain(zh ? "观察节点" : "Observations");
    payload = {
      ...meta,
      memory_projects: [rule, { ...rule, project_id: "other", description: "hotels" }],
    };
    view = await run("rule list", [], "text");
    expect(view.stdout).toContain("[project] rail");
    expect(view.stdout).toContain("hotels");
    expect(view.stdout).not.toContain("undefined");
    payload = { ...meta, memory_libraries: [] };
    view = await run("library list", ["--page", "2000", "--page-size", "100"]);
    expect(JSON.parse(view.stdout)).toEqual(payload);
    payload = { ...library, description: undefined };
    view = await run("library get", scope, "text");
    expect(view.stdout).toContain("[lib] travel");
    expect(view.stdout).not.toContain("undefined");
    payload = { ...rule, description: "rule purpose" };
    view = await run("rule get", project, "text");
    expect(view.stdout).toContain("rule purpose");
    payload = library;
    view = await run("library get", scope);
    expect(view.exitCode).toBe(0);
    expect(calls.at(-1)?.query).toEqual({});
  },
);
test("missing workspace is reported locally in both languages", async () => {
  for (const language of ["en-US", "zh-CN"]) {
    writeFileSync(join(folder, "config.json"), JSON.stringify({ language }));
    for (const entry of cases) {
      const result = await runCommandInProcess(
        routes,
        ["memory", ...entry.path.split(" "), ...entry.args, "--dry-run", "--output", "json"],
        { ...env, BAILIAN_WORKSPACE_ID: "" },
      );
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stderr).toContain(language === "en-US" ? "Workspace ID" : "工作空间 ID");
    }
  }
  expect(calls).toHaveLength(0);
});
test("maximum pagination and valid partial rule configurations are preserved", async () => {
  for (const path of ["library list", "rule list", "entity list"]) {
    const result = await run(path, ["--page", "2000", "--page-size", "100"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(calls.at(-1)?.query).toEqual({ page_num: "2000", page_size: "100" });
  }
  const changed = await run("rule update", [...located, "--support-multi-modal", "true"]);
  expect(changed.exitCode, changed.stderr).toBe(0);
  expect(calls.at(-1)?.body).toEqual({ ...scopeQuery, support_multi_modal: true });
  const created = await run("rule create", [
    "--name",
    "multimodal",
    "--memory-type",
    "observation",
    "--support-multi-modal",
    "true",
    "--extract-scene",
    "intelligent",
  ]);
  expect(created.exitCode, created.stderr).toBe(0);
});
test("rule details show the selected scope and explicit false policies", async () => {
  payload = {
    ...rule,
    auto_refresh: false,
    expired_in_days: -1,
    custom_instruction: "Extract train preferences.",
  };
  const result = await run("rule get", located, "text");
  expect(result.stdout).toContain("Library lib");
  expect(result.stdout).toContain("Refresh on recall false");
  expect(result.stdout).toContain("Expiration (days) -1");
  expect(result.stdout).toContain("Extract train preferences.");
});
test("subprocess resolves the product-style route and preserves an empty patch value", async () => {
  const result = await runCommandE2e(
    routes,
    ["memory", "library", "update", ...scope, "--description", "", "--dry-run", "--output", "json"],
    env,
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).request).toEqual({ description: "" });
});
