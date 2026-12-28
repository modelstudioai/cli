import { expect, test, vi } from "vite-plus/test";
import * as cli from "./e2e/helpers.ts";
import { MemoryJourney } from "./e2e/memory/journeys/helpers.ts";

test("cleanup deletes known event nodes even while list is empty", async () => {
  const fixture = new MemoryJourney("cleanup-unit");
  fixture.nodes.add("known-but-not-listed");
  const command = vi.spyOn(fixture, "command").mockResolvedValue({});
  vi.spyOn(fixture, "list").mockResolvedValue([]);
  await fixture.cleanup();
  expect(command).toHaveBeenCalledWith(
    "delete",
    ["delete", "--node-id", "known-but-not-listed", "--yes"],
    true,
  );
});

test("an ambiguous profile creation cannot report clean success", async () => {
  const fixture = new MemoryJourney("schema-uncertain-unit");
  vi.spyOn(fixture, "command")
    .mockRejectedValueOnce(new Error("response lost"))
    .mockResolvedValue({});
  vi.spyOn(fixture, "list").mockResolvedValue([]);
  await expect(fixture.createProfile()).rejects.toThrow("response lost");
  await expect(fixture.cleanup()).rejects.toThrow("Cleanup incomplete");
});

test("management cleanup verifies console removal with a library list lookup", async () => {
  const fixture = new MemoryJourney("cleanup-library-unit");
  const command = vi.spyOn(fixture, "command").mockImplementation(async (label, args) => {
    if (label === "library create") {
      return {
        memory_library_id: "owned",
        name: args[args.indexOf("--name") + 1],
        is_default: false,
      };
    }
    return { memory_libraries: [] };
  });
  const library = await fixture.createLibrary("cleanup regression");
  await fixture.cleanup();
  expect(command.mock.calls.slice(1)).toEqual([
    ["verify console library cleanup", ["library", "list", "--keyword", library.name]],
  ]);
});

test("sync evaluation waits for an accepted event after a CLI timeout before cleanup", async () => {
  const fixture = new MemoryJourney("sync-timeout-unit");
  const result = {
    summary: { planned_adds: 1, attempted_adds: 1 },
    items: [{ event_id: "accepted", status: "unconfirmed" }],
  };
  const run = vi.spyOn(cli, "runCommandE2e").mockResolvedValue({
    exitCode: 5,
    stdout: JSON.stringify(result),
    stderr: "timed out",
  });
  const read = vi.fn().mockResolvedValue(
    Response.json({
      events: [{ status: "SUCCEEDED", result: [{ event: "ADD", memory_node_id: "late-node" }] }],
    }),
  );
  vi.stubEnv("BAILIAN_WORKSPACE_ID", "ws-console");
  vi.stubEnv(
    "DASHSCOPE_BASE_URL",
    "https://ws-model.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
  );
  vi.stubGlobal("fetch", read);
  try {
    expect(await fixture.syncDirectory("archive", true, false)).toEqual(result);
    expect(read).toHaveBeenCalledWith(
      "https://ws-model.ap-southeast-1.maas.aliyuncs.com/api/v2/apps/memory/events/accepted",
      expect.anything(),
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][0]).toMatch(/events\/accepted$/);
    expect(fixture.nodes.has("late-node")).toBe(true);
    const command = vi.spyOn(fixture, "command").mockResolvedValue({});
    vi.spyOn(fixture, "list").mockResolvedValue([]);
    await fixture.cleanup();
    expect(command).toHaveBeenCalledWith(
      "delete",
      ["delete", "--node-id", "late-node", "--yes"],
      true,
    );
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    run.mockRestore();
  }
});
