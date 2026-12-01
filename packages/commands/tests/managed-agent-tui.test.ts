import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { httpTransport } from "bailian-cli-core";
import { expect, test, vi } from "vite-plus/test";
import { ManagedTuiApi } from "../src/commands/managed-agent/_engine/tui-api.ts";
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
        { type: "function", name: "local_bash" },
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
        details: project + "\n$ wc -l < README.md",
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
