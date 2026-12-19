import { expect, test } from "vite-plus/test";
import { memoryEndpoint, memoryListPath } from "../src/client/endpoints.ts";
import { inferWorkspaceRegion } from "../src/config/model-endpoints.ts";
import { ExitCode } from "../src/errors/codes.ts";

test.each([
  "example.invalid/",
  "host@evil.invalid/",
  "host?query",
  "host#fragment",
  "host\\path",
  "host:443/",
  "",
  " host",
  "host%2fpath",
  "host.other",
])("rejects workspace URL syntax %j before credentials can be routed", (workspace) => {
  expect(() => memoryEndpoint(workspace, memoryListPath())).toThrow(
    expect.objectContaining({ exitCode: ExitCode.USAGE }),
  );
});
test.each(["ws_test", "llm-abc123", "123456", "WorkspaceABC"])(
  "retains valid workspace %s on service host",
  (workspace) => {
    expect(new URL(memoryEndpoint(workspace, memoryListPath())).hostname).toBe(
      `${workspace.toLowerCase()}.cn-beijing.maas.aliyuncs.com`,
    );
  },
);

test("memoryEndpoint forwards explicit region to workspace host", () => {
  expect(new URL(memoryEndpoint("ws_test", memoryListPath(), "ap-southeast-1")).hostname).toBe(
    "ws_test.ap-southeast-1.maas.aliyuncs.com",
  );
});

test.each([
  ["https://ws-abc.ap-southeast-1.maas.aliyuncs.com", "ap-southeast-1"],
  ["https://token-plan.ap-southeast-1.maas.aliyuncs.com", "ap-southeast-1"],
  ["https://ws-abc.us-east-1.pre-maas.aliyuncs.com", "us-east-1"],
  ["https://dashscope-intl.aliyuncs.com", "ap-southeast-1"],
  ["https://dashscope-us.aliyuncs.com", "us-east-1"],
  ["https://cn-hongkong.dashscope.aliyuncs.com", "cn-hongkong"],
  ["https://dashscope.aliyuncs.com", "cn-beijing"],
  ["https://proxy.example.test", undefined],
  [undefined, undefined],
])("inferWorkspaceRegion(%j) -> %j", (input, expected) => {
  expect(inferWorkspaceRegion(input)).toBe(expected);
});
