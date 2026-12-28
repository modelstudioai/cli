import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { readBlCliConfig } from "../src/bl-cli.js";

const dir = mkdtempSync(join(tmpdir(), "bl-cli-test-"));

function fileWith(name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

describe("readBlCliConfig", () => {
  it("reads the model endpoint and ignores the Console workspace from the default profile (top level)", () => {
    const path = fileWith(
      "full.json",
      JSON.stringify({
        api_key: "sk-abc",
        workspace_id: "ws-console",
        base_url: "https://ws-1.cn-beijing.maas.aliyuncs.com",
        output: "text",
        timeout: 600,
      }),
    );
    expect(readBlCliConfig(path)).toEqual({ apiKey: "sk-abc", workspaceId: "ws-1" });
  });

  it.each([
    undefined,
    "https://trial.cn-beijing.maas.aliyuncs.com",
    "https://other.example.org",
    "https://ws-sg.ap-southeast-1.maas.aliyuncs.com",
  ])("does not convert a Console workspace into a Beijing model origin for %s", (base_url) => {
    const path = fileWith(
      "console.json",
      JSON.stringify({ api_key: "key", workspace_id: "ws-b", base_url }),
    );
    expect(readBlCliConfig(path).workspaceId).toBeUndefined();
  });

  it("reads only the active root-level named profile", () => {
    const path = fileWith(
      "active.json",
      JSON.stringify({
        active_config: "work",
        api_key: "default-key",
        workspace_id: "default-workspace",
        work: { api_key: "work-key" },
      }),
    );
    expect(readBlCliConfig(path)).toEqual({ apiKey: "work-key" });
  });

  it("omits absent, blank, and non-string fields instead of returning empties", () => {
    const path = fileWith(
      "partial.json",
      JSON.stringify({
        api_key: "  ",
        workspace_id: 42,
      }),
    );
    expect(readBlCliConfig(path)).toEqual({});
    const keyOnly = fileWith("key-only.json", JSON.stringify({ api_key: "sk-abc" }));
    expect(readBlCliConfig(keyOnly)).toEqual({ apiKey: "sk-abc" });
  });

  it("reads a missing, malformed, or non-object file as empty", () => {
    expect(readBlCliConfig(join(dir, "nope.json"))).toEqual({});
    expect(readBlCliConfig(fileWith("broken.json", "{oops"))).toEqual({});
    expect(readBlCliConfig(fileWith("array.json", '["sk-abc"]'))).toEqual({});
  });
});
