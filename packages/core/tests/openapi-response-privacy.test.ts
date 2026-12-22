import { afterEach, expect, test, vi } from "vite-plus/test";
import { Client } from "../src/client/client.ts";
import { httpTransport } from "../src/client/transport.ts";
import { buildSettings } from "../src/config/loader.ts";
import { BailianError } from "../src/errors/base.ts";

const privateValue = "fixture-private-invitation";
const request = {
  host: "modelstudio.cn-beijing.aliyuncs.com",
  path: "/private/fixture",
  action: "ReadPrivateFixture",
  version: "2026-02-10",
  method: "GET" as const,
  queryParams: {},
  sensitiveResponseFields: [["Data", "Token"]],
};
function client() {
  return new Client({
    baseUrl: "https://dashscope.aliyuncs.com",
    settings: buildSettings({ flags: {}, file: {}, env: {} }),
    identity: { binName: "fixture", clientName: "fixture", version: "test", npmPackage: "fixture" },
    openApiCred: {
      accessKeyId: "fixture-access",
      accessKeySecret: "fixture-secret",
      source: "flag",
    },
  });
}
afterEach(() => vi.restoreAllMocks());

test.each([200, 403])(
  "private response values stay out of HTTP %s failure messages and metadata",
  async (status) => {
    vi.spyOn(httpTransport, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          Success: false,
          Message: "Invitation " + privateValue + " is invalid",
          Code: "FixtureFailure",
          RequestId: "request-" + privateValue,
          Data: { Token: privateValue },
        }),
        { status },
      ),
    );
    const failure: unknown = await client()
      .openApiQueryJson(request)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BailianError);
    expect(failure).toMatchObject({
      message: "FixtureFailure - Invitation [REDACTED] is invalid",
      api: { httpStatus: status, apiCode: "FixtureFailure", requestId: "request-[REDACTED]" },
    });
    expect(JSON.stringify(failure)).not.toContain(privateValue);
    expect(httpTransport.fetch).toHaveBeenCalledTimes(1);
  },
);

test("private successful payloads remain intact for delivery", async () => {
  const payload = { Success: true, Data: { Token: privateValue } };
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(new Response(JSON.stringify(payload)));
  await expect(client().openApiQueryJson(request)).resolves.toEqual(payload);
});

test("malformed private responses do not copy raw bodies into errors", async () => {
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response("invalid body " + privateValue, { status: 502 }),
  );
  const failure: unknown = await client()
    .openApiQueryJson(request)
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(BailianError);
  expect(failure).toMatchObject({ api: { httpStatus: 502 } });
  expect(JSON.stringify(failure)).not.toContain(privateValue);
});

test("ordinary OpenAPI failures keep their message and context", async () => {
  vi.spyOn(httpTransport, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        Success: false,
        Code: "FixtureFailure",
        Message: "ordinary provider failure",
        RequestId: "request-fixture",
      }),
    ),
  );
  const { sensitiveResponseFields: _privateFields, ...ordinaryRequest } = request;
  await expect(client().openApiQueryJson(ordinaryRequest)).rejects.toMatchObject({
    message: "FixtureFailure - ordinary provider failure",
    api: { httpStatus: 200, apiCode: "FixtureFailure", requestId: "request-fixture" },
  });
});
