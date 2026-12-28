import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  liveModelOrigin,
  liveModelWorkspaceId,
  isDashScopeE2EReady,
  isKbAdminE2EReady,
  isMemoryE2EReady,
  isSpeechGenerateE2EReady,
  isChatE2EReady,
  isSearchE2EReady,
} from "../src/gating.ts";

afterEach(() => vi.unstubAllEnvs());

test.each([undefined, "ws-console"])(
  "model suites need the ordinary key's URL, regardless of Console workspace %s",
  (consoleId) => {
    vi.stubEnv("BAILIAN_E2E", "1");
    vi.stubEnv("DASHSCOPE_API_KEY", "sk-fixture");
    vi.stubEnv("BAILIAN_WORKSPACE_ID", consoleId);
    vi.stubEnv("BAILIAN_E2E_MEMORY_LIBRARY_ID", "library-test");
    vi.stubEnv("BAILIAN_E2E_MEDIA", "1");
    vi.stubEnv("BAILIAN_E2E_SEARCH_AGENT_ID", "search-test");
    vi.stubEnv("BAILIAN_E2E_CHAT_AGENT_ID", "chat-test");
    const gates = [
      isDashScopeE2EReady,
      isMemoryE2EReady,
      isKbAdminE2EReady,
      isSpeechGenerateE2EReady,
      isSearchE2EReady,
      isChatE2EReady,
    ];
    vi.stubEnv("DASHSCOPE_BASE_URL", "");
    for (const ready of gates) expect(ready()).toBe(false);
    vi.stubEnv("DASHSCOPE_BASE_URL", "https://ws-model.ap-southeast-1.maas.aliyuncs.com");
    for (const ready of gates) expect(ready()).toBe(true);
    vi.stubEnv("BAILIAN_E2E", "0");
    for (const ready of gates) expect(ready()).toBe(false);
  },
);

test("a Token Plan key can use its own default endpoint", () => {
  vi.stubEnv("BAILIAN_E2E", "1");
  vi.stubEnv("DASHSCOPE_API_KEY", "sk-sp-fixture");
  vi.stubEnv("DASHSCOPE_BASE_URL", "");
  expect(isDashScopeE2EReady()).toBe(true);
});

test("live reads and local state use the selected model origin, never the Console workspace", () => {
  vi.stubEnv("BAILIAN_E2E", "1");
  vi.stubEnv("DASHSCOPE_API_KEY", "sk-fixture");
  vi.stubEnv("BAILIAN_WORKSPACE_ID", "ws-other");
  vi.stubEnv(
    "DASHSCOPE_BASE_URL",
    "https://ws-selected.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
  );
  expect(liveModelOrigin()).toBe("https://ws-selected.ap-southeast-1.maas.aliyuncs.com");
  expect(liveModelWorkspaceId()).toBe("ws-selected");
  vi.stubEnv("DASHSCOPE_BASE_URL", "https://trial.cn-beijing.maas.aliyuncs.com");
  expect(liveModelWorkspaceId()).toBeUndefined();
});
