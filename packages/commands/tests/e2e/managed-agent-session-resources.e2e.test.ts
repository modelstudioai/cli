import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { LocalFileStateBackend, StateManager } from "@openagentpack/sdk";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { stringify } from "yaml";
import { parseStdoutJson, runCommandE2e, runCommandInProcess } from "./helpers.ts";
import type { E2eRouteExports } from "./topic-routes.ts";

const ROUTES: E2eRouteExports = {
  "managed-agent session create": "managedAgentSessionCreate",
  "managed-agent session run": "managedAgentSessionRun",
};
const directories: string[] = [];
const servers: Server[] = [];
const PRIVATE_TOKEN = "fake-session-resource-private-token";
const GITHUB_RESOURCE = {
  type: "github_repository",
  url: "https://github.com/example/synthetic-review",
  authorization_token: PRIVATE_TOKEN,
};
const INPUT_FORMS = ["inline", "file"] as const;

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.closeAllConnections();
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Session create and run mount YAML defaults and explicit Memory Library overrides", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bl-memory-library-e2e-"));
  directories.push(directory);
  const configPath = join(directory, "agents.yaml");
  const sessionPath = "/api/v1/agentstudio/sessions";
  const sessionId = "sess_memory_library_e2e";
  const agentId = "agent_memory_library_e2e";
  const environmentId = "env_memory_library_e2e";
  const library = {
    type: "memory_library",
    memory_store_id: "library_customer_notes",
    entity_id: "customer_yaml",
    access: "read_only",
    description: "Recall project decisions",
    project_ids: ["fact_decisions", "skill_runbook"],
    profile_schema: "profile_preferences",
  };
  const override = {
    type: "memory_library",
    memory_store_id: "library_customer_notes",
    entity_id: "customer_override",
  };
  const requests: Record<string, unknown>[] = [];
  const session = {
    id: sessionId,
    agent: { id: agentId },
    environment_id: environmentId,
    status: "completed",
  };
  const server = createServer(async (request, response) => {
    const path = request.url ?? "";
    response.setHeader("content-type", "application/json");
    if (request.method === "POST" && path === sessionPath) {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      requests.push(body);
      response.end(JSON.stringify({ ...session, resources: body.resources }));
    } else if (request.method === "POST" && path === `${sessionPath}/${sessionId}/events`) {
      request.resume();
      response.end(JSON.stringify({ id: "evt_memory_library_e2e" }));
    } else if (request.method === "GET" && path.startsWith(`${sessionPath}/${sessionId}/events?`)) {
      response.end(
        JSON.stringify({
          data: [
            {
              id: "evt_memory_session_done",
              type: "session_status",
              content: [{ type: "data", data: { session_status: "completed" } }],
            },
          ],
          has_more: false,
          next_page: null,
        }),
      );
    } else if (request.method === "GET" && path === `${sessionPath}/${sessionId}`) {
      response.end(JSON.stringify(session));
    } else {
      response.writeHead(404);
      response.end(JSON.stringify({ message: `Unexpected request ${request.method} ${path}` }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local server address");
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1/agentstudio`;
  const config = stringify({
    version: "1",
    providers: { bailian: { base_url: baseUrl } },
    environments: { sandbox: { environment_id: environmentId, config: { type: "cloud" } } },
    agents: {
      assistant: {
        model: "performance",
        instructions: "Recall past decisions.",
        environment: "sandbox",
        resources: [{ ...library, entity_id: `\${BL_TEST_MEMORY_LIBRARY_ENTITY}` }],
      },
    },
  });
  writeFileSync(configPath, config);
  writeFileSync(join(directory, "config.json"), JSON.stringify({ api_key: "test-memory-library" }));
  const overridePath = join(directory, "resource.json");
  writeFileSync(overridePath, JSON.stringify(override));
  const backend = new LocalFileStateBackend({ configPath });
  const statePath = backend.getStatePath({ projectId: basename(directory) });
  const state = StateManager.initialize(statePath);
  state.setResource({
    address: { type: "agent", name: "assistant", provider: "bailian" },
    remote_id: agentId,
    content_hash: "test-agent-hash",
  });
  await state.save();
  const stateBefore = readFileSync(statePath, "utf8");
  const run = (args: string[]) =>
    runCommandInProcess(
      ROUTES,
      [
        "managed-agent",
        "session",
        ...args,
        "--agent",
        "assistant",
        "--file",
        configPath,
        "--output",
        "json",
      ],
      {
        BAILIAN_CONFIG_DIR: directory,
        AGENTS_CONFIG_PATH: join(directory, "provider-config.json"),
        BAILIAN_E2E: "0",
        DO_NOT_TRACK: "1",
        BL_TEST_MEMORY_LIBRARY_ENTITY: library.entity_id,
        DASHSCOPE_API_KEY: "test-memory-library",
        DASHSCOPE_BASE_URL: "https://ws-test.cn-beijing.maas.aliyuncs.com",
        BAILIAN_API_KEY: "",
        BAILIAN_BASE_URL: "",
        HTTP_PROXY: "",
        HTTPS_PROXY: "",
        ALL_PROXY: "",
        http_proxy: "",
        https_proxy: "",
        all_proxy: "",
        NO_PROXY: "127.0.0.1,localhost",
      },
      { cwd: directory },
    );

  const preview = await run(["create", "--resource", `@${overridePath}`, "--dry-run"]);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(parseStdoutJson(preview.stdout)).toMatchObject({
    would_create_session: { resources: [override] },
  });
  const mixed = await run([
    "create",
    "--resource",
    JSON.stringify(override),
    "--memory-stores",
    "notes",
  ]);
  expect(mixed.exitCode, mixed.stderr).toBe(2);
  expect(mixed.stderr).toContain("cannot combine memory_library and builtin memory_store");
  expect(requests).toEqual([]);

  const created = await run(["create"]);
  expect(created.exitCode, created.stderr).toBe(0);
  const explicit = await run(["create", "--resource", JSON.stringify(override)]);
  expect(explicit.exitCode, explicit.stderr).toBe(0);
  const executed = await run([
    "run",
    "--no-stream",
    "--prompt",
    "Recall preferences",
    "--resource",
    `@${overridePath}`,
  ]);
  expect(executed.exitCode, executed.stderr).toBe(0);
  expect(parseStdoutJson(executed.stdout)).toMatchObject({ session_id: sessionId });
  const expectedOverride = {
    type: "memory_store",
    provider: "agentstudio_memory",
    memory_store_id: override.memory_store_id,
    entity_id: override.entity_id,
    access: "read_write",
  };
  expect(requests.map((request) => request.resources)).toEqual([
    [{ ...library, type: "memory_store", provider: "agentstudio_memory" }],
    [expectedOverride],
    [expectedOverride],
  ]);
  expect(readFileSync(configPath, "utf8")).toBe(config);
  expect(readFileSync(statePath, "utf8")).toBe(stateBefore);
});

function fixture(resource: Record<string, unknown>, inputForm: (typeof INPUT_FORMS)[number]) {
  const directory = mkdtempSync(join(tmpdir(), "bl-session-resources-e2e-"));
  directories.push(directory);
  const json = JSON.stringify(resource);
  const resourcePath = join(directory, "resource.json");
  if (inputForm === "file") writeFileSync(resourcePath, json);
  return {
    resourceArgument: inputForm === "file" ? `@${resourcePath}` : json,
    configPath: join(directory, "missing-project.yaml"),
  };
}

function runSession(action: string, resourceFixture: ReturnType<typeof fixture>, dryRun: boolean) {
  return runCommandE2e(
    ROUTES,
    [
      "managed-agent",
      "session",
      action,
      ...(action === "run" ? ["--prompt", "hello"] : []),
      "--resource",
      resourceFixture.resourceArgument,
      "--file",
      resourceFixture.configPath,
      ...(dryRun ? ["--dry-run"] : []),
      "--output",
      "json",
      "--quiet",
    ],
    {
      DASHSCOPE_API_KEY: undefined,
      BAILIAN_API_KEY: undefined,
      BAILIAN_E2E: "0",
      DO_NOT_TRACK: "1",
    },
  );
}

describe("e2e: managed-agent Session resource provider validation", () => {
  test.each(
    ["create", "run"].flatMap((action) =>
      INPUT_FORMS.flatMap((inputForm) =>
        [true, false].map((dryRun) => ({ action, inputForm, dryRun })),
      ),
    ),
  )(
    "Session $action rejects $inputForm GitHub resources before auth or preview (dry-run: $dryRun)",
    async ({ action, inputForm, dryRun }) => {
      const result = await runSession(action, fixture(GITHUB_RESOURCE, inputForm), dryRun);
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("Bailian Session resources only support memory_store");
      expect(result.stderr).toContain("百炼 Session 资源仅支持 memory_store");
      expect(`${result.stdout}\n${result.stderr}`).not.toContain(PRIVATE_TOKEN);
      expect(`${result.stdout}\n${result.stderr}`).not.toContain(GITHUB_RESOURCE.type);
    },
  );

  test.each(INPUT_FORMS)(
    "does not echo an arbitrary resource type from %s input",
    async (inputForm) => {
      const privateType = "fake-private-resource-type";
      const result = await runSession(
        "create",
        fixture({ ...GITHUB_RESOURCE, type: privateType }, inputForm),
        true,
      );
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("Bailian Session resources only support memory_store");
      expect(`${result.stdout}\n${result.stderr}`).not.toContain(privateType);
      expect(`${result.stdout}\n${result.stderr}`).not.toContain(PRIVATE_TOKEN);
    },
  );

  test.each([
    { action: "create", inputForm: "inline" },
    { action: "run", inputForm: "file" },
  ] as const)(
    "Session $action still previews $inputForm Memory Store resources",
    async ({ action, inputForm }) => {
      const resource = {
        type: "memory_store",
        memory_store: "notes",
        access: "read_only",
        instructions: "Use the project notes",
      };
      const result = await runSession(action, fixture(resource, inputForm), true);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(parseStdoutJson(result.stdout)).toMatchObject({
        [action === "create" ? "would_create_session" : "would_run"]: {
          provider: "bailian",
          resources: [resource],
        },
      });
    },
  );
});
