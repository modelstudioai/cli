import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { httpTransport } from "bailian-cli-core";
import { expect, test, vi } from "vite-plus/test";
import {
  eventThread,
  ManagedTuiApi,
  type ManagedEvent,
} from "../src/commands/managed-agent/_engine/tui-api.ts";
import {
  discoverLocalSkills,
  localTuiTools,
  runLocalTuiTool,
} from "../src/commands/managed-agent/_engine/tui-tools.ts";
import {
  compactToolText,
  formatToolDetails,
  projectTranscriptEvent,
  readToolArgument,
  transcriptFiles,
} from "../src/commands/managed-agent/_engine/tui-transcript.ts";

function jsonBody(body: unknown): unknown {
  if (typeof body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(body);
}

test("uses the MA call ID for a Tool row and retains a failed output from a separate event", () => {
  const result = projectTranscriptEvent({
    id: "event-result",
    type: "function_call_output",
    is_error: true,
    content: [{ type: "data", data: { call_id: "call-demo", output: "Denied" } }],
  });
  const call = projectTranscriptEvent({
    id: "event-call",
    type: "function_call",
    content: [
      {
        type: "data",
        data: {
          call_id: "call-demo",
          name: "local_bash",
          arguments: '{"command":"wc -l < README.md"}',
        },
      },
    ],
  });

  expect({ ...result, ...call }).toEqual({
    id: "call-demo",
    type: "tool",
    name: "local_bash",
    arguments: '{"command":"wc -l < README.md"}',
    output: "Denied",
    isError: true,
  });
});

test("keeps conversation messages separate from service events and preserves streaming Markdown", () => {
  expect(projectTranscriptEvent({ id: "status", type: "session_status" })).toBeUndefined();
  expect(
    projectTranscriptEvent({
      id: "answer",
      type: "message",
      role: "assistant",
      status: "in_progress",
      content: [{ type: "text", text: "## Next step\nContinue." }],
    }),
  ).toEqual({
    id: "answer",
    type: "message",
    role: "assistant",
    streaming: true,
    text: "## Next step\nContinue.",
  });
  expect(readToolArgument('{"name":"readme-audit"}', "name")).toBe("readme-audit");
  expect(readToolArgument('{"name":', "name")).toBeUndefined();
  expect(compactToolText("one\ntwo three", 8)).toBe("one two…");
  expect(formatToolDetails("---\nname: demo\n---")).toBe("---\nname: demo\n---");
});

test("creates a MA Agent and sends Function output on the original Session using the documented shape", async () => {
  const transport = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(
      async () => new Response(JSON.stringify({ id: "agent_example", version: 1 })),
    );
  try {
    const api = new ManagedTuiApi("https://example.test/api/v1/agentstudio", "fixture");
    const signal = new AbortController().signal;
    const agent = await api.createAgent(
      { name: "Test", model: "qwen3.7-max", system: "Use the local skill" },
      localTuiTools,
      signal,
    );
    await api.createSession(agent, signal);
    await api.sendResult("sess_original", "call_bash", { isError: false, output: "3" }, signal);
    const [agentRequest, sessionRequest, resultRequest] = transport.mock.calls;
    expect(agentRequest?.[0]).toBe("https://example.test/api/v1/agentstudio/agents");
    expect(jsonBody(agentRequest?.[1]?.body)).toMatchObject({
      model: { id: "qwen3.7-max" },
      tools: [
        { type: "function", name: "list_local_skills" },
        { type: "function", name: "load_local_skill" },
        { type: "function", name: "dsh_pc_read" },
        { type: "function", name: "dsh_pc_write" },
        { type: "function", name: "dsh_pc_edit" },
        { type: "function", name: "dsh_pc_glob" },
        { type: "function", name: "dsh_pc_grep" },
        { type: "function", name: "dsh_pc_bash" },
      ],
    });
    expect(jsonBody(sessionRequest?.[1]?.body)).toEqual({
      agent: { type: "agent", id: "agent_example", version: 1 },
    });
    expect(resultRequest?.[0]).toBe(
      "https://example.test/api/v1/agentstudio/sessions/sess_original/events",
    );
    expect(jsonBody(resultRequest?.[1]?.body)).toEqual({
      input: [
        {
          type: "function_call_output",
          role: "tool",
          is_error: false,
          content: [{ type: "data", data: { call_id: "call_bash", output: "3" } }],
        },
      ],
    });
  } finally {
    transport.mockRestore();
  }
});

test("normalizes MA message deltas and terminal snapshots under one ID", async () => {
  const frames = [
    {
      object: "message",
      id: "event-message",
      type: "message",
      role: "assistant",
      status: "in_progress",
      content: [],
    },
    {
      object: "content",
      msg_id: "event-message",
      index: 0,
      type: "text",
      text: "你好",
      delta: true,
    },
    {
      object: "message",
      id: "event-message",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "text", text: "你好，完成。" }],
    },
  ];
  const transport = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(
      async () =>
        new Response(frames.map((frame) => "data: " + JSON.stringify(frame)).join("\r\n\r\n")),
    );
  try {
    const api = new ManagedTuiApi("https://example.test", "fixture");
    const seen: ManagedEvent[] = [];
    for await (const event of api.stream("session", new AbortController().signal)) seen.push(event);
    expect(
      seen.some((event) => event.status === "in_progress" && event.content?.[0]?.text === "你好"),
    ).toBe(true);
    expect(seen.every((event) => event.id === "event-message")).toBe(true);
    expect(seen.at(-1)).toMatchObject({ status: "completed", content: [{ text: "你好，完成。" }] });
    const target = transport.mock.calls[0]?.[0];
    expect(typeof target).toBe("string");
    expect(new URL(target as string).searchParams.getAll("event_deltas[]")).toEqual([
      "message",
      "reasoning",
    ]);
  } finally {
    transport.mockRestore();
  }
});

test("maps MA MCP updates, Reasoning, sub-thread text and artifact metadata", () => {
  expect(
    eventThread({ type: "message", metadata: { session_thread_id: "thrd_main" } }),
  ).toBeUndefined();
  expect(
    eventThread({
      type: "thread_created",
      content: [{ type: "data", data: { session_thread_id: "sthr_child" } }],
    }),
  ).toBe("sthr_child");
  const call = projectTranscriptEvent({
    id: "call_event",
    type: "mcp_call",
    metadata: { session_thread_id: "sthr_child" },
    content: [
      { type: "data", data: { call_id: "same", name: "read", arguments: { path: "README.md" } } },
    ],
  });
  const output = projectTranscriptEvent({
    id: "result",
    type: "mcp_call_output",
    metadata: { session_thread_id: "sthr_child" },
    content: [{ type: "data", data: { call_id: "same", output: ["line"] } }],
  });
  expect(call?.id).toBe(output?.id);
  expect(call?.id).not.toBe("same");
  expect(output).toMatchObject({ type: "tool", output: '[\n  "line"\n]' });
  expect(
    projectTranscriptEvent({ id: "think", type: "reasoning", content: [{ text: "step" }] }),
  ).toMatchObject({ type: "reasoning", text: "step" });
  expect(
    projectTranscriptEvent({
      id: "child",
      type: "thread_message_received",
      content: [{ text: "reply" }],
    }),
  ).toMatchObject({ role: "assistant", text: "reply" });
  expect(
    transcriptFiles({
      type: "tool_call_output",
      metadata: { artifacts: [{ file_id: "file_1", filename: "report.txt" }] },
    }),
  ).toMatchObject([{ id: "file_1", filename: "report.txt" }]);
});

test("posts cloud approval with its child thread and interruption as an MA event", async () => {
  const transport = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(async () => new Response("{}"));
  try {
    const api = new ManagedTuiApi("https://example.test", "fixture");
    const decision = { batch_id: "batch", call_id: "call", result: "deny" as const };
    await api.submitApproval("session", decision, "sthr_child", new AbortController().signal);
    await api.interrupt("session", new AbortController().signal);
    expect(jsonBody(transport.mock.calls[0]?.[1]?.body)).toEqual({
      input: [
        {
          type: "tool_approval_response",
          role: "user",
          session_thread_id: "sthr_child",
          content: [{ type: "data", data: decision }],
        },
      ],
    });
    expect(jsonBody(transport.mock.calls[1]?.[1]?.body)).toEqual({
      input: [{ type: "interrupt" }],
    });
  } finally {
    transport.mockRestore();
  }
});

test("downloads a MA file by its ID without overwriting a local file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bl-tui-download-"));
  const transport = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(async () => new Response("artifact"));
  try {
    const api = new ManagedTuiApi("https://example.test", "fixture");
    const signal = new AbortController().signal;
    const path = await api.downloadFile("file_1", "../report.txt", directory, signal);
    expect(path).toBe(join(directory, "report.txt"));
    expect(await readFile(path, "utf8")).toBe("artifact");
    await expect(api.downloadFile("file_1", "report.txt", directory, signal)).rejects.toMatchObject(
      { code: "EEXIST" },
    );
  } finally {
    transport.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")(
  "runs DSH PC File Functions after approval and keeps the project boundary",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "bl-tui-dsh-"));
    try {
      const project = await realpath(directory);
      const signal = new AbortController().signal;
      const approve = vi.fn(async () => true);
      const call = (name: string, args: object) =>
        runLocalTuiTool(name, JSON.stringify(args), project, signal, approve);
      expect(
        await call("dsh_pc_write", { file_path: "README.md", content: "before\n" }),
      ).toMatchObject({ isError: false });
      expect(
        await call("dsh_pc_edit", {
          file_path: "README.md",
          old_string: "before",
          new_string: "$& after",
        }),
      ).toMatchObject({ isError: false });
      expect(await call("dsh_pc_read", { file_path: "README.md", offset: 1, limit: 1 })).toEqual({
        isError: false,
        output: "1\t$& after",
      });
      expect(await call("dsh_pc_glob", { pattern: "*.md" })).toMatchObject({
        isError: false,
        output: "README.md",
      });
      expect(await call("dsh_pc_read", { file_path: "../outside.md" })).toMatchObject({
        isError: true,
      });
      expect(
        await call("dsh_pc_bash", {
          command: "wc -l < README.md",
          workdir: project,
          timeoutMs: 5000,
        }),
      ).toMatchObject({ isError: false, output: expect.stringMatching(/\b1\s*$/) });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "discovers installed Skills and skips links outside configured Skill roots",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "bl-tui-skills-"));
    try {
      const root = join(home, ".agents", "skills");
      const installed = join(home, ".bailian", "skills", "readme");
      const outside = join(home, "outside");
      const text = "---\nname: readme\ndescription: Verify README lines\n---\nUse wc.\n";
      await Promise.all([root, installed, outside].map((path) => mkdir(path, { recursive: true })));
      await Promise.all([
        writeFile(join(installed, "SKILL.md"), text),
        writeFile(join(outside, "SKILL.md"), text.replace("name: readme", "name: outside")),
        symlink(installed, join(root, "readme"), "dir"),
        symlink(outside, join(root, "outside"), "dir"),
      ]);
      expect(await discoverLocalSkills(home, join(home, ".bailian", "skills"))).toMatchObject([
        { name: "readme", description: "Verify README lines" },
      ]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "runs Bash in the local working directory after approval and returns refusal otherwise",
  async () => {
    const project = await mkdtemp(join(tmpdir(), "bl-tui-project-"));
    try {
      await writeFile(join(project, "README.md"), "a\nb\nc\n", "utf8");
      const signal = new AbortController().signal;
      const args = JSON.stringify({ command: "wc -l < README.md" });
      const approval = vi.fn(async () => true);
      const approved = await runLocalTuiTool("local_bash", args, project, signal, approval);
      expect(approval).toHaveBeenCalledWith({
        tool: "local_bash",
        details: (await realpath(project)) + "\n$ wc -l < README.md",
      });
      expect(approved.isError).toBe(false);
      expect(approved.output.trim()).toMatch(/\b3$/);
      const rejected = await runLocalTuiTool(
        "local_bash",
        args,
        project,
        signal,
        async () => false,
      );
      expect(rejected).toMatchObject({
        isError: true,
        output: expect.stringContaining("declined"),
      });
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  },
);
