import { expect, test } from "vite-plus/test";
import { modelGateway, resolveGatewayOrigin } from "../src/config/model-gateway.ts";
import { workspaceEndpointOrigin } from "../src/config/model-base-url.ts";

test("distinguishes official workspace, trial, plan and custom hosts", () => {
  expect(modelGateway("https://ws-one.ap-southeast-1.maas.aliyuncs.com")).toEqual({
    kind: "workspace",
    workspaceId: "ws-one",
    region: "ap-southeast-1",
  });
  for (const label of ["trial", "token-plan"]) {
    const host = label + ".cn-beijing.maas.aliyuncs.com";
    expect(modelGateway(host)).toEqual({ kind: label, region: "cn-beijing" });
    expect(workspaceEndpointOrigin(host, "cn-beijing")).toBeUndefined();
  }
  expect(modelGateway("https://ws.cn-beijing.maas.aliyuncs.com.example.com").kind).toBe("custom");
});

test("workspace defaults respect the region and never replace an explicit proxy", () => {
  expect(resolveGatewayOrigin({ workspaceId: "ws-1", region: "cn-hongkong" })).toBe(
    "https://ws-1.cn-hongkong.maas.aliyuncs.com",
  );
  expect(
    resolveGatewayOrigin({ workspaceId: "ws-1", configured: "http://localhost:18080/test" }),
  ).toBe("http://localhost:18080");
  expect(() => resolveGatewayOrigin({ workspaceId: "invalid.user" })).toThrow(/Workspace/);
});
