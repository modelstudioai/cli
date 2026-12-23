import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { httpTransport } from "bailian-cli-core";
import { buildIsolatedCliEnv } from "e2e/isolation";
import {
  hasOpenApiSeedCredential,
  isOpenApiE2EReady,
  makeE2eOutputDir,
  parseStdoutJson,
  runOpenApiCommandE2e,
  runCommandHelp,
  runCommandInProcess,
} from "./helpers.ts";
import { TICKET_ROUTES } from "./topic-routes.ts";

interface CapturedRequest {
  url: URL;
  method: string;
  contentType: string | null;
  action: string | null;
  version: string | null;
  body: URLSearchParams;
}

interface RunIsolatedOptions {
  overrides?: NodeJS.ProcessEnv;
}

// Offline fixture credentials: every request is intercepted by the mocked transport.
const openApiEnvironment: NodeJS.ProcessEnv = {
  BAILIAN_ACCESS_KEY_ID: "ak-e2e-placeholder",
  BAILIAN_ACCESS_KEY_SECRET: "sk-e2e-placeholder",
  BAILIAN_SECURITY_TOKEN: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
  ALIBABA_CLOUD_SECURITY_TOKEN: undefined,
};

const noCredentialEnvironment: NodeJS.ProcessEnv = {
  BAILIAN_ACCESS_KEY_ID: "",
  BAILIAN_ACCESS_KEY_SECRET: "",
  BAILIAN_SECURITY_TOKEN: "",
  ALIBABA_CLOUD_ACCESS_KEY_ID: "",
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: "",
  ALIBABA_CLOUD_SECURITY_TOKEN: "",
};

const readLeaves = [
  {
    path: "list",
    flags: ["--status", "--keyword", "--created-from", "--created-to", "--page-size"],
  },
  { path: "get", flags: ["<ticket-id>"] },
  { path: "notes", flags: ["<ticket-id>"] },
  { path: "product", flags: ["--name", "--lang"] },
  { path: "category", flags: ["--product", "--name", "--lang"] },
];

const writeLeaves = [
  { path: "create", flags: ["--product", "--category", "--title", "--description"] },
  { path: "reply", flags: ["--content", "--content-file", "--encrypt"] },
  { path: "reopen", flags: ["--content", "--content-file"] },
  { path: "close", flags: ["<ticket-id>"] },
  { path: "evaluate", flags: ["--solved", "--score", "--content"] },
];

/** Real createCli in an isolated HOME with pinned credentials. */
async function runIsolated(args: string[], options: RunIsolatedOptions = {}) {
  const overrides = options.overrides ?? noCredentialEnvironment;
  const isolated = buildIsolatedCliEnv({ overrides });
  try {
    return await runCommandInProcess(TICKET_ROUTES, args, { ...isolated.env, ...overrides });
  } finally {
    isolated.dispose();
  }
}

function mockWorkorderApi(responder: (request: CapturedRequest) => Response | Promise<Response>) {
  const requests: CapturedRequest[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const headers = new Headers(init?.headers);
    const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
    const request: CapturedRequest = {
      url: new URL(
        input instanceof URL ? input.href : input instanceof Request ? input.url : input,
      ),
      method: init?.method ?? "GET",
      contentType: headers.get("content-type"),
      action: headers.get("x-acs-action"),
      version: headers.get("x-acs-version"),
      body,
    };
    requests.push(request);
    return responder(request);
  });
  return requests;
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("e2e: ticket help", () => {
  test("ticket leaves expose OpenAPI auth flags", async () => {
    for (const leaf of [...readLeaves, ...writeLeaves]) {
      const { stderr, exitCode } = await runCommandHelp(TICKET_ROUTES, [
        "ticket",
        leaf.path,
        "--help",
      ]);
      expect(exitCode, stderr).toBe(0);
      expect(stderr).toMatch(/--access-key-id/);
      expect(stderr).toMatch(/--access-key-secret/);
      for (const flag of leaf.flags) expect(stderr).toContain(flag);
    }
  });

  test("high-risk ticket leaves declare --yes and the risk message", async () => {
    for (const leaf of writeLeaves) {
      const { stderr, exitCode } = await runCommandHelp(TICKET_ROUTES, [
        "ticket",
        leaf.path,
        "--help",
      ]);
      expect(exitCode, stderr).toBe(0);
      expect(stderr).toMatch(/--yes/);
      expect(stderr).toMatch(/阿里云|Alibaba Cloud/);
    }
  });
});

describe("e2e: ticket offline contracts", () => {
  test("missing or invalid flags exit with usage code 2", async () => {
    // Write commands gate on --yes before validating flags, so those cases dry-run.
    const cases: Array<{ name: string; args: string[]; message: RegExp }> = [
      { name: "get without id", args: ["ticket", "get", "--uid", "1"], message: /ticket-id/ },
      { name: "notes without id", args: ["ticket", "notes", "--uid", "1"], message: /ticket-id/ },
      {
        name: "close without id",
        args: ["ticket", "close", "--dry-run", "--uid", "1"],
        message: /ticket-id/,
      },
      {
        name: "reply without content",
        args: ["ticket", "reply", "0005PYGCW", "--dry-run"],
        message: /--content/,
      },
      {
        name: "create without required flags",
        args: ["ticket", "create", "--dry-run"],
        message: /--product|--category|--title|--description/,
      },
      {
        name: "create with bad severity",
        args: [
          "ticket",
          "create",
          "--product",
          "18550",
          "--category",
          "53812",
          "--title",
          "t",
          "--description",
          "d",
          "--severity",
          "high",
          "--dry-run",
        ],
        message: /--severity/,
      },
      {
        name: "evaluate without solved",
        args: ["ticket", "evaluate", "0005PYGCW", "--score", "5", "--dry-run"],
        message: /--solved/,
      },
      {
        name: "evaluate with bad score",
        args: ["ticket", "evaluate", "0005PYGCW", "--solved", "true", "--score", "9", "--dry-run"],
        message: /--score/,
      },
      {
        name: "evaluate with bad solved",
        args: ["ticket", "evaluate", "0005PYGCW", "--solved", "maybe", "--score", "5", "--dry-run"],
        message: /--solved/,
      },
      {
        name: "list with small page size",
        args: ["ticket", "list", "--page-size", "5", "--dry-run"],
        message: /--page-size/,
      },
      {
        name: "list with bad status",
        args: ["ticket", "list", "--status", "bogus", "--dry-run"],
        message: /bogus/,
      },
      {
        name: "list with bad date",
        args: ["ticket", "list", "--created-from", "yesterday", "--dry-run"],
        message: /--created-from/,
      },
    ];
    for (const scenario of cases) {
      const result = await runIsolated(scenario.args);
      expect(result.exitCode, `${scenario.name}: ${result.stderr}`).toBe(2);
      expect(result.stderr).toMatch(scenario.message);
    }
  });

  test("dry-run prints the request plan without credentials or network", async () => {
    const requests = mockWorkorderApi(() => {
      throw new Error("dry-run must not call the Workorder API");
    });
    const scenarios = [
      {
        name: "list",
        args: ["ticket", "list", "--dry-run", "--output", "json"],
        plan: {
          action: "ListTickets",
          method: "POST",
          queryParams: { PageNumber: "1", PageSize: "10" },
        },
        endpoint: "https://workorder.aliyuncs.com/?PageNumber=1&PageSize=10",
      },
      {
        name: "get",
        args: ["ticket", "get", "0005PYGCW", "--dry-run", "--output", "json"],
        plan: {
          action: "GetTicket",
          method: "POST",
          queryParams: {},
          body: { TicketId: "0005PYGCW" },
        },
        endpoint: "https://workorder.aliyuncs.com/",
      },
      {
        name: "notes",
        args: ["ticket", "notes", "0005PYGCW", "--dry-run", "--output", "json"],
        plan: { action: "ListTicketNotes", method: "POST", queryParams: { TicketId: "0005PYGCW" } },
        endpoint: "https://workorder.aliyuncs.com/?TicketId=0005PYGCW",
      },
      {
        name: "create",
        args: [
          "ticket",
          "create",
          "--product",
          "18550",
          "--category",
          "53812",
          "--title",
          "t",
          "--description",
          "d",
          "--severity",
          "urgent",
          "--dry-run",
          "--output",
          "json",
        ],
        plan: {
          action: "CreateTicket",
          method: "POST",
          queryParams: {},
          body: { Title: "t", Description: "d", Severity: 2, CategoryId: "53812" },
        },
        endpoint: "https://workorder.aliyuncs.com/",
      },
      {
        name: "reply",
        args: [
          "ticket",
          "reply",
          "0005PYGCW",
          "--content",
          "hello",
          "--encrypt",
          "--dry-run",
          "--output",
          "json",
        ],
        plan: {
          action: "ReplyTicket",
          method: "POST",
          queryParams: {},
          body: { TicketId: "0005PYGCW", Content: "hello", Encrypt: "true" },
        },
        endpoint: "https://workorder.aliyuncs.com/",
      },
      {
        name: "close",
        args: ["ticket", "close", "0005PYGCW", "--dry-run", "--output", "json"],
        plan: {
          action: "CloseTicket",
          method: "POST",
          queryParams: {},
          body: { TicketId: "0005PYGCW" },
        },
        endpoint: "https://workorder.aliyuncs.com/",
      },
      {
        name: "evaluate",
        args: [
          "ticket",
          "evaluate",
          "0005PYGCW",
          "--solved",
          "false",
          "--score",
          "3",
          "--content",
          "ok",
          "--dry-run",
          "--output",
          "json",
        ],
        plan: {
          action: "EvaluateTicket",
          method: "POST",
          queryParams: {},
          body: { TicketId: "0005PYGCW", Solved: "false", Score: "3", Content: "ok" },
        },
        endpoint: "https://workorder.aliyuncs.com/",
      },
    ];
    for (const scenario of scenarios) {
      const result = await runIsolated(scenario.args);
      expect(result.exitCode, `${scenario.name}: ${result.stderr}`).toBe(0);
      const data = parseStdoutJson<Record<string, unknown>>(result.stdout);
      expect(data.host, scenario.name).toBe("workorder.aliyuncs.com");
      expect(data.version, scenario.name).toBe("2021-06-10");
      expect(data.endpoint, scenario.name).toBe(scenario.endpoint);
      for (const [key, value] of Object.entries(scenario.plan)) {
        expect(data[key], `${scenario.name} ${key}`).toEqual(value);
      }
    }
    expect(requests).toHaveLength(0);
  });

  test("bare ticket leaf invocation shows help instead of a usage error", async () => {
    const result = await runIsolated(["ticket", "get"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/Usage: bl ticket get <ticket-id>/);
  });

  test("dry-run follows the international site from the config", async () => {
    const overrides: NodeJS.ProcessEnv = { ...noCredentialEnvironment };
    const isolated = buildIsolatedCliEnv({ overrides });
    writeFileSync(
      join(isolated.env.BAILIAN_CONFIG_DIR!, "config.json"),
      JSON.stringify({ language: "en-US", telemetry: false, console_site: "international" }),
    );
    let result;
    try {
      result = await runCommandInProcess(
        TICKET_ROUTES,
        ["ticket", "list", "--dry-run", "--output", "json"],
        { ...isolated.env, ...overrides },
      );
    } finally {
      isolated.dispose();
    }
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{ host?: string; endpoint?: string }>(result.stdout);
    expect(data.host).toBe("workorder.ap-southeast-1.aliyuncs.com");
    expect(data.endpoint).toContain("https://workorder.ap-southeast-1.aliyuncs.com/");
  });

  test("non-dry-run without credentials reports the OpenAPI auth hint", async () => {
    const result = await runIsolated(["ticket", "list"]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/auth login --oauth|OpenAPI AK\/SK|access-key-id/);
  });

  test.each(writeLeaves)(
    "ticket $path without --yes exits 7 with requires_confirmation",
    async (leaf) => {
      const argsByPath: Record<string, string[]> = {
        create: ["--product", "18550", "--category", "53812", "--title", "t", "--description", "d"],
        reply: ["0005PYGCW", "--content", "hello"],
        reopen: ["0005PYGCW", "--content", "again"],
        close: ["0005PYGCW"],
        evaluate: ["0005PYGCW", "--solved", "true", "--score", "5"],
      };
      const requests = mockWorkorderApi(() => {
        throw new Error("confirmation gate must stop before any request");
      });
      const result = await runIsolated(
        ["ticket", leaf.path, ...argsByPath[leaf.path]!, "--output", "json"],
        { overrides: openApiEnvironment },
      );
      expect(result.exitCode, result.stderr).toBe(7);
      expect(result.stdout).toBe("");
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { type: "requires_confirmation" } });
      expect(requests).toHaveLength(0);
    },
  );
});

describe("e2e: ticket request contract (mocked transport)", () => {
  test("list sends PageNumber and PageSize together and maps status labels", async () => {
    const requests = mockWorkorderApi(() =>
      jsonResponse({ Data: [], TotalCount: 0, PageNumber: 1, PageSize: 10 }),
    );
    const result = await runIsolated(
      [
        "ticket",
        "list",
        "--status",
        "待反馈, 2",
        "--keyword",
        "ecs",
        "--ticket-id",
        "0007KT3E7F,000G2SS68G",
        "--output",
        "json",
      ],
      { overrides: openApiEnvironment },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.method).toBe("POST");
    expect(request.action).toBe("ListTickets");
    expect(request.version).toBe("2021-06-10");
    expect(request.url.hostname).toBe("workorder.aliyuncs.com");
    expect(request.url.searchParams.get("PageNumber")).toBe("1");
    expect(request.url.searchParams.get("PageSize")).toBe("10");
    expect(request.contentType).toBe("application/x-www-form-urlencoded");
    expect(request.body.get("StatusList.1")).toBe("wait_feedback");
    expect(request.body.get("StatusList.2")).toBe("dealing");
    // TicketIdList is a single comma-joined field, not the indexed StatusList form.
    expect(request.body.get("TicketIdList")).toBe("0007KT3E7F,000G2SS68G");
    expect(request.body.get("TicketIdList.1")).toBeNull();
    expect(request.body.get("Keyword")).toBe("ecs");
    expect(parseStdoutJson<{ TotalCount?: number }>(result.stdout).TotalCount).toBe(0);
  });

  test("list text output renders the ticket table", async () => {
    mockWorkorderApi(() =>
      jsonResponse({
        Data: [
          {
            TicketId: "0005PYGCW",
            Title: "Backup\nfailed",
            Status: { Value: "dealing", Label: "处理中" },
          },
        ],
        TotalCount: 1,
        PageNumber: 1,
        PageSize: 10,
      }),
    );
    const result = await runIsolated(["ticket", "list"], { overrides: openApiEnvironment });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/TicketId\s+Status\s+Title/);
    expect(result.stdout).toMatch(/0005PYGCW\s+处理中\s+Backup failed/);
    expect(result.stdout).toMatch(/Total: 1 \| Page: 1 \| PageSize: 10/);
  });

  test("get sends the ticket id as a form body", async () => {
    const requests = mockWorkorderApi(() =>
      jsonResponse({ Data: { TicketId: "0005PYGCW", Title: "T", Status: { Label: "处理中" } } }),
    );
    const result = await runIsolated(["ticket", "get", "0005PYGCW", "--uid", "42"], {
      overrides: openApiEnvironment,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.action).toBe("GetTicket");
    expect(requests[0]!.body.get("TicketId")).toBe("0005PYGCW");
    expect(requests[0]!.body.get("Uid")).toBe("42");
    expect(requests[0]!.contentType).toBe("application/x-www-form-urlencoded");
    expect(result.stdout).toMatch(/TicketId:\s+0005PYGCW/);
    expect(result.stdout).toMatch(/Status:\s+处理中/);
  });

  test("notes sends the ticket id as a query parameter", async () => {
    const requests = mockWorkorderApi(() =>
      jsonResponse({
        Data: [
          {
            Type: 2,
            CreateTime: 0,
            User: { Role: 3, Name: "me" },
            Dialog: { Content: "still broken" },
          },
          { Type: 1, CreateTime: 0, User: { Role: 2, Name: "support" }, Dialog: { Schema: "{}" } },
        ],
      }),
    );
    const result = await runIsolated(["ticket", "notes", "0005PYGCW"], {
      overrides: openApiEnvironment,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.action).toBe("ListTicketNotes");
    expect(requests[0]!.url.searchParams.get("TicketId")).toBe("0005PYGCW");
    expect(requests[0]!.body.toString()).toBe("");
    expect(result.stdout).toMatch(/You \(me\)/);
    expect(result.stdout).toMatch(/still broken/);
    expect(result.stdout).toMatch(/Support \(support\)/);
    expect(result.stdout).toMatch(/\[card\]/);
    expect(result.stdout).toMatch(/Total: 2/);
  });

  test("category resolves a product name before listing categories", async () => {
    const requests = mockWorkorderApi((request) => {
      if (request.action === "ListProducts") {
        expect(request.url.searchParams.get("Language")).toBe("en");
        expect(request.url.searchParams.get("Name")).toBe("bailian");
        return jsonResponse({
          Data: [
            { DirectoryName: "AI", ProductList: [{ ProductId: 94422, ProductName: "bailian" }] },
          ],
        });
      }
      return jsonResponse({ Data: [{ CategoryId: 53812, CategoryName: "docs" }] });
    });
    const result = await runIsolated(
      ["ticket", "category", "--product", "bailian", "--name", "doc"],
      {
        overrides: openApiEnvironment,
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests.map((request) => request.action)).toEqual(["ListProducts", "ListCategories"]);
    expect(requests[1]!.body.get("ProductId")).toBe("94422");
    expect(requests[1]!.body.get("Name")).toBe("doc");
    expect(result.stdout).toMatch(/Categories of bailian: 1/);
    expect(result.stdout).toMatch(/docs \(53812\)/);
  });

  test("product groups products by directory and passes the language", async () => {
    const requests = mockWorkorderApi(() =>
      jsonResponse({
        Data: [
          { DirectoryName: "AI", ProductList: [{ ProductId: 94422, ProductName: "bailian" }] },
        ],
      }),
    );
    const result = await runIsolated(["ticket", "product", "--name", "bailian", "--lang", "jp"], {
      overrides: openApiEnvironment,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url.searchParams.get("Language")).toBe("jp");
    expect(requests[0]!.url.searchParams.get("Name")).toBe("bailian");
    expect(result.stdout).toMatch(/AI/);
    expect(result.stdout).toMatch(/bailian \(94422\)/);
  });

  test("create --yes resolves names and submits the form body", async () => {
    const requests = mockWorkorderApi((request) => {
      if (request.action === "ListProducts") {
        return jsonResponse({
          Data: [{ ProductList: [{ ProductId: 18550, ProductName: "ecs" }] }],
        });
      }
      if (request.action === "ListCategories") {
        return jsonResponse({ Data: [{ CategoryId: 53812, CategoryName: "backup" }] });
      }
      return jsonResponse({ Data: "0005PYGCW", RequestId: "req-1" });
    });
    const result = await runIsolated(
      [
        "ticket",
        "create",
        "--product",
        "ecs",
        "--category",
        "backup",
        "--title",
        "Backup failed",
        "--description",
        "Fails at 02:00",
        "--severity",
        "urgent",
        "--email",
        "a@example.com",
        "--yes",
      ],
      { overrides: openApiEnvironment },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests.map((request) => request.action)).toEqual([
      "ListProducts",
      "ListCategories",
      "CreateTicket",
    ]);
    expect(requests[1]!.body.get("ProductId")).toBe("18550");
    const createBody = requests[2]!.body;
    expect(createBody.get("CategoryId")).toBe("53812");
    expect(createBody.get("Severity")).toBe("2");
    expect(createBody.get("Title")).toBe("Backup failed");
    expect(createBody.get("Description")).toBe("Fails at 02:00");
    expect(createBody.get("Email")).toBe("a@example.com");
    expect(requests[2]!.contentType).toBe("application/x-www-form-urlencoded");
    expect(result.stdout).toMatch(/Ticket created: 0005PYGCW/);
  });

  test("reply --yes sends the content and the encryption switch", async () => {
    const fixtureDirectory = makeReplyFixture();
    const requests = mockWorkorderApi(() => jsonResponse({ Data: "99" }));
    const result = await runIsolated(
      ["ticket", "reply", "0005PYGCW", "--content-file", fixtureDirectory, "--encrypt", "--yes"],
      { overrides: openApiEnvironment },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.action).toBe("ReplyTicket");
    expect(requests[0]!.body.get("Content")).toBe("still happening");
    expect(requests[0]!.body.get("Encrypt")).toBe("true");
    expect(result.stdout).toMatch(/Reply sent to ticket 0005PYGCW \(dialog 99\)/);
  });

  test("server errors are passed through verbatim", async () => {
    mockWorkorderApi(() =>
      jsonResponse({
        Success: false,
        Code: "InvalidTicketId",
        Message: "The ticket id does not exist.",
        RequestId: "req-2",
      }),
    );
    const result = await runIsolated(["ticket", "get", "nope", "--output", "json"], {
      overrides: openApiEnvironment,
    });
    expect(result.exitCode).toBe(1);
    const error = JSON.parse(result.stderr).error as { message?: string; api_code?: string };
    expect(error.message).toBe("InvalidTicketId - The ticket id does not exist.");
    expect(error.api_code).toBe("InvalidTicketId");
  });
});

function makeReplyFixture(): string {
  const directory = makeE2eOutputDir("ticket-reply-content");
  const filePath = join(directory, "reply.txt");
  writeFileSync(filePath, "  still happening\n", "utf8");
  return filePath;
}

describe.skipIf(!isOpenApiE2EReady() && !hasOpenApiSeedCredential())(
  "e2e: ticket（OpenAPI live）",
  () => {
    test("list → get → notes read chain", async () => {
      const list = await runOpenApiCommandE2e(TICKET_ROUTES, [
        "ticket",
        "list",
        "--output",
        "json",
      ]);
      expect(list.exitCode, list.stderr).toBe(0);
      const page = parseStdoutJson<{ Data?: Array<{ TicketId?: string }>; TotalCount?: number }>(
        list.stdout,
      );
      expect(Array.isArray(page.Data)).toBe(true);
      const ticketId = page.Data?.[0]?.TicketId;
      if (!ticketId) return;
      const detail = await runOpenApiCommandE2e(TICKET_ROUTES, [
        "ticket",
        "get",
        ticketId,
        "--output",
        "json",
      ]);
      expect(detail.exitCode, detail.stderr).toBe(0);
      const ticket = parseStdoutJson<{ Data?: { TicketId?: string } }>(detail.stdout);
      expect(ticket.Data?.TicketId).toBe(ticketId);
      const notes = await runOpenApiCommandE2e(TICKET_ROUTES, [
        "ticket",
        "notes",
        ticketId,
        "--output",
        "json",
      ]);
      expect(notes.exitCode, notes.stderr).toBe(0);
      expect(Array.isArray(parseStdoutJson<{ Data?: unknown[] }>(notes.stdout).Data)).toBe(true);
    });

    test("product → category read chain", async () => {
      const products = await runOpenApiCommandE2e(TICKET_ROUTES, [
        "ticket",
        "product",
        "--name",
        "百炼",
        "--output",
        "json",
      ]);
      expect(products.exitCode, products.stderr).toBe(0);
      const product = parseStdoutJson<{
        Data?: Array<{ ProductList?: Array<{ ProductId?: number }> }>;
      }>(products.stdout);
      const productId = product.Data?.[0]?.ProductList?.[0]?.ProductId;
      if (!productId) return;
      const categories = await runOpenApiCommandE2e(TICKET_ROUTES, [
        "ticket",
        "category",
        "--product",
        String(productId),
        "--output",
        "json",
      ]);
      expect(categories.exitCode, categories.stderr).toBe(0);
      const categoryPage = parseStdoutJson<{
        Data?: Array<{ CategoryId?: number; CategoryName?: string }>;
      }>(categories.stdout);
      expect(Array.isArray(categoryPage.Data)).toBe(true);
      expect(categoryPage.Data?.length ?? 0).toBeGreaterThan(0);
    });
  },
);
