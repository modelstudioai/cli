import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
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
    null,
    "https://dashscope-intl.aliyuncs.com",
    "https://trial.cn-beijing.maas.aliyuncs.com",
    "https://other.example.org",
    "https://ws-sg.ap-southeast-1.maas.aliyuncs.com",
  ])("does not convert a Console workspace into a Beijing model origin for %s", (base_url) => {
    const path = fileWith(
      "console.json",
      JSON.stringify({ api_key: "key", workspace_id: "ws-b", base_url }),
    );
    expect(readBlCliConfig(path)).toEqual({});
  });

  it("reads only the active root-level named profile", () => {
    const path = fileWith(
      "active.json",
      JSON.stringify({
        active_config: "work",
        api_key: "default-key",
        workspace_id: "default-workspace",
        work: { api_key: "work-key", base_url: "https://named.cn-beijing.maas.aliyuncs.com" },
      }),
    );
    expect(readBlCliConfig(path)).toEqual({ apiKey: "work-key", workspaceId: "named" });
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
    expect(readBlCliConfig(keyOnly)).toEqual({});
  });

  it("reads a missing, malformed, or non-object file as empty", () => {
    expect(readBlCliConfig(join(dir, "nope.json"))).toEqual({});
    expect(readBlCliConfig(fileWith("broken.json", "{oops"))).toEqual({});
    expect(readBlCliConfig(fileWith("array.json", '["sk-abc"]'))).toEqual({});
  });
});

it("uses the model endpoint paired with the active key, including a verified auto-created pair", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-seed-"));
  try {
    mkdirSync(join(home, ".bailian"));
    const path = join(home, ".bailian", "config.json");
    const workspaceOrigin = "https://ws-model.cn-beijing.maas.aliyuncs.com";
    const pair = { apiKey: "sk-example", workspaceId: "ws-model" };
    const read = (extra: object) => {
      writeFileSync(
        path,
        JSON.stringify({
          active_config: "work",
          work: { api_key: "sk-example", workspace_id: "ws-other", ...extra },
        }),
      );
      return readBlCliConfig(path);
    };
    const binding = createHash("sha256").update("sk-example").digest("hex");
    const origin = {
      origin: "https://dashscope.aliyuncs.com",
      binding,
      workspaceOrigin,
      workspaceId: "ws-logical",
    };
    expect(read({ base_url: workspaceOrigin })).toEqual(pair);
    for (const base_url of [undefined, origin.origin]) {
      expect(read({ base_url })).toEqual({ apiKey: "sk-example", workspaceId: "ws-other" });
      expect(read({ base_url, _model_key_origin: { origin: origin.origin, binding } })).toEqual({
        apiKey: pair.apiKey,
        workspaceId: "ws-other",
      });
      expect(read({ base_url, _model_key_origin: origin })).toEqual(pair);
      expect(
        read({ base_url, _model_key_origin: { ...origin, workspaceOrigin: undefined } }),
      ).toEqual({
        apiKey: pair.apiKey,
        workspaceId: "ws-logical",
      });
      expect(read({ base_url, workspace_id: "x.invalid/path" })).toEqual({});
      expect(read({ base_url, workspace_id: "trial" })).toEqual({});
      expect(read({ base_url, api_key: "sk-sp-plan" })).toEqual({});
    }
    expect(read({ console_region: "ap-southeast-1" })).toEqual({});
    expect(read({ console_site: "international" })).toEqual({});
    expect(
      read({ aliyun_oauth: { console_enabled: true, console_region: "ap-southeast-1" } }),
    ).toEqual({});
    expect(
      read({ _model_key_origin: { ...origin, origin: "https://dashscope-intl.aliyuncs.com" } }),
    ).toEqual({});
    expect(read({ _model_key_origin: origin })).toEqual(pair);
    expect(read({ _model_key_origin: origin, api_key: "sk-new" })).toEqual({});
    for (const base_url of [
      "https://trial.cn-beijing.maas.aliyuncs.com",
      "https://token-plan.cn-beijing.maas.aliyuncs.com",
      "https://ws-a.ap-southeast-1.maas.aliyuncs.com",
      "https://proxy.example.com",
    ]) {
      expect(read({ base_url, _model_key_origin: origin })).toEqual({});
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
