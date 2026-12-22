import { expect, it } from "vitest";
import { documentEvent } from "../src/cli/document-hook.ts";

const header = "Success. Updated the following files:\n";
const prefix = "Exit code: 0\nWall time: 0.1 seconds\nOutput:\n";
const summary = header + "A bird.md\n";
const event = {
  cwd: process.cwd(),
  hook_event_name: "PostToolUse",
  tool_name: "apply_patch",
  tool_input: { command: "*** Begin Patch\n*** Add File: bird.md\n+blue bird\n*** End Patch" },
  tool_response: prefix + summary,
};

it("captures native Codex add and edit summaries and preserves legacy output", () => {
  for (const tool_response of [summary, prefix + summary, { exit_code: 0, output: summary }])
    expect(documentEvent({ ...event, tool_response }, "codex")?.files).toEqual(["bird.md"]);
  const edit = {
    ...event,
    tool_input: { command: "*** Update File: bird.md" },
    tool_response: prefix.replace("0.1", "0") + header + "M bird.md\n",
  };
  expect(documentEvent(edit, "codex")?.files).toEqual(["bird.md"]);
  expect(
    documentEvent(
      {
        ...edit,
        tool_response: (edit.tool_response + "M bird.md\nD old.md\n").replaceAll("\n", "\r\n"),
      },
      "codex",
    )?.files,
  ).toEqual(["bird.md"]);
});

it("rejects failed, private, unrelated, malformed and embedded patch summaries", () => {
  for (const tool_response of [
    prefix.replace("code: 0", "code: 1") + summary,
    prefix.replace("0.1", "bad") + summary,
    prefix.replace("Output:\n", "") + summary,
    "arbitrary text\n" + summary,
    prefix + "warning\n" + summary,
    prefix + summary + "failed\n",
    prefix + header,
    { exit_code: 1, output: summary },
    { success: false, stdout: summary },
  ])
    expect(documentEvent({ ...event, tool_response }, "codex")).toBeUndefined();
  for (const override of [
    { private: true },
    { scope: "private" },
    { exit_code: 1 },
    { tool_name: "shell" },
    { hook_event_name: "PreToolUse" },
    { tool_input: {} },
    {
      tool_input: { command: "*** Add File: ../outside.md" },
      tool_response: prefix + header + "A ../outside.md\nA undeclared.md\n",
    },
  ])
    expect(documentEvent({ ...event, ...override }, "codex")?.files ?? []).toEqual([]);
});
