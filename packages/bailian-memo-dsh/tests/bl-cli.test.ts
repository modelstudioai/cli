import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vite-plus/test";
import { readBlCliConfig } from "../src/bl-cli.js";

it("reads the root named profile without inheriting root credentials", () => {
  const home = mkdtempSync(join(tmpdir(), "memo-bl-"));
  try {
    mkdirSync(join(home, ".bailian"));
    writeFileSync(
      join(home, ".bailian", "config.json"),
      JSON.stringify({
        active_config: "work",
        api_key: "root-key",
        workspace_id: "root-workspace",
        work: { workspace_id: "named-workspace" },
      }),
    );
    expect(readBlCliConfig(home)).toEqual({});
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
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
      return readBlCliConfig(home);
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
