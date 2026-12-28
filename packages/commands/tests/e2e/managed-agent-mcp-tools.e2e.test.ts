import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNodeMain } from "e2e/runner";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { parse, stringify } from "yaml";
import { commandsPackageRoot, parseStdoutJson, runCommandInProcess } from "./helpers.ts";
import type { E2eRouteExports } from "./topic-routes.ts";

const ROUTES: E2eRouteExports = {
  "managed-agent validate": "managedAgentValidate",
  "managed-agent apply": "managedAgentApply",
  "managed-agent agent create": "managedAgentAgentCreate",
};
const API_PATH = "/api/v1/agentstudio";
const MCP_SERVER = "market-cmgjmcp00074952";
const AGENT_ID = "agent-mcp-tools-e2e";
const directories: string[] = [];
const servers: Server[] = [];
const OVERRIDES = [
  { name: "query_financial_data", enabled: true },
  { name: "export_financial_data", enabled: false },
];
const CONFIG_CASES = [
  { label: "omitted configs", configs: undefined },
  { label: "empty configs", configs: [] },
  { label: "explicit enabled and disabled overrides", configs: OVERRIDES },
];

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

function setup(origin: string) {
  const directory = mkdtempSync(join(tmpdir(), "bl-mcp-tools-e2e-"));
  directories.push(directory);
  writeFileSync(
    join(directory, "config.json"),
    JSON.stringify({ api_key: "test-mcp-tools-key", base_url: `${origin}${API_PATH}` }),
  );
  writeFileSync(join(directory, ".env"), "\n");
  const configPath = join(directory, "agents.yaml");
  const baseUrl = `${origin}${API_PATH}`;
  writeFileSync(
    configPath,
    stringify({
      version: "1",
      providers: { bailian: { base_url: baseUrl } },
      defaults: { provider: "bailian" },
    }),
  );
  return {
    directory,
    baseUrl,
    configPath,
    env: {
      BAILIAN_CONFIG_DIR: directory,
      AGENTS_CONFIG_PATH: join(directory, "provider-config.json"),
      AGENTS_PROVIDER: "bailian",
      DASHSCOPE_API_KEY: "",
      DASHSCOPE_BASE_URL: "",
      BAILIAN_API_KEY: "",
      BAILIAN_BASE_URL: "",
      BAILIAN_WORKSPACE_ID: "",
      BAILIAN_E2E: "0",
      HTTP_PROXY: "",
      HTTPS_PROXY: "",
      ALL_PROXY: "",
      http_proxy: "",
      https_proxy: "",
      all_proxy: "",
      NO_PROXY: "127.0.0.1,localhost",
    },
  };
}

function writeProject(
  environment: ReturnType<typeof setup>,
  configs?: Array<{ name: string; enabled: boolean }>,
) {
  writeFileSync(
    environment.configPath,
    stringify({
      version: "1",
      providers: { bailian: { base_url: environment.baseUrl } },
      defaults: { provider: "bailian" },
      agents: {
        assistant: {
          model: "qwen3.8-max",
          instructions: "Use the financial data MCP tools.",
          tools: {
            builtin: ["bash"],
            mcp: [
              {
                type: "mcp_toolkit",
                mcp_server_name: MCP_SERVER,
                default_config: { enabled: true },
                ...(configs === undefined ? {} : { configs }),
              },
            ],
          },
          mcp_servers: [{ type: "official", name: MCP_SERVER }],
        },
      },
    }),
  );
}

// Keep the apply subprocess coverage for persisted YAML and State across invocations.
function run(args: string[], environment: ReturnType<typeof setup>) {
  return runNodeMain(
    join(commandsPackageRoot, "tests/e2e/harness/main.ts"),
    ["managed-agent", ...args, "--output", "json"],
    {
      cwd: environment.directory,
      env: {
        ...environment.env,
        BAILIAN_E2E_ROUTES: JSON.stringify(
          Object.entries(ROUTES).map(([path, exportName]) => ({ path, export: exportName })),
        ),
      },
    },
  );
}

async function gateway() {
  const received: Array<{ method?: string; path: string; body: Record<string, unknown> }> = [];
  let agent: Record<string, unknown> | undefined;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const path = request.url ?? "";
      const text = Buffer.concat(chunks).toString("utf8");
      const body = text ? JSON.parse(text) : {};
      received.push({ method: request.method, path, body });
      if (
        request.method === "POST" &&
        (path === `${API_PATH}/agents` || path === `${API_PATH}/agents/${AGENT_ID}`)
      ) {
        agent = { ...body, id: AGENT_ID, version: "1" };
      } else if (
        !(request.method === "GET" && path === `${API_PATH}/agents/${AGENT_ID}` && agent)
      ) {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(
          JSON.stringify({ message: `Unexpected test request: ${request.method} ${path}` }),
        );
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(agent));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local server address.");
  return { origin: `http://127.0.0.1:${address.port}`, received };
}

function expectMcpToolkit(body: Record<string, unknown>, configs = OVERRIDES) {
  expect(body.mcp_servers).toEqual([{ type: "official", name: MCP_SERVER }]);
  const tools = body.tools as Array<Record<string, unknown>>;
  expect(tools.filter((tool) => tool.type === "mcp_toolkit")).toEqual([
    {
      type: "mcp_toolkit",
      mcp_server_name: MCP_SERVER,
      default_config: { enabled: true },
      configs,
    },
  ]);
}

describe("e2e: managed-agent MCP defaults without placeholder tool configs (local HTTP)", () => {
  test.each(CONFIG_CASES)("validate and apply accept $label", async ({ configs }) => {
    const { origin, received } = await gateway();
    const environment = setup(origin);
    writeProject(environment, configs);
    const yamlBefore = readFileSync(environment.configPath, "utf8");

    const validated = await run(["validate"], environment);
    expect(validated.exitCode, validated.stderr).toBe(0);
    expect(parseStdoutJson(validated.stdout)).toMatchObject({ valid: true });
    expect(received).toEqual([]);

    const applied = await run(["apply", "--no-refresh", "--yes"], environment);
    expect(applied.exitCode, applied.stderr).toBe(0);
    expect(parseStdoutJson(applied.stdout)).toMatchObject({ succeeded: 1, failed: 0 });
    const mutations = received.filter((request) => request.method === "POST");
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toMatchObject({ path: `${API_PATH}/agents` });
    expectMcpToolkit(mutations[0]!.body, configs ?? []);
    expect(readFileSync(environment.configPath, "utf8")).toBe(yamlBefore);
  });

  test("apply removes explicit overrides and sends an empty config list on update", async () => {
    const { origin, received } = await gateway();
    const environment = setup(origin);
    writeProject(environment, OVERRIDES);
    const created = await run(["apply", "--no-refresh", "--yes"], environment);
    expect(created.exitCode, created.stderr).toBe(0);
    expectMcpToolkit(received[0]!.body);
    received.splice(0);

    writeProject(environment);
    const applied = await run(["apply", "--no-refresh", "--yes"], environment);
    expect(applied.exitCode, applied.stderr).toBe(0);
    expect(parseStdoutJson(applied.stdout)).toMatchObject({ succeeded: 1, failed: 0 });
    const mutations = received.filter((request) => request.method === "POST");
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toMatchObject({ path: `${API_PATH}/agents/${AGENT_ID}` });
    expectMcpToolkit(mutations[0]!.body, []);
  });

  test.each([
    { label: "no tool flags", builtin: [], mcp: false },
    { label: "only --mcp", builtin: [], mcp: true },
    { label: "repeated --tool", builtin: ["read", "grep"], mcp: false },
    { label: "--tool with --mcp", builtin: ["bash"], mcp: true },
  ])("agent create YAML and request match for $label", async ({ builtin, mcp }) => {
    const { origin, received } = await gateway();
    const environment = setup(origin);
    const created = await runCommandInProcess(
      ROUTES,
      [
        "managed-agent",
        "agent",
        "create",
        "--name",
        "Finance Assistant",
        "--model",
        "qwen3.8-max",
        "--instructions",
        "Use the financial data MCP tools.",
        ...builtin.flatMap((name) => ["--tool", name]),
        ...(mcp ? ["--mcp", MCP_SERVER, "--mcp", MCP_SERVER] : []),
        "--yes",
        "--output",
        "json",
      ],
      environment.env,
      { cwd: environment.directory },
    );
    expect(created.exitCode, created.stderr).toBe(0);
    expect(parseStdoutJson(created.stdout)).toMatchObject({
      status: "completed",
      agent: { key: "finance-assistant", remote_id: AGENT_ID, mcp: mcp ? [MCP_SERVER] : [] },
    });
    const project = parse(readFileSync(environment.configPath, "utf8"));
    const agentPath = ["agents", "finance-assistant"];
    expect(project).toHaveProperty(agentPath);
    const enableAll = builtin.length === 0;
    if (enableAll && !mcp) {
      expect(project).not.toHaveProperty([...agentPath, "tools"]);
    } else {
      expect(project).toHaveProperty([...agentPath, "tools", "default_enabled"], enableAll);
      expect(project).toHaveProperty([...agentPath, "tools", "builtin"], builtin);
    }
    const mutations = received.filter((request) => request.method === "POST");
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toMatchObject({ path: `${API_PATH}/agents` });
    const body = mutations[0]!.body;
    const tools = body.tools as Array<Record<string, unknown>>;
    expect(tools.filter((tool) => tool.type === "builtin_toolkit")).toEqual([
      {
        type: "builtin_toolkit",
        default_config: { enabled: enableAll },
        configs: builtin.map((name) => ({ name, enabled: true })),
      },
    ]);
    if (mcp) expectMcpToolkit(body, []);
    else expect(tools).toHaveLength(1);
  });

  test("agent create rejects a blank --tool before loading the project", async () => {
    const result = await runCommandInProcess(ROUTES, [
      "managed-agent",
      "agent",
      "create",
      "--name",
      "demo",
      "--model",
      "qwen4-max",
      "--instructions",
      "Help.",
      "--tool",
      " ",
      "--dry-run",
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("--tool values must not be empty");
  });
});

test("agent create and YAML apply bind, switch and remove a knowledge retrieval service", async () => {
  const { origin, received } = await gateway();
  const environment = setup(origin);
  const runAgentCommand = (args: string[]) =>
    runCommandInProcess(ROUTES, ["managed-agent", ...args, "--output", "json"], environment.env, {
      cwd: environment.directory,
    });
  const expectAgentWrite = (path: string, knowledgeApplicationId?: string) => {
    const mutations = received.splice(0).filter((request) => request.method === "POST");
    expect(mutations).toHaveLength(1);
    expect(mutations[0]!.path).toBe(path);
    const body = mutations[0]!.body;
    expectMcpToolkit(body, []);
    const tools = body.tools as Array<{ type: string; configs: Array<{ name: string }> }>;
    const builtin = tools.filter((tool) => tool.type === "builtin_toolkit");
    expect(builtin).toHaveLength(1);
    const configs = builtin[0]!.configs;
    expect(configs).toContainEqual(expect.objectContaining({ name: "bash", enabled: true }));
    expect(configs.filter((config) => config.name === "search_knowledgebases")).toEqual(
      knowledgeApplicationId
        ? [
            expect.objectContaining({
              enabled: true,
              params: { knowledge_application_id: knowledgeApplicationId },
            }),
          ]
        : [],
    );
  };

  const created = await runAgentCommand([
    "agent",
    "create",
    "--name",
    "support",
    "--model",
    "qwen3.8-max",
    "--instructions",
    "Use product documentation.",
    "--tool",
    "bash",
    "--mcp",
    MCP_SERVER,
    "--knowledge-application-id",
    "aid-docs",
    "--yes",
  ]);
  expect(created.exitCode, created.stderr).toBe(0);
  expect(parseStdoutJson(created.stdout)).toMatchObject({
    agent: { knowledge_application_id: "aid-docs" },
  });
  expectAgentWrite(`${API_PATH}/agents`, "aid-docs");

  const project = parse(readFileSync(environment.configPath, "utf8"));
  expect(project.agents.support.knowledge_application_id).toBe("aid-docs");
  project.agents.support.knowledge_application_id = "aid-guides";
  writeFileSync(environment.configPath, stringify(project));
  const updated = await runAgentCommand(["apply", "--yes"]);
  expect(updated.exitCode, updated.stderr).toBe(0);
  expectAgentWrite(`${API_PATH}/agents/${AGENT_ID}`, "aid-guides");

  const repeated = await runAgentCommand(["apply", "--yes"]);
  expect(repeated.exitCode, repeated.stderr).toBe(0);
  expect(received.splice(0).filter((request) => request.method === "POST")).toEqual([]);

  delete project.agents.support.knowledge_application_id;
  writeFileSync(environment.configPath, stringify(project));
  const removed = await runAgentCommand(["apply", "--yes"]);
  expect(removed.exitCode, removed.stderr).toBe(0);
  expectAgentWrite(`${API_PATH}/agents/${AGENT_ID}`);
});
