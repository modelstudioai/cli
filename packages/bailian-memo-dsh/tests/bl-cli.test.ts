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
