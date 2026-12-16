import { DEFAULT_NPM_REGISTRY, httpTransport, npmRegistryRequestUrl } from "bailian-cli-core";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { fetchLatestVersion } from "bailian-cli-runtime";
import { E2E_HARNESS_IDENTITY } from "./harness/identity.ts";
import { withHarnessUpdateFixture } from "./harness/update-fixture.ts";

afterEach(() => vi.unstubAllEnvs());

test.each([DEFAULT_NPM_REGISTRY, "https://mirror.example/npm/"])(
  "harness 在 %s 上本地拦截未发布包，业务请求保持真实 HTTP",
  async (registry) => {
    vi.stubEnv("npm_config_registry", registry);
    const originalFetch = httpTransport.fetch;
    const server = http.createServer((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ business: "unchanged" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    try {
      await withHarnessUpdateFixture(async () => {
        expect(await fetchLatestVersion(100, E2E_HARNESS_IDENTITY.npmPackage)).toBeNull();
        const response = await httpTransport.fetch(
          npmRegistryRequestUrl(E2E_HARNESS_IDENTITY.npmPackage, "latest"),
        );
        expect(response.status).toBe(404);
        expect(
          await (await httpTransport.fetch(`http://127.0.0.1:${address.port}`)).json(),
        ).toEqual({
          business: "unchanged",
        });
      });
      expect(httpTransport.fetch).toBe(originalFetch);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

test("运行环境切源后仍拦截准确 URL，失败后恢复 fetch", async () => {
  vi.stubEnv("npm_config_registry", DEFAULT_NPM_REGISTRY);
  const originalFetch = httpTransport.fetch;
  await expect(
    withHarnessUpdateFixture(async () => {
      vi.stubEnv("npm_config_registry", "https://changed-mirror.example/npm");
      const response = await httpTransport.fetch(
        npmRegistryRequestUrl(E2E_HARNESS_IDENTITY.npmPackage, "latest"),
      );
      expect(response.status).toBe(404);
      throw new Error("fixture failure");
    }),
  ).rejects.toThrow("fixture failure");
  expect(httpTransport.fetch).toBe(originalFetch);
});
