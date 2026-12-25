import { afterEach, expect, test, vi } from "vite-plus/test";
import { BailianError, Client, httpTransport, type Settings } from "../src/index.ts";

const identity = {
  binName: "bl",
  version: "test",
  npmPackage: "bailian-cli",
  clientName: "bailian-cli-test",
};

const settings = {
  timeout: 5,
  dryRun: false,
  output: "json" as const,
  quiet: true,
  verbose: false,
  telemetry: true,
} as Settings;

afterEach(() => vi.restoreAllMocks());

test("openApiJson treats HTTP 200 + success:false as an error with openapi source", async () => {
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    Response.json({
      success: false,
      code: "Forbidden",
      errorMessage: "fixture denied",
      requestId: "req-fixture",
    }),
  );
  const client = new Client({
    identity,
    settings,
    baseUrl: "https://dashscope.aliyuncs.com",
    openApiCred: {
      accessKeyId: "fixture-id",
      accessKeySecret: "fixture-secret",
      source: "flag",
    },
  });

  const error = await client
    .openApiJson({
      host: "modelstudio.cn-beijing.aliyuncs.com",
      path: "/tokenplan/subscription/seat-detail",
      action: "GetSubscriptionSeatDetails",
      version: "2026-02-10",
      method: "GET",
      queryParams: { PageNo: 1 },
    })
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  expect(error).toBeInstanceOf(BailianError);
  expect(error).toMatchObject({
    message: expect.stringContaining("Forbidden"),
    api: {
      source: "openapi",
      apiCode: "Forbidden",
      requestId: "req-fixture",
    },
  });
});

test("openApiJson preserves zero numeric codes and redacts signer values in every error field", async () => {
  const marker = "fixture-sensitive-marker";
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    Response.json(
      {
        success: false,
        code: 0,
        Message: `echo ${marker}`,
        RequestId: `request-${marker}`,
      },
      { status: 400 },
    ),
  );
  const client = new Client({
    identity,
    settings,
    baseUrl: "https://dashscope.aliyuncs.com",
    openApiCred: {
      accessKeyId: marker,
      accessKeySecret: `secret-${marker}`,
      securityToken: `token-${marker}`,
      source: "flag",
    },
  });

  const error = await client
    .openApiJson({
      host: "modelstudio.cn-beijing.aliyuncs.com",
      path: "/fixture",
      action: "Fixture",
      version: "2026-02-10",
      method: "GET",
    })
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  expect(error).toBeInstanceOf(BailianError);
  expect(error).toMatchObject({
    message: "0 - echo [REDACTED]",
    api: { apiCode: "0", requestId: "request-[REDACTED]" },
  });
  expect(JSON.stringify(error)).not.toContain(marker);
});

test("openApiJson redacts before truncating non-JSON failures", async () => {
  const marker = "fixture-sensitive-marker";
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response(`${"x".repeat(490)}${marker}`, {
      status: 500,
      headers: { "content-type": "text/plain" },
    }),
  );
  const client = new Client({
    identity,
    settings,
    baseUrl: "https://dashscope.aliyuncs.com",
    openApiCred: { accessKeyId: marker, accessKeySecret: "fixture-secret", source: "flag" },
  });

  const error = await client
    .openApiJson({
      host: "modelstudio.cn-beijing.aliyuncs.com",
      path: "/fixture",
      action: "Fixture",
      version: "2026-02-10",
      method: "GET",
    })
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  expect(error).toBeInstanceOf(BailianError);
  expect((error as Error).message).toContain("[REDACTED]");
  expect((error as Error).message).not.toContain(marker.slice(0, 20));
});

test("openApiJson reports a JSON null HTTP failure without a secondary exception", async () => {
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(new Response("null", { status: 500 }));
  const client = new Client({
    identity,
    settings,
    baseUrl: "https://dashscope.aliyuncs.com",
    openApiCred: { accessKeyId: "fixture-id", accessKeySecret: "fixture-secret", source: "flag" },
  });

  await expect(
    client.openApiJson({
      host: "modelstudio.cn-beijing.aliyuncs.com",
      path: "/fixture",
      action: "Fixture",
      version: "2026-02-10",
      method: "GET",
    }),
  ).rejects.toBeInstanceOf(BailianError);
});

test("openApiJson still accepts PascalCase Success:true", async () => {
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    Response.json({ Success: true, Data: { Total: 0, Items: [] } }),
  );
  const client = new Client({
    identity,
    settings,
    baseUrl: "https://dashscope.aliyuncs.com",
    openApiCred: {
      accessKeyId: "fixture-id",
      accessKeySecret: "fixture-secret",
      source: "flag",
    },
  });

  await expect(
    client.openApiJson({
      host: "modelstudio.cn-beijing.aliyuncs.com",
      path: "/tokenplan/subscription/seat-detail",
      action: "GetSubscriptionSeatDetails",
      version: "2026-02-10",
      method: "GET",
      queryParams: { PageNo: 1 },
    }),
  ).resolves.toMatchObject({ Success: true });
});
