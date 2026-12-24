import { createOutputReporter } from "bailian-cli-runtime";
import type { LocalizedText } from "bailian-cli-core";
import { afterEach, expect, test, vi } from "vite-plus/test";
import update from "../../src/commands/knowledge/service-update.ts";
import get from "../../src/commands/knowledge/service-get.ts";
const config = {
  temperature: 0.2,
  kb_search_configs: [
    {
      id: "document-fixture",
      rerank: { model_name: "text-rerank-fixture", rerank_top_n: 5, rerank_min_score: 0.2 },
    },
    {
      id: "index-test",
      rerank: { model_name: "qwen3-vl-rerank", rerank_top_n: 5, rerank_min_score: 0.2 },
    },
  ],
  hybrid_rerank: { model_name: "qwen3-vl-rerank", rerank_top_n: 5 },
  future: { preserved: true },
};
afterEach(() => vi.restoreAllMocks());
test.each(["chat", "search"])(
  "%s scalar updates preserve mixed document/media rankings and multimodal hybrid rerank",
  async (scene) => {
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const requestJson = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          agent_details: [{ agent_version: "beta", agent_scene: scene, agent_config: config }],
        },
      })
      .mockResolvedValueOnce({ data: { agent_id: "agent-test" } });
    await update.run({
      flags: { agentId: "agent-test", temperature: 0.5, workspaceId: "ws_test" },
      settings: { output: "json" },
      output: createOutputReporter({ settings: { output: "json", quiet: false, verbose: false } })
        .output,
      localize: (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]),
      client: { baseUrl: "https://ws_test.cn-beijing.maas.aliyuncs.com", requestJson },
    } as unknown as Parameters<typeof update.run>[0]);
    expect(requestJson.mock.calls[1]![0].body.agent_config).toEqual({
      ...config,
      temperature: 0.5,
    });
  },
);
test("get returns boolean switches for current and legacy versions", async () => {
  const result = vi.fn();
  const requestJson = vi.fn().mockResolvedValue({
    data: {
      agent_details: [
        { agent_version: "beta", agent_config: { enable_kb_router: true } },
        {
          agent_version: "1",
          agent_config: { enable_kb_router: "false", kb_router_model: "model" },
        },
        { agent_version: "2", agent_config: {} },
      ],
    },
  });
  await get.run({
    flags: { agentId: "agent-test", workspaceId: "ws_test" },
    settings: { output: "json" },
    output: { result },
    client: { baseUrl: "https://ws_test.cn-beijing.maas.aliyuncs.com", requestJson },
  } as unknown as Parameters<typeof get.run>[0]);
  expect(result.mock.calls[0]![0].data.agent_details).toEqual([
    { agent_version: "beta", agent_config: { enable_kb_router: true } },
    { agent_version: "1", agent_config: { enable_kb_router: false, kb_router_model: "model" } },
    { agent_version: "2", agent_config: {} },
  ]);
});
test("service text surfaces per-index and hybrid rerank config", async () => {
  const writes: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    writes.push(String(chunk));
    return true;
  });
  const requestJson = vi.fn().mockResolvedValue({
    data: { agent_details: [{ agent_version: "beta", agent_config: config }] },
  });
  await get.run({
    flags: { agentId: "agent-test", workspaceId: "ws_test" },
    settings: { output: "text" },
    output: createOutputReporter({ settings: { output: "text", quiet: false, verbose: false } })
      .output,
    localize: (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]),
    client: { baseUrl: "https://ws_test.cn-beijing.maas.aliyuncs.com", requestJson },
  } as unknown as Parameters<typeof get.run>[0]);
  expect(writes.join("")).toContain("qwen3-vl-rerank");
  expect(writes.join("")).toContain("hybrid_rerank");
  expect(writes.join("")).toContain('"rerank_top_n":5');
});
